# Clasp in one HTML file

One file, `index.html`, no build and no framework. It imports `clasp-connect` from a
CDN (esm.sh) and shows four things on testnet, which is play money:

- **Connect** on the XRP Ledger: `clasp.connect()`.
- **Sign in with a challenge**: `clasp.connect({ challenge })`, which returns a proof.
- **Pay 1 test XRP**: `clasp.signAndSubmit({ tx })`.
- **Connect on Xahau**: `clasp.connect({ ledger: "xahau" })`.

## Run it

```sh
cd examples/html
npm start
# open the address it prints, then press a button
```

`npm start` serves this folder with `npx serve`; any static server works
(`python3 -m http.server`, for one). It has to be served over http, not opened
as a `file://` page, and the server must not send
`Cross-Origin-Opener-Policy: same-origin`, which would cut the page off from the
Clasp window (the README's "When it doesn't work" has the details).

## What to know

- **Everything is one `<script type="module">`**, about forty lines. The client is
  built with `new ClaspConnect({ network: "testnet" })`, so no call can reach
  mainnet by leaving the network out.
- **Every call starts straight from a click.** The browser only opens the Clasp
  window inside a click handler, so nothing is awaited before `clasp.connect(...)`.
- **The sign-in challenge is made up in the page**, so the proof only shows what Clasp
  returns. On a real site your server issues the challenge and checks the proof with
  `verifySignIn`: see "Verify on your server" in the main README, and the React example
  in `../vite-react`, which does it end to end.
- **The import is pinned** (`https://esm.sh/clasp-connect@x.y.z`). Change that one
  line when you upgrade.
- To pay, the connected account needs test XRP. In Clasp open Settings, tick "Show
  test networks" under Advanced, and choose Testnet; Home then offers a faucet. A
  Xahau account opens with 1 XAH (the main README has the faucet for it).
