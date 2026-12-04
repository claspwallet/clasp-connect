/**
 * ClaspConnect transport tests — node environment, no jsdom. The class
 * touches only window.open/addEventListener/removeEventListener, timers and
 * a duck-typed popup, all stubbable. The popup-blocked case is the load-
 * bearing one: it regressed once as a TDZ ReferenceError that also wedged
 * the instance's busy flag.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClaspConnect,
  ClaspError,
  type ClaspLedger,
  type ClaspNetwork,
  type SignAndSubmitParams,
  type SignParams,
} from "./index";

const WALLET = "https://wallet.test";
const READY = { clasp: "ready", v: 1 };

type FakeEvent = { origin: string; source: unknown; data: unknown };
type Listener = (e: FakeEvent) => void;

function makeFakePopup() {
  return { closed: false, postMessage: vi.fn(), close: vi.fn() };
}

let listeners: Set<Listener>;
let fakeWin: {
  open: ReturnType<typeof vi.fn>;
  addEventListener: ReturnType<typeof vi.fn>;
  removeEventListener: ReturnType<typeof vi.fn>;
  setInterval: (fn: () => void, ms: number) => unknown;
  setTimeout: (fn: () => void, ms: number) => unknown;
};

function dispatch(e: FakeEvent) {
  for (const fn of [...listeners]) fn(e);
}

beforeEach(() => {
  listeners = new Set();
  fakeWin = {
    open: vi.fn(() => null),
    addEventListener: vi.fn((type: string, fn: Listener) => {
      if (type === "message") listeners.add(fn);
    }),
    removeEventListener: vi.fn((type: string, fn: Listener) => {
      listeners.delete(fn);
    }),
    // Delegate to the globals so vi.useFakeTimers() controls them.
    setInterval: (fn, ms) => setInterval(fn, ms),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  };
  vi.stubGlobal("window", fakeWin);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("popup blocked", () => {
  it("rejects with popup_blocked (not a ReferenceError) and resets busy", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    fakeWin.open.mockReturnValueOnce(null);
    await expect(sdk.connect()).rejects.toMatchObject({
      name: "ClaspError",
      code: "popup_blocked",
    });

    // The regression: busy must be reset, so a second call reaches
    // window.open instead of rejecting "busy".
    vi.useFakeTimers();
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p2 = sdk.connect();
    const settled = expect(p2).rejects.toMatchObject({ code: "user_rejected" });
    expect(fakeWin.open).toHaveBeenCalledTimes(2);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await settled;
  });
});

describe("handshake", () => {
  it("ready → request → response, exact targetOrigin, popup left open", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);

    const p = sdk.evmConnect({ network: "testnet" });
    expect(fakeWin.open).toHaveBeenCalledWith(
      `${WALLET}/connect/`,
      expect.stringMatching(/^clasp-connect-/),
      "width=420,height=680,popup=yes",
    );

    dispatch({ origin: WALLET, source: popup, data: READY });
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
    const [envelope, target] = popup.postMessage.mock.calls[0] as [
      { clasp: string; v: number; id: string; method: string; params: unknown },
      string,
    ];
    expect(target).toBe(WALLET);
    expect(envelope).toMatchObject({
      clasp: "request",
      v: 1,
      method: "evm_connect",
      params: { network: "testnet" },
    });

    const result = {
      address: "0x0000000000000000000000000000000000000001",
      chainId: 1449000,
      network: "testnet",
    };
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: true, result },
    });
    await expect(p).resolves.toEqual(result);
    // The SDK never closes the popup: the window owns its own lifecycle,
    // and a follow-up request reuses it by name (a navigation, which popup
    // blockers permit where a fresh window.open outside a click is not).
    expect(popup.close).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);
  });

  it("sign asks for method sign and resolves with the signed transaction", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);

    const tx = { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" };
    const p = sdk.sign({ network: "testnet", tx });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; method: string; params: unknown }, string];
    expect(envelope).toMatchObject({ method: "sign", params: { network: "testnet", tx } });

    const result = { tx_blob: "1200002280000000", hash: "A".repeat(64) };
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: true, result },
    });
    await expect(p).resolves.toEqual(result);
  });

  it("a failed signAndSubmit carries the hash and the ledger's code, and drops them when malformed", async () => {
    const run = async (error: Record<string, unknown>) => {
      const sdk = new ClaspConnect({ walletUrl: WALLET });
      const popup = makeFakePopup();
      fakeWin.open.mockReturnValueOnce(popup);
      const p = sdk.signAndSubmit({ tx: { TransactionType: "Payment" } });
      dispatch({ origin: WALLET, source: popup, data: READY });
      const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
      dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: false, error } });
      return p.catch((e: unknown) => e as ClaspError);
    };

    const hash = "C".repeat(64);
    const failed = await run({ code: "tx_failed", message: "Not enough XRP.", hash, engineResult: "tecUNFUNDED_PAYMENT" });
    expect(failed).toBeInstanceOf(ClaspError);
    expect(failed).toMatchObject({ code: "tx_failed", hash, engineResult: "tecUNFUNDED_PAYMENT" });

    const unconfirmed = await run({ code: "not_confirmed", message: "Not confirmed yet.", hash });
    expect(unconfirmed).toMatchObject({ code: "not_confirmed", hash });
    expect(unconfirmed.engineResult).toBeUndefined();

    const junk = await run({ code: "tx_failed", message: "x", hash: "<img>", engineResult: "rm -rf" });
    expect(junk.hash).toBeUndefined();
    expect(junk.engineResult).toBeUndefined();
  });

  it("answers ready exactly once", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();

    dispatch({ origin: WALLET, source: popup, data: READY });
    dispatch({ origin: WALLET, source: popup, data: READY });
    expect(popup.postMessage).toHaveBeenCalledTimes(1);

    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }];
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: {} },
    });
    await p;
  });

  it("ignores wrong origins, wrong sources and foreign ids", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();

    dispatch({ origin: "https://evil.test", source: popup, data: READY });
    dispatch({ origin: WALLET, source: { not: "the popup" }, data: READY });
    expect(popup.postMessage).not.toHaveBeenCalled();

    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }];

    // A response with a foreign id must not settle the request…
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: "someone-else", ok: true, result: { wrong: true } },
    });
    // …so the matching one still wins.
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: { right: true } },
    });
    await expect(p).resolves.toEqual({ right: true });
  });

  it("rejects a concurrent call with busy", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();

    await expect(sdk.connect()).rejects.toMatchObject({ code: "busy" });

    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }];
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: {} },
    });
    await p;
  });
});

describe("failure timers", () => {
  it("a closed popup rejects user_rejected via the 300ms poll", async () => {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();
    const settled = expect(p).rejects.toMatchObject({ code: "user_rejected" });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await settled;
  });

  it("timeout without ready names dapp-side COOP as the likely cause", async () => {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs: 1000 });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();
    const settled = expect(p).rejects.toMatchObject({
      code: "timeout",
      message: expect.stringContaining("Cross-Origin-Opener-Policy"),
    });
    await vi.advanceTimersByTimeAsync(1000);
    await settled;
  });

  /** Ask, let the window answer ready, and let the deadline pass: the error the page gets. */
  async function timedOut(ask: (sdk: ClaspConnect) => Promise<unknown>) {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs: 1000 });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = ask(sdk);
    dispatch({ origin: WALLET, source: popup, data: READY });
    const settled = p.then(() => new ClaspError("busy", "resolved"), (e: unknown) => e as ClaspError);
    await vi.advanceTimersByTimeAsync(1000);
    const err = await settled;
    // The SDK stopped listening and never closed the window.
    expect(listeners.size).toBe(0);
    expect(popup.close).not.toHaveBeenCalled();
    return err;
  }
  const tx = { TransactionType: "Payment" };

  it.each([
    ["signAndSubmit", (sdk: ClaspConnect) => sdk.signAndSubmit({ tx })],
    ["evmSignAndSubmit", (sdk: ClaspConnect) => sdk.evmSignAndSubmit({ tx: { to: "0x0000000000000000000000000000000000000001" } })],
  ])("%s: timeout after ready says a late approval can still be sent, and to check the ledger", async (_name, ask) => {
    const err = await timedOut(ask);
    expect(err).toMatchObject({ code: "timeout" });
    expect(err.message).toMatch(/^Timed out waiting for approval\./);
    expect(err.message).toContain("window may still be open");
    expect(err.message).toContain("can still be signed and sent");
    expect(err.message).toContain("this page won't be told");
    expect(err.message).toContain("Check the ledger");
    // The COOP hint belongs to the other timeout: here the window DID answer.
    expect(err.message).not.toContain("Cross-Origin-Opener-Policy");
  });

  it.each([
    ["connect", (sdk: ClaspConnect) => sdk.connect()],
    ["sign", (sdk: ClaspConnect) => sdk.sign({ tx })],
    ["evmConnect", (sdk: ClaspConnect) => sdk.evmConnect()],
    ["evmPersonalSign", (sdk: ClaspConnect) => sdk.evmPersonalSign({ messageHex: "0x00" })],
    ["evmSignTypedData", (sdk: ClaspConnect) => sdk.evmSignTypedData({ typedDataJson: "{}" })],
  ])("%s: timeout after ready says only that a late approval won't reach the page, with no ledger to check", async (_name, ask) => {
    const err = await timedOut(ask);
    expect(err).toMatchObject({ code: "timeout" });
    expect(err.message).toContain("window may still be open");
    expect(err.message).toContain("won't reach this page");
    expect(err.message).not.toContain("ledger");
    expect(err.message).not.toContain("Cross-Origin-Opener-Policy");
  });

  it("a timeout without ready says nothing about a late approval: nothing was ever sent", async () => {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs: 1000 });
    fakeWin.open.mockReturnValueOnce(makeFakePopup());
    const p = sdk.connect();
    const settled = p.then(() => new ClaspError("busy", "resolved"), (e: unknown) => e as ClaspError);
    await vi.advanceTimersByTimeAsync(1000);
    expect((await settled).message).not.toContain("may still be open");
  });
});

describe("a request that can't be sent", () => {
  it("rejects with bad_request when the browser refuses to copy it to the window, and frees the instance", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    popup.postMessage.mockImplementationOnce(() => {
      throw new DOMException("could not be cloned", "DataCloneError");
    });
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();
    dispatch({ origin: WALLET, source: popup, data: READY });
    await expect(p).rejects.toMatchObject({
      name: "ClaspError",
      code: "bad_request",
      message: expect.stringContaining("can't be sent to the Clasp window"),
    });
    expect(listeners.size).toBe(0);

    // `busy` is free again: a second call reaches window.open.
    const again = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(again);
    void sdk.connect().catch(() => {});
    expect(fakeWin.open).toHaveBeenCalledTimes(2);
  });

  it("refuses a request holding a function before any window opens", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const tx = { TransactionType: "Payment", Memos: () => 1 };
    await expect(sdk.signAndSubmit({ tx })).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringContaining("can't be sent to the Clasp window"),
    });
    expect(fakeWin.open).not.toHaveBeenCalled();
    // And the instance is not wedged.
    fakeWin.open.mockReturnValueOnce(null);
    await expect(sdk.connect()).rejects.toMatchObject({ code: "popup_blocked" });
  });
});

describe("without a window (server-side rendering)", () => {
  it("rejects with a ClaspError on every method and never wedges the instance", async () => {
    vi.unstubAllGlobals();
    const sdk = new ClaspConnect();
    const tx = { TransactionType: "Payment" };
    const calls = [
      () => sdk.connect(),
      () => sdk.signAndSubmit({ tx }),
      () => sdk.sign({ tx }),
      () => sdk.signAndSubmit({ ledger: "xahau", network: "testnet", tx }),
      () => sdk.evmConnect(),
      () => sdk.evmPersonalSign({ messageHex: "0x00" }),
      () => sdk.evmSignAndSubmit({ tx: { to: "0x0000000000000000000000000000000000000001" } }),
      () => sdk.evmSignTypedData({ typedDataJson: "{}" }),
    ];
    for (const call of calls) {
      await expect(call()).rejects.toMatchObject({
        name: "ClaspError",
        code: "bad_request",
        message: expect.stringContaining("browser page"),
      });
    }
    // A second round, not "busy": nothing was left in flight.
    await expect(sdk.connect()).rejects.toMatchObject({ code: "bad_request" });
  });

  it("can be constructed there: building a client at module level must not throw on the server", () => {
    vi.unstubAllGlobals();
    expect(() => new ClaspConnect()).not.toThrow();
  });
});

describe("walletUrl", () => {
  it("defaults to claspwallet.com", () => {
    const sdk = new ClaspConnect();
    fakeWin.open.mockReturnValueOnce(null);
    void sdk.connect().catch(() => {});
    expect(fakeWin.open).toHaveBeenCalledWith(
      "https://claspwallet.com/connect/",
      expect.any(String),
      expect.any(String),
    );
  });

  it("keeps working when passed: https anywhere, http only on this machine", () => {
    for (const url of [
      "https://claspwallet.com",
      "https://wallet.test",
      "https://claspwallet.com/some/path?x=1",
      "http://localhost:4173",
      "http://127.0.0.1:4173",
      "http://[::1]:4173",
      "http://app.localhost:4173",
    ]) {
      expect(() => new ClaspConnect({ walletUrl: url }), url).not.toThrow();
    }
  });

  it("says plainly what is wrong with one that isn't a URL, isn't a string or isn't https", () => {
    const refused = (walletUrl: unknown) => {
      try {
        new ClaspConnect({ walletUrl: walletUrl as string });
      } catch (e) {
        return e as ClaspError;
      }
      return null;
    };
    for (const bad of ["claspwallet.com", "", "not a url", "http://claspwallet.com", "ftp://claspwallet.com", "javascript:alert(1)", 42]) {
      const e = refused(bad);
      expect(e, String(bad)).toBeInstanceOf(ClaspError);
      expect(e).toMatchObject({ code: "bad_request", message: expect.stringContaining("walletUrl") });
      expect(e?.message).toContain("https://claspwallet.com");
    }
    expect(refused("claspwallet.com")?.message).toContain("is not a URL");
    expect(refused("http://claspwallet.com")?.message).toContain("must be an https URL");
  });
});

describe("a failed signAndSubmit's engine result", () => {
  it("survives at the length of the longest code either ledger has, and still drops junk", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.signAndSubmit({ tx: { TransactionType: "Payment" } });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    const long = `tec${"X".repeat(48)}`;
    dispatch({
      origin: WALLET,
      source: popup,
      data: { clasp: "response", v: 1, id: envelope.id, ok: false, error: { code: "tx_failed", message: "x", engineResult: long } },
    });
    expect(await p.catch((e: unknown) => e as ClaspError)).toMatchObject({ engineResult: long });
    expect(new ClaspError("tx_failed", "x", { engineResult: `tec${"X".repeat(200)}` }).engineResult).toBeUndefined();
  });
});

describe("window names", () => {
  it("are per-instance so two clients can't hijack each other's popup", async () => {
    vi.useFakeTimers();
    const names: string[] = [];
    for (let i = 0; i < 2; i++) {
      const sdk = new ClaspConnect({ walletUrl: WALLET });
      const popup = makeFakePopup();
      fakeWin.open.mockReturnValueOnce(popup);
      const p = sdk.connect();
      const settled = expect(p).rejects.toMatchObject({ code: "user_rejected" });
      names.push(fakeWin.open.mock.lastCall?.[1] as string);
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(300);
      await settled;
    }
    expect(names[0]).toMatch(/^clasp-connect-/);
    expect(names[1]).toMatch(/^clasp-connect-/);
    expect(names[0]).not.toBe(names[1]);
  });
});

/**
 * The Xahau lock, through the client (the guard's own cases are in xahau.test.ts): what a
 * site sees, and what reaches the window. `sign` and `signAndSubmit` share it.
 */
describe.each([
  { call: "signAndSubmit", method: "sign_and_submit" },
  { call: "sign", method: "sign" },
] as const)("$call with ledger: xahau", ({ call, method }) => {
  const pay = (extra: Record<string, unknown> = {}) => ({ TransactionType: "Payment", Destination: "rDest", Amount: "1", ...extra });

  it("opens no window for a wrong NetworkID, answers unsupported_tx, and leaves the instance free", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    await expect(sdk[call]({ ledger: "xahau", network: "mainnet", tx: pay({ NetworkID: 21338 }) })).rejects.toMatchObject({
      name: "ClaspError",
      code: "unsupported_tx",
      message: "NetworkID 21338 is not Xahau mainnet's (21337).",
    });
    expect(fakeWin.open).not.toHaveBeenCalled();
    expect(listeners.size).toBe(0);

    // `busy` is false: a second call reaches window.open instead of rejecting "busy".
    fakeWin.open.mockReturnValueOnce(null);
    await expect(sdk[call]({ ledger: "xahau", network: "mainnet", tx: pay() })).rejects.toMatchObject({ code: "popup_blocked" });
    expect(fakeWin.open).toHaveBeenCalledTimes(1);
  });

  it("opens no window for a request with no network, and answers bad_request", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    // A JavaScript caller, or a cast: the type refuses this one.
    const params = { ledger: "xahau", tx: pay() } as unknown as Parameters<typeof sdk.sign>[0];
    await expect(sdk[call](params)).rejects.toMatchObject({ code: "bad_request", message: expect.stringContaining("must name its network") });
    expect(fakeWin.open).not.toHaveBeenCalled();
  });

  it("forwards the request with Xahau's NetworkID written when the site left it out", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const original = pay();
    const p = sdk[call]({ ledger: "xahau", network: "testnet", address: "rAddr", tx: original });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; method: string; params: unknown }, string];
    expect(envelope.method).toBe(method);
    expect(envelope.params).toEqual({ ledger: "xahau", network: "testnet", address: "rAddr", tx: { ...original, NetworkID: 21338 } });
    // The site's own object is not touched.
    expect(original).not.toHaveProperty("NetworkID");

    const result = { hash: "A".repeat(64), ledger: "xahau" };
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result } });
    await expect(p).resolves.toEqual(result);
  });

  it("forwards the right NetworkID as written, and an XRP Ledger request exactly as it came", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const send = async (params: Parameters<typeof sdk.sign>[0]) => {
      const popup = makeFakePopup();
      fakeWin.open.mockReturnValueOnce(popup);
      const p = sdk[call](params).catch(() => {});
      dispatch({ origin: WALLET, source: popup, data: READY });
      const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; params: unknown }, string];
      dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: {} } });
      await p;
      return envelope.params;
    };
    expect(await send({ ledger: "xahau", network: "mainnet", tx: pay({ NetworkID: 21337 }) })).toEqual({
      ledger: "xahau",
      network: "mainnet",
      tx: pay({ NetworkID: 21337 }),
    });
    // No `ledger`, and no NetworkID written: the XRP Ledger's request is the site's, byte for byte.
    expect(await send({ tx: pay() })).toEqual({ tx: pay() });
    expect(await send({ ledger: "xrpl", network: "testnet", tx: pay() })).toEqual({ ledger: "xrpl", network: "testnet", tx: pay() });
  });
});

describe("connect and the ledger", () => {
  it("passes ledger through, and resolves the echo the wallet sent", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect({ network: "testnet", ledger: "xahau", challenge: "abc" });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; method: string; params: unknown }, string];
    expect(envelope).toMatchObject({ method: "connect", params: { network: "testnet", ledger: "xahau", challenge: "abc" } });

    const result = { address: "rAddr", publicKey: "ED00", network: "testnet", ledger: "xahau", proof: { payload: "p", signature: "s" } };
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result } });
    await expect(p).resolves.toEqual(result);
  });

  it("carries a dual sign-in on Xahau: ledger and evm together, and both come back", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect({ network: "testnet", ledger: "xahau", evm: {} });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; params: unknown }, string];
    expect(envelope.params).toEqual({ network: "testnet", ledger: "xahau", evm: {} });

    // What the wallet answers (app/connect): the Xahau ledger echo, and the EVM half on the
    // request's network.
    const result = {
      address: "rAddr",
      publicKey: "ED00",
      network: "testnet",
      ledger: "xahau",
      evm: { address: "0x0000000000000000000000000000000000000001", chainId: 1449000, network: "testnet" },
    };
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result } });
    const answer = await p;
    expect(answer).toEqual(result);
    expect(answer.ledger).toBe("xahau");
    expect(answer.evm?.chainId).toBe(1449000);
  });

  it("sends no ledger when the site named none, and echoes none", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    void sdk.connect({ network: "testnet" });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ params: Record<string, unknown> }, string];
    expect(envelope.params).not.toHaveProperty("ledger");
  });

  it("refuses a ledger that is neither, before any window opens", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    for (const ledger of ["Xahau", "evm", "", 1, null]) {
      await expect(sdk.connect({ ledger } as unknown as Parameters<typeof sdk.connect>[0])).rejects.toMatchObject({
        code: "bad_request",
        message: 'ledger must be "xrpl" or "xahau".',
      });
    }
    expect(fakeWin.open).not.toHaveBeenCalled();
  });
});

/**
 * Type-level tests. vitest erases types, so these are checked by `npm run typecheck` (the
 * root one compiles every test file): a regression is a compile error, not a failed
 * assertion. The functions are never called.
 */
describe("the params types", () => {
  it("compile as they did in 0.4.0 for the XRP Ledger, and make a Xahau request name its network", () => {
    const tx = { TransactionType: "Payment", Destination: "rDest", Amount: "1" };
    function typeChecks(clasp: ClaspConnect, ledger: ClaspLedger, network: ClaspNetwork) {
      // Every shape a 0.4.0 caller wrote still compiles.
      void clasp.signAndSubmit({ tx });
      void clasp.signAndSubmit({ network: "testnet", tx });
      void clasp.signAndSubmit({ network: "mainnet", address: "rAddr", tx });
      void clasp.sign({ tx });
      void clasp.sign({ network, address: "rAddr", tx });
      const named: SignAndSubmitParams = { network: "testnet", tx };
      void clasp.signAndSubmit(named);
      const asSignParams: SignParams = named;
      void clasp.sign(asSignParams);
      void clasp.signAndSubmit({ ledger: "xrpl", tx });
      void clasp.connect({ ledger, network });
      void clasp.connect({ ledger: "xahau" });

      // Xahau, and its network.
      void clasp.signAndSubmit({ ledger: "xahau", network: "testnet", tx });
      void clasp.sign({ ledger: "xahau", network, address: "rAddr", tx });
      // A ledger chosen at run time compiles when the network is named.
      void clasp.signAndSubmit({ ledger, network, tx });

      // @ts-expect-error a Xahau request must name its network
      void clasp.signAndSubmit({ ledger: "xahau", tx });
      // @ts-expect-error the same, for sign
      void clasp.sign({ ledger: "xahau", address: "rAddr", tx });
      // @ts-expect-error a ledger chosen at run time may be Xahau, so it needs a network too
      void clasp.signAndSubmit({ ledger, tx });
      // @ts-expect-error ledger is "xrpl" or "xahau"
      void clasp.signAndSubmit({ ledger: "evm", network, tx });
    }
    expect(typeChecks).toBeTypeOf("function");
  });
});
