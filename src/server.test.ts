/**
 * verifySignIn. The vectors are made with ripple-keypairs, the library Xaman, xrpl.js and the
 * wallet itself sign with, so a pass here means the check agrees with the ledger's own tools and
 * not just with itself. The wallet's own signing path (lib/proof.ts) is run too, where this file
 * sits beside it (the public mirror has no app).
 */
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deriveAddress, deriveKeypair, generateSeed, sign } from "ripple-keypairs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeProofPayload } from "./protocol";
import { SignInError, verifySignIn, type SignInInput } from "./server";

const ORIGIN = "https://example.com";
const CHALLENGE = "b1946ac92492d2347c6235b4d2611184";

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();

/** A fresh wallet, and a sign-in it made the way the wallet makes one (lib/proof.ts). */
function wallet(algorithm: "ed25519" | "ecdsa-secp256k1" = "ed25519") {
  const keys = deriveKeypair(generateSeed({ algorithm }));
  return { ...keys, address: deriveAddress(keys.publicKey) };
}
function signIn(w: ReturnType<typeof wallet>, origin = ORIGIN, challenge = CHALLENGE): SignInInput {
  const payload = makeProofPayload(origin, challenge);
  return {
    address: w.address,
    publicKey: w.publicKey,
    proof: { payload, signature: sign(hex(new TextEncoder().encode(payload)), w.privateKey) },
  };
}
const check = (result: unknown, over: { origin?: unknown; challenge?: unknown } = {}) =>
  verifySignIn(result as SignInInput, {
    origin: ("origin" in over ? over.origin : ORIGIN) as string,
    challenge: ("challenge" in over ? over.challenge : CHALLENGE) as string,
  });
const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e) {
    return e;
  }
  throw new Error("expected a SignInError, but the sign-in verified");
};
const code = async (p: Promise<unknown>) => {
  const e = await failure(p);
  expect(e).toBeInstanceOf(SignInError);
  return (e as SignInError).code;
};

afterEach(() => vi.unstubAllGlobals());

describe("a valid sign-in", () => {
  it("returns the address and the public key, and nothing else", async () => {
    const w = wallet();
    const result = { ...signIn(w), network: "mainnet", ledger: "xahau", evm: { address: "0x0000000000000000000000000000000000000001" } };
    const verified = await check(result);
    expect(verified).toEqual({ address: w.address, publicKey: w.publicKey });
    expect(Object.keys(verified).sort()).toEqual(["address", "publicKey"]);
  });

  it("derives the right address for many different keys", async () => {
    for (let i = 0; i < 60; i++) {
      const w = wallet();
      expect((await check(signIn(w))).address, w.publicKey).toBe(w.address);
    }
  });

  it("accepts a public key written in lower case, and returns it as the ledger writes it", async () => {
    const w = wallet();
    const result = signIn(w);
    result.publicKey = result.publicKey.toLowerCase();
    result.proof = { ...result.proof!, signature: result.proof!.signature.toLowerCase() };
    expect((await check(result)).publicKey).toBe(w.publicKey);
  });

  it("matches the wallet's own proof (lib/proof.ts)", async () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const proofModule = join(here, "..", "..", "lib", "proof.ts");
    if (!existsSync(proofModule)) return; // the public mirror has no app to sign with
    const { signOwnershipProof } = (await import(/* @vite-ignore */ proofModule)) as typeof import("../../lib/proof");
    const { Wallet, ECDSA } = await import("xrpl");
    for (const origin of ["https://claspwallet-demo.test", "http://localhost:5174"]) {
      const w = Wallet.fromEntropy(Uint8Array.from({ length: 16 }, (_, i) => i + 7), { algorithm: ECDSA.ed25519 });
      const proof = signOwnershipProof(w, origin, CHALLENGE);
      const verified = await check(
        { address: w.classicAddress, publicKey: w.publicKey, proof },
        { origin },
      );
      expect(verified).toEqual({ address: w.classicAddress, publicKey: w.publicKey });
    }
  });

  it("works where the runtime hides WebCrypto's global (an older Node): it asks node:crypto for it", async () => {
    // Made first: the library that makes the vector needs the global itself.
    const w = wallet();
    const result = signIn(w);
    vi.stubGlobal("crypto", undefined);
    expect((globalThis as { crypto?: unknown }).crypto).toBeUndefined();
    expect((await check(result)).address).toBe(w.address);
  });
});

describe("origin", () => {
  it("takes an array, so the apex and www can both sign in", async () => {
    const both = ["https://example.com", "https://www.example.com"];
    for (const origin of both) {
      const w = wallet();
      expect((await check(signIn(w, origin), { origin: both })).address).toBe(w.address);
    }
  });

  it("reduces each allowed origin to its origin, as the browser stamps it", async () => {
    for (const allowed of ["https://example.com/", "https://example.com/some/page?x=1#top", "HTTPS://EXAMPLE.COM", "https://example.com:443"]) {
      const w = wallet();
      expect((await check(signIn(w), { origin: allowed })).address, allowed).toBe(w.address);
    }
    // A port that is not the default is part of the origin.
    const w = wallet();
    expect((await check(signIn(w, "http://localhost:5174"), { origin: "http://localhost:5174/app" })).address).toBe(w.address);
    expect(await code(check(signIn(w, "http://localhost:5174"), { origin: "http://localhost:3000" }))).toBe("origin_mismatch");
  });

  it("refuses a proof made for another site", async () => {
    const w = wallet();
    for (const made of ["https://evil.example", "https://example.com.evil.example", "http://example.com", "https://www.example.com", "https://example.com:8443"]) {
      expect(await code(check(signIn(w, made))), made).toBe("origin_mismatch");
    }
    // None of the allowed origins is the one it was made for.
    expect(await code(check(signIn(w, "https://evil.example"), { origin: ["https://example.com", "https://www.example.com"] }))).toBe("origin_mismatch");
  });

  it("never trusts the payload the page sends: rewriting it to an allowed origin does not make a forged proof pass", async () => {
    const w = wallet();
    const result = signIn(w, "https://evil.example");
    result.proof = { ...result.proof!, payload: makeProofPayload(ORIGIN, CHALLENGE) };
    expect(await code(check(result))).toBe("bad_signature");
  });

  it("throws a plain TypeError, not a SignInError, for an origin that is not a URL: that is a bug in the server", async () => {
    const w = wallet();
    for (const bad of ["example.com", "", "not a url", "ftp://example.com", "file:///etc/passwd", "javascript:alert(1)", [], [""], 42, undefined]) {
      const e = await failure(check(signIn(w), { origin: bad }));
      expect(e, String(bad)).toBeInstanceOf(TypeError);
      expect(e).not.toBeInstanceOf(SignInError);
    }
  });
});

describe("challenge", () => {
  it("refuses a proof for another challenge", async () => {
    const w = wallet();
    expect(await code(check(signIn(w, ORIGIN, "an-older-challenge")))).toBe("bad_signature");
  });

  it("refuses to answer without a challenge of the kind Clasp signs (a missing cookie must not become a pass)", async () => {
    const w = wallet();
    for (const bad of [undefined, null, "", 123, "x".repeat(257), "line\nbreak", "café"]) {
      expect(await code(check(signIn(w), { challenge: bad })), String(bad)).toBe("malformed");
    }
  });

  it("works at the longest challenge, and with colons inside it", async () => {
    const w = wallet();
    for (const challenge of ["a".repeat(256), "a:b:c", `${ORIGIN}:x`]) {
      expect((await check(signIn(w, ORIGIN, challenge), { challenge })).address).toBe(w.address);
    }
  });
});

describe("a challenge that reads like a port", () => {
  it("is refused: a proof for another port of the site would be the same signed text", async () => {
    // The text is `<origin>:<challenge>`. A visitor who signed in at :8080 with "x"…
    const w = wallet();
    const elsewhere = signIn(w, `${ORIGIN}:8080`, "x");
    // …must never be signed in here, whatever challenge this server thought it had issued.
    const e = await failure(check(elsewhere, { challenge: "8080:x" }));
    expect(e).toBeInstanceOf(TypeError);
    expect((e as Error).message).toMatch(/can't begin with a number and a colon/);
    // A time in front is longer than any port, so it is as good as any other text.
    const stamped = "1765900800000:abc";
    expect((await check(signIn(w, ORIGIN, stamped), { challenge: stamped })).address).toBe(w.address);
  });
});

describe("the signature", () => {
  it("refuses a tampered one", async () => {
    const w = wallet();
    const result = signIn(w);
    const signature = result.proof!.signature;
    const flipped = (i: number) => signature.slice(0, i) + (signature[i] === "0" ? "1" : "0") + signature.slice(i + 1);
    for (const i of [0, 1, 40, 63, 64, 100, 127]) {
      expect(await code(check({ ...result, proof: { ...result.proof!, signature: flipped(i) } })), `byte ${i}`).toBe("bad_signature");
    }
  });

  it("refuses a signature made by another key", async () => {
    const mine = wallet();
    const theirs = wallet();
    const forged = { ...signIn(mine), proof: signIn(theirs).proof };
    expect(await code(check(forged))).toBe("bad_signature");
  });

  it("refuses an all-zero signature and a signature of the wrong text", async () => {
    const w = wallet();
    const result = signIn(w);
    expect(await code(check({ ...result, proof: { ...result.proof!, signature: "0".repeat(128) } }))).toBe("bad_signature");
    const other = sign(hex(new TextEncoder().encode("clasp:proof:v1:somewhere else")), w.privateKey);
    expect(await code(check({ ...result, proof: { ...result.proof!, signature: other } }))).toBe("bad_signature");
  });
});

describe("the key and the address", () => {
  it("refuses a secp256k1 key: Clasp makes only ed25519", async () => {
    const w = wallet("ecdsa-secp256k1");
    expect(w.publicKey).toMatch(/^0[23]/);
    const e = await failure(check(signIn(w)));
    expect(e).toBeInstanceOf(SignInError);
    expect(e).toMatchObject({ code: "malformed", message: expect.stringContaining("ed25519") });
  });

  it("refuses a real key under another address", async () => {
    const a = wallet();
    const b = wallet();
    expect(await code(check({ ...signIn(a), address: b.address }))).toBe("address_mismatch");
  });

  it("refuses an address that differs by one character, and one that fails its own checksum", async () => {
    const w = wallet();
    const last = w.address.slice(-1) === "p" ? "s" : "p";
    expect(await code(check({ ...signIn(w), address: w.address.slice(0, -1) + last }))).toBe("address_mismatch");
    expect(await code(check({ ...signIn(w), address: w.address.toLowerCase() }))).toBe("address_mismatch");
  });

  it("refuses a public key that is not on the curve, without throwing anything but a SignInError", async () => {
    const w = wallet();
    const result = signIn(w);
    // 32 bytes of 0xFF is not a valid ed25519 point encoding.
    const e = await failure(check({ ...result, publicKey: `ED${"FF".repeat(32)}` }));
    expect(e).toBeInstanceOf(SignInError);
  });
});

describe("malformed input", () => {
  const w = wallet();
  const good = signIn(w);
  const cases: [string, unknown][] = [
    ["no result at all", undefined],
    ["null", null],
    ["a string", "rAddress"],
    ["an array", [good]],
    ["no proof (connect was called without a challenge)", { address: good.address, publicKey: good.publicKey }],
    ["a proof that is a string", { ...good, proof: "proof" }],
    ["a proof with no signature", { ...good, proof: { payload: good.proof!.payload } }],
    ["a proof with no payload", { ...good, proof: { signature: good.proof!.signature } }],
    ["a signature that is not hex", { ...good, proof: { ...good.proof!, signature: "zz".repeat(64) } }],
    ["a signature that is too short", { ...good, proof: { ...good.proof!, signature: good.proof!.signature.slice(2) } }],
    ["a signature that is too long", { ...good, proof: { ...good.proof!, signature: `${good.proof!.signature}00` } }],
    ["a signature that is a number", { ...good, proof: { ...good.proof!, signature: 12 } }],
    ["no address", { ...good, address: undefined }],
    ["an address that is a number", { ...good, address: 5 }],
    ["an empty address", { ...good, address: "" }],
    ["no public key", { ...good, publicKey: undefined }],
    ["a public key that is not hex", { ...good, publicKey: `ED${"zz".repeat(32)}` }],
    ["a public key one byte short", { ...good, publicKey: good.publicKey.slice(0, -2) }],
    ["a public key without the ED prefix", { ...good, publicKey: good.publicKey.slice(2) }],
    ["a public key of 0x00 bytes under the wrong prefix", { ...good, publicKey: `EE${good.publicKey.slice(2)}` }],
  ];
  it.each(cases)("is malformed: %s", async (_name, input) => {
    expect(await code(check(input))).toBe("malformed");
  });

  it("says why in plain words", async () => {
    const e = (await failure(check({ address: good.address, publicKey: good.publicKey }))) as SignInError;
    expect(e.message).toContain("no proof");
    expect(e.name).toBe("SignInError");
  });
});

describe("what a SignInError is", () => {
  it("is an Error with a code, distinct from the wire's ClaspError", () => {
    const e = new SignInError("bad_signature", "x");
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe("bad_signature");
    expect(e.name).toBe("SignInError");
  });
});
