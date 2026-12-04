"use client";
/**
 * clasp-connect/react: a provider, a hook and a "Sign in with Clasp" button for React 18 and 19.
 *
 * ```tsx
 * import { ClaspProvider, ClaspButton } from "clasp-connect/react";
 * import "clasp-connect/react/styles.css";
 *
 * <ClaspProvider network="testnet"><ClaspButton /></ClaspProvider>
 * ```
 *
 * Zero runtime dependencies beyond React, which is an optional peer: the other entry points
 * never import it. Nothing here touches `window` while rendering, so it is safe on the server.
 *
 * Two rules that every function below keeps:
 *  1. The call into the SDK happens SYNCHRONOUSLY, in the click that asked for it. The popup is
 *     only allowed to open from a click (`window.open` after an `await` is blocked), so no
 *     function here awaits anything before it calls the client.
 *  2. What is remembered is `{ address, publicKey, network, ledger }`: never a key, never a
 *     proof. The wallet keeps no session, so a restored address is a hint about who was
 *     connected, not a proof of anything; to know who is signed in, verify a proof on your server
 *     (`clasp-connect/server`).
 */
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type MouseEvent,
  type ReactElement,
  type ReactNode,
} from "react";
import { ClaspConnect, ClaspError } from "./index.js";
import {
  validClassicAddressShape,
  type ClaspLedger,
  type ClaspNetwork,
  type ConnectParams,
  type ConnectResult,
  type SignAndSubmitParams,
  type SignAndSubmitResult,
  type SignParams,
  type SignResult,
} from "./protocol.js";

/* ---------- what is remembered ---------- */

/** Who was connected, as the wallet said. Never a key, never a proof. */
export type ClaspSession = {
  /** The classic `r…` address: the same on the XRP Ledger and on Xahau. */
  address: string;
  /** The ed25519 public key, `ED…`. */
  publicKey: string;
  network: ClaspNetwork;
  /** `"xrpl"` unless the connect asked for `"xahau"`. */
  ledger: ClaspLedger;
};

/**
 * Its own key, on the site's own origin. Never `clasp-connect.v1.evm`: that is the wagmi
 * connector's, and the two must never read or overwrite each other.
 */
const STORAGE_KEY = "clasp-connect.v1.xrpl";
const PUBLIC_KEY_RE = /^[0-9A-Fa-f]{66}$/;

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/** A session from anything: storage is untrusted (another script, an older version, a person with devtools). */
function sessionFrom(x: unknown): ClaspSession | null {
  if (!isRecord(x)) return null;
  const { address, publicKey, network, ledger } = x;
  if (!validClassicAddressShape(address)) return null;
  if (typeof publicKey !== "string" || !PUBLIC_KEY_RE.test(publicKey)) return null;
  if (network !== "mainnet" && network !== "testnet") return null;
  if (ledger !== "xrpl" && ledger !== "xahau") return null;
  return { address, publicKey, network, ledger };
}

/** What a connect answered, as a session; null when the answer is not well-formed (nothing is remembered then). */
function sessionOfResult(result: ConnectResult): ClaspSession | null {
  if (!isRecord(result)) return null;
  return sessionFrom({ ...result, ledger: result.ledger ?? "xrpl" });
}

/*
 * The store. `useSyncExternalStore` is how a component reads something that lives outside React
 * and the server can't see: it renders the server's answer (nobody) while hydrating, then the
 * real one, without a mismatch. Storage is read each time and its parse is cached by the raw
 * string, so an unchanged value is the same object and nothing re-renders for it. Other tabs
 * are heard through the `storage` event.
 */
const listeners = new Set<() => void>();
/** The session when storage can't hold it (blocked, full, a private window): it lives for this page only. */
let memory: ClaspSession | null = null;
let unpersisted = false;
let cachedRaw: string | null | undefined;
let cachedSession: ClaspSession | null = null;

function readSession(): ClaspSession | null {
  if (unpersisted) return memory;
  let raw: string | null;
  try {
    raw = window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return memory;
  }
  if (raw !== cachedRaw) {
    cachedRaw = raw;
    try {
      cachedSession = raw === null ? null : sessionFrom(JSON.parse(raw));
    } catch {
      cachedSession = null;
    }
  }
  return cachedSession;
}

function writeSession(next: ClaspSession | null): void {
  memory = next;
  try {
    if (next) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    else window.localStorage.removeItem(STORAGE_KEY);
    unpersisted = false;
  } catch {
    unpersisted = true;
    // A forgotten session must not come back on the next load: if it can't be removed, blank it
    // (an empty value is read as nobody). If storage refuses this too, it is page-only.
    if (!next) {
      try {
        window.localStorage.setItem(STORAGE_KEY, "");
        unpersisted = false;
      } catch {
        /* nothing more can be done */
      }
    }
  }
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY || e.key === null) listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const serverSession = (): null => null;

/* ---------- the provider and the hook ---------- */

export type ClaspStatus = "idle" | "connecting" | "connected" | "signing";

/** `connect` with a challenge: the proof comes back in the result, for your server to verify. */
export type SignInParams = Omit<ConnectParams, "challenge"> & {
  /** 1 to 256 printable ASCII characters your server issued. Fetch it BEFORE the click, not during it. */
  challenge: string;
};

export type Clasp = {
  /** The connected `r…` address, or null. Restored from the last visit without opening a window. */
  address: string | null;
  publicKey: string | null;
  network: ClaspNetwork | null;
  ledger: ClaspLedger | null;
  /** `"connected"` means an address is remembered; `"connecting"` and `"signing"` mean the Clasp window is open. */
  status: ClaspStatus;
  /** The last call's failure, cleared when the next call starts. A closed window is `user_rejected`. */
  error: ClaspError | null;
  /** Share an address. Call it from a click handler, with nothing awaited first. */
  connect(params?: ConnectParams): Promise<ConnectResult>;
  /**
   * `connect` with a challenge. Resolves with the whole result, whose `proof` your server checks
   * with `verifySignIn` from `clasp-connect/server`; until it has, nobody is signed in.
   */
  signIn(params: SignInParams): Promise<ConnectResult>;
  signAndSubmit(params: SignAndSubmitParams): Promise<SignAndSubmitResult>;
  /** Sign and hand the signed transaction back; nothing is sent. */
  sign(params: SignParams): Promise<SignResult>;
  /** Forget the remembered address. The wallet keeps no session, so there is nothing to end there. */
  disconnect(): void;
};

type Busy = "connecting" | "signing" | null;

const ClaspContext = createContext<Clasp | null>(null);

export type ClaspProviderProps = {
  /** The network calls use when they name none. Set `"testnet"` while you build. */
  network?: ClaspNetwork;
  /** Development only: see `ClaspConnectOptions.walletUrl`. Leave it out. */
  walletUrl?: string;
  /** Default 5 minutes. */
  timeoutMs?: number;
  children?: ReactNode;
};

export function ClaspProvider({ network, walletUrl, timeoutMs, children }: ClaspProviderProps): ReactElement {
  const client = useMemo(
    () => new ClaspConnect({ network, walletUrl, timeoutMs }),
    [network, walletUrl, timeoutMs],
  );
  const stored = useSyncExternalStore(subscribe, readSession, serverSession);
  // A session remembered on another network isn't this app's: a provider that names its
  // network shows only a session from that network (the same address, but not the same account).
  const session = stored && (!network || stored.network === network) ? stored : null;
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<ClaspError | null>(null);
  // One call at a time, as the client allows; the call that started a wait is the one that ends it.
  const waiting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  /**
   * Track a call the client has ALREADY been given (so its window has already opened, inside the
   * click). A call that arrives while another is waiting is the client's `busy` refusal: passed
   * through, and it never touches the state of the call that is waiting.
   */
  const track = useCallback(
    <T,>(kind: "connecting" | "signing", call: Promise<T>, onAnswer?: (answer: T) => void): Promise<T> => {
      if (waiting.current) return call;
      waiting.current = true;
      setBusy(kind);
      setError(null);
      return call.then(
        (answer) => {
          onAnswer?.(answer);
          waiting.current = false;
          if (mounted.current) setBusy(null);
          return answer;
        },
        (e: unknown) => {
          waiting.current = false;
          if (mounted.current) {
            setBusy(null);
            if (e instanceof ClaspError) setError(e);
          }
          throw e;
        },
      );
    },
    [],
  );

  const remember = useCallback((result: ConnectResult) => {
    const next = sessionOfResult(result);
    if (next) writeSession(next);
  }, []);

  const connect = useCallback(
    (params?: ConnectParams) => track("connecting", client.connect(params), remember),
    [client, track, remember],
  );
  const signIn = useCallback(
    (params: SignInParams) => {
      if (!isRecord(params) || typeof params.challenge !== "string") {
        return Promise.reject(
          new ClaspError(
            "bad_request",
            "signIn needs a challenge: fetch one from your server before the click, then pass { challenge }.",
          ),
        );
      }
      return track("connecting", client.connect(params), remember);
    },
    [client, track, remember],
  );
  const signAndSubmit = useCallback(
    (params: SignAndSubmitParams) => track("signing", client.signAndSubmit(params)),
    [client, track],
  );
  const sign = useCallback(
    (params: SignParams) => track("signing", client.sign(params)),
    [client, track],
  );
  const disconnect = useCallback(() => {
    writeSession(null);
    setError(null);
  }, []);

  const value = useMemo<Clasp>(
    () => ({
      address: session?.address ?? null,
      publicKey: session?.publicKey ?? null,
      network: session?.network ?? null,
      ledger: session?.ledger ?? null,
      status: busy ?? (session ? "connected" : "idle"),
      error,
      connect,
      signIn,
      signAndSubmit,
      sign,
      disconnect,
    }),
    [session, busy, error, connect, signIn, signAndSubmit, sign, disconnect],
  );

  return <ClaspContext.Provider value={value}>{children}</ClaspContext.Provider>;
}

/** The Clasp state and calls. Must be used inside a `<ClaspProvider>`. */
export function useClasp(): Clasp {
  const value = useContext(ClaspContext);
  if (!value) throw new Error("useClasp must be used inside <ClaspProvider>.");
  return value;
}

/* ---------- the button ---------- */

/**
 * The Clasp mark. A copy of `MARK_PATH`, `MARK_TRANSFORM` and `MARK_DROP` from the wallet's
 * `components/SealMark.tsx`, the mark's one source: this package can't import app code, so the
 * copy is pinned byte for byte by `react.test.tsx` wherever that file sits beside it. Never edit
 * one without the other, never round a coordinate, and never apply the rotation again: the
 * `rotate(30)` is part of the glyph.
 */
const MARK_PATH =
  "M26.8 23.8Q26.5 24.2 26.4 24.5Q26.2 24.7 26 24.9Q25.9 25.1 25.7 25.3Q25.5 25.5 25.3 25.7Q25.1 25.9 24.9 26Q24.7 26.2 24.5 26.4Q24.2 26.5 24 26.7Q23.8 26.8 23.5 27Q23.3 27.1 23 27.2Q22.8 27.3 22.5 27.5Q22.2 27.6 21.9 27.7Q21.6 27.8 21.3 27.8Q21 27.9 20.7 28Q20.4 28.1 20 28.1Q19.7 28.2 19.3 28.2Q19 28.3 18.6 28.3Q18.2 28.3 17.7 28.4Q17.3 28.4 16.6 28.4Q16 28.4 15.4 28.4Q14.7 28.4 14.3 28.4Q13.8 28.3 13.4 28.3Q13 28.3 12.7 28.2Q12.3 28.2 12 28.1Q11.6 28.1 11.3 28Q11 27.9 10.7 27.8Q10.4 27.8 10.1 27.7Q9.8 27.6 9.5 27.5Q9.2 27.3 9 27.2Q8.7 27.1 8.5 27Q8.2 26.8 8 26.7Q7.8 26.5 7.5 26.4Q7.3 26.2 7.1 26Q6.9 25.9 6.7 25.7Q6.5 25.5 6.3 25.3Q6.1 25.1 6 24.9Q5.8 24.7 5.6 24.5Q5.5 24.2 5.3 24Q5.2 23.8 5 23.5Q4.9 23.3 4.8 23Q4.7 22.8 4.5 22.5Q4.4 22.2 4.3 21.9Q4.2 21.6 4.2 21.3Q4.1 21 4 20.7Q3.9 20.4 3.9 20Q3.8 19.7 3.8 19.3Q3.7 19 3.7 18.6Q3.7 18.2 3.6 17.7Q3.6 17.3 3.6 16.6Q3.6 16 3.6 15.4Q3.6 14.7 3.6 14.3Q3.7 13.8 3.7 13.4Q3.7 13 3.8 12.7Q3.8 12.3 3.9 12Q3.9 11.6 4 11.3Q4.1 11 4.2 10.7Q4.2 10.4 4.3 10.1Q4.4 9.8 4.5 9.5Q4.7 9.2 4.8 9Q4.9 8.7 5 8.5Q5.2 8.2 5.3 8Q5.5 7.8 5.6 7.5Q5.8 7.3 6 7.1Q6.1 6.9 6.3 6.7Q6.5 6.5 6.7 6.3Q6.9 6.1 7.1 6Q7.3 5.8 7.5 5.6Q7.8 5.5 8 5.3Q8.2 5.2 8.5 5Q8.7 4.9 9 4.8Q9.2 4.7 9.5 4.5Q9.8 4.4 10.1 4.3Q10.4 4.2 10.7 4.2Q11 4.1 11.3 4Q11.6 3.9 12 3.9Q12.3 3.8 12.7 3.8Q13 3.7 13.4 3.7Q13.8 3.7 14.3 3.6Q14.7 3.6 15.4 3.6Q16 3.6 16.6 3.6Q17.3 3.6 17.7 3.6Q18.2 3.7 18.6 3.7Q19 3.7 19.3 3.8Q19.7 3.8 20 3.9Q20.4 3.9 20.7 4Q21 4.1 21.3 4.2Q21.6 4.2 21.9 4.3Q22.2 4.4 22.5 4.5Q22.8 4.7 23 4.8Q23.3 4.9 23.5 5Q23.8 5.2 24 5.3Q24.2 5.5 24.5 5.6Q24.7 5.8 24.9 6Q25.1 6.1 25.3 6.3Q25.5 6.5 25.7 6.7Q25.9 6.9 26 7.1Q26.2 7.3 26.4 7.5Q26.5 7.8 26.7 8L26.8 8.2Q27.1 8.7 26.6 9.1L24.7 10.8Q23.8 11.5 23.2 10.6Q23.1 10.3 23 10.2Q22.8 10 22.7 9.9Q22.6 9.8 22.5 9.7Q22.3 9.6 22.2 9.5Q22.1 9.4 21.9 9.3Q21.8 9.2 21.6 9.1Q21.4 9 21.3 8.9Q21.1 8.8 21 8.8Q20.8 8.7 20.6 8.6Q20.4 8.5 20.2 8.5Q20 8.4 19.8 8.4Q19.6 8.3 19.4 8.3Q19.2 8.3 19 8.2Q18.8 8.2 18.5 8.2Q18.3 8.1 18 8.1Q17.7 8.1 17.4 8.1Q17.1 8.1 16.6 8.1Q16.1 8.1 15.8 8.1Q15.5 8.1 15.2 8.1Q15 8.2 14.7 8.2Q14.5 8.2 14.3 8.2Q14.1 8.3 13.8 8.3Q13.6 8.4 13.4 8.4Q13.2 8.5 13.1 8.5Q12.9 8.6 12.7 8.7Q12.5 8.7 12.3 8.8Q12.2 8.9 12 9Q11.9 9 11.7 9.1Q11.6 9.2 11.4 9.3Q11.3 9.4 11.1 9.5Q11 9.6 10.9 9.7Q10.7 9.9 10.6 10Q10.5 10.1 10.4 10.2Q10.3 10.4 10.2 10.5Q10.1 10.6 10 10.8Q9.9 10.9 9.8 11.1Q9.7 11.3 9.6 11.4Q9.5 11.6 9.5 11.7Q9.4 11.9 9.3 12.1Q9.2 12.3 9.2 12.5Q9.1 12.7 9.1 12.9Q9 13.1 9 13.3Q9 13.5 8.9 13.7Q8.9 13.9 8.9 14.2Q8.8 14.4 8.8 14.7Q8.8 15 8.8 15.3Q8.8 15.6 8.8 16.1Q8.8 16.6 8.8 16.9Q8.8 17.2 8.8 17.5Q8.9 17.7 8.9 18Q8.9 18.2 8.9 18.4Q9 18.6 9 18.9Q9.1 19.1 9.1 19.3Q9.2 19.5 9.2 19.6Q9.3 19.8 9.4 20Q9.4 20.2 9.5 20.4Q9.6 20.5 9.7 20.7Q9.7 20.8 9.8 21Q9.9 21.1 10 21.3Q10.1 21.4 10.2 21.6Q10.3 21.7 10.4 21.8Q10.6 22 10.7 22.1Q10.8 22.2 10.9 22.3Q11.1 22.4 11.2 22.5Q11.3 22.6 11.5 22.7Q11.6 22.8 11.8 22.9Q12 23 12.1 23.1Q12.3 23.2 12.4 23.2Q12.6 23.3 12.8 23.4Q13 23.5 13.2 23.5Q13.4 23.6 13.6 23.6Q13.8 23.7 14 23.7Q14.2 23.7 14.4 23.8Q14.6 23.8 14.9 23.8Q15.1 23.9 15.4 23.9Q15.7 23.9 16 23.9Q16.3 23.9 16.8 23.9Q17.3 23.9 17.6 23.9Q17.9 23.9 18.2 23.9Q18.4 23.8 18.7 23.8Q18.9 23.8 19.1 23.8Q19.3 23.7 19.6 23.7Q19.8 23.6 20 23.6Q20.2 23.5 20.3 23.5Q20.5 23.4 20.7 23.3Q20.9 23.3 21.1 23.2Q21.2 23.1 21.4 23Q21.5 23 21.7 22.9Q21.8 22.8 22 22.7Q22.1 22.6 22.3 22.5Q22.4 22.4 22.5 22.3Q22.7 22.1 22.8 22Q22.9 21.9 23 21.8Q23.1 21.6 23.2 21.5L23.2 21.5Q23.8 20.5 24.7 21.2L26.6 22.9Q27.1 23.3 26.8 23.8Z";
const MARK_TRANSFORM = "translate(16 16) scale(0.9323) translate(-16 -16) rotate(30 16 16)";
const MARK_DROP = { cx: 23.2, cy: 16, r: 2.7 } as const;

/** The mark, one drawing. On a wax button both parts take the button's text colour; elsewhere the drop is wax (react.css). */
function Mark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false" className="clasp-btn__mark">
      <g transform={MARK_TRANSFORM}>
        <path d={MARK_PATH} className="clasp-btn__mark-c" />
        <circle cx={MARK_DROP.cx} cy={MARK_DROP.cy} r={MARK_DROP.r} className="clasp-btn__mark-drop" />
      </g>
    </svg>
  );
}

/** `rN7aK…2xQp`: enough to recognise, short enough to sit in a button. */
function shortAddress(address: string): string {
  return address.length > 12 ? `${address.slice(0, 5)}…${address.slice(-4)}` : address;
}

export type ClaspButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "type" | "children"> & {
  /**
   * `"auto"` follows the visitor's system theme. A site with its own light and dark switch should
   * pass its current one, because the two can disagree.
   */
  theme?: "auto" | "light" | "dark";
  /** Replaces "Sign in with Clasp". */
  label?: string;
};

/**
 * "Sign in with Clasp". Its default click shares an address (`connect`); once connected it shows
 * the short address, and a click disconnects. Pass `onClick` to replace what a click does in every
 * state, for example to sign in with a challenge your server issued:
 *
 * ```tsx
 * const { signIn } = useClasp();
 * <ClaspButton onClick={() => signIn({ challenge }).then(sendToMyServer)} />
 * ```
 *
 * It reads the same state as `useClasp()`, so its waiting look follows ANY call made through the
 * hook. Styles come from `clasp-connect/react/styles.css`, which you import once.
 */
export function ClaspButton({
  theme = "auto",
  label = "Sign in with Clasp",
  className,
  onClick,
  disabled,
  ...rest
}: ClaspButtonProps): ReactElement {
  const { address, status, error, connect, disconnect } = useClasp();
  const waiting = status === "connecting" || status === "signing";
  const connected = address !== null && !waiting;
  // A window the person closed is their answer, not a failure. Everything else needs saying.
  const failed = !connected && !waiting && error !== null && error.code !== "user_rejected";
  const state = waiting ? "loading" : connected ? "connected" : failed ? "error" : "idle";

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (waiting) return;
    if (onClick) return onClick(event);
    if (connected) return disconnect();
    // The failure is in `error`, and the label says so; a rejection nobody awaits would only be noise.
    connect().catch(() => {});
  };

  const short = address === null ? "" : shortAddress(address);
  const text = waiting ? "Waiting for Clasp…" : connected ? short : failed ? "Try again" : label;
  const announce = waiting ? "Waiting for the Clasp window." : failed ? error.message : "";

  return (
    <>
      <button
        {...rest}
        type="button"
        className={`clasp-btn${className ? ` ${className}` : ""}`}
        data-state={state}
        data-theme={theme === "auto" ? undefined : theme}
        aria-busy={waiting || undefined}
        aria-disabled={waiting || undefined}
        aria-label={connected ? `Disconnect ${short}` : rest["aria-label"]}
        title={connected && address ? address : failed ? error.message : rest.title}
        disabled={disabled}
        onClick={handleClick}
      >
        <Mark />
        <span className={connected ? "clasp-btn__address" : "clasp-btn__label"}>{text}</span>
        {waiting ? <span className="clasp-btn__ember" aria-hidden="true" /> : null}
        {connected ? (
          <svg viewBox="0 0 12 12" aria-hidden="true" focusable="false" className="clasp-btn__close">
            <path d="M2.5 2.5l7 7M9.5 2.5l-7 7" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        ) : null}
      </button>
      <span role="status" className="clasp-btn__status">
        {announce}
      </span>
    </>
  );
}
