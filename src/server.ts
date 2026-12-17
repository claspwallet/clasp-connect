/**
 * clasp-connect/server: check a Clasp sign-in on YOUR server.
 *
 * `connect({ challenge })` hands the page an address and a proof. A page can say anything, so a
 * site that treats the address as "who is signed in" must verify the proof where the page can't
 * touch it. `verifySignIn` is that check, in one call, with no dependencies.
 *
 * It uses WebCrypto's Ed25519 and a small RIPEMD-160 bundled with the package; it imports no
 * `node:` module at load, so the file loads anywhere that has `crypto.subtle`. Run on Node 20.19,
 * 22 and 24 and on Deno (Node 20 prints one "experimental" warning for its Ed25519). Bun and the
 * edge runtimes are not tried, so none is claimed.
 */
import { makeProofPayload, validChallenge } from "./protocol.js";
import { ripemd160 } from "./ripemd160.js";

export type SignInErrorCode =
  /** What was sent isn't a Clasp sign-in: a field is missing, the wrong shape, or not an ed25519 key. */
  | "malformed"
  /** The proof was made for another site (its origin is not one of the origins you allowed). */
  | "origin_mismatch"
  /** The signature does not match: forged, tampered, or made for another challenge. */
  | "bad_signature"
  /** The key is genuine but is not the address the page named. */
  | "address_mismatch";

/** A sign-in that can't be trusted. Say "sign-in failed" to the visitor; `message` is for your logs. */
export class SignInError extends Error {
  constructor(
    public readonly code: SignInErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "SignInError";
  }
}

/** What `connect({ challenge })` returned, as your server received it. Everything is checked again here. */
export type SignInInput = {
  address: string;
  publicKey: string;
  proof?: { payload: string; signature: string };
};

export type VerifySignInOptions = {
  /**
   * The origin(s) your site is served from, e.g. `"https://example.com"`, or both
   * `["https://example.com", "https://www.example.com"]`. A proof made for any other origin is
   * refused. A full URL is fine: only its origin is used. This is a setting of YOUR server, so a
   * value that isn't a URL throws a plain `TypeError` rather than a `SignInError`.
   */
  origin: string | readonly string[];
  /**
   * The challenge your server issued for this sign-in, from YOUR storage (a cookie or a session),
   * never from the request body. Issue a fresh random one for every attempt and delete it when
   * you read it, so a proof can be used once.
   */
  challenge: string;
};

export type VerifiedSignIn = {
  /** The classic `r…` address, the same on the XRP Ledger and on Xahau. */
  address: string;
  /** The ed25519 public key, `ED…` (66 hex characters, upper case). */
  publicKey: string;
};

/** The XRP Ledger's base58 alphabet. */
const ALPHABET = "rpshnaf39wBUDNEGHJKLM4PQRST7VWXYZ2bcdeCg65jkm8oFqi1tuvAxyz";
/** An ed25519 public key as the ledger writes it: the byte 0xED, then 32 bytes. */
const PUBLIC_KEY_RE = /^ED[0-9A-F]{64}$/i;
/** An ed25519 signature: 64 bytes. */
const SIGNATURE_RE = /^[0-9A-F]{128}$/i;
const PAYLOAD_PREFIX = "clasp:proof:v1:";

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function hexToBytes(hex: string): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/** The runtime's WebCrypto: the global where there is one, and Node's where an older Node hides it. */
async function webCrypto(): Promise<SubtleCrypto> {
  const web = (globalThis as { crypto?: { subtle?: SubtleCrypto } }).crypto;
  if (web?.subtle) return web.subtle;
  // Never a static import: a bundler for another runtime would have to resolve it. The name sits
  // in a variable so none tries.
  const node = "node:crypto";
  const mod = (await import(/* @vite-ignore */ /* webpackIgnore: true */ node)) as {
    webcrypto: { subtle: SubtleCrypto };
  };
  return mod.webcrypto.subtle;
}

async function sha256(subtle: SubtleCrypto, bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await subtle.digest("SHA-256", bytes));
}

function base58(bytes: Uint8Array): string {
  const digits: number[] = []; // base 58, least significant first
  for (const byte of bytes) {
    let carry = byte;
    for (let i = 0; i < digits.length; i++) {
      carry += digits[i] * 256;
      digits[i] = carry % 58;
      carry = Math.floor(carry / 58);
    }
    while (carry > 0) {
      digits.push(carry % 58);
      carry = Math.floor(carry / 58);
    }
  }
  let out = "";
  for (const byte of bytes) {
    if (byte !== 0) break;
    out += ALPHABET[0];
  }
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHABET[digits[i]];
  return out;
}

/** The classic address of a 33-byte public key: RIPEMD-160(SHA-256(key)), version 0, double-SHA-256 checksum, base58. */
async function addressOf(subtle: SubtleCrypto, publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  const accountId = ripemd160(await sha256(subtle, publicKey));
  const payload = new Uint8Array(21);
  payload.set(accountId, 1); // payload[0] = 0, the account version
  const checksum = (await sha256(subtle, await sha256(subtle, payload))).slice(0, 4);
  const full = new Uint8Array(25);
  full.set(payload);
  full.set(checksum, 21);
  return base58(full);
}

/** The allowed origins, each reduced to what the browser stamps (`new URL(x).origin`). */
function allowedOrigins(origin: unknown): string[] {
  const list = typeof origin === "string" ? [origin] : Array.isArray(origin) ? origin : null;
  if (!list || list.length === 0) {
    throw new TypeError('verifySignIn: origin must be a URL string, or a non-empty array of them (for example "https://example.com").');
  }
  return list.map((entry) => {
    let url: URL | null = null;
    try {
      if (typeof entry === "string") url = new URL(entry);
    } catch {
      /* falls through */
    }
    if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
      throw new TypeError(`verifySignIn: origin ${JSON.stringify(entry)} is not an http(s) URL (for example "https://example.com").`);
    }
    return url.origin;
  });
}

/**
 * Check a sign-in from `connect({ challenge })`, and return the address that signed it.
 *
 * ```ts
 * import { verifySignIn } from "clasp-connect/server";
 *
 * const { address } = await verifySignIn(result, {
 *   origin: "https://example.com",
 *   challenge, // the one YOUR server issued, read from your own storage
 * });
 * ```
 *
 * It throws a `SignInError` unless ALL of these hold, and recomputes every one of them itself:
 *  - the proof was made for the origin(s) you allowed, and for the challenge you issued (the signed
 *    text, `clasp:proof:v1:<origin>:<challenge>`, is rebuilt here and the page's copy of it is never
 *    trusted);
 *  - the signature is a valid ed25519 signature of that text by the public key;
 *  - the address the page named is the one that public key belongs to.
 *
 * What it proves is exactly this: the holder of that key approved a sign-in to your origin with
 * your challenge. It proves NOTHING about the other fields of the result. `network`, `ledger` and
 * `evm` are not covered by the proof, so don't trust them from the page: the same address opens
 * on the XRP Ledger and on Xahau, and the `evm` address (a dual sign-in) is unsigned. To prove an
 * EVM address, ask for a SIWE message with `evmPersonalSign` and verify that.
 *
 * Only ed25519 keys (`ED…`) are accepted; Clasp makes no other kind.
 *
 * A sign-in that can't be trusted is always a `SignInError`: answer it with "sign-in failed". The
 * other failures are not the visitor's and are not `SignInError`s, on purpose, so don't answer them
 * the same way: a `TypeError` when `origin` isn't a URL or your challenge begins with a number and a
 * colon (a bug in your server), and a plain `Error` when the runtime has no Ed25519 in WebCrypto.
 */
export async function verifySignIn(
  result: SignInInput,
  options: VerifySignInOptions,
): Promise<VerifiedSignIn> {
  const origins = allowedOrigins(options?.origin);

  if (!isRecord(result)) throw new SignInError("malformed", "The sign-in is missing: expected the object connect() returned.");
  const { address, publicKey, proof } = result;
  if (typeof address !== "string" || address === "") {
    throw new SignInError("malformed", "The sign-in has no address.");
  }
  if (typeof publicKey !== "string" || !PUBLIC_KEY_RE.test(publicKey)) {
    throw new SignInError(
      "malformed",
      "The sign-in's public key is not an ed25519 key (ED followed by 64 hex characters). Clasp only makes ed25519 keys.",
    );
  }
  if (!isRecord(proof) || typeof proof.payload !== "string" || typeof proof.signature !== "string") {
    throw new SignInError("malformed", "The sign-in has no proof. Was connect() called with a challenge?");
  }
  if (!SIGNATURE_RE.test(proof.signature)) {
    throw new SignInError("malformed", "The proof's signature is not 64 bytes of hex.");
  }
  const challenge: unknown = options.challenge;
  if (!validChallenge(challenge)) {
    throw new SignInError(
      "malformed",
      "There is no usable challenge to check against. It must be the 1 to 256 printable ASCII characters your server issued, read from your own storage (is the cookie missing, or already used?).",
    );
  }

  // The signed text is `<origin>:<challenge>`, and an origin may end in a port: with a challenge of
  // "8080:x", a proof made for https://example.com:8080 and "x" is the same text as one for
  // https://example.com. No two sites may share a proof, so a challenge can't begin like a port.
  if (/^\d{1,5}:/.test(challenge)) {
    throw new TypeError(
      "verifySignIn: a challenge can't begin with a number and a colon, which would read as a port of your site's address. Use a random one, such as crypto.randomUUID().",
    );
  }

  // The page's copy of the payload only chooses WHICH allowed origin to check against: it must
  // equal one we rebuild ourselves, and what gets verified is our rebuild.
  const claimed = proof.payload;
  const origin = origins.find((o) => makeProofPayload(o, challenge) === claimed);
  if (origin === undefined) {
    if (claimed.startsWith(PAYLOAD_PREFIX) && claimed.endsWith(`:${challenge}`)) {
      throw new SignInError(
        "origin_mismatch",
        `This sign-in was made for another site, not for ${origins.join(" or ")}.`,
      );
    }
    throw new SignInError("bad_signature", "This sign-in answers a different challenge than the one this server issued.");
  }

  const key = hexToBytes(publicKey.toUpperCase());
  const subtle = await webCrypto();
  let valid: boolean;
  try {
    const imported = await subtle.importKey("raw", key.slice(1), { name: "Ed25519" }, false, ["verify"]);
    valid = await subtle.verify(
      { name: "Ed25519" },
      imported,
      hexToBytes(proof.signature),
      new TextEncoder().encode(makeProofPayload(origin, challenge)),
    );
  } catch (e) {
    if ((e as { name?: unknown } | null)?.name === "NotSupportedError") {
      throw new Error(
        "This runtime's WebCrypto has no Ed25519, so clasp-connect/server can't verify here. Node 20.19 or newer and Deno have it.",
      );
    }
    // An ed25519 key that isn't a point on the curve, or a signature the runtime refuses to read:
    // WebCrypto reports those as a DOMException. Anything else is not about this sign-in (a bug,
    // or a runtime fault) and is not dressed up as a bad one.
    if (typeof DOMException !== "undefined" && e instanceof DOMException) {
      throw new SignInError("bad_signature", "The proof's signature does not match the public key.");
    }
    throw e;
  }
  if (!valid) throw new SignInError("bad_signature", "The proof's signature does not match the public key.");

  if ((await addressOf(subtle, key)) !== address) {
    throw new SignInError("address_mismatch", "The public key that signed is not the address the sign-in names.");
  }
  return { address, publicKey: publicKey.toUpperCase() };
}
