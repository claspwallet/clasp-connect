/**
 * The SDK's guard for a Xahau request. Internal: the package's `exports` map does not
 * list this module, so a site can't import it (and index.ts does not re-export it).
 * It lives apart from index.ts only so the tests can reach it.
 *
 * It returns a plain answer rather than a `ClaspError`, because ClaspError lives in
 * index.ts and index.ts imports this file.
 */
import {
  validLedger,
  type ClaspErrorCode,
  type SignAndSubmitParams,
} from "./protocol.js";

/** Xahau's NetworkID by Clasp network name. */
const XAHAU_NETWORK_ID = { mainnet: 21337, testnet: 21338 } as const;

export type Refusal = { ok: false; code: ClaspErrorCode; message: string };
export type PinResult = { ok: true; params: SignAndSubmitParams } | Refusal;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** A value for an error message: JSON where JSON can say it, `String` where it can't (a BigInt, a symbol). */
function show(x: unknown): string {
  try {
    const json = JSON.stringify(x);
    if (json !== undefined) return json;
  } catch {
    /* a BigInt, or a cycle */
  }
  return String(x);
}

/**
 * A request's `ledger` must be absent, `"xrpl"` or `"xahau"`; anything else, or params
 * that are not an object, is a malformed request (`bad_request`) and no window opens
 * for it. Null when the params pass. The wallet makes the same check, in the same words.
 */
export function ledgerRefusal(params: unknown): Refusal | null {
  if (!isRecord(params)) {
    return { ok: false, code: "bad_request", message: "A Clasp request must be an object." };
  }
  if (!validLedger(params.ledger)) {
    return { ok: false, code: "bad_request", message: 'ledger must be "xrpl" or "xahau".' };
  }
  return null;
}

/**
 * The Xahau lock on a signing request. The `ledger` is checked first (`ledgerRefusal`);
 * for an XRP Ledger request that is all, and the request is returned as it came.
 *
 * A Xahau request always carries Xahau's own NetworkID. A wallet that predates Xahau
 * ignores `ledger` and would sign the transaction for the XRP Ledger, where the same
 * address holds real XRP; with Xahau's NetworkID in it, the XRP Ledger refuses it
 * outright, so it can never apply there. So `ledger: "xahau"` must name its `network`
 * (`bad_request`), and the SDK writes the matching NetworkID when the site left it out.
 * A NetworkID the site wrote must be that number: any other is `unsupported_tx`, the
 * code the wallet gives the same refusal.
 *
 * Never throws: params from JavaScript, or from a type that was cast, can be anything.
 */
export function pinXahauNetwork(params: SignAndSubmitParams): PinResult {
  const refused = ledgerRefusal(params);
  if (refused) return refused;
  const p = params as Record<string, unknown>;
  if (p.ledger !== "xahau") return { ok: true, params };

  const network = p.network;
  if (network !== "mainnet" && network !== "testnet") {
    return {
      ok: false,
      code: "bad_request",
      message: 'A Xahau request must name its network ("mainnet" or "testnet").',
    };
  }
  const tx = p.tx;
  if (!isRecord(tx)) {
    return { ok: false, code: "bad_request", message: "tx must be a transaction object." };
  }

  const id = XAHAU_NETWORK_ID[network];
  const written = tx.NetworkID;
  if (written === undefined) {
    return { ok: true, params: { ...p, tx: { ...tx, NetworkID: id } } as unknown as SignAndSubmitParams };
  }
  if (typeof written !== "number") {
    return {
      ok: false,
      code: "unsupported_tx",
      message: `NetworkID must be a number: Xahau ${network}'s is ${id}. Got ${show(written)}.`,
    };
  }
  if (written !== id) {
    return {
      ok: false,
      code: "unsupported_tx",
      message: `NetworkID ${String(written)} is not Xahau ${network}'s (${id}).`,
    };
  }
  return { ok: true, params };
}
