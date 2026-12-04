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
};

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
  }

  connect(params: ConnectParams = {}): Promise<ConnectResult> {
    // `connect` signs nothing, so there is no NetworkID to pin; a `ledger` that is
    // neither of the two is still refused here, not in a window.
    const refused = ledgerRefusal(params);
    if (refused) return Promise.reject(new ClaspError(refused.code, refused.message));
    return this.request("connect", params) as Promise<ConnectResult>;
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

  /** `sign_and_submit` and `sign`: the Xahau lock first (`pinXahauNetwork`), then the popup. */
  private signing(method: "sign_and_submit" | "sign", params: SignAndSubmitParams): Promise<unknown> {
    const pinned = pinXahauNetwork(params);
    if (!pinned.ok) return Promise.reject(new ClaspError(pinned.code, pinned.message));
    return this.request(method, pinned.params);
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

      const cleanup = () => {
        window.removeEventListener("message", onMessage);
        if (closePoll !== undefined) clearInterval(closePoll);
        if (deadline !== undefined) clearTimeout(deadline);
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
        finish(() =>
          reject(
            new ClaspError(
              "popup_blocked",
              "The browser blocked the Clasp window — call from a click handler.",
            ),
          ),
        );
        return;
      }

      closePoll = window.setInterval(() => {
        if (popup?.closed && !settled) {
          finish(() =>
            reject(new ClaspError("user_rejected", "The Clasp window was closed.")),
          );
        }
      }, 300);

      deadline = window.setTimeout(() => {
        finish(() =>
          reject(
            new ClaspError(
              "timeout",
              gotReady
                ? timeoutAfterReady(method)
                : "Timed out before the Clasp window answered. If this repeats, check that this site does not send Cross-Origin-Opener-Policy: same-origin.",
            ),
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
  SignAndSubmitParams,
  SignAndSubmitResult,
  SignParams,
  SignResult,
  WhitelistedTx,
  XrplMemo,
  XrplTxRequest,
} from "./protocol.js";
