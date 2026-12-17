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
  type ClaspConnectOptions,
  type ClaspLedger,
  type ClaspNetwork,
  type IouAmount,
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

  it("a built-in browser that throws where others answer null is the same block", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    fakeWin.open.mockImplementationOnce(() => {
      throw new Error("not supported in this web view");
    });
    await expect(sdk.connect()).rejects.toMatchObject({ code: "popup_blocked" });
    expect(listeners.size).toBe(0);
    await expect(sdk.connect()).rejects.toMatchObject({ code: "popup_blocked" }); // and never "busy"
  });
});

describe("what would otherwise be five minutes of silence", () => {
  it("a page with no address of its own is told so, and no window opens", async () => {
    Object.assign(fakeWin, { origin: "null" });
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    await expect(sdk.connect()).rejects.toMatchObject({
      code: "bad_request",
      message: expect.stringContaining("This page has no address of its own"),
    });
    expect(fakeWin.open).not.toHaveBeenCalled();
  });

  it("a failure with nothing in it still ends the wait", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();
    dispatch({ origin: WALLET, source: popup, data: READY });
    const { id } = popup.postMessage.mock.calls[0][0] as { id: string };
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id, ok: false } });
    await expect(p).rejects.toMatchObject({ name: "ClaspError", code: "bad_request" });
  });

  it.each([
    ["Infinity is as long as it takes", Infinity, 2 ** 31 - 1],
    ["more than a browser's timer can hold is the most it can", 2 ** 40, 2 ** 31 - 1],
    ["no length of time is the default", Number.NaN, 300_000],
    ["zero too", 0, 300_000],
    ["and a negative one", -5, 300_000],
  ])("timeoutMs: %s", async (_name, timeoutMs, waits) => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs });
    const timers: number[] = [];
    fakeWin.setTimeout = (_fn, ms) => timers.push(ms);
    fakeWin.setInterval = () => 0;
    fakeWin.open.mockReturnValueOnce(makeFakePopup());
    void sdk.connect().catch(() => {});
    expect(Math.max(...timers)).toBe(waits);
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

describe("where the window opens", () => {
  const place = (over: Record<string, number>) => {
    Object.assign(fakeWin, over);
    fakeWin.open.mockReturnValueOnce(null);
    void new ClaspConnect({ walletUrl: WALLET }).connect().catch(() => {});
    return fakeWin.open.mock.lastCall?.[2] as string;
  };

  it("over the middle of the page that asked, a little above centre, on whichever screen that is", () => {
    expect(place({ screenX: 100, screenY: 40, outerWidth: 1400, outerHeight: 900 })).toBe(
      "width=420,height=680,popup=yes,left=590,top=128",
    );
    // A second screen to the left has negative coordinates, and they are right.
    expect(place({ screenX: -1600, screenY: 0, outerWidth: 1600, outerHeight: 1000 })).toBe(
      "width=420,height=680,popup=yes,left=-1010,top=128",
    );
    // A page shorter than the window: level with the page's top, never above it.
    expect(place({ screenX: 0, screenY: 60, outerWidth: 900, outerHeight: 500 })).toContain("top=60");
  });

  it("wherever the browser likes when there is nothing to centre on (a phone, or no answer)", () => {
    expect(place({ screenX: 0, screenY: 0, outerWidth: 390, outerHeight: 844 })).toBe("width=420,height=680,popup=yes");
    expect(place({ screenX: 0, screenY: 0, outerWidth: NaN, outerHeight: 844 })).toBe("width=420,height=680,popup=yes");
  });

  it("comes to the front, because a follow-up request reuses a window that may be behind the page", () => {
    const popup = { ...makeFakePopup(), focus: vi.fn() };
    fakeWin.open.mockReturnValueOnce(popup);
    void new ClaspConnect({ walletUrl: WALLET }).connect().catch(() => {});
    expect(popup.focus).toHaveBeenCalledTimes(1);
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

  /**
   * Ask, let the window answer ready, and let the deadline pass: the error the page gets. `drops` is
   * what the window says when it is told to drop the request; a wallet that predates that says nothing.
   */
  async function timedOut(
    ask: (sdk: ClaspConnect) => Promise<unknown>,
    drops?: (id: string) => Record<string, unknown>,
  ) {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs: 1000 });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = ask(sdk);
    dispatch({ origin: WALLET, source: popup, data: READY });
    const { id } = popup.postMessage.mock.calls[0][0] as { id: string };
    const settled = p.then((r) => ({ resolved: r }), (e: unknown) => e as ClaspError);
    await vi.advanceTimersByTimeAsync(1000);
    // Told at the deadline, about this request, at the wallet's own origin.
    expect(popup.postMessage.mock.calls.slice(1)).toEqual([[{ clasp: "cancel", v: 1, id }, WALLET]]);
    if (drops) dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id, ...drops(id) } });
    else await vi.advanceTimersByTimeAsync(1000);
    const outcome = await settled;
    // The SDK stopped listening and never closed the window.
    expect(listeners.size).toBe(0);
    expect(popup.close).not.toHaveBeenCalled();
    return outcome as ClaspError & { resolved?: unknown };
  }
  const tx = { TransactionType: "Payment" };

  it("the window says nothing was signed and it can't be now: the page hears that, with no ledger to check", async () => {
    const message = "Timed out waiting for approval. Nothing was signed, and the Clasp window can't approve this request any more.";
    const err = await timedOut((sdk) => sdk.signAndSubmit({ tx }), () => ({ ok: false, error: { code: "timeout", message } }));
    expect(err).toMatchObject({ code: "timeout", message });
  });

  it("the window says it is already on its way: the page gets the hash, never 'nothing happened'", async () => {
    const hash = "AB".repeat(32);
    const err = await timedOut((sdk) => sdk.signAndSubmit({ tx }), () => ({ ok: false, error: { code: "not_confirmed", message: "look up", hash } }));
    expect(err).toMatchObject({ code: "not_confirmed", hash });
  });

  it("an approval that crosses the deadline still counts", async () => {
    const result = { hash: "AB".repeat(32), engineResult: "tesSUCCESS" };
    expect(await timedOut((sdk) => sdk.signAndSubmit({ tx }), () => ({ ok: true, result }))).toEqual({ resolved: result });
  });

  it("a window already closed is not asked anything", async () => {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET, timeoutMs: 250 });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect();
    dispatch({ origin: WALLET, source: popup, data: READY });
    const settled = expect(p).rejects.toMatchObject({ code: "timeout" });
    popup.closed = true; // and the deadline passes before the close is noticed
    await vi.advanceTimersByTimeAsync(250);
    await settled;
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
  });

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

describe("a window closed with a transaction already on its way", () => {
  const HASH = "A".repeat(64);
  const left = (id: string) => ({
    clasp: "response",
    v: 1,
    id,
    ok: false,
    error: { code: "not_confirmed", message: "The Clasp window was closed before…", hash: HASH },
  });
  function sending() {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.signAndSubmit({ network: "testnet", tx: { TransactionType: "AccountSet" } as never });
    const outcome = p.then(() => "ok", (e: ClaspError) => ({ code: e.code, hash: e.hash }));
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    return { popup, outcome, id: envelope.id };
  }

  it("is told which transaction, though the message names no window (Safari, Firefox)", async () => {
    const { popup, outcome, id } = sending();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(310); // seen closed; the message is a moment behind
    dispatch({ origin: WALLET, source: null, data: left(id) });
    expect(await outcome).toEqual({ code: "not_confirmed", hash: HASH });
  });

  it("believes a message without a window only from the wallet, and only for its own request", async () => {
    const { popup, outcome, id } = sending();
    popup.closed = true;
    dispatch({ origin: "https://evil.test", source: null, data: left(id) });
    dispatch({ origin: WALLET, source: null, data: left("someone-elses") });
    await vi.advanceTimersByTimeAsync(600);
    expect(await outcome).toEqual({ code: "user_rejected", hash: undefined });
  });

  it("a `ready` without a window is nobody's: the request is not sent on it", async () => {
    vi.useFakeTimers();
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect().catch(() => {});
    dispatch({ origin: WALLET, source: null, data: READY });
    expect(popup.postMessage).not.toHaveBeenCalled();
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(5_000);
    await p;
  });

  it("keeps an XRPL EVM hash, which starts 0x", () => {
    const hash = `0x${"ab".repeat(32)}`;
    expect(new ClaspError("not_confirmed", "m", { hash }).hash).toBe(hash);
    expect(new ClaspError("not_confirmed", "m", { hash: `0x${hash}` }).hash).toBeUndefined();
  });

  it("another window's message is still no answer", async () => {
    const { popup, outcome, id } = sending();
    dispatch({ origin: WALLET, source: makeFakePopup(), data: left(id) });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(600);
    expect(await outcome).toEqual({ code: "user_rejected", hash: undefined });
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

/* ---------- 0.6: the default network, the Xahau echo, the COOP diagnosis ---------- */

/** Ask, answer ready, and hand back the params the window was sent. */
async function sentParams(ask: (sdk: ClaspConnect) => Promise<unknown>, sdk = new ClaspConnect({ walletUrl: WALLET })) {
  const popup = makeFakePopup();
  fakeWin.open.mockReturnValueOnce(popup);
  const p = ask(sdk).catch(() => {});
  dispatch({ origin: WALLET, source: popup, data: READY });
  const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string; params: unknown }, string];
  dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: {} } });
  await p;
  return envelope.params;
}

describe("new ClaspConnect({ network })", () => {
  const tx = { TransactionType: "Payment", Destination: "rDest", Amount: "1" };

  it("is the network a call uses when it names none, on connect, signAndSubmit and sign", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, network: "testnet" });
    expect(await sentParams((s) => s.connect(), sdk)).toEqual({ network: "testnet" });
    expect(await sentParams((s) => s.connect({ challenge: "abc" }), sdk)).toEqual({ challenge: "abc", network: "testnet" });
    expect(await sentParams((s) => s.signAndSubmit({ tx }), sdk)).toEqual({ tx, network: "testnet" });
    expect(await sentParams((s) => s.sign({ address: "rAddr", tx }), sdk)).toEqual({ address: "rAddr", tx, network: "testnet" });
  });

  it("loses to a call's own network", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, network: "testnet" });
    expect(await sentParams((s) => s.connect({ network: "mainnet" }), sdk)).toEqual({ network: "mainnet" });
    expect(await sentParams((s) => s.signAndSubmit({ network: "mainnet", tx }), sdk)).toEqual({ network: "mainnet", tx });
  });

  it("changes nothing when it is left out: a call that names no network sends none, so the wallet's default (mainnet) applies", async () => {
    expect(await sentParams((s) => s.connect())).toEqual({});
    expect(await sentParams((s) => s.signAndSubmit({ tx }))).toEqual({ tx });
  });

  it("does not touch the caller's object", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, network: "testnet" });
    const params = { tx };
    await sentParams((s) => s.signAndSubmit(params), sdk);
    expect(params).toEqual({ tx });
    expect(params).not.toHaveProperty("network");
  });

  it("does not reach the EVM methods, which name their own network", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, network: "testnet" });
    expect(await sentParams((s) => s.evmConnect(), sdk)).toEqual({});
    expect(await sentParams((s) => s.evmPersonalSign({ messageHex: "0x00" }), sdk)).toEqual({ messageHex: "0x00" });
  });

  it("is what the Xahau pin sees: a Xahau call needs no network of its own, and its NetworkID follows the default", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET, network: "testnet" });
    // The types make a TypeScript caller name the network on a Xahau signing call; a JavaScript caller, or a cast, need not.
    const params = { ledger: "xahau", tx } as unknown as Parameters<typeof sdk.sign>[0];
    expect(await sentParams((s) => s.signAndSubmit(params), sdk)).toEqual({
      ledger: "xahau",
      network: "testnet",
      tx: { ...tx, NetworkID: 21338 },
    });
    const mainnet = new ClaspConnect({ walletUrl: WALLET, network: "mainnet" });
    expect(await sentParams((s) => s.sign(params), mainnet)).toEqual({
      ledger: "xahau",
      network: "mainnet",
      tx: { ...tx, NetworkID: 21337 },
    });
    // A NetworkID that is not the network's own is still refused, in the page, before a window opens.
    const opened = fakeWin.open.mock.calls.length;
    await expect(sdk.signAndSubmit({ ledger: "xahau", network: "testnet", tx: { ...tx, NetworkID: 21337 } })).rejects.toMatchObject({ code: "unsupported_tx" });
    expect(fakeWin.open).toHaveBeenCalledTimes(opened);
  });

  it("is not a way round a missing network when there is no default", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const params = { ledger: "xahau", tx } as unknown as Parameters<typeof sdk.sign>[0];
    await expect(sdk.signAndSubmit(params)).rejects.toMatchObject({ code: "bad_request", message: expect.stringContaining("must name its network") });
    expect(fakeWin.open).not.toHaveBeenCalled();
  });

  it("refuses a network that is neither, when the client is built", () => {
    for (const bad of ["main", "Testnet", "", 1, null]) {
      expect(() => new ClaspConnect({ network: bad as unknown as ClaspNetwork }), String(bad)).toThrow(
        expect.objectContaining({ name: "ClaspError", code: "bad_request" }),
      );
    }
  });

  it("can be set where there is no window: building the client on the server must not throw", () => {
    vi.unstubAllGlobals();
    expect(() => new ClaspConnect({ network: "testnet" })).not.toThrow();
  });
});

describe("the Xahau echo", () => {
  const tx = { TransactionType: "Payment", Destination: "rDest", Amount: "1" };
  const ask = async (call: (sdk: ClaspConnect) => Promise<unknown>, result: unknown) => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = call(sdk);
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result } });
    return { sdk, outcome: await p.then((r) => ({ ok: true as const, r }), (e: unknown) => ({ ok: false as const, e: e as ClaspError })) };
  };
  const calls: [string, (sdk: ClaspConnect) => Promise<unknown>][] = [
    ["connect", (sdk) => sdk.connect({ network: "testnet", ledger: "xahau" })],
    ["signAndSubmit", (sdk) => sdk.signAndSubmit({ network: "testnet", ledger: "xahau", tx })],
    ["sign", (sdk) => sdk.sign({ network: "testnet", ledger: "xahau", tx })],
  ];

  it.each(calls)("%s: an answer with no ledger echo is rejected, in plain words, as unsupported_tx", async (_name, call) => {
    const { outcome } = await ask(call, { address: "rAddr", hash: "A".repeat(64), tx_blob: "12" });
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.e).toBeInstanceOf(ClaspError);
    expect(outcome.e).toMatchObject({ code: "unsupported_tx", message: "This Clasp doesn't speak Xahau yet, so nothing was signed for Xahau." });
  });

  it.each(calls)("%s: an answer that echoes the wrong ledger, or a non-object, is rejected too", async (_name, call) => {
    expect((await ask(call, { ledger: "xrpl" })).outcome.ok).toBe(false);
    expect((await ask(call, "xahau")).outcome.ok).toBe(false);
    expect((await ask(call, null)).outcome.ok).toBe(false);
  });

  it.each(calls)("%s: an answer that echoes Xahau goes through, untouched", async (_name, call) => {
    const result = { address: "rAddr", publicKey: "ED00", network: "testnet", ledger: "xahau", hash: "A".repeat(64), tx_blob: "12" };
    const { outcome } = await ask(call, result);
    expect(outcome).toEqual({ ok: true, r: result });
  });

  it("leaves the instance free after it rejects", async () => {
    const { sdk } = await ask(calls[0][1], { address: "rAddr" });
    fakeWin.open.mockReturnValueOnce(null);
    await expect(sdk.connect()).rejects.toMatchObject({ code: "popup_blocked" });
  });

  it("asks nothing of a request that did not ask for Xahau: no ledger, or the XRP Ledger, needs no echo", async () => {
    expect((await ask((sdk) => sdk.connect({ network: "testnet" }), { address: "rAddr" })).outcome.ok).toBe(true);
    expect((await ask((sdk) => sdk.connect({ ledger: "xrpl" }), { address: "rAddr" })).outcome.ok).toBe(true);
    expect((await ask((sdk) => sdk.signAndSubmit({ tx }), { hash: "A".repeat(64) })).outcome.ok).toBe(true);
    expect((await ask((sdk) => sdk.sign({ ledger: "xrpl", tx }), { tx_blob: "12" })).outcome.ok).toBe(true);
  });

  it("leaves a failure the wallet sent as it was", async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.signAndSubmit({ network: "testnet", ledger: "xahau", tx });
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: false, error: { code: "user_rejected", message: "No." } } });
    await expect(p).rejects.toMatchObject({ code: "user_rejected", message: "No." });
  });
});

describe("a window that never says ready: this page's own COOP", () => {
  const HREF = "https://dapp.test/checkout";
  const headers = (coop: string | null) => ({ headers: new Headers(coop === null ? {} : { "Cross-Origin-Opener-Policy": coop }) });
  let fetchMock: ReturnType<typeof vi.fn>;

  /** A client, a window that never answers, and a page that answers `fetch` with this header. */
  function setup(coop: string | null | "fail", timeoutMs?: number) {
    vi.useFakeTimers();
    (fakeWin as unknown as { location: { href: string } }).location = { href: HREF };
    fetchMock = vi.fn(async () => {
      if (coop === "fail") throw new TypeError("blocked by the page's CSP");
      return headers(coop);
    });
    vi.stubGlobal("fetch", fetchMock);
    const sdk = new ClaspConnect({ walletUrl: WALLET, ...(timeoutMs !== undefined && { timeoutMs }) });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const outcome = sdk.connect().then(
      () => ({ ok: true as const }),
      (e: unknown) => ({ ok: false as const, e: e as ClaspError }),
    );
    return { sdk, popup, outcome };
  }

  it("a window that reads closed before it ever answered is the page's COOP when the page sends same-origin: timeout, not user_rejected", async () => {
    const { popup, outcome } = setup("same-origin");
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    const result = await outcome;
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.e).toBeInstanceOf(ClaspError);
    expect(result.e.code).toBe("timeout");
    expect(result.e.message).toContain("Cross-Origin-Opener-Policy: same-origin");
    expect(result.e.message).toContain("same-origin-allow-popups");
    // It looked at this page's own headers, without a body or a cached answer.
    expect(fetchMock).toHaveBeenCalledWith(HREF, expect.objectContaining({ method: "HEAD", cache: "no-store" }));
    expect(listeners.size).toBe(0);
  });

  it.each(["same-origin", "Same-Origin", 'same-origin; report-to="coop"', "  same-origin  "])(
    "reads the policy as a header does: %j",
    async (value) => {
      const { popup, outcome } = setup(value);
      popup.closed = true;
      await vi.advanceTimersByTimeAsync(300);
      expect(await outcome).toMatchObject({ ok: false, e: { code: "timeout" } });
    },
  );

  it.each([
    ["same-origin-allow-popups (the fix, not the problem)", "same-origin-allow-popups"],
    ["unsafe-none", "unsafe-none"],
    ["no header at all", null],
    ["a page that can't be asked (a CSP, or no HEAD)", "fail"],
  ] as const)("a window that reads closed is the person's refusal when the page has %s: user_rejected", async (_name, coop) => {
    const { popup, outcome } = setup(coop);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(await outcome).toMatchObject({ ok: false, e: { code: "user_rejected", message: "The Clasp window was closed." } });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("asks for the page without its query or fragment, so a one-time link is never replayed", async () => {
    (fakeWin as unknown as { location: { href: string } }).location = { href: `${HREF}?token=abc&code=1#top` };
    const { popup, outcome } = setup("same-origin");
    // setup() resets the location to HREF; put the one with a token back before the window closes.
    (fakeWin as unknown as { location: { href: string } }).location = { href: "https://dapp.test/auth/verify?token=abc&code=1#top" };
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(await outcome).toMatchObject({ ok: false, e: { code: "timeout" } });
    expect(fetchMock.mock.calls[0][0]).toBe("https://dapp.test/auth/verify");
  });

  it("asks for the document that was loaded, not the route a single-page app has pushed since", async () => {
    const { popup, outcome } = setup("same-origin");
    (fakeWin as unknown as { location: { href: string; origin: string } }).location = {
      href: "https://dapp.test/app/deep/route?x=1",
      origin: "https://dapp.test",
    };
    vi.stubGlobal("performance", { getEntriesByType: () => [{ name: "https://dapp.test/?utm=1" }] });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await outcome;
    expect(fetchMock.mock.calls[0][0]).toBe("https://dapp.test/");
  });

  it("ignores a navigation entry from another origin, and a Performance API that isn't there", async () => {
    const { popup, outcome } = setup("same-origin");
    (fakeWin as unknown as { location: { href: string; origin: string } }).location = { href: `${HREF}?a=1`, origin: "https://dapp.test" };
    vi.stubGlobal("performance", { getEntriesByType: () => [{ name: "https://elsewhere.test/page" }] });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await outcome;
    expect(fetchMock.mock.calls[0][0]).toBe(HREF);

    vi.useRealTimers();
    const again = setup("same-origin");
    vi.stubGlobal("performance", {}); // no getEntriesByType: the probe keeps location.href
    again.popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await again.outcome;
    expect(fetchMock.mock.calls[0][0]).toBe(HREF);
  });

  it("looks once for a window that reads closed, not once per poll", async () => {
    const { popup, outcome } = setup("same-origin-allow-popups");
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(2000);
    await outcome;
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a window that closes AFTER it answered is the person's refusal, with no look at the page", async () => {
    const { popup, outcome } = setup("same-origin");
    dispatch({ origin: WALLET, source: popup, data: READY });
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(600); // seen closed, then a moment for its last message
    expect(await outcome).toMatchObject({ ok: false, e: { code: "user_rejected" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("with no fetch it keeps the old answer", async () => {
    const { popup, outcome } = setup("same-origin");
    vi.stubGlobal("fetch", undefined);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(await outcome).toMatchObject({ ok: false, e: { code: "user_rejected" } });
  });

  it("with no page address it keeps the old answer, and never fetches", async () => {
    const { popup, outcome } = setup("same-origin");
    (fakeWin as unknown as { location?: unknown }).location = undefined;
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    expect(await outcome).toMatchObject({ ok: false, e: { code: "user_rejected" } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a window that is open but silent for 20 seconds gets one look, and COOP ends the wait there", async () => {
    const { outcome } = setup("same-origin");
    await vi.advanceTimersByTimeAsync(19_999);
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(await outcome).toMatchObject({ ok: false, e: { code: "timeout", message: expect.stringContaining("Cross-Origin-Opener-Policy: same-origin") } });
  });

  it("a window that is open but silent, on a page with no COOP, keeps waiting to the overall deadline, and that timeout still names COOP as a hint", async () => {
    const { popup, outcome } = setup("same-origin-allow-popups", 60_000);
    let settled = false;
    void outcome.then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(settled).toBe(false);
    // Slow, not dead: it can still answer ready, and be sent the request.
    dispatch({ origin: WALLET, source: popup, data: READY });
    expect(popup.postMessage).toHaveBeenCalledTimes(1);
  });

  it("the overall deadline, with no ready, still names COOP as a hint", async () => {
    const { outcome } = setup("same-origin-allow-popups", 60_000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await outcome).toMatchObject({
      ok: false,
      e: { code: "timeout", message: expect.stringContaining("check that this site does not send Cross-Origin-Opener-Policy") },
    });
  });

  it("a window that answers before 20 seconds is never looked into", async () => {
    const { popup, outcome } = setup("same-origin");
    await vi.advanceTimersByTimeAsync(5_000);
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchMock).not.toHaveBeenCalled();
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: { address: "rAddr" } } });
    expect(await outcome).toEqual({ ok: true });
  });

  it("a ready that arrives after the rejection is ignored: nothing is sent to the window, and the instance is free", async () => {
    const { sdk, popup, outcome } = setup("same-origin");
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await outcome;
    dispatch({ origin: WALLET, source: popup, data: READY });
    expect(popup.postMessage).not.toHaveBeenCalled();
    fakeWin.open.mockReturnValueOnce(null);
    await expect(sdk.connect()).rejects.toMatchObject({ code: "popup_blocked" });
  });

  it("an answer that comes while the look is under way is still delivered", async () => {
    vi.useFakeTimers();
    (fakeWin as unknown as { location: { href: string } }).location = { href: HREF };
    let release: (r: unknown) => void = () => {};
    vi.stubGlobal("fetch", vi.fn(() => new Promise((resolve) => (release = resolve))));
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect().then(() => "answered", (e: ClaspError) => e.code);
    await vi.advanceTimersByTimeAsync(20_000); // the look starts
    dispatch({ origin: WALLET, source: popup, data: READY });
    const [envelope] = popup.postMessage.mock.calls[0] as [{ id: string }, string];
    dispatch({ origin: WALLET, source: popup, data: { clasp: "response", v: 1, id: envelope.id, ok: true, result: { address: "rAddr" } } });
    release(headers("same-origin"));
    expect(await p).toBe("answered");
  });

  it("gives up on a page that never answers the look, after 3 seconds, and keeps the old answer", async () => {
    vi.useFakeTimers();
    (fakeWin as unknown as { location: { href: string } }).location = { href: HREF };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_href: string, init: { signal?: AbortSignal }) =>
          new Promise((_resolve, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))),
      ),
    );
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    const popup = makeFakePopup();
    fakeWin.open.mockReturnValueOnce(popup);
    const p = sdk.connect().catch((e: ClaspError) => e.code);
    popup.closed = true;
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await p).toBe("user_rejected");
  });
});

describe("popup_blocked", () => {
  const blocked = async () => {
    const sdk = new ClaspConnect({ walletUrl: WALLET });
    fakeWin.open.mockReturnValueOnce(null);
    return sdk.connect().catch((e: ClaspError) => e);
  };

  it("says the call must come straight from a click when the browser knows there was none", async () => {
    vi.stubGlobal("navigator", { userActivation: { isActive: false, hasBeenActive: true } });
    const e = await blocked();
    expect(e).toBeInstanceOf(ClaspError);
    expect(e).toMatchObject({ code: "popup_blocked", message: expect.stringContaining("straight from a click") });
    expect((e as ClaspError).message).toContain("no await before it");
  });

  it("says what the person can do when there was a click, or when the browser can't say", async () => {
    for (const navigator of [{ userActivation: { isActive: true, hasBeenActive: true } }, {}, undefined]) {
      vi.stubGlobal("navigator", navigator);
      const e = (await blocked()) as ClaspError;
      expect(e.code).toBe("popup_blocked");
      expect(e.message).toContain("Allow pop-ups for this site");
      // X, Telegram and Discord open links in a browser of their own that opens no windows.
      expect(e.message).toContain("open inside another app");
      expect(e.message).not.toMatch(/handler|await/);
    }
  });
});

describe("exported types", () => {
  it("include IouAmount, for a Payment's Amount, and the network option", () => {
    function typeChecks(clasp: ClaspConnect) {
      const amount: IouAmount = { currency: "USD", issuer: "rIssuer", value: "1.5" };
      void clasp.signAndSubmit({ tx: { TransactionType: "Payment", Destination: "rDest", Amount: amount } });
      const options: ClaspConnectOptions = { network: "testnet", walletUrl: "https://wallet.test", timeoutMs: 1 };
      void new ClaspConnect(options);
      // @ts-expect-error the network is "mainnet" or "testnet"
      void new ClaspConnect({ network: "devnet" });
    }
    expect(typeChecks).toBeTypeOf("function");
  });
});
