/**
 * clasp-connect — dapp-side SDK for Clasp Connect (docs/CONNECT.md).
 * Zero dependencies. One popup per request; calls must originate from a
 * user gesture or the popup gets blocked.
 */
import {
  isClaspReady,
  isClaspResponse,
  type ClaspErrorCode,
  type ClaspRequest,
  type ConnectParams,
  type ClaspNetwork,
  type ConnectResult,
  type EvmConnectParams,
  type EvmConnectResult,
  type EvmPersonalSignParams,
  type EvmPersonalSignResult,
  type EvmSignAndSubmitParams,
  type EvmSignAndSubmitResult,
  type EvmSignTypedDataParams,
  type EvmSignTypedDataResult,
  type SignAndSubmitParams,
  type SignAndSubmitResult,
  type SignParams,
  type SignResult,
} from "./protocol.js";
import { ledgerRefusal, pinXahauNetwork } from "./xahau.js";

export class ClaspError extends Error {
  /** The signed transaction's hash, when a failed `signAndSubmit` reached the network. */
  readonly hash?: string;
  /** The ledger's result code, when a `signAndSubmit` failed with one (e.g. `tecUNFUNDED_PAYMENT`). */
  readonly engineResult?: string;

  constructor(
    public readonly code: ClaspErrorCode,
    message: string,
    details: { hash?: unknown; engineResult?: unknown } = {},
  ) {
    super(message);
    this.name = "ClaspError";
    // Kept only when well-formed: they come from another window.
    if (typeof details.hash === "string" && HASH_RE.test(details.hash)) this.hash = details.hash;
    if (typeof details.engineResult === "string" && ENGINE_RESULT_RE.test(details.engineResult)) {
      this.engineResult = details.engineResult;
    }
  }
}

const HASH_RE = /^[0-9A-F]{64}$/i;
/** A ledger result code: `tec…`, `tef…`, and so on. Long enough for every code either ledger has. */
const ENGINE_RESULT_RE = /^te[cflmrs][A-Z_]{1,64}$/;

/** The production wallet, and the only host a dapp should ever reach. */
const DEFAULT_WALLET_URL = "https://claspwallet.com";

export type ClaspConnectOptions = {
  /**
   * Leave this out: it defaults to "https://claspwallet.com", the production
   * wallet and the only value a dapp should ship. A passkey welds to the rpID
   * (= the hostname), so a different host is not a different deployment of the
   * same wallet, it is a different wallet with none of the user's money in it.
   * The domain was bought 2026-07-30 and has no moves left.
   *
   * It exists for local development and tests: it must be an `https:` URL, or
   * an `http:` one on localhost.
   */
  walletUrl?: string;
  /** default 5 minutes — approvals involve a human */
  timeoutMs?: number;
  /**
   * The network `connect`, `signAndSubmit` and `sign` use when a call names none; a call's own
   * `network` always wins. Set it once, to `"testnet"` while you build, so no call can spend
   * mainnet money by leaving the network out.
   *
   * Leave it out and nothing changes: a call that names no network gets the wallet's default,
   * which is mainnet. It does not reach the EVM methods (`evmConnect` and the rest, which the
   * wagmi connector drives): their calls name their own network, and a dual sign-in's `evm`
   * follows the call's.
   */
  network?: ClaspNetwork;
};

/** How long the Clasp window gets to say `ready` before the page looks into why it hasn't. */
const READY_CHECK_MS = 20_000;
/** How long the page's own header check may take before it is given up on. */
const COOP_CHECK_MS = 3_000;

/**
 * The page's own `Cross-Origin-Opener-Policy: same-origin` cuts the Clasp window off from it:
 * the window opens, but the two can never talk. Said as a fact, because the SDK has just read
 * the header.
 */
const COOP_FOUND_MESSAGE =
  "This page sends Cross-Origin-Opener-Policy: same-origin, which cuts it off from the Clasp window it opens, so the two can't talk. Send same-origin-allow-popups instead (or no header) on the page that calls Clasp, then try again.";
/** The same cause, as a hint, when the SDK could not check. */
const COOP_HINT_MESSAGE =
  "Timed out before the Clasp window answered. If this repeats, check that this site does not send Cross-Origin-Opener-Policy: same-origin.";

/**
 * The address of the document this page was loaded from, to ask for its headers. COOP belongs to
 * the document a browser loaded, not to the route a single-page app has pushed since, so the
 * navigation entry's address is preferred over `location.href`. The query and the fragment are
 * dropped: a headers probe must never replay a one-time link (`?token=`, an OAuth `?code=`).
 */
function documentUrl(): string | undefined {
  if (typeof window === "undefined") return undefined;
  let href = window.location?.href;
  try {
    const entry = performance.getEntriesByType("navigation")[0];
    if (entry && new URL(entry.name).origin === window.location?.origin) href = entry.name;
  } catch {
    /* no Performance API here: keep location.href */
  }
  if (typeof href !== "string") return undefined;
  try {
    const url = new URL(href);
    url.search = "";
    url.hash = "";
    return url.href;
  } catch {
    return undefined;
  }
}

/**
 * Does this page send `Cross-Origin-Opener-Policy: same-origin`? Read off the page's own headers
 * with a same-origin `HEAD` (a CSP's `connect-src 'self'` allows it). False when it doesn't, and
 * false when it can't be told (no fetch, a failure, a server that refuses `HEAD`): the caller
 * then keeps what it was going to say. `same-origin-allow-popups` is the fix, not the problem.
 * A best-effort diagnosis: a page whose headers differ by query string is read without it.
 */
async function pageCutsOffPopups(): Promise<boolean> {
  try {
    const href = documentUrl();
    if (typeof fetch !== "function" || typeof href !== "string") return false;
    const controller = typeof AbortController === "function" ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), COOP_CHECK_MS) : undefined;
    try {
      const res = await fetch(href, { method: "HEAD", cache: "no-store", signal: controller?.signal });
      const policy = res.headers.get("cross-origin-opener-policy");
      return policy !== null && policy.split(";")[0].trim().toLowerCase() === "same-origin";
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  } catch {
    return false;
  }
}

/** The browser blocked the window. With no click behind the call, say so: that is the usual cause. */
function popupBlockedMessage(): string {
  const noClick = typeof navigator !== "undefined" && navigator.userActivation?.isActive === false;
  return noClick
    ? "The browser blocked the Clasp window because the call didn't come straight from a click. Call Clasp directly inside the click handler, with no await before it."
    : "The browser blocked the Clasp window — call from a click handler.";
}

function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

/**
 * A request that asked for Xahau and got an answer with no `ledger: "xahau"` echo went to a
 * Clasp that predates Xahau: it ignored the field and answered for the XRP Ledger. Rejected, so
 * no site ever treats that answer as Xahau's. (The NetworkID the SDK writes into a transaction
 * is the other lock: that transaction can never apply to the XRP Ledger.)
 */
function xahauEchoRefusal(sent: unknown, answer: unknown): ClaspError | null {
  if (!isRecord(sent) || sent.ledger !== "xahau") return null;
  if (isRecord(answer) && answer.ledger === "xahau") return null;
  return new ClaspError(
    "unsupported_tx",
    "This Clasp doesn't speak Xahau yet, so nothing was signed for Xahau.",
  );
}

/** The wallet's origin from a `walletUrl`, or a ClaspError that says what was wrong with it. */
function walletOriginOf(walletUrl: unknown): string {
  const bad = (why: string) =>
    new ClaspError(
      "bad_request",
      `walletUrl ${why}. Leave it out: it defaults to ${DEFAULT_WALLET_URL}.`,
    );
  if (typeof walletUrl !== "string") throw bad("must be a string");
  let url: URL;
  try {
    url = new URL(walletUrl);
  } catch {
    throw bad(`is not a URL (${JSON.stringify(walletUrl)})`);
  }
  const local =
    url.hostname === "localhost" ||
    url.hostname.endsWith(".localhost") ||
    url.hostname === "127.0.0.1" ||
    url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    throw bad(`must be an https URL (${JSON.stringify(walletUrl)})`);
  }
  return url.origin;
}

/**
 * The wait ended after the window answered, but the window may still be open, and an
 * approval there now still goes ahead. This page has stopped listening, so it would never
 * hear about it. For a request that sends, that is the one that matters: the transaction
 * can still land, so the sentence says to check the ledger. The others (a sign-in, a
 * signature handed back) only lose their answer, and a ledger check would mislead.
 */
function timeoutAfterReady(method: ClaspRequest["method"]): string {
  const head = "Timed out waiting for approval. The Clasp window may still be open";
  return method === "sign_and_submit" || method === "evm_sign_and_submit"
    ? `${head}: anything approved there now can still be signed and sent, but this page won't be told. Check the ledger before you try again.`
    : `${head}, but anything approved there now won't reach this page.`;
}

/** The request holds something the browser can't copy into another window. */
function unsendable(err: unknown): ClaspError {
  const why = err instanceof Error && err.message ? ` (${err.message})` : "";
  return new ClaspError(
    "bad_request",
    `This request can't be sent to the Clasp window${why}. Pass plain data: strings, numbers, arrays and objects.`,
  );
}

export class ClaspConnect {
  private readonly walletOrigin: string;
  private readonly popupUrl: string;
  private readonly timeoutMs: number;
  private readonly network: ClaspNetwork | undefined;
  /**
   * Per-instance: window.open with a FIXED name navigates an existing window
   * of that name, so a second ClaspConnect on the same page (say, the wagmi
   * connector next to the vanilla SDK) would hijack an in-flight approval —
   * and `busy` is per-instance, so it can't prevent that.
   */
  private readonly windowName = `clasp-connect-${Math.random().toString(36).slice(2, 8)}`;
  private busy = false;

  constructor(opts: ClaspConnectOptions = {}) {
    const origin = walletOriginOf(opts.walletUrl ?? DEFAULT_WALLET_URL);
    this.walletOrigin = origin;
    this.popupUrl = `${origin}/connect/`;
    this.timeoutMs = opts.timeoutMs ?? 300_000;
    if (opts.network !== undefined && opts.network !== "mainnet" && opts.network !== "testnet") {
      throw new ClaspError(
        "bad_request",
        `network must be "mainnet" or "testnet" (got ${JSON.stringify(opts.network)}).`,
      );
    }
    this.network = opts.network;
  }

  connect(params: ConnectParams = {}): Promise<ConnectResult> {
    // `connect` signs nothing, so there is no NetworkID to pin; a `ledger` that is
    // neither of the two is still refused here, not in a window.
    const refused = ledgerRefusal(params);
    if (refused) return Promise.reject(new ClaspError(refused.code, refused.message));
    const asked = this.withDefaultNetwork(params);
    return this.request("connect", asked).then((answer) => this.echoed(asked, answer)) as Promise<ConnectResult>;
  }

  signAndSubmit(params: SignAndSubmitParams): Promise<SignAndSubmitResult> {
    return this.signing("sign_and_submit", params) as Promise<SignAndSubmitResult>;
  }

  /**
   * The same review and touch as `signAndSubmit`, but Clasp hands back the
   * signed transaction (`tx_blob`) and sends nothing: your site submits it and
   * reads the outcome off the ledger.
   */
  sign(params: SignParams): Promise<SignResult> {
    return this.signing("sign", params) as Promise<SignResult>;
  }

  evmConnect(params: EvmConnectParams = {}): Promise<EvmConnectResult> {
    return this.request("evm_connect", params) as Promise<EvmConnectResult>;
  }

  evmPersonalSign(params: EvmPersonalSignParams): Promise<EvmPersonalSignResult> {
    return this.request("evm_personal_sign", params) as Promise<EvmPersonalSignResult>;
  }

  evmSignAndSubmit(params: EvmSignAndSubmitParams): Promise<EvmSignAndSubmitResult> {
    return this.request("evm_sign_and_submit", params) as Promise<EvmSignAndSubmitResult>;
  }

  evmSignTypedData(params: EvmSignTypedDataParams): Promise<EvmSignTypedDataResult> {
    return this.request("evm_sign_typed_data", params) as Promise<EvmSignTypedDataResult>;
  }

  /**
   * `sign_and_submit` and `sign`: the instance's default network, then the Xahau lock
   * (`pinXahauNetwork`, which must see the network the request will really use), then the popup.
   */
  private signing(method: "sign_and_submit" | "sign", params: SignAndSubmitParams): Promise<unknown> {
    const pinned = pinXahauNetwork(this.withDefaultNetwork(params));
    if (!pinned.ok) return Promise.reject(new ClaspError(pinned.code, pinned.message));
    return this.request(method, pinned.params).then((answer) => this.echoed(pinned.params, answer));
  }

  /** The request with the instance's default network written in, when it has one and the call named none. */
  private withDefaultNetwork<T>(params: T): T {
    if (this.network === undefined || !isRecord(params) || params.network !== undefined) return params;
    return { ...params, network: this.network };
  }

  /** The answer, or a refusal when a Xahau request got no Xahau echo. */
  private echoed(sent: unknown, answer: unknown): unknown {
    const refusal = xahauEchoRefusal(sent, answer);
    if (refusal) throw refusal;
    return answer;
  }

  private request(method: ClaspRequest["method"], params: unknown): Promise<unknown> {
    // Server-side rendering, or any place without a page: there is no window to open.
    // Checked before `busy` is touched, so a call here can never wedge the instance.
    if (typeof window === "undefined") {
      return Promise.reject(
        new ClaspError(
          "bad_request",
          "Clasp opens a window, so it can only be called from a browser page, from a click handler.",
        ),
      );
    }
    if (this.busy) {
      return Promise.reject(
        new ClaspError("busy", "Another Clasp request is already in flight."),
      );
    }
    // A value the browser can't copy to another window (a function, a Vue or MobX proxy)
    // fails postMessage after the window has opened, and would leave it waiting. Say so
    // before it opens.
    try {
      if (typeof structuredClone === "function") structuredClone(params);
    } catch (e) {
      return Promise.reject(unsendable(e));
    }
    this.busy = true;

    return new Promise((resolve, reject) => {
      const id = `sig-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      let popup: Window | null = null;
      let settled = false;
      let sent = false;
      let gotReady = false;
      // Declared BEFORE cleanup: the popup-blocked path settles before the
      // timers exist, and a const below would put them in cleanup's temporal
      // dead zone — a ReferenceError that also leaves `busy` stuck true.
      let closePoll: number | undefined = undefined;
      let deadline: number | undefined = undefined;
      let readyCheck: number | undefined = undefined;
      // True while the page's own headers are being read (see `askWhyNoReady`).
      let looking = false;

      const cleanup = () => {
        window.removeEventListener("message", onMessage);
        if (closePoll !== undefined) clearInterval(closePoll);
        if (deadline !== undefined) clearTimeout(deadline);
        if (readyCheck !== undefined) clearTimeout(readyCheck);
        this.busy = false;
        // Deliberately NOT popup.close(): the window owns its own lifecycle.
        // Closing it here killed a window that could be mid-signature (the
        // deadline path), and it broke request chaining — the popup lingers
        // after finishing precisely so a follow-up request can REUSE it by
        // name, because window.open on an existing named window is a
        // navigation, which popup blockers permit, while creating a fresh
        // window outside a click is blocked (approve → supply, the shape
        // every lending dapp fires from an async continuation).
      };

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };

      /**
       * The window never said `ready`. Either this page's own COOP cut it off (then say so: it is
       * never the person's doing, and "closed" would read as a refusal), or it is slow, or the
       * person closed it. Looks at the page's headers, then calls `otherwise` when COOP is not
       * the cause. A `ready` that arrives meanwhile is harmless: nothing was sent before it.
       */
      const askWhyNoReady = (otherwise: () => void) => {
        looking = true;
        void pageCutsOffPopups().then((cut) => {
          looking = false;
          if (settled) return;
          if (cut) finish(() => reject(new ClaspError("timeout", COOP_FOUND_MESSAGE)));
          else otherwise();
        });
      };

      const onMessage = (e: MessageEvent) => {
        if (e.origin !== this.walletOrigin) return;
        if (e.source !== popup) return;
        if (isClaspReady(e.data)) {
          gotReady = true;
          if (!sent && popup) {
            sent = true;
            try {
              popup.postMessage(
                { clasp: "request", v: 1, id, method, params },
                this.walletOrigin,
              );
            } catch (err) {
              finish(() => reject(unsendable(err)));
            }
          }
          return;
        }
        if (isClaspResponse(e.data) && e.data.id === id) {
          const msg = e.data;
          if (msg.ok) finish(() => resolve(msg.result));
          else finish(() => reject(new ClaspError(msg.error.code, msg.error.message, msg.error)));
        }
      };

      window.addEventListener("message", onMessage);

      popup = window.open(this.popupUrl, this.windowName, "width=420,height=680,popup=yes");
      if (!popup) {
        finish(() => reject(new ClaspError("popup_blocked", popupBlockedMessage())));
        return;
      }

      const userRejected = () =>
        finish(() => reject(new ClaspError("user_rejected", "The Clasp window was closed.")));
      closePoll = window.setInterval(() => {
        if (!popup?.closed || settled || looking) return;
        // Closed after it answered: the person's own hand.
        if (gotReady) return userRejected();
        // Closed before it ever answered: the person, or this page's own COOP, which makes
        // the browser report the window closed from the start. Only the header says which.
        askWhyNoReady(userRejected);
      }, 300);

      // A window that is open but silent for this long: COOP again, or a slow network. Looks
      // once, and keeps waiting (to the overall deadline) unless COOP is the cause.
      readyCheck = window.setTimeout(() => {
        if (gotReady || settled || looking) return;
        askWhyNoReady(() => {});
      }, READY_CHECK_MS);

      deadline = window.setTimeout(() => {
        finish(() =>
          reject(
            new ClaspError("timeout", gotReady ? timeoutAfterReady(method) : COOP_HINT_MESSAGE),
          ),
        );
      }, this.timeoutMs);
    });
  }
}

export {
  CLASP_EVM_CHAIN_IDS,
  EVM_CALLDATA_MAX_BYTES,
  EVM_TYPED_DATA_MAX_BYTES,
  evmNetworkForChainId,
  validateEvmTx,
  validEvmAddressShape,
  validEvmMessageHex,
  validLedger,
  validTypedDataJson,
} from "./protocol.js";

export type {
  ClaspErrorCode,
  ClaspEvmNetwork,
  ClaspLedger,
  ClaspNetwork,
  ConnectParams,
  ConnectResult,
  EvmConnectParams,
  EvmConnectResult,
  EvmHex,
  EvmPersonalSignParams,
  EvmPersonalSignResult,
  EvmSignAndSubmitParams,
  EvmSignAndSubmitResult,
  EvmSignTypedDataParams,
  EvmSignTypedDataResult,
  EvmTxFields,
  EvmTxParsed,
  EvmTxValidation,
  IouAmount,
  SignAndSubmitParams,
  SignAndSubmitResult,
  SignParams,
  SignResult,
  WhitelistedTx,
  XrplMemo,
  XrplTxRequest,
} from "./protocol.js";
