# Changelog

What changed in each release of `clasp-connect`. Dates are when the version
reached npm. The newest release is first.

## 0.7.0 — 2026-12-17
### Added

- **A request your page has stopped waiting for can't be approved any more.** When
  `timeoutMs` passes, the SDK tells the Clasp window to drop the request, and the
  `timeout` says that nothing was signed. If the transaction was already on its
  way you get `not_confirmed` with its `hash` instead. Before this the window stayed
  open with a working Approve, and a payment approved there went out while your page
  was telling its visitor to try again.
- **`engineResult` on `not_confirmed`.** When the ledger wouldn't take a transaction
  before its time ran out and said why (`terNO_RIPPLE`, `telINSUF_FEE_P`), the code
  is on the error.

### Fixed

- **A window closed with a transaction already on its way is no longer
  `user_rejected` on iPhone.** Clasp now answers `not_confirmed` with the
  transaction's `hash` when its window is closed between the signature and the
  ledger's word. Desktop browsers deliver that to every SDK version; Safari on
  iPhone delivers it without naming the window it came from, and the SDK dropped
  it. It is accepted now from the wallet's origin, for the request it answers.
- **`ClaspError.hash` is also set for a failed `evmSignAndSubmit`** when Clasp
  knows it. A hash that starts with `0x` used to be left out.
- **`timeoutMs: Infinity` waits as long as it takes.** It ended the wait at once, as
  did any number above about 25 days. A value that isn't a length of time (0, a
  negative number, `NaN`) is the default, five minutes.
- **A page with no address of its own is told so at once** (a sandboxed frame, a file
  opened from disk) instead of after five minutes of silence.
- **`verifySignIn` refuses a challenge that begins with a number and a colon**
  (`"8080:…"`), with a `TypeError`: the signed text could also be read as a sign-in to
  that port of your site.
- The sign-in samples asked for a challenge that expired after five minutes and
  reused one that had been spent. They keep it for an hour and ask for another
  after a failed sign-in.

### Changed

- **The Clasp window opens over the middle of your page**, a little above centre,
  instead of wherever the browser last put a window, and comes to the front when a
  follow-up request reuses it.
- **`popup_blocked` tells your visitor what to do** when there was a click: allow
  pop-ups for your site, or open the page in Safari or Chrome when it is inside
  another app. A call with no click behind it still says that to you. wagmi shows the
  same words.

### Changed in the wallet, for every version

- **"It did NOT go through" is said only when the ledger has proved it.** A payment
  that validated while a phone had the Clasp window asleep could be reported as
  failed and safe to retry. Clasp now asks the ledger before it says so, and goes on
  asking through a dropped connection.
- **A payment whose connection dies as it leaves is sent again**, the same signed
  transaction, so it can't pay twice. It used to run out a minute later.
- **On a slow connection the network fee still appears when it arrives.** It was
  dropped after five seconds, and cost the person a second touch.
- **A sequence number that is already used fails at once** (`tx_failed`,
  `tefPAST_SEQ`) instead of after a minute, and a `LastLedgerSequence` that passed
  while the person was reading is refused (`unsupported_tx`) before anything is signed.
- **The network fee is right for every type from the start.** An `AMMCreate`, an
  `AccountDelete` or an `EscrowFinish` with a fulfillment showed an ordinary fee and
  asked for a second touch.
- **A wallet with no XRP in it yet is told that**, and can approve in the same window
  once it has some. It used to be told to check its connection.
- **A field the signature would leave out is refused** (`unsupported_tx`), with the
  right spelling when there is one: a payment with `destinationTag` in lower case
  used to be signed without its tag.
- A payment may write its amount as `DeliverMax`, a transaction on a ticket no longer
  needs `Sequence: 0` written out, and an X-address shows the tag packed inside it.
- **Xahau:** hooks with separate masks for what an account sends and what reaches it
  (`HookOnOutgoing`, `HookOnIncoming`) are put in words, and a request Xahau can't
  take as written is refused before the touch, in Xahau's own words.
- **The Clasp window closes itself after a success**, two and a half seconds later
  (eight after an XRPL EVM transaction). It used to stay open for a minute.
  A follow-up request fired without a click still reuses the window if it comes
  before that.

## 0.6.1 — 2026-12-07
### Fixed

- **wagmi 3: `claspConnector()` and `claspWallet` carry wagmi's types again.**
  npm installs wagmi 3's `@wagmi/core` inside `wagmi`, where clasp-connect
  could not see it, so in a clean wagmi 3 project the connector was `any`: it
  worked, but TypeScript checked nothing about it. Its type now comes from
  `wagmi` when the app has it, and from `@wagmi/core` when that is all the app
  has. Checked in clean wagmi 3, wagmi 2 and `@wagmi/core`-only projects, with
  and without `skipLibCheck`; nothing changes at runtime.

## 0.6.0 — 2026-12-04
### Added

- **`clasp-connect/server`: check a sign-in on your server.**
  `verifySignIn(result, { origin, challenge })` takes what `connect({ challenge })`
  returned and gives back `{ address, publicKey }`, or throws a `SignInError`
  (`malformed`, `origin_mismatch`, `bad_signature` or `address_mismatch`). It
  rebuilds the signed text itself from your origin and the challenge you issued,
  checks the ed25519 signature, and checks that the key is the address the page
  named. `origin` may be a list, so the apex and `www` both work. It has no
  dependencies and runs on Node 20.19 and newer (Node 20 prints one
  "experimental" warning for its Ed25519) and on Deno. What it proves is
  who signed in to your site: `network`, `ledger` and `evm` are not covered by the
  proof, so don't trust them from the page.
- **`clasp-connect/react`: a provider, a hook and a button.** `<ClaspProvider>`
  and `useClasp()` give you `address`, `status`, `error`, `connect`, `signIn`,
  `signAndSubmit`, `sign` and `disconnect`; `<ClaspButton />` is "Sign in with
  Clasp", with the Clasp mark and a connected state. Import
  `clasp-connect/react/styles.css` once. The address is remembered on your site
  (`clasp-connect.v1.xrpl`) and restored without opening a window; a key or a
  proof is never stored. It works with React 18 and 19 (an optional peer) and on
  the server, and sets no inline styles, so a strict Content-Security-Policy is
  fine.
- **`new ClaspConnect({ network })`** sets the network that `connect`,
  `signAndSubmit` and `sign` use when a call names none. A call's own `network`
  wins. Leave it out and nothing changes: a call that names no network gets the
  wallet's default, which is mainnet.
- The `IouAmount` type is exported.
- **Runnable examples in `examples/`**: one HTML file with no build step, and a
  Vite and React project that signs in on the XRP Ledger and Xahau (with a
  server-checked proof) and connects wagmi on XRPL EVM testnet. Both are
  type-checked against the built package with the README's samples.

### Changed

- **A request for Xahau whose answer doesn't echo `ledger: "xahau"` is rejected**
  by the SDK itself (`unsupported_tx`: "This Clasp doesn't speak Xahau yet, so
  nothing was signed for Xahau."), on `connect`, `signAndSubmit` and `sign`. Sites
  no longer need to check the echo.
- **A page that cuts itself off from the Clasp window is told so.** If the page
  is served with `Cross-Origin-Opener-Policy: same-origin`, the browser reports
  the window closed, and the SDK used to call that `user_rejected` (which wagmi
  shows as "User rejected the request"). Now, when the window closes or stays
  silent for 20 seconds before it ever says ready, the SDK reads the page's own
  headers (one `HEAD` of the document the page was loaded from, without its query
  string), and if COOP is the cause the call rejects `timeout` with a message that
  names the header. Otherwise it behaves as before. A page whose headers can't be
  read (a Content-Security-Policy, a server that refuses `HEAD`) keeps the old
  answer.
- `popup_blocked` says the call must come straight from a click, with nothing
  awaited before it, when the browser reports there was no click.
- **The README starts from "what are you building".** One table (the XRP Ledger
  and Xahau, React, XRPL EVM with wagmi, any XRPL wallet through BYOW, your
  server) and its first line of code, then a section for each, with the parts
  that bite (COOP, the click, `network`, test funds) beside the code. The wagmi
  install line is now one that works in an empty project:
  `npm i clasp-connect wagmi viem @tanstack/react-query`, with a `WagmiProvider`
  and the test chain listed first.

## 0.5.1 — 2026-12-04

### Changed

- Releases are built and published from this repository's GitHub Actions with
  npm trusted publishing: every version from 0.5.1 on carries a provenance
  statement linking it to the exact commit and workflow that built it. Nothing
  in the package's code changed.
- `npm run build` starts from an empty `dist/`, so a file removed from the source
  can never ship again from an old build.

## 0.5.0 — 2026-12-04

### Added

- **Xahau.** `connect`, `signAndSubmit` and `sign` take `ledger?: "xrpl" | "xahau"`
  and echo it on the result when it was sent. The address and key are the same
  on both ledgers, `network` still picks testnet or mainnet, any Xahau
  transaction type is signable (`SetHook`, `Invoke`, `ClaimReward`, `URIToken*`,
  `Remit`, ...), and a Xahau request may be up to 1 MiB of JSON (64 KiB for the
  XRP Ledger).
- **A Xahau `signAndSubmit` or `sign` must name its `network`**, and the types
  say so: without it the call doesn't compile (an XRP Ledger call is typed as it
  was in 0.4.0). The SDK writes Xahau's NetworkID (21337 on mainnet, 21338 on
  testnet) into the transaction when it is absent, so a Clasp that predates
  Xahau can't apply it to the XRP Ledger. A NetworkID that isn't the network's is
  rejected `unsupported_tx`, and a request with no `network` is rejected
  `bad_request`, both before any window opens.
- A `ledger` that isn't `"xrpl"` or `"xahau"` is rejected `bad_request` before any
  window opens, on all three methods.
- `walletUrl` is optional. `new ClaspConnect()` reaches `https://claspwallet.com`;
  passing that URL still works. When given, it must be an https URL, or http on
  localhost, and anything else throws a `ClaspError` (`bad_request`) that says so.
- Exports: the types `ClaspLedger` and `ClaspNetwork`, and `validLedger`.

### Changed

- A `timeout` after the Clasp window answered now says the window may still be
  open and that an approval there won't reach the page. For `signAndSubmit` and
  `evmSignAndSubmit` it also says the transaction can still be sent, and to check
  the ledger before trying again.
- `ClaspError.engineResult` keeps ledger result codes up to 67 characters long
  (it dropped any longer than 43).

### Fixed

- `clasp-connect/rainbowkit`: `claspWallet` is assignable to RainbowKit's
  `CreateWalletFn`, so the documented `wallets: [claspWallet]` compiles under
  `strict`. In 0.4.0 it was a type error (TS2322).
- `clasp-connect/wagmi` and `clasp-connect/rainbowkit` resolve under
  `moduleResolution: "node"` (`typesVersions`), as well as `bundler` and `node16`.
- A request the browser can't copy into the Clasp window (a function in `tx`, a
  framework's reactive proxy) rejects `bad_request`, before the window opens,
  instead of leaving the window waiting. A `postMessage` that fails for any
  other reason rejects the same way instead of hanging.
- Called with no window (server-side rendering), every method rejects
  `bad_request`. Before, it threw a `ReferenceError` that also left the instance
  reporting `busy`.
- A Xahau request with no transaction (`tx` missing, null or an array) rejects
  instead of throwing, and a `NetworkID` that isn't a number is refused with a
  message that says so.

### Docs

- README and [claspwallet.com/developers](https://claspwallet.com/developers):
  Xahau (the required `network`, the NetworkID, the fee limit, what `sign`
  returns, getting test XAH, a wallet with no Xahau account), signing in on two
  ledgers with one touch, the vanilla `ClaspError` codes, and what to do after a
  `timeout`.
- Every TypeScript sample in the README and on /developers is now type-checked
  against the built declarations as part of the test run.

### Unchanged

- The wagmi connector and the RainbowKit descriptor behave exactly as in 0.4.0.
  Only the type of `claspWallet`'s parameter widened.

## 0.4.0 — 2026-11-13

- `sign`: the same review and touch as `signAndSubmit`, but the signed transaction
  (`tx_blob`) comes back to your site and nothing is sent.
- Dual sign-in: `connect({ evm: {} })` shares the XRPL EVM address on the same
  screen with the same touch, and the answer carries it as `evm`.
- A failed `signAndSubmit` that reached the network carries `ClaspError.hash` and,
  when the ledger gave one, `ClaspError.engineResult`.
- The XRP Ledger signs any transaction you send, exactly as sent (`XrplTxRequest`,
  `XrplMemo`). `WhitelistedPayment` and `WhitelistedTrustSet` are gone;
  `WhitelistedTx` stays as a deprecated alias of `XrplTxRequest`.

## 0.3.1 — 2026-08-07

- The SDK no longer closes the Clasp window, so a request fired without a click
  (approve, then supply) can reuse it.
- The wagmi connector maps `timeout`, `busy` and `popup_blocked` to `-32002`
  instead of `4001`, which viem replaces with its own "User rejected the request."

## 0.3.0 — 2026-08-07

- XRPL EVM: `evmSignTypedData` and `eth_signTypedData_v4`.
- The wagmi connector answers `wallet_switchEthereumChain` itself (`4902` for a
  chain Clasp doesn't serve).
- `evmSignAndSubmit` carries arbitrary calldata, reviewed in tiers.
  `WhitelistedEvmTx` is now `EvmTxFields`.
- New exports: `EVM_CALLDATA_MAX_BYTES`, `EVM_TYPED_DATA_MAX_BYTES` and
  `validTypedDataJson`.
- Peer range: `@wagmi/core` `^2.9.0 || ^3.0.0` (was `^2.9.0`).

## 0.2.0 — 2026-07-31

First release: the vanilla SDK for the XRP Ledger and XRPL EVM, and the wagmi
connector and RainbowKit descriptor for XRPL EVM.
