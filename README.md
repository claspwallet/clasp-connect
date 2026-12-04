# clasp-connect

Dapp SDK for [Clasp](https://claspwallet.com) — the passkey wallet for the
XRP Ledger, XRPL EVM and Xahau. One passkey touch derives all three; the user
holds the seed; every approval is a fresh touch in a Clasp-owned popup that
shows exactly what is being signed. **Clasp never signs what it can't show.**

Two faces, one package, zero runtime dependencies:

- **`clasp-connect`** — the vanilla SDK: XRP Ledger and Xahau sign-in, signing
  and sending, and the XRPL EVM methods, over a popup + postMessage transport.
- **`clasp-connect/wagmi`** — a [wagmi](https://wagmi.sh) v2 or v3 connector for
  XRPL EVM dapps (plus `clasp-connect/rainbowkit` for RainbowKit).

This README describes 0.5.0. What changed in each release is in
[CHANGELOG.md](./CHANGELOG.md).

## Install

The vanilla SDK, with zero dependencies:

```sh
npm i clasp-connect
```

With the wagmi connector:

```sh
npm i clasp-connect @wagmi/core viem
```

## wagmi (XRPL EVM dapps)

```ts
import { createConfig, http } from "wagmi";
import { claspConnector, xrplevm, xrplevmTestnet } from "clasp-connect/wagmi";

export const config = createConfig({
  chains: [xrplevm, xrplevmTestnet],
  transports: { [xrplevm.id]: http(), [xrplevmTestnet.id]: http() },
  connectors: [claspConnector()],
});
```

That's the whole integration. `useConnect`, `useAccount`, `useBalance`,
`useReadContract`, SIWE via `signMessage`, `useSendTransaction`,
`useWriteContract` for any contract, and `useSignTypedData` — all work.
Every transaction renders in the Clasp popup at the deepest fidelity
available: known operations (transfers, approvals, NFT moves) decoded in
full, calls against explorer-verified contracts decoded by name and
arguments, and everything else shown byte-for-byte behind a warning — the
user always decides. The two deliberate refusals: `eth_sign` (blind signing)
and sign-in messages naming a different site than yours.

### RainbowKit

```ts
import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import { claspWallet } from "clasp-connect/rainbowkit";

const connectors = connectorsForWallets(
  [{ groupName: "Recommended", wallets: [claspWallet] }],
  { appName: "My dapp", projectId: "…" },
);
```

## Vanilla SDK

```ts
import { ClaspConnect } from "clasp-connect";

const clasp = new ClaspConnect();

// "testnet" is play money. Leave it out and Clasp uses mainnet, which is
// real money. Change this one line when you ship.
const network = "testnet";

// XRP Ledger
const { address, proof } = await clasp.connect({
  network,
  challenge: crypto.randomUUID(),
});
const { hash } = await clasp.signAndSubmit({
  network,
  tx: { TransactionType: "Payment", Destination: "r…", Amount: "1000000" },
  address,
});

// Sign without sending (0.4.0): the same review and touch, and you get the
// signed transaction back to submit yourself. If Clasp filled
// LastLedgerSequence, the signature expires a few ledgers later.
const { tx_blob } = await clasp.sign({
  network,
  tx: { TransactionType: "Payment", Destination: "r…", Amount: "1000000" },
  address,
});

// The XRP Ledger and XRPL EVM with one touch (0.4.0): the same popup also shares the XRPL EVM address.
const both = await clasp.connect({ network, challenge: crypto.randomUUID(), evm: {} });
// both.address (XRP Ledger), both.evm?.address and both.evm?.chainId (XRPL EVM).
// A Clasp that predates the field answers without `evm`: fall back to evmConnect on the next click.

// Xahau (0.5.0): the same methods with one more field. The address is the same r… as the
// XRP Ledger's, with its own balance and its own kinds of transaction (hooks).
const xahau = await clasp.connect({ network, ledger: "xahau" });
// A Clasp that predates Xahau ignores `ledger` and answers for the XRP Ledger,
// so check the echo before you rely on it.
if (xahau.ledger !== "xahau") throw new Error("This Clasp doesn't speak Xahau yet");
const paid = await clasp.signAndSubmit({
  network, // required for Xahau
  ledger: "xahau",
  address: xahau.address,
  tx: { TransactionType: "Payment", Destination: "r…", Amount: "1000000" }, // 1 XAH, in drops
});

// XRPL EVM
const evm = await clasp.evmConnect({ network });
const { signature } = await clasp.evmPersonalSign({
  network,
  address: evm.address,
  messageHex: "0x…", // hex-encoded message bytes (personal_sign params[0])
});
const sent = await clasp.evmSignAndSubmit({
  network,
  address: evm.address,
  tx: { to: "0x…", value: "0xde0b6b3a7640000" }, // hex wei
});
```

`network` is per call and nothing remembers it between calls, so name it
every time. With wagmi, connect on the test chain with
`connect({ connector, chainId: xrplevmTestnet.id })`. To fund a test
account, open Clasp's Settings, tick "Show test networks" under Advanced,
and choose Testnet.

Calls must originate from a user gesture (click handlers) or the browser
blocks the popup — Safari is strictest. One request per popup; one request
in flight per `ClaspConnect` instance. Called on a server, with no page and so
no window, every method rejects with a `ClaspError` (`bad_request`) and leaves
the instance usable.

### Sign in on two ledgers with one touch

`connect` with `evm: {}` shares the XRPL EVM address on the same screen, with
the same touch (0.4.0). The answer carries it as `evm: { address, chainId,
network }`, EIP-55 checksummed. `evm.network` defaults to the request's
`network`, and passes the same mainnet gate. A Clasp that predates the field
answers without `evm`, so ask with `evmConnect` then (a second window, so a
second click). It works with Xahau too: `connect({ network, ledger: "xahau",
evm: {} })` answers with `ledger: "xahau"` and the same `evm`.

The `proof`, when you send a `challenge`, is signed by the wallet's key and
does not name a ledger. The same key signs for the XRP Ledger and Xahau, so a
proof from either ledger proves the same thing. If your backend needs to know
which ledger a sign-in was for, put it in the challenge.

## Xahau

Xahau is a separate ledger from the XRP Ledger, with its own balances and its
own kinds of transaction. The same key opens the same `r…` address on both.
`connect`, `signAndSubmit` and `sign` take one more field, `ledger: "xahau"`
(absent means the XRP Ledger), and the answer echoes it.

- **`network` is required** on `signAndSubmit` and `sign`, and the types say
  so: a Xahau request without it doesn't compile, and at run time it rejects
  `bad_request` before any window opens. It says which of Xahau's two networks
  you mean, `"testnet"` or `"mainnet"`. On `connect` it is optional, like on the
  XRP Ledger.
- **The SDK writes Xahau's `NetworkID`** into your transaction when you leave it
  out: 21337 on mainnet, 21338 on testnet. That is what stops a Clasp that
  predates Xahau, which ignores `ledger`, from applying your transaction to the
  XRP Ledger, where the same address holds real XRP: the XRP Ledger refuses any
  transaction that carries Xahau's number. A `NetworkID` you wrote that isn't
  your network's is rejected `unsupported_tx` before any window opens, the same
  code Clasp gives it.
- **Check the echo.** Without the SDK, or with an old Clasp, a request that
  names Xahau can be answered for the XRP Ledger. A site must see
  `ledger: "xahau"` come back before it believes the request was for Xahau.
- **Any Xahau transaction type is signed exactly as you send it:** `SetHook`,
  `Invoke`, `ClaimReward`, `URIToken*`, `Remit`, and the rest. Clasp shows every
  field first, explains hooks in words, and previews what the hooks on the
  receiving account would do. A Xahau request may be up to 1 MiB of JSON, against
  64 KiB for the XRP Ledger, because a `SetHook` carries compiled code. What it
  refuses is only what Xahau couldn't take as written: a transaction type or
  field Xahau doesn't know (there is no `Batch` on Xahau), a `Fee` that isn't
  whole drops, a value it can't encode, a signature already in the request, or
  memos the ledger would refuse. All answer `unsupported_tx`.
- **The fee is the wallet's, up to 2 XAH.** Clasp prices a Xahau transaction
  with the ledger's own quote, hooks included. If that is more than 2 XAH, a big
  `SetHook` for one, the request is refused unsigned (`unsupported_tx`, "The
  network fee for this is more than the 2 XAH Clasp signs on its own. Nothing was
  signed."). A `Fee` you write yourself is kept, shown to the person as yours, and
  signed as set.
- **`sign` hands back a blob for a Xahau node.** `tx_blob` carries Xahau's
  `NetworkID`, so submit it to a Xahau server, not an XRP Ledger one (which
  refuses it). If Clasp filled `LastLedgerSequence`, it expires a few ledgers
  after the signature.
- **The wallet needs a Xahau account.** An address Xahau has never seen has
  nothing to sign with. Clasp says so inside its own window, signs nothing, and
  does not answer your page: your promise waits until the person closes the
  window (`user_rejected`) or `timeoutMs` passes. If you would rather not make
  someone wait on that, read the account from a Xahau node first (`account_info`
  answers `actNotFound` for an address that isn't open yet) and tell them to get
  XAH. An account opens when it receives at least 1 XAH. If Xahau itself can't
  be reached when the request arrives, you get `network_unavailable` instead.
- **Test on Xahau testnet.** To open an account with test XAH, in Clasp open
  Settings, tick "Show test networks" under Advanced, and choose Testnet under
  "Xahau network". Then, under "Hooks on this wallet (Xahau)", open "Developer
  tools (testnet)" and press "Get test XAH". Or ask the faucet for any address
  yourself: `POST https://xahau-test.net/accounts` with the JSON body
  `{"destination": "r…"}`.

## After a timeout

`timeoutMs` (five minutes by default) ends your wait, not the person's. When it
passes, your promise rejects with `timeout`, but the Clasp window may still be
open, and it doesn't know you gave up. If someone approves there now, the
transaction is still signed and, for `signAndSubmit`, sent, and your page is not
told. So after a `timeout`, check the ledger for the account's recent
transactions before you ask again, or one approval may become two payments. The
message says so for `signAndSubmit` and `evmSignAndSubmit`; for a sign-in or a
signature it says only that an approval now won't reach your page, since there is
no transaction to look for. A `timeout` where the window never answered at all is
nearly always your own `Cross-Origin-Opener-Policy` header (see below), and
nothing was sent.

## Errors

Every failure rejects with a `ClaspError`: `e.code` is one of the codes below,
and `e.message` is in words you can show. A `signAndSubmit` that reached the
network and then failed also carries `e.hash` (`tx_failed` and `not_confirmed`)
and `e.engineResult` (`tx_failed`, e.g. `tecUNFUNDED_PAYMENT`). An unconfirmed
transaction may still apply, so look the hash up before asking again.

```ts
import { ClaspConnect, ClaspError } from "clasp-connect";

const clasp = new ClaspConnect();
const tx = { TransactionType: "Payment", Destination: "r…", Amount: "1000000" };

try {
  await clasp.signAndSubmit({ network: "testnet", tx });
} catch (e) {
  if (!(e instanceof ClaspError)) throw e;
  if (e.code === "user_rejected") {
    // The person said no, or closed the window. Nothing was sent.
  } else if (e.hash) {
    // It reached the network. Look the hash up before asking again.
    console.log(e.code, e.hash, e.engineResult);
  } else {
    console.log(e.code, e.message);
  }
}
```

| `code` | When |
|---|---|
| `user_rejected` | The person declined, or closed the window (the SDK raises this when the window disappears). Never retry it: they already answered. |
| `unsupported_tx` | The XRP Ledger or Xahau can't take the request as written (a transaction type or field it doesn't know, a value it can't encode), a signature is already in it, memos the ledger would refuse, or a `byow/sign-in` memo. On Xahau, also a `NetworkID` that isn't the network's (the SDK raises this one itself, before any window opens) and a fee above the 2 XAH Clasp signs. On XRPL EVM: structure only (a malformed shape, or a field the wallet fills). Arbitrary calldata is never this. |
| `unsupported_message` | A sign-in message whose domain isn't your site's host (port included), one that is sign-in-shaped but malformed, or a message over 8 KiB. Binary bytes are not this: they show as hex and stay signable. |
| `wrong_wallet` | No wallet under the touched passkey has the address you pinned (`address`, or `tx.Account`). Nothing was signed, and the message names no address. |
| `network_unavailable` | You asked for mainnet and this copy of Clasp has it switched off (claspwallet.com has it on, and testnet is never refused), or a Xahau request arrived and Clasp couldn't reach Xahau. |
| `tx_failed` | The ledger applied it with a failing result, or the EVM receipt reverted. The fee was spent. |
| `not_confirmed` | It expired without validating on the XRP Ledger or Xahau, or an EVM broadcast is uncertain. The message says what may still land. |
| `bad_request` | A malformed request that never reached a review: the wrong shape, a `ledger` that isn't `"xrpl"` or `"xahau"`, a Xahau request with no `network`, something the browser can't copy into the window (a function, a framework's reactive proxy), a `walletUrl` that isn't https, or a call made where there is no page (server-side rendering). |
| `timeout` | Your `timeoutMs` passed. See "After a timeout". |
| `busy` | This client already has a request in flight. One at a time per instance. |
| `popup_blocked` | The browser blocked the window: the call didn't start in a click handler. |

## ⚠️ The wallet URL is a constant

`https://claspwallet.com` is the only wallet host that exists. A Clasp
passkey is welded to that hostname (the WebAuthn rpID), so a different host
is not a mirror or a staging copy — it is a **different wallet holding none
of the user's money**, and it fails silently: the user sees a valid-looking
account with a zero balance. This is why `claspConnector()` has no URL
option at all, and why `new ClaspConnect()` takes none either: it reaches
`https://claspwallet.com`. A `walletUrl` option still exists, for local
development and tests only; it must be an https URL, or http on localhost, and a
site should never set it. Never proxy, never mirror, never "self-host" the wallet.

## Integrator notes

- **COOP:** if your site sends `Cross-Origin-Opener-Policy: same-origin`,
  the browser severs the popup's channel and every request times out (the
  timeout message says so). Use `same-origin-allow-popups` or the default.
- **Persistence:** the connector stores only `{ address, chainId }` in your
  origin's storage — no secrets exist outside the wallet, and the wallet
  itself keeps no session. Disconnect is local by construction.
- **Gas and nonces are wallet-estimated.** The connector silently drops
  `gas`, `gasPrice`, `maxFeePerGas`, `maxPriorityFeePerGas`, `nonce` and
  `type` from `eth_sendTransaction` — the wallet always estimates itself.
  On the wire those fields are refused outright: a site never controls the
  fee a user pays.
- **`eth_sendTransaction` resolves at broadcast** with the transaction
  hash — the same contract as MetaMask — and your app confirms with its own
  receipt wait (wagmi's `useWaitForTransactionReceipt` works unchanged).
- **Chained requests reuse the window.** After a request finishes, the
  Clasp window lingers briefly instead of closing, so a follow-up request
  fired from an async continuation (the classic approve → deposit shape)
  navigates the same window rather than opening a new one — which popup
  blockers would refuse outside a click. Fire sequential writes freely; if
  the user has closed the window, a non-gesture request surfaces `-32002`
  ("browser blocked the Clasp window") and your retry button covers it.

## Method table

| Bucket | Methods | Behaviour |
|---|---|---|
| Local | `eth_accounts`, `eth_chainId`, `eth_requestAccounts`, `net_version`, `wallet_switchEthereumChain` | Answered from the connector's session — never a round-trip. (The EVM account is chain-independent, so a switch is honestly local; an unrecognized chain is `4902`.) |
| Popup | `personal_sign`, `eth_sendTransaction`, `eth_signTypedData_v4` | Open the Clasp popup: full review, fresh passkey touch. Transactions render at the deepest tier that resolves — decoded operation, verified-ABI decode, or raw bytes behind a warning — and typed data renders as its own structured field tree. Malformed transactions fail fast with `4200` before any popup opens (not `-32602` — viem retries that as `wallet_sendTransaction`). |
| Forwarded | `eth_call`, `eth_getBalance`, `eth_estimateGas`, `eth_getLogs`, receipts/blocks/fees | Plain JSON-RPC to your configured chain's RPC, from your page (your CSP governs). Normal wagmi reads never come this way — they use your `transports`. |
| Refused (`4200`) | `eth_sign`, `eth_signTypedData` (v1) / `_v3`, `eth_signTransaction`, `wallet_sendCalls`, everything unknown | `eth_sign` is blind signing and stays dead; v1/v3 typed data point at v4. Never `-32601` (viem would silently retry). |

Error codes through wagmi: `4001` user rejected / closed the window, `4100` not
connected / account mismatch, `4200` unsupported, `4901` wrong chain,
`4902` unrecognized chain on switch, `-32602` malformed params, `-32002`
popup blocked / timed out / busy / not confirmed (viem shows its canned
text for `4001`, so only a real user "no" may wear that code), `-32003`
failed transaction, `-32603` internal.

## Source and issues

This repository is a copy of the SDK from Clasp's main repository, where it
is built and tested beside the wallet. The copy is replaced on every sync, so
open an [issue](https://github.com/claspwallet/clasp-connect/issues) rather
than a pull request. Report a security problem
[privately](https://github.com/claspwallet/clasp-connect/security/advisories/new),
never in a public issue.

```sh
npm install && npm test && npm run build
```

MIT — see [LICENSE](./LICENSE). The full guide, with the parts that bite, is
at [claspwallet.com/developers](https://claspwallet.com/developers).
