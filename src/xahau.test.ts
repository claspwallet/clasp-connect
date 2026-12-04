/**
 * The SDK's Xahau guard (xahau.ts), on its own. It is not part of the package's public
 * surface, so the tests import it from the module and not from the entry point.
 */
import { describe, expect, it } from "vitest";
import type { SignAndSubmitParams } from "./protocol";
import { ledgerRefusal, pinXahauNetwork } from "./xahau";

const pay = (extra: Record<string, unknown> = {}) => ({ TransactionType: "Payment", ...extra });
/** What a JavaScript caller, or a cast, can hand over: anything. */
const loose = (x: unknown) => x as SignAndSubmitParams;

describe("a Xahau request always carries Xahau's NetworkID", () => {
  it("writes it when the site left it out, so a wallet that predates Xahau can't apply it to the XRP Ledger", () => {
    expect(pinXahauNetwork({ ledger: "xahau", network: "mainnet", tx: pay() })).toEqual({
      ok: true,
      params: { ledger: "xahau", network: "mainnet", tx: pay({ NetworkID: 21337 }) },
    });
    expect(pinXahauNetwork({ ledger: "xahau", network: "testnet", tx: pay() })).toEqual({
      ok: true,
      params: { ledger: "xahau", network: "testnet", tx: pay({ NetworkID: 21338 }) },
    });
  });

  it("keeps every other field, and leaves the site's own object alone", () => {
    const tx = pay({ Account: "rAcct", Memos: [{ Memo: { MemoData: "AB" } }] });
    const params: SignAndSubmitParams = { ledger: "xahau", network: "testnet", address: "rAcct", tx };
    const out = pinXahauNetwork(params);
    expect(out).toEqual({ ok: true, params: { ...params, tx: { ...tx, NetworkID: 21338 } } });
    expect(tx).not.toHaveProperty("NetworkID");
  });

  it("returns the right NetworkID as written, the same object", () => {
    const params: SignAndSubmitParams = { ledger: "xahau", network: "mainnet", tx: pay({ NetworkID: 21337 }) };
    const out = pinXahauNetwork(params);
    expect(out.ok && out.params).toBe(params);
  });

  it("refuses a different NetworkID as unsupported_tx, the wallet's own code, naming both", () => {
    expect(pinXahauNetwork({ ledger: "xahau", network: "mainnet", tx: pay({ NetworkID: 21338 }) })).toEqual({
      ok: false,
      code: "unsupported_tx",
      message: "NetworkID 21338 is not Xahau mainnet's (21337).",
    });
    // The XRP Ledger's own id, or a made-up one, is no different.
    for (const id of [0, 1, 1440000, 21337.5, Number.NaN]) {
      const out = pinXahauNetwork({ ledger: "xahau", network: "testnet", tx: pay({ NetworkID: id }) });
      expect(out, String(id)).toMatchObject({ ok: false, code: "unsupported_tx" });
    }
  });

  it("says a NetworkID must be a number, and shows what it got", () => {
    const wrong = (NetworkID: unknown) => pinXahauNetwork({ ledger: "xahau", network: "mainnet", tx: pay({ NetworkID }) });
    expect(wrong("21337")).toEqual({
      ok: false,
      code: "unsupported_tx",
      message: 'NetworkID must be a number: Xahau mainnet\'s is 21337. Got "21337".',
    });
    expect(wrong(null)).toMatchObject({ ok: false, code: "unsupported_tx", message: expect.stringContaining("Got null.") });
    expect(wrong(true)).toMatchObject({ message: expect.stringContaining("Got true.") });
    expect(wrong([21337])).toMatchObject({ message: expect.stringContaining("Got [21337].") });
    // A value JSON can't print must not throw while the message is being made.
    expect(wrong(21337n)).toMatchObject({ ok: false, message: expect.stringContaining("Got 21337.") });
    expect(wrong(Symbol("x"))).toMatchObject({ ok: false, code: "unsupported_tx" });
  });

  it("refuses a Xahau request with no network, or an unknown one, as bad_request", () => {
    for (const network of [undefined, null, "", "devnet", "Mainnet", 21337]) {
      expect(pinXahauNetwork(loose({ ledger: "xahau", network, tx: pay() })), String(network)).toEqual({
        ok: false,
        code: "bad_request",
        message: 'A Xahau request must name its network ("mainnet" or "testnet").',
      });
    }
    // The network is checked before the transaction, so a request with neither says the network.
    expect(pinXahauNetwork(loose({ ledger: "xahau" }))).toMatchObject({ message: expect.stringContaining("must name its network") });
  });

  it("rejects a missing, null or array tx instead of throwing", () => {
    for (const tx of [undefined, null, [], [pay()], "Payment", 7]) {
      const run = () => pinXahauNetwork(loose({ ledger: "xahau", network: "mainnet", tx }));
      expect(run, String(tx)).not.toThrow();
      expect(run()).toEqual({ ok: false, code: "bad_request", message: "tx must be a transaction object." });
    }
  });

  it("rejects params that are not an object instead of throwing", () => {
    for (const params of [undefined, null, "xahau", 7, []]) {
      const run = () => pinXahauNetwork(loose(params));
      expect(run, String(params)).not.toThrow();
      expect(run()).toMatchObject({ ok: false, code: "bad_request" });
    }
  });
});

describe("the ledger is one of two, before anything else", () => {
  it('refuses "Xahau", "evm", an empty string and the wrong type as bad_request', () => {
    for (const ledger of ["Xahau", "XAHAU", "evm", "", 1, null, true]) {
      // Even with a network and a transaction that would pass: the ledger is checked first.
      expect(pinXahauNetwork(loose({ ledger, network: "mainnet", tx: pay({ NetworkID: 21337 }) })), String(ledger)).toEqual({
        ok: false,
        code: "bad_request",
        message: 'ledger must be "xrpl" or "xahau".',
      });
      expect(ledgerRefusal({ ledger })).toMatchObject({ ok: false, code: "bad_request" });
    }
  });

  it("passes an absent ledger, and either valid one", () => {
    for (const ledger of [undefined, "xrpl", "xahau"]) expect(ledgerRefusal({ ledger })).toBeNull();
    expect(ledgerRefusal({})).toBeNull();
  });

  it("leaves an XRP Ledger request untouched, whatever its tx holds", () => {
    const bare = { tx: pay() };
    const out = pinXahauNetwork(bare);
    expect(out.ok && out.params).toBe(bare);
    // Xahau's NetworkID under ledger "xrpl" is the XRP Ledger's problem to refuse, not the SDK's.
    const odd: SignAndSubmitParams = { ledger: "xrpl", network: "mainnet", tx: pay({ NetworkID: 21337 }) };
    const kept = pinXahauNetwork(odd);
    expect(kept.ok && kept.params).toBe(odd);
  });
});
