# clasp-connect

Add [Clasp](https://claspwallet.com) to your app: sign people in and sign
transactions on the XRP Ledger, Xahau and XRPL EVM, with one passkey touch.
Nothing for your users to install, and no signup and no API key for you.

Clasp is a passkey wallet. The person holds the keys, and every approval is a
fresh touch in a Clasp-owned window that shows exactly what is being signed.
This package has zero runtime dependencies.

| You're building | Use | First code |
|---|---|---|
| An XRP Ledger or Xahau app | `clasp-connect` | `new ClaspConnect({ network: "testnet" }).connect()` |
| A React app | `clasp-connect/react` | `<ClaspProvider network="testnet"><ClaspButton /></ClaspProvider>` |
| An XRPL EVM app (wagmi, RainbowKit) | `clasp-connect/wagmi` | `connectors: [claspConnector()]` |
| An app for any XRPL wallet | BYOW, the open protocol (Clasp is one wallet that speaks it) | [Any XRPL wallet](#any-xrpl-wallet) |
| Your server, verifying a sign-in | `clasp-connect/server` | `await verifySignIn(result, { origin, challenge })` |

```sh
npm i clasp-connect
```

Working projects to start from are in [`examples/`](./examples): one HTML file
with no build step, and a Vite + React project that signs in on the XRP Ledger,
Xahau and XRPL EVM.

## The XRP Ledger and Xahau

```ts
import { ClaspConnect } from "clasp-connect";

const clasp = new ClaspConnect({ network: "testnet" }); // play money

document.querySelector("button")!.onclick = async () => {
  const { address } = await clasp.connect(); // opens Clasp; the person touches to share
  const { hash } = await clasp.signAndSubmit({
    tx: { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" }, // 1 XRP, in drops
  });
};
```

Three things to know before this works:

- **Call from a click.** The browser only opens the window inside a click
  handler, and Safari is strictest. Put nothing before the call that waits (an
  `await`, a `fetch`).
- **Your page must not send `Cross-Origin-Opener-Policy: same-origin`.** It cuts
  your page off from the Clasp window, and nothing can be answered. Use
  `same-origin-allow-popups`, or send no header. See [When it doesn't work](#when-it-doesnt-work).
- **Name the network.** `network: "testnet"` is play money. A call that names
  none gets mainnet, which is real money, so set it once on the client as above
  (a call's own `network` wins) and change that one line when you ship. To fund
  a test account, open Clasp's Settings, tick "Show test networks" under
  Advanced, and choose Testnet under "XRP Ledger network". Home then offers a
  faucet.

`connect` answers `{ address, publicKey, network }`. `signAndSubmit` waits for
the ledger and resolves only on `tesSUCCESS`. To sign without sending, call
`sign`: the same review and touch, and you get the signed transaction
(`tx_blob`) back to submit yourself. If Clasp filled `LastLedgerSequence`, that
signature expires a few ledgers later.

Clasp signs any transaction you send, exactly as sent, and fills only what you
leave out: `Account`, `Sequence`, `Fee` and `LastLedgerSequence`. Leave those
four out unless you need them: a person takes a minute to read, and a
`LastLedgerSequence` you filled in may pass while they do (nothing is signed
then, and the error says so). A fee you set is shown to the person as yours. A
payment's amount may be written `Amount` or `DeliverMax`. See
[Reference](#reference).

A new wallet has no account on the XRP Ledger until it receives at least 1 XRP.
If the person's has none, Clasp says so in its own window and signs nothing; once
they have some, they press Approve again in the same window.

## React

```tsx
import { ClaspProvider, ClaspButton } from "clasp-connect/react";
import "clasp-connect/react/styles.css"; // once, anywhere

export function App() {
  return (
    <ClaspProvider network="testnet">
      <ClaspButton />
    </ClaspProvider>
  );
}
```

`<ClaspButton />` is "Sign in with Clasp". Its click shares an address, and once
connected it shows the short address (a click disconnects). To read the account
or sign, use the hook anywhere under the provider:

```tsx
import { useClasp } from "clasp-connect/react";

export function Pay() {
  const { address, signAndSubmit } = useClasp();
  if (!address) return null;
  return (
    <button
      onClick={() =>
        signAndSubmit({ tx: { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" } })
      }
    >
      Pay 1 XRP from {address}
    </button>
  );
}
```

`useClasp()` returns `{ address, publicKey, network, ledger, status, error, connect, signIn, signAndSubmit, sign, disconnect }`.
`status` is `"idle"`, `"connecting"`, `"connected"` or `"signing"`. A call that
fails rejects (catch it) and also lands in `error`.

- **Next.js and other server renderers.** `clasp-connect/react` starts with
  `"use client"`, so a server component can render `<ClaspProvider>`; it can't
  pass a function prop such as `onClick` to the button. Nothing here touches
  `window` while rendering.
- **The address is remembered** in your origin's `localStorage`
  (`clasp-connect.v1.xrpl`: address, public key, network and ledger, never a key
  or a proof) and restored on reload without opening a window. A provider that names
  a `network` shows only an address connected on that network. `disconnect()`
  forgets it. The wallet keeps no session, so a restored address is a hint about
  who was connected, not proof of who is: to know, [verify on your server](#verify-on-your-server).
- **Sign in with a challenge from your server.** Fetch the challenge before the
  click, then pass `onClick`, which replaces the default click in every state:

  ```tsx
  import { ClaspButton, useClasp } from "clasp-connect/react";

  declare const challenge: string; // fetched from your server before the click
  declare function sendToMyServer(result: unknown): void;

  export function SignIn() {
    const { signIn } = useClasp();
    return <ClaspButton onClick={() => signIn({ challenge }).then(sendToMyServer)} />;
  }
  ```

- **Theming.** `theme="auto"` follows the system theme; a site with its own
  switch should pass `"light"` or `"dark"`. Set `--clasp-wax`, `--clasp-on-wax`,
  `--clasp-surface`, `--clasp-ink`, `--clasp-ink-dim`, `--clasp-line`,
  `--clasp-radius` and `--clasp-font` on the button or an ancestor, or pass
  `className`. The stylesheet sets no inline styles, so a strict
  Content-Security-Policy is fine.

## XRPL EVM (wagmi and RainbowKit)

```sh
npm i clasp-connect wagmi viem @tanstack/react-query
```

```tsx
import type { ReactNode } from "react";
import { createConfig, http, WagmiProvider } from "wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { claspConnector, xrplevm, xrplevmTestnet } from "clasp-connect/wagmi";

const config = createConfig({
  chains: [xrplevmTestnet, xrplevm], // testnet first: connect() uses the first chain
  transports: { [xrplevmTestnet.id]: http(), [xrplevm.id]: http() },
  connectors: [claspConnector()],
});
const queryClient = new QueryClient();

export function Providers({ children }: { children: ReactNode }) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    </WagmiProvider>
  );
}
```

If you already run wagmi, the integration is the one line,
`connectors: [claspConnector()]`. Connect from a click, on the test chain:

```tsx
import { useAccount, useConnect, useConnectors } from "wagmi";
import { xrplevmTestnet } from "clasp-connect/wagmi";

export function SignIn() {
  const { address } = useAccount();
  const { connect } = useConnect();
  const clasp = useConnectors().find((c) => c.id === "clasp");
  if (address) return <p>{address}</p>;
  return (
    // From a click, on the test chain: this opens the Clasp window.
    <button onClick={() => clasp && connect({ connector: clasp, chainId: xrplevmTestnet.id })}>
      Sign in with Clasp
    </button>
  );
}
```

Without a `chainId`, `connect` uses the first chain in your config. `useAccount`,
`useBalance`, `useReadContract`, `useSendTransaction`, `useWriteContract`,
`useSignTypedData` and SIWE through `useSignMessage` all work against it. Every
transaction renders in the Clasp window at the deepest fidelity available:
known operations (transfers, approvals, NFT moves) decoded in full, calls
against explorer-verified contracts decoded by name and arguments, and
everything else shown byte for byte behind a warning. The person always
decides. Two things are refused on purpose: `eth_sign` (blind signing) and a
sign-in message that names a different site than yours.

**Tested install.** The line above installs cleanly into an empty project on npm
11 and Node 22, with wagmi 3 (and with `wagmi@2`): wagmi brings its own
`@wagmi/core`. `@wagmi/core` and `viem` are optional peers of this package and
only supply types; any `@wagmi/core` in `^2.9.0 || ^3.0.0` works, with `viem`
2.x. Without React, `npm i clasp-connect @wagmi/core viem` is the whole install.

**RainbowKit** takes the same connector as a wallet:

```ts
import { connectorsForWallets } from "@rainbow-me/rainbowkit";
import { claspWallet } from "clasp-connect/rainbowkit";

const connectors = connectorsForWallets(
  [{ groupName: "Recommended", wallets: [claspWallet] }],
  { appName: "My dapp", projectId: "…" },
);
```

To use the XRPL EVM without wagmi, see [XRPL EVM without wagmi](#xrpl-evm-without-wagmi).

## Verify on your server

A page can say anything, so a site that treats an address as "who is signed in"
checks the proof where the page can't touch it. The server issues a fresh
challenge into an HttpOnly cookie, the page passes it to Clasp, and the login
route reads the cookie, clears it and checks the proof. The page:

```ts
import { ClaspConnect } from "clasp-connect";

const clasp = new ClaspConnect({ network: "testnet" });
const fresh = async (): Promise<string> => (await (await fetch("/api/challenge")).json()).challenge;
// Before any click: the popup may only open from one, with nothing awaited first.
let challenge = await fresh();

document.querySelector("button")!.onclick = async () => {
  const result = await clasp.connect({ challenge }); // the proof comes back in the result
  const login = await fetch("/api/login", { method: "POST", body: JSON.stringify(result) });
  if (!login.ok) challenge = await fresh(); // a challenge works once: the next click needs its own
};
```

The server, as two plain `Request` to `Response` handlers (they fit Next.js
route handlers, Hono, Deno and most others):

```ts
import { verifySignIn, SignInError } from "clasp-connect/server";

const ORIGINS = ["https://yoursite.com", "https://www.yoursite.com"];
const COOKIE = "clasp_challenge";

export function challenge(): Response {
  const nonce = crypto.randomUUID();
  // An hour, because the page asks for it as it loads. On http://localhost Safari drops a Secure
  // cookie, so leave `Secure` out (here and below) while you develop there.
  const cookie = `${COOKIE}=${nonce}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=3600`;
  return Response.json({ challenge: nonce }, { headers: { "Set-Cookie": cookie } });
}

export async function login(req: Request): Promise<Response> {
  const nonce = new RegExp(`(?:^|; )${COOKIE}=([^;]+)`).exec(req.headers.get("cookie") ?? "")?.[1];
  const headers = { "Set-Cookie": `${COOKIE}=; HttpOnly; Secure; Path=/; Max-Age=0` }; // single use
  try {
    const { address } = await verifySignIn(await req.json(), { origin: ORIGINS, challenge: nonce ?? "" });
    return Response.json({ address }, { headers }); // start your session for `address` here
  } catch (e) {
    if (e instanceof SignInError) return new Response("Sign-in failed", { status: 401, headers });
    throw e;
  }
}
```

`verifySignIn(result, { origin, challenge })` returns `{ address, publicKey }`
and nothing else, or throws a `SignInError`. It rebuilds the signed text itself
from your `origin` (a string or a list, so the apex and `www` both work; a full
URL is reduced to its origin) and the `challenge`, so nothing in the request can
widen what it accepts. Read the challenge from your own storage (a cookie or a
session), never from the request body, and use it once. `verifySignIn` keeps no
state, so stopping a replay is yours: clear the challenge as you read it, as the
login handler above does, or a captured proof works again for as long as it
lives.

- **What the proof covers:** the address and the public key, bound to your site's
  origin and to that challenge. `network`, `ledger` and `evm` are **not**
  covered, so don't trust them from the page.
- **Say "sign-in failed"** to the visitor for any `SignInError`; its `message` is
  for your logs. The codes are in [Errors](#errors).
- **Where it runs:** Node 20.19, 22 and 24, and Deno. It uses WebCrypto's
  Ed25519 and imports no `node:` module at load. Node 20 prints one
  "ExperimentalWarning: The Ed25519 Web Crypto API" line the first time. Bun and
  edge runtimes haven't been tried, so none is claimed.
- A bad `origin` option (not a URL), or a challenge that begins with a number and a
  colon, is your server's fault and throws a plain `TypeError`, not a `SignInError`.

## Xahau

Xahau is a separate ledger from the XRP Ledger, with its own balances and its
own kinds of transaction (hooks). The same key opens the same `r…` address on
both. `connect`, `signAndSubmit` and `sign` take one more field,
`ledger: "xahau"` (absent means the XRP Ledger), and the answer echoes it.

```ts
import { ClaspConnect } from "clasp-connect";

const clasp = new ClaspConnect({ network: "testnet" });

document.querySelector("button")!.onclick = async () => {
  const { address } = await clasp.connect({ ledger: "xahau" });
  await clasp.signAndSubmit({
    network: "testnet", // TypeScript wants it named here for Xahau
    ledger: "xahau",
    address,
    tx: { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" }, // 1 XAH, in drops
  });
};
```

- **`network` picks which of Xahau's two networks.** On `signAndSubmit` and
  `sign` it is required by the types, and a request without it rejects
  `bad_request` before any window opens. With `new ClaspConnect({ network })`
  JavaScript callers can leave it out; TypeScript callers still name it.
- **The SDK checks the answer for you** (since 0.6.0). A Clasp that predates
  Xahau ignores `ledger` and answers for the XRP Ledger, where the same address
  holds real XRP; the SDK rejects that answer `unsupported_tx` ("This Clasp
  doesn't speak Xahau yet, so nothing was signed for Xahau."). You write no check.
- **The SDK writes Xahau's `NetworkID`** into your transaction when you leave it
  out (21337 on mainnet, 21338 on testnet), so a Clasp that predates Xahau can
  never apply it to the XRP Ledger. A `NetworkID` you wrote that isn't your
  network's is rejected `unsupported_tx` before any window opens.
- **Any Xahau transaction type is signed exactly as you send it:** `SetHook`,
  `Invoke`, `ClaimReward`, `URIToken*`, `Remit` and the rest. Clasp shows every
  field first, explains hooks in words, and previews what the receiving account's
  hooks would do. A request may be up to 1 MiB of JSON (the XRP Ledger's limit is
  64 KiB), because a `SetHook` carries compiled code. What it refuses is only what
  Xahau couldn't take as written: a type or field Xahau doesn't know (there is no
  `Batch` on Xahau), a `Fee` that isn't whole drops, a value it can't encode, a
  signature already in the request, or memos the ledger would refuse. All answer
  `unsupported_tx`.
- **The fee is the wallet's, up to 2 XAH.** Clasp prices a Xahau transaction with
  the ledger's own quote, hooks included. If that is more than 2 XAH, the request
  is refused unsigned (`unsupported_tx`). A `Fee` you write is kept, shown as
  yours, and signed as set.
- **`sign` hands back a blob for a Xahau node.** `tx_blob` carries Xahau's
  `NetworkID`, so submit it to a Xahau server; an XRP Ledger one refuses it.
- **The wallet needs an open Xahau account.** An account opens when it receives
  at least 1 XAH. If the person's address isn't open, Clasp says so inside its own
  window and signs nothing; once they have funded it, they press Approve again
  in the same window and the request goes through. Your promise stays pending
  meanwhile, until they finish, close the window (`user_rejected`) or `timeoutMs`
  passes. If you would rather not make someone wait, read the account from a
  Xahau node first (`account_info` answers `actNotFound` for an address that
  isn't open) and tell them to get XAH. If Xahau can't be reached at all you get
  `network_unavailable`.
- **Test funds on Xahau testnet.** In Clasp, open Settings, tick "Show test
  networks" under Advanced, choose Testnet under "Xahau network", then under
  "Hooks on this wallet (Xahau)" open "Developer tools (testnet)" and press "Get
  test XAH". Or ask the faucet for any address:
  `POST https://xahau-test.net/accounts` with the JSON body
  `{"destination": "r…"}`.

## Any XRPL wallet

Clasp is one wallet that speaks [BYOW](https://github.com/byow-protocol/byow)
("bring your own wallet"), an open protocol: a site integrates it once and any
wallet that speaks it works, with no wallet list and no code per wallet. If you
would rather not depend on one wallet's SDK, build to BYOW. A BYOW site that
knows only a wallet's domain reaches Clasp at `claspwallet.com`, which Clasp
answers through `https://claspwallet.com/.well-known/byow`. It covers the XRP
Ledger and Xahau, not the XRPL EVM. The specification, the reference code and the
conformance checker are in the BYOW repository; none of it needs this package.
BYOW's SDK is its own package: `npm i byow-protocol`.

## Sign in on two ledgers with one touch

```ts
import { ClaspConnect } from "clasp-connect";

const clasp = new ClaspConnect({ network: "testnet" });
const both = await clasp.connect({ challenge: crypto.randomUUID(), evm: {} });
// both.address is the XRP Ledger address (and Xahau's: the same r…).
// both.evm is { address, chainId, network } on the XRPL EVM, EIP-55 checksummed.
```

`connect` with `evm: {}` shares the XRPL EVM address in the same window, with the
same touch. `evm.network` defaults to the request's `network`. It works with
Xahau too: `connect({ ledger: "xahau", evm: {} })`. A Clasp that predates the
field (before 0.4.0) answers without `evm`, so ask with `evmConnect` then, which
is a second window and so a second click.

**The proof does not cover the `evm` address.** It is signed by the wallet's key,
doesn't name a ledger, and says nothing about the EVM address: the same key signs
for the XRP Ledger and Xahau, so a proof from either proves the same thing. If your
server has to trust the EVM address, ask for a SIWE message through
`evmPersonalSign` and verify that signature. If it needs to know which ledger a
sign-in was for, put the ledger in the challenge.

## XRPL EVM without wagmi

```ts
import { ClaspConnect, type EvmHex } from "clasp-connect";

const clasp = new ClaspConnect();
const network = "testnet";
const evm = await clasp.evmConnect({ network });

// messageHex is personal_sign params[0] verbatim: the message as hex bytes.
const hex = (s: string) =>
  ("0x" + [...new TextEncoder().encode(s)].map((b) => b.toString(16).padStart(2, "0")).join("")) as EvmHex;
const { signature } = await clasp.evmPersonalSign({ network, address: evm.address, messageHex: hex("Hello from my dapp") });

// eth_sendTransaction, minus every field the wallet fills itself.
const sent = await clasp.evmSignAndSubmit({
  network,
  address: evm.address,
  tx: { to: "0x0000000000000000000000000000000000000001", value: "0xde0b6b3a7640000" }, // hex wei
});
```

The EVM methods take their `network` on every call (the client's default network
is for the XRP Ledger and Xahau methods). `evmSignTypedData({ network, address,
typedDataJson })` signs EIP-712 data; `typedDataJson` is `eth_signTypedData_v4`
params[1] verbatim, a JSON string.

## When it doesn't work

1. **Nothing happens, then a `timeout` that names `Cross-Origin-Opener-Policy`.**
   Your page sends `Cross-Origin-Opener-Policy: same-origin`, which cuts it off
   from the Clasp window it opens. Send `same-origin-allow-popups` (or no header)
   on the page that calls Clasp. Since 0.6.0 the SDK reads your page's own headers
   when the window closes or stays silent for 20 seconds before it ever says it
   is ready, and says so in words; wagmi shows the same words as `-32002`. If your
   page's headers can't be read (a strict `connect-src`, a server that refuses
   `HEAD`), you get the older answer, `user_rejected` for a window that closed or
   a hedged `timeout`. Only your page's header matters: Clasp's side is handled.
2. **`popup_blocked`.** The call didn't start in a click. Call Clasp straight from
   the click handler with no `await` before it: fetch whatever you need (a
   challenge, a nonce) beforehand. After a success the Clasp window closes by
   itself, two and a half seconds later (eight after an XRPL EVM transaction,
   whose receipt your site waits for). Until then a follow-up request fired
   without a click (the classic approve, then deposit) navigates the same window
   instead of opening a blocked one; later than that, it needs a click. Never
   call `close()` on it, and don't tidy that away.
3. **A request that never seems to answer.** The person's account isn't open yet,
   on the XRP Ledger or on Xahau. The window says so and waits for them: your
   promise stays pending until they have funded it and approved, closed the window
   or run into `timeoutMs`. To spare them the wait, ask a node first:
   `account_info` answers `actNotFound` for an address that isn't open.
4. **A `timeout` after the window did answer.** `timeoutMs` (five minutes by
   default) ended your wait. The SDK then tells the window to drop the request, so
   nobody can approve something your page has given up on, and the message says that
   nothing was signed. If the transaction was already on its way you get
   `not_confirmed` with its `hash` instead. Only a window that doesn't answer (a
   phone that put its tab to sleep) leaves it open: the message then says an approval
   there may still go ahead, so check the ledger before you ask again.
5. **A balance of zero, or an account that "isn't theirs".** You pointed at a
   different wallet URL. See [The wallet URL is a constant](#the-wallet-url-is-a-constant).

## Errors

Every failure rejects with a `ClaspError`: `e.code` is one of the codes below,
and `e.message` is in words you can show. A `signAndSubmit` that was signed and
then failed also carries `e.hash`, and `e.engineResult` when the ledger gave a
code (e.g. `tecUNFUNDED_PAYMENT`). An unconfirmed transaction may still apply, so
look the hash up before asking again.

```ts
import { ClaspConnect, ClaspError } from "clasp-connect";

const clasp = new ClaspConnect({ network: "testnet" });
const tx = { TransactionType: "Payment", Destination: "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG", Amount: "1000000" };

try {
  await clasp.signAndSubmit({ tx });
} catch (e) {
  if (!(e instanceof ClaspError)) throw e;
  if (e.code === "user_rejected") {
    // The person said no, or closed the window. Nothing was sent.
  } else if (e.code === "not_confirmed") {
    // Signed, and not validated. Look the hash up before asking again.
    console.log(e.hash, e.engineResult, e.message);
  } else {
    console.log(e.code, e.message);
  }
}
```

| `code` | When |
|---|---|
| `user_rejected` | The person declined, or closed the window before anything was signed (the SDK raises this when the window disappears). Never retry it: they already answered. |
| `unsupported_tx` | The XRP Ledger or Xahau can't take the request as written (a transaction type or field it doesn't know, a value it can't encode), the `LastLedgerSequence` you wrote passed while the person was reading, a signature is already in it, memos the ledger would refuse, or a `byow/sign-in` memo. On Xahau, also a `NetworkID` that isn't the network's, a fee above the 2 XAH Clasp signs, and an answer with no `ledger: "xahau"` echo (the SDK raises those itself, before a window opens or when the answer arrives). On XRPL EVM: structure only (a malformed shape, or a field the wallet fills). Arbitrary calldata is never this. |
| `unsupported_message` | A sign-in message whose domain isn't your site's host (port included), one that is sign-in-shaped but malformed, or a message over 8 KiB. Binary bytes are not this: they show as hex and stay signable. |
| `wrong_wallet` | No wallet under the touched passkey has the address you pinned (`address`, or `tx.Account`). Nothing was signed, and the message names no address. |
| `network_unavailable` | You asked for mainnet and this copy of Clasp has it switched off (claspwallet.com has it on, and testnet is never refused), or a Xahau request arrived and Clasp couldn't reach Xahau. |
| `tx_failed` | It failed for certain. With an `engineResult`, that is the ledger's reason: a `tec` code was applied and cost the fee, any other cost nothing. Without one, nothing was sent: Clasp couldn't prepare or sign it, or no server would take it. On XRPL EVM, the network refused the broadcast (a revert shows in your own receipt). |
| `not_confirmed` | It was signed and has not validated. Either its time ran out on the XRP Ledger or Xahau (the message says it did not go through, which Clasp says only once the ledger proves it, and `engineResult` says why the ledger wouldn't take it, when it gave a reason), or nobody can say yet: a connection was lost, an EVM broadcast is uncertain, or the person closed the window or your `timeoutMs` passed with the transaction on its way. `hash` names it: look it up before you ask again. |
| `bad_request` | A malformed request that never reached a review: the wrong shape, a `ledger` that isn't `"xrpl"` or `"xahau"`, a Xahau request with no `network`, a `network` option that isn't `"mainnet"` or `"testnet"`, something the browser can't copy into the window (a function, a framework's reactive proxy), a `walletUrl` that isn't https, or a call made where there is no page (server-side rendering) or from a page with no address of its own (a sandboxed frame, a file opened from disk). |
| `timeout` | Your `timeoutMs` passed before anyone approved, or your page's COOP header cut it off from the window. The message says which, and whether anything can still happen in that window. See [When it doesn't work](#when-it-doesnt-work). |
| `busy` | This client already has a request in flight. One at a time per instance. |
| `popup_blocked` | The browser blocked the window: the call didn't start in a click handler, pop-ups are off for your site, or your page is open inside another app (X, Telegram, Discord), whose browser opens no windows. |
| `malformed` | `SignInError`, from `verifySignIn`: what was sent isn't a Clasp sign-in (a field is missing, the wrong shape, or not an ed25519 key). |
| `origin_mismatch` | `SignInError`: the proof was made for another site, so its origin is not one of the origins you allowed. |
| `bad_signature` | `SignInError`: the signature doesn't match. It was forged, tampered with, or made for another challenge. |
| `address_mismatch` | `SignInError`: the key is genuine but is not the address the page named. |

Through wagmi, the same codes arrive as EIP-1193 numbers: `4001` user rejected or
closed the window, `4100` not connected or an account mismatch, `4200`
unsupported, `4901` wrong chain, `4902` unrecognized chain on switch, `-32602`
malformed params, `-32002` popup blocked, timed out, busy or not confirmed (viem
shows its canned text for `4001`, so only a real user "no" may wear that code),
`-32003` failed transaction, `-32603` internal.

## Reference

**Methods**, on `ClaspConnect` (one request in flight per instance; each opens the
Clasp window; none can be called on a server, where each rejects `bad_request`
and leaves the instance usable):

| Method | Resolves to |
|---|---|
| `connect({ network?, ledger?, challenge?, evm? })` | `{ address, publicKey, network, ledger?, proof?, evm? }`. `proof` only if you sent a `challenge` (1 to 256 printable ASCII characters); `evm` only if you asked. |
| `signAndSubmit({ network?, ledger?, address?, tx })` | `{ hash, engineResult: "tesSUCCESS", ledger? }`. Any other result rejects. |
| `sign({ network?, ledger?, address?, tx })` | `{ tx_blob, hash, ledger? }`. Signed, not sent. |
| `evmConnect({ network? })` | `{ address, chainId, network }`, EIP-55 checksummed, on chain 1440000 (mainnet) or 1449000 (testnet). |
| `evmPersonalSign({ network, address, messageHex })` | `{ signature }`: 65 bytes, ECDSA, ERC-191. |
| `evmSignAndSubmit({ network, address, tx: { to, value?, data? } })` | `{ hash }` at **broadcast**, not at the receipt: wait for your own receipt. |
| `evmSignTypedData({ network, address, typedDataJson })` | `{ signature }` over the EIP-712 struct hash. |

`address`, when you pass it, pins the account: the approving passkey must derive
exactly that address or nothing is signed (`wrong_wallet`). `new ClaspConnect({
network?, timeoutMs? })`: `timeoutMs` defaults to five minutes, because a person
is reading a review at the other end of it, so don't shorten it to a network
timeout. `ClaspConnect` also takes `walletUrl`, for local development only (below).

**On the EVM wire**, `tx` carries `to`, `value` and `data` and nothing else. Gas,
nonce, chain id and `from` belong to the wallet, and supplying one is refused.
The wagmi connector drops them for you. A sign-in message has to name the host
that's asking, byte for byte, port included, or the wallet refuses it.

**What wagmi's EIP-1193 calls do**, through `clasp-connect/wagmi`:

| Answered | Methods |
|---|---|
| Locally, never opens a window | `eth_accounts`, `eth_chainId`, `eth_requestAccounts`, `net_version`, `wallet_switchEthereumChain` (the account is chain-independent; an unrecognized chain is `4902`) |
| In the Clasp window: full review, fresh touch | `personal_sign`, `eth_sendTransaction`, `eth_signTypedData_v4`. Malformed transactions fail fast with `4200` before any window opens. |
| Forwarded to your chain's RPC, from your page (your CSP governs) | `eth_call`, `eth_getBalance`, `eth_estimateGas`, `eth_getLogs`, receipts, blocks and fees. Normal wagmi reads never come this way: they use your `transports`. |
| Refused with `4200` | `eth_sign`, `eth_signTypedData` (v1) and `_v3`, `eth_signTransaction`, `wallet_sendCalls`, everything unknown. Never `-32601`, which viem would silently retry. |

The connector stores only `{ address, chainId }` in your origin's storage
(`clasp-connect.v1.evm`): nothing secret exists outside the wallet, and
disconnecting is local by construction. `reconnect`, `isAuthorized` and
`getProvider` never open a window.

### The wallet URL is a constant

`https://claspwallet.com` is the only wallet host that exists. A Clasp passkey is
welded to that hostname (the WebAuthn rpID), so a different host is not a mirror
or a staging copy: it is a **different wallet holding none of the user's money**,
and it fails silently, with a valid-looking account at zero. That is why
`claspConnector()` has no URL option and `new ClaspConnect()` needs none. A
`walletUrl` option still exists for local development and tests only: an https
URL, or http on localhost. A site should never set it. Never proxy, mirror or
"self-host" the wallet.

## Source and issues

What changed in each release is in [CHANGELOG.md](./CHANGELOG.md).

This repository is a copy of the SDK from Clasp's main repository, where it is
built and tested beside the wallet. The copy is replaced on every sync, so open
an [issue](https://github.com/claspwallet/clasp-connect/issues) rather than a
pull request. Report a security problem
[privately](https://github.com/claspwallet/clasp-connect/security/advisories/new),
never in a public issue.

```sh
npm install && npm test && npm run build
```

MIT, see [LICENSE](./LICENSE). The guide, with what the user sees and the parts
that bite, is at [claspwallet.com/developers](https://claspwallet.com/developers).
