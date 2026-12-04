# Clasp with React (Vite)

A Vite + React + TypeScript project with two panels, both on testnet (play money):

- **XRP Ledger and Xahau**, with `clasp-connect/react`: `ClaspProvider`, `ClaspButton`
  and `useClasp`. Sign in (the proof is checked by a server), then pay 1 test XRP, or
  1 test XAH on Xahau.
- **XRPL EVM**, with wagmi and `claspConnector()` from `clasp-connect/wagmi`: connect,
  sign a message, send 0.001 test XRP to yourself.

## Run it

```sh
cd examples/vite-react
npm install
npm run dev
```

Then open <http://localhost:5173> (the port is fixed: it is part of the origin your
sign-in proof is made for). The first run builds the `clasp-connect` package in the folder
above this one, which this project points at (`"clasp-connect": "file:../.."`), so it takes
a moment. `npm run build` makes a production build, and `npm run typecheck` checks the types.

## Where to look

| File | What it shows |
|---|---|
| `src/App.tsx` | `<ClaspProvider network="testnet">` and the stylesheet import: the whole setup for the XRP Ledger and Xahau. |
| `src/XrplPanel.tsx` | `ClaspButton`, `useClasp().signIn({ challenge })`, `signAndSubmit` on the XRP Ledger and on Xahau, and why the challenge is fetched before the click. |
| `src/wagmi.ts` | The wagmi config. `connectors: [claspConnector()]` is the whole Clasp integration. |
| `src/EvmPanel.tsx` | Connecting on the test chain, signing and sending with ordinary wagmi hooks. |
| `dev-server.ts` | Plays "your server" while you run `npm run dev`: a one-use challenge in an HttpOnly cookie, then `verifySignIn` from `clasp-connect/server`. Copy the two handlers into your own backend. |
| `vite.config.ts` | The fixed port, and one line that lets the linked package share this project's React. |

## Using this in your own project

1. Install from npm instead of linking the folder above:
   `npm i clasp-connect wagmi viem @tanstack/react-query` (leave out the last three if you
   only want the XRP Ledger and Xahau).
2. In `package.json` set `"clasp-connect"` to a version, and delete the `predev` and
   `prebuild` scripts (they only build the linked folder).
3. Delete `resolve.dedupe` from `vite.config.ts`.
4. Copy the `challenge` and `login` handlers from `dev-server.ts` into your server, set
   `ORIGINS` to your site's origin(s), and add `Secure` to the cookie over https.

## Things that bite

- **Calls must start in a click, with nothing awaited before them.** That is why the
  challenge is fetched when the panel loads, and not when you press the button.
- **Your page must not send `Cross-Origin-Opener-Policy: same-origin`.** Vite sends none.
- **`network="testnet"` is the one line that decides it.** Leave it off and a call that
  names no network goes to mainnet, which is real money.
- To try the payments you need test funds: in Clasp open Settings, tick "Show test
  networks" under Advanced, and choose Testnet. The main README has the Xahau faucet.
