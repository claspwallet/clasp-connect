// @vitest-environment jsdom
/**
 * clasp-connect/react in a DOM, against the REAL client with a fake popup: what the button and
 * the hook do from a click to an answer, what is remembered, and what is never rendered.
 * The server-side render is in react.ssr.test.tsx (Node, no window at all).
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClaspError } from "./index";
import { ClaspButton, ClaspProvider, useClasp, type Clasp } from "./react";

const WALLET = "https://claspwallet.com";
const KEY = "clasp-connect.v1.xrpl";
const EVM_KEY = "clasp-connect.v1.evm";
const ADDRESS = "rsXoHcw6wPJyb7MPweEzdvxGwWyhEAsMye";
const PUBLIC_KEY = `ED${"AB".repeat(32)}`;
const SESSION = { address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", ledger: "xrpl" };
const READY = { clasp: "ready", v: 1 };
const PROOF = { payload: `clasp:proof:v1:http://localhost:3000:abc`, signature: "00".repeat(64) };

type Popup = { closed: boolean; postMessage: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
let popup: Popup;
let open: ReturnType<typeof vi.spyOn>;
let clasp: Clasp;

/** Hand the page a message as the wallet window would. */
function deliver(data: unknown, source: unknown = popup) {
  const event = new Event("message");
  Object.assign(event, { origin: WALLET, source, data });
  window.dispatchEvent(event);
}

/** The window says ready, takes the request, and answers it. Returns the request it was sent. */
async function answer(result: unknown) {
  await act(async () => deliver(READY));
  const [envelope] = popup.postMessage.mock.calls.at(-1) as [{ id: string; method: string; params: Record<string, unknown> }, string];
  await act(async () => deliver({ clasp: "response", v: 1, id: envelope.id, ok: true, result }));
  return envelope;
}

/** Lets a test hold what the hook returned as of the last committed render. */
function Probe() {
  const latest = useClasp();
  useEffect(() => {
    clasp = latest;
  });
  return null;
}
function App(props: { network?: "testnet" | "mainnet"; children?: React.ReactNode } = {}) {
  return (
    <ClaspProvider network={props.network}>
      <Probe />
      <ClaspButton />
      {props.children}
    </ClaspProvider>
  );
}
const button = () => screen.getByRole("button");

beforeEach(() => {
  window.localStorage.clear();
  popup = { closed: false, postMessage: vi.fn(), close: vi.fn() };
  open = vi.spyOn(window, "open").mockReturnValue(popup as unknown as Window);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe("what is remembered", () => {
  it("restores a remembered session on mount, with no window", () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(<App />);
    expect(clasp).toMatchObject({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", ledger: "xrpl", status: "connected" });
    expect(button()).toHaveAttribute("data-state", "connected");
    expect(open).not.toHaveBeenCalled();
  });

  it.each([
    ["not JSON", "{nope"],
    ["not an object", JSON.stringify("rAddress")],
    ["an array", JSON.stringify([SESSION])],
    ["null", "null"],
    ["an address that is not one", JSON.stringify({ ...SESSION, address: "0x0000000000000000000000000000000000000001" })],
    ["an address with a bad character", JSON.stringify({ ...SESSION, address: `${ADDRESS.slice(0, -1)}0` })],
    ["no public key", JSON.stringify({ ...SESSION, publicKey: undefined })],
    ["a public key that is not hex", JSON.stringify({ ...SESSION, publicKey: "ED-nope" })],
    ["a network that is neither", JSON.stringify({ ...SESSION, network: "devnet" })],
    ["a ledger that is neither", JSON.stringify({ ...SESSION, ledger: "evm" })],
    ["no ledger", JSON.stringify({ ...SESSION, ledger: undefined })],
    ["the wagmi connector's shape", JSON.stringify({ address: "0x0000000000000000000000000000000000000001", chainId: 1449000 })],
  ])("ignores a stored value that is %s", (_name, raw) => {
    window.localStorage.setItem(KEY, raw);
    render(<App />);
    expect(clasp).toMatchObject({ address: null, publicKey: null, network: null, ledger: null, status: "idle" });
    expect(button()).toHaveAttribute("data-state", "idle");
  });

  it("shows a remembered session only on the network the provider names", () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION)); // remembered on testnet
    const { unmount } = render(<App network="mainnet" />);
    expect(clasp).toMatchObject({ address: null, status: "idle" });
    expect(button()).toHaveAttribute("data-state", "idle");
    unmount();
    render(<App network="testnet" />);
    expect(clasp).toMatchObject({ address: ADDRESS, network: "testnet", status: "connected" });
    expect(open).not.toHaveBeenCalled();
  });

  it("restores Xahau as the ledger it was", () => {
    window.localStorage.setItem(KEY, JSON.stringify({ ...SESSION, ledger: "xahau" }));
    render(<App />);
    expect(clasp.ledger).toBe("xahau");
  });

  it("never reads the wagmi connector's key, and never writes it", async () => {
    const evm = JSON.stringify({ address: "0x0000000000000000000000000000000000000001", chainId: 1449000 });
    window.localStorage.setItem(EVM_KEY, evm);
    render(<App />);
    expect(clasp.status).toBe("idle");
    fireEvent.click(button());
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet" });
    expect(window.localStorage.getItem(EVM_KEY)).toBe(evm);
    fireEvent.click(button()); // disconnect
    expect(window.localStorage.getItem(EVM_KEY)).toBe(evm);
  });

  it("keeps working when storage is blocked: the session lives for the page", async () => {
    const set = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    render(<App />);
    fireEvent.click(button());
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet" });
    expect(clasp).toMatchObject({ address: ADDRESS, status: "connected" });
    fireEvent.click(button());
    expect(clasp).toMatchObject({ address: null, status: "idle" });

    // Storage works again (the page's store is module-wide, so say so before the next test).
    set.mockRestore();
    remove.mockRestore();
    act(() => clasp.disconnect());
    expect(window.localStorage.getItem(KEY)).toBeNull();
  });

  it("blanks the value when storage refuses to remove it, so a forgotten session doesn't come back", () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    const remove = vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    render(<App />);
    expect(clasp.status).toBe("connected");
    act(() => clasp.disconnect());
    expect(clasp.status).toBe("idle");
    expect(window.localStorage.getItem(KEY)).toBe("");
    remove.mockRestore();
    cleanup();
    render(<App />); // the next load
    expect(clasp.status).toBe("idle");
  });

  it("follows another tab: a disconnect there is a disconnect here", async () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(<App />);
    expect(clasp.status).toBe("connected");
    await act(async () => {
      window.localStorage.removeItem(KEY);
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });
    expect(clasp.status).toBe("idle");
    // A sign-in there is a sign-in here.
    await act(async () => {
      window.localStorage.setItem(KEY, JSON.stringify(SESSION));
      window.dispatchEvent(new StorageEvent("storage", { key: KEY }));
    });
    expect(clasp.address).toBe(ADDRESS);
    // Another key changing is not our business.
    const before = clasp;
    await act(async () => window.dispatchEvent(new StorageEvent("storage", { key: "something-else" })));
    expect(clasp).toBe(before);
  });
});

describe("connect", () => {
  it("opens the window in the click itself, nothing awaited first", () => {
    render(<App />);
    fireEvent.click(button());
    // Synchronously: this assertion runs in the same tick as the click.
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toBe(`${WALLET}/connect/`);
  });

  it("opens the window in the click when called through the hook, too", () => {
    render(<App />);
    act(() => {
      void clasp.connect().catch(() => {});
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(clasp.status).toBe("connecting");
  });

  it("shows the wait while the window is open, then the address, and remembers who and nothing more", async () => {
    render(<App />);
    fireEvent.click(button());
    expect(clasp.status).toBe("connecting");
    expect(button()).toHaveAttribute("data-state", "loading");
    expect(button()).toHaveAttribute("aria-busy", "true");
    expect(button()).toHaveTextContent("Waiting for Clasp…");

    const envelope = await answer({
      address: ADDRESS,
      publicKey: PUBLIC_KEY,
      network: "testnet",
      ledger: "xahau",
      proof: PROOF,
      evm: { address: "0x0000000000000000000000000000000000000001", chainId: 1449000, network: "testnet" },
    });
    expect(envelope.method).toBe("connect");
    expect(clasp).toMatchObject({ status: "connected", address: ADDRESS, ledger: "xahau", error: null });
    expect(button()).toHaveAttribute("data-state", "connected");
    expect(button()).toHaveTextContent("rsXoH…sMye");
    expect(button()).toHaveAccessibleName("Disconnect rsXoH…sMye");
    expect(button()).toHaveAttribute("title", ADDRESS);

    // Exactly the four fields: no proof, no evm address, nothing else.
    const stored = window.localStorage.getItem(KEY) ?? "";
    expect(JSON.parse(stored)).toEqual({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", ledger: "xahau" });
    expect(stored).not.toContain("proof");
    expect(stored).not.toContain("signature");
    expect(stored).not.toContain("0x00");
  });

  it("remembers the XRP Ledger when the answer carries no ledger", async () => {
    render(<App />);
    fireEvent.click(button());
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "mainnet" });
    expect(clasp).toMatchObject({ ledger: "xrpl", network: "mainnet" });
  });

  it("does not remember an answer that is not well-formed, and still hands it back", async () => {
    render(<App />);
    let result: unknown;
    act(() => {
      void clasp.connect().then((r) => (result = r));
    });
    await answer({ address: "not an address", publicKey: PUBLIC_KEY, network: "testnet" });
    expect(result).toMatchObject({ address: "not an address" });
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(clasp.status).toBe("idle");
  });

  it("uses the provider's network for a call that names none, and a call's own wins", async () => {
    render(<App network="testnet" />);
    fireEvent.click(button());
    let envelope = await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet" });
    expect(envelope.params).toEqual({ network: "testnet" });
    act(() => {
      void clasp.connect({ network: "mainnet" }).catch(() => {});
    });
    envelope = await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "mainnet" });
    expect(envelope.params).toEqual({ network: "mainnet" });
  });

  it("says why it failed and lets the person try again, when the browser blocked the window", async () => {
    open.mockReturnValue(null);
    render(<App />);
    await act(async () => {
      fireEvent.click(button());
    });
    expect(clasp.status).toBe("idle");
    expect(clasp.error).toBeInstanceOf(ClaspError);
    expect(clasp.error).toMatchObject({ code: "popup_blocked" });
    expect(button()).toHaveAttribute("data-state", "error");
    expect(button()).toHaveTextContent("Try again");
    expect(screen.getByRole("status")).toHaveTextContent("The browser blocked the Clasp window");

    // The next click starts clean.
    open.mockReturnValue(popup as unknown as Window);
    fireEvent.click(button());
    expect(clasp.error).toBeNull();
    expect(button()).toHaveAttribute("data-state", "loading");
  });

  it("treats a window the person closed as their answer, not as a failure to report", async () => {
    vi.useFakeTimers();
    render(<App />);
    fireEvent.click(button());
    popup.closed = true;
    // The wallet window never answered ready, so the SDK looks at this page's headers first.
    vi.stubGlobal("fetch", vi.fn(async () => ({ headers: new Headers() })));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });
    vi.useRealTimers();
    vi.unstubAllGlobals();
    expect(clasp.error).toMatchObject({ code: "user_rejected" });
    expect(clasp.status).toBe("idle");
    expect(button()).toHaveAttribute("data-state", "idle");
    expect(button()).toHaveTextContent("Sign in with Clasp");
  });

  it("rejects the call the app made, so it can catch it", async () => {
    open.mockReturnValue(null);
    render(<App />);
    let caught: unknown;
    await act(async () => {
      await clasp.connect().catch((e: unknown) => (caught = e));
    });
    expect(caught).toBeInstanceOf(ClaspError);
    expect(caught).toMatchObject({ code: "popup_blocked" });
  });

  it("refuses a second call while one is waiting (busy), without disturbing the first", async () => {
    render(<App />);
    fireEvent.click(button());
    let second: unknown;
    await act(async () => {
      await clasp.connect().catch((e: unknown) => (second = e));
    });
    expect(second).toMatchObject({ code: "busy" });
    expect(clasp.status).toBe("connecting");
    expect(clasp.error).toBeNull();
    expect(open).toHaveBeenCalledTimes(1);
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet" });
    expect(clasp.status).toBe("connected");
  });
});

describe("signIn", () => {
  it("is connect with a challenge, resolves with the whole result, and remembers no proof", async () => {
    render(<App network="testnet" />);
    let result: unknown;
    act(() => {
      void clasp.signIn({ challenge: "abc" }).then((r) => (result = r));
    });
    expect(open).toHaveBeenCalledTimes(1);
    const envelope = await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", proof: PROOF });
    expect(envelope).toMatchObject({ method: "connect", params: { challenge: "abc", network: "testnet" } });
    expect(result).toEqual({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", proof: PROOF });
    expect(clasp.status).toBe("connected");
    expect(window.localStorage.getItem(KEY)).not.toContain("proof");
  });

  it("refuses to run without a challenge, before any window", async () => {
    render(<App />);
    let caught: unknown;
    await act(async () => {
      await clasp.signIn({} as never).catch((e: unknown) => (caught = e));
    });
    expect(caught).toMatchObject({ name: "ClaspError", code: "bad_request", message: expect.stringContaining("challenge") });
    expect(open).not.toHaveBeenCalled();
    expect(clasp.status).toBe("idle");
  });

  it("is what the button does for an app that passes onClick", async () => {
    const onResult = vi.fn();
    function Mine() {
      const { signIn } = useClasp();
      return <ClaspButton onClick={() => signIn({ challenge: "nonce-1" }).then(onResult)} />;
    }
    render(
      <ClaspProvider>
        <Probe />
        <Mine />
      </ClaspProvider>,
    );
    fireEvent.click(button());
    expect(open).toHaveBeenCalledTimes(1);
    expect(button()).toHaveAttribute("data-state", "loading");
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", proof: PROOF });
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ proof: PROOF }));
  });
});

describe("signAndSubmit and sign", () => {
  const tx = { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" };

  it("sign through the window, show the wait, and leave who is connected alone", async () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(<App network="testnet" />);
    let result: unknown;
    act(() => {
      void clasp.signAndSubmit({ tx }).then((r) => (result = r));
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(clasp.status).toBe("signing");
    expect(button()).toHaveAttribute("data-state", "loading");
    const envelope = await answer({ hash: "A".repeat(64), engineResult: "tesSUCCESS" });
    expect(envelope).toMatchObject({ method: "sign_and_submit", params: { tx, network: "testnet" } });
    expect(result).toEqual({ hash: "A".repeat(64), engineResult: "tesSUCCESS" });
    expect(clasp).toMatchObject({ status: "connected", address: ADDRESS });
  });

  it("sign hands the signed transaction back", async () => {
    render(<App />);
    let result: unknown;
    act(() => {
      void clasp.sign({ tx }).then((r) => (result = r));
    });
    const envelope = await answer({ tx_blob: "1200", hash: "B".repeat(64) });
    expect(envelope.method).toBe("sign");
    expect(result).toEqual({ tx_blob: "1200", hash: "B".repeat(64) });
    expect(clasp.status).toBe("idle");
  });

  it("report a failure the ledger gave, with its hash, and the state returns to what it was", async () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(<App />);
    let caught: unknown;
    act(() => {
      void clasp.signAndSubmit({ tx }).catch((e: unknown) => (caught = e));
    });
    await act(async () => deliver(READY));
    const [envelope] = popup.postMessage.mock.calls.at(-1) as [{ id: string }, string];
    await act(async () =>
      deliver({ clasp: "response", v: 1, id: envelope.id, ok: false, error: { code: "tx_failed", message: "Not enough XRP.", hash: "C".repeat(64), engineResult: "tecUNFUNDED_PAYMENT" } }),
    );
    expect(caught).toMatchObject({ code: "tx_failed", hash: "C".repeat(64), engineResult: "tecUNFUNDED_PAYMENT" });
    expect(clasp.error).toMatchObject({ code: "tx_failed" });
    expect(clasp.status).toBe("connected");
    // Connected: the button is still the address, not an error.
    expect(button()).toHaveAttribute("data-state", "connected");
  });

  it("asks for Xahau and gets the SDK's echo check for free", async () => {
    render(<App network="testnet" />);
    let caught: unknown;
    act(() => {
      void clasp.signAndSubmit({ network: "testnet", ledger: "xahau", tx }).catch((e: unknown) => (caught = e));
    });
    await answer({ hash: "A".repeat(64), engineResult: "tesSUCCESS" }); // no ledger echo
    expect(caught).toMatchObject({ code: "unsupported_tx", message: expect.stringContaining("doesn't speak Xahau") });
    expect(clasp.error).toMatchObject({ code: "unsupported_tx" });
  });
});

describe("disconnect", () => {
  it("forgets the session, the error, and nothing else", async () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    window.localStorage.setItem("something-else", "kept");
    render(<App />);
    act(() => clasp.disconnect());
    expect(clasp).toMatchObject({ address: null, status: "idle", error: null });
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(window.localStorage.getItem("something-else")).toBe("kept");
    expect(open).not.toHaveBeenCalled();
  });

  it("is what clicking the connected button does, with no window", () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(<App />);
    fireEvent.click(button());
    expect(clasp.status).toBe("idle");
    expect(window.localStorage.getItem(KEY)).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(button()).toHaveTextContent("Sign in with Clasp");
  });
});

describe("<ClaspButton />", () => {
  it("is a real button named for what it does", () => {
    render(<App />);
    expect(button()).toHaveAccessibleName("Sign in with Clasp");
    expect(button()).toHaveAttribute("type", "button");
    expect(button()).toHaveClass("clasp-btn");
    expect(button()).toHaveAttribute("data-state", "idle");
  });

  it("takes a label, a class, a theme and any button attribute", () => {
    render(
      <ClaspProvider>
        <ClaspButton label="Continue with Clasp" className="mine" theme="dark" id="x" data-testid="b" disabled />
      </ClaspProvider>,
    );
    const b = screen.getByTestId("b");
    expect(b).toHaveTextContent("Continue with Clasp");
    expect(b).toHaveClass("clasp-btn", "mine");
    expect(b).toHaveAttribute("data-theme", "dark");
    expect(b).toHaveAttribute("id", "x");
    expect(b).toBeDisabled();
  });

  it("leaves data-theme off for auto, so the visitor's system theme decides", () => {
    render(<App />);
    expect(button()).not.toHaveAttribute("data-theme");
  });

  it("keeps an aria-label the app gave, until it is connected", () => {
    render(
      <ClaspProvider>
        <ClaspButton aria-label="Log in" />
      </ClaspProvider>,
    );
    expect(button()).toHaveAccessibleName("Log in");
  });

  it("replaces what a click does, in every state, when onClick is given", () => {
    const onClick = vi.fn();
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    render(
      <ClaspProvider>
        <Probe />
        <ClaspButton onClick={onClick} />
      </ClaspProvider>,
    );
    fireEvent.click(button());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(clasp.status).toBe("connected"); // no disconnect
    act(() => clasp.disconnect());
    fireEvent.click(button());
    expect(onClick).toHaveBeenCalledTimes(2);
    expect(open).not.toHaveBeenCalled(); // no connect
  });

  it("ignores clicks while the window is open, its own and the app's", async () => {
    const onClick = vi.fn();
    render(
      <ClaspProvider>
        <Probe />
        <ClaspButton onClick={onClick} />
      </ClaspProvider>,
    );
    act(() => {
      void clasp.connect().catch(() => {});
    });
    fireEvent.click(button());
    fireEvent.click(button());
    expect(onClick).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("status")).toHaveTextContent("Waiting for the Clasp window.");
  });

  it("keeps keyboard focus while waiting: it is aria-disabled, not disabled", () => {
    render(<App />);
    button().focus();
    fireEvent.click(button());
    expect(button()).toHaveAttribute("aria-disabled", "true");
    expect(button()).not.toBeDisabled();
    expect(document.activeElement).toBe(button());
  });

  it("draws the Clasp mark exactly as the wallet does (components/SealMark.tsx), where that file is beside it", () => {
    render(<App />);
    const svg = button().querySelector("svg.clasp-btn__mark");
    expect(svg).not.toBeNull();
    const path = svg!.querySelector("path");
    const drop = svg!.querySelector("circle");
    const group = svg!.querySelector("g");
    expect(svg).toHaveAttribute("viewBox", "0 0 32 32");
    expect(svg).toHaveAttribute("aria-hidden", "true");

    const here = dirname(fileURLToPath(import.meta.url));
    const appMark = join(here, "..", "..", "components", "SealMark.tsx");
    if (!existsSync(appMark)) return; // the public mirror has no app to compare with
    // Read as text: the three constants are what the wallet draws, and a reformat there that this
    // pattern can't read must fail here, loudly, instead of passing by skipping.
    const source = readFileSync(appMark, "utf8");
    const markPath = source.match(/export const MARK_PATH =\s*"([^"]+)"/)?.[1];
    const markTransform = source.match(/export const MARK_TRANSFORM =\s*"([^"]+)"/)?.[1];
    const markDrop = source.match(/export const MARK_DROP = \{ cx: ([\d.]+), cy: ([\d.]+), r: ([\d.]+) \}/);
    expect(markPath, "MARK_PATH in components/SealMark.tsx").toBeTruthy();
    expect(markTransform, "MARK_TRANSFORM in components/SealMark.tsx").toBeTruthy();
    expect(markDrop, "MARK_DROP in components/SealMark.tsx").toBeTruthy();
    expect(path!.getAttribute("d")).toBe(markPath);
    expect(group!.getAttribute("transform")).toBe(markTransform);
    expect(drop!.getAttribute("cx")).toBe(markDrop![1]);
    expect(drop!.getAttribute("cy")).toBe(markDrop![2]);
    expect(drop!.getAttribute("r")).toBe(markDrop![3]);
  });
});

describe("what it never renders", () => {
  it("has no inline style anywhere, in any state, so a strict Content-Security-Policy is satisfied", async () => {
    const { container } = render(<App />);
    const noStyle = () => expect(container.querySelectorAll("[style]")).toHaveLength(0);
    noStyle(); // idle
    fireEvent.click(button());
    noStyle(); // waiting
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet" });
    noStyle(); // connected
    act(() => clasp.disconnect());
    open.mockReturnValue(null);
    await act(async () => {
      fireEvent.click(button());
    });
    expect(button()).toHaveAttribute("data-state", "error");
    noStyle(); // failed
  });

  it("never puts a key, a proof or a signature in the page", async () => {
    const { container } = render(<App />);
    fireEvent.click(button());
    await answer({ address: ADDRESS, publicKey: PUBLIC_KEY, network: "testnet", proof: PROOF });
    expect(container.innerHTML).not.toContain(PUBLIC_KEY);
    expect(container.innerHTML).not.toContain(PROOF.signature);
  });
});

describe("outside a provider", () => {
  it("says what is missing, in a sentence", () => {
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<ClaspButton />)).toThrow("useClasp must be used inside <ClaspProvider>.");
    quiet.mockRestore();
  });
});

describe("server render, then hydration", () => {
  it("hydrates a page that was rendered with nobody connected, then shows who was, without a mismatch", async () => {
    window.localStorage.setItem(KEY, JSON.stringify(SESSION));
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const html = renderToString(<App />);
    // What a server renders: it knows nobody.
    expect(html).toContain("Sign in with Clasp");
    expect(html).not.toContain("rsXoH");

    const container = document.createElement("div");
    container.innerHTML = html;
    document.body.appendChild(container);
    await act(async () => {
      hydrateRoot(container, <App />);
    });
    expect(errors).not.toHaveBeenCalled();
    expect(container.querySelector("button")).toHaveAttribute("data-state", "connected");
    expect(container.querySelector("button")).toHaveTextContent("rsXoH…sMye");
    container.remove();
  });
});
