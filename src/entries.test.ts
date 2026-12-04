/**
 * What an integrator's compiler sees. Samples of every entry point are compiled under `strict`
 * against the package's own declarations (compile-samples.ts), the way `npm run build` writes them:
 * a signature that drifts, or an entry that stops being exported, fails here and not in an app.
 * The negative samples must FAIL to compile, so a type that quietly loosens is caught as well.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { checkSamples, declarationsOfPackage, type Sample } from "./compile-samples";

let declarations: Map<string, string>;
beforeAll(() => {
  declarations = declarationsOfPackage();
}, 120_000);

const compiles: Sample[] = [
  {
    name: "server: verifySignIn",
    code: `
import { verifySignIn, SignInError, type SignInErrorCode, type VerifiedSignIn } from "clasp-connect/server";
import type { ConnectResult } from "clasp-connect";

export async function login(result: ConnectResult, challenge: string): Promise<VerifiedSignIn> {
  try {
    const { address, publicKey } = await verifySignIn(result, {
      origin: ["https://example.com", "https://www.example.com"],
      challenge,
    });
    return { address, publicKey };
  } catch (e) {
    if (e instanceof SignInError) {
      const why: SignInErrorCode = e.code;
      console.log(why, e.message);
    }
    throw e;
  }
}
export const fromJson = async (body: unknown, challenge: string) =>
  (await verifySignIn(body as ConnectResult, { origin: "https://example.com", challenge })).address;
`,
  },
  {
    name: "react: provider, hook and button",
    jsx: true,
    code: `
import { ClaspProvider, ClaspButton, useClasp, type Clasp, type ClaspStatus } from "clasp-connect/react";
import "clasp-connect/react/styles.css";

function Account() {
  const { address, status, error, signIn, signAndSubmit, sign, disconnect, connect } = useClasp();
  const s: ClaspStatus = status;
  const a: string | null = address;
  const code: string | undefined = error?.code;
  return (
    <ClaspButton
      theme="dark"
      label="Continue with Clasp"
      className="mine"
      onClick={async () => {
        const result = await signIn({ challenge: "abc", network: "testnet" });
        const proof = result.proof;
        await connect({ ledger: "xahau" });
        await signAndSubmit({ network: "testnet", tx: { TransactionType: "Payment", Destination: "r", Amount: "1" } });
        await sign({ ledger: "xahau", network: "testnet", tx: { TransactionType: "Payment", Destination: "r", Amount: "1" } });
        disconnect();
        void [s, a, code, proof];
      }}
    />
  );
}
export const App = () => (
  <ClaspProvider network="testnet" timeoutMs={60_000}>
    <Account />
  </ClaspProvider>
);
export type { Clasp };
`,
  },
  {
    name: "a plain .ts sample keeps TypeScript's own angle-bracket syntax",
    code: `export const a = <string>"x"; export const f = <T>(v: T) => v;`,
  },
  {
    name: "main: the network option, IouAmount and the new exports",
    code: `
import { ClaspConnect, ClaspError, type ClaspConnectOptions, type IouAmount } from "clasp-connect";
const options: ClaspConnectOptions = { network: "testnet" };
const clasp = new ClaspConnect(options);
const amount: IouAmount = { currency: "USD", issuer: "r", value: "1" };
export const pay = () => clasp.signAndSubmit({ tx: { TransactionType: "Payment", Destination: "r", Amount: amount } });
export const isClasp = (e: unknown) => e instanceof ClaspError && e.code === "timeout";
`,
  },
];

const mustNotCompile: Sample[] = [
  {
    name: "server: an origin is required",
    code: `import { verifySignIn } from "clasp-connect/server"; export const x = verifySignIn({ address: "r", publicKey: "ED" }, { challenge: "a" });`,
  },
  {
    name: "server: a SignInError code is one of four",
    code: `import { SignInError } from "clasp-connect/server"; export const x = (e: SignInError) => e.code === "timeout";`,
  },
  {
    name: "react: signIn needs a challenge",
    code: `import { useClasp } from "clasp-connect/react"; export const x = () => useClasp().signIn({ network: "testnet" });`,
  },
  {
    name: "react: the provider's network is mainnet or testnet",
    jsx: true,
    code: `import { ClaspProvider } from "clasp-connect/react"; export const x = <ClaspProvider network="devnet" />;`,
  },
  {
    name: "react: a theme is auto, light or dark",
    jsx: true,
    code: `import { ClaspButton } from "clasp-connect/react"; export const x = <ClaspButton theme="sepia" />;`,
  },
  {
    name: "react: the button's type is fixed",
    jsx: true,
    code: `import { ClaspButton } from "clasp-connect/react"; export const x = <ClaspButton type="submit" />;`,
  },
  {
    name: "main: the default network is mainnet or testnet",
    code: `import { ClaspConnect } from "clasp-connect"; export const x = new ClaspConnect({ network: "devnet" });`,
  },
];

describe("the package's declarations, as an integrator compiles against them", () => {
  it("accept the documented use of every entry point", () => {
    const problems = checkSamples(compiles, declarations);
    expect(problems).toEqual([]);
  });

  it.each(mustNotCompile)("refuse: $name", (sample) => {
    const problems = checkSamples([sample], declarations);
    expect(problems.length).toBeGreaterThan(0);
    // Refused for what it says wrong, not because an entry point could not be found.
    expect(problems.filter((p) => p.message.startsWith("TS2307"))).toEqual([]);
  });

  it("emits a declaration file for every entry in the exports map", () => {
    const names = [...declarations.keys()].map((f) => f.split("/").pop());
    for (const entry of ["index", "server", "react", "wagmi", "rainbowkit", "protocol"]) {
      expect(names, entry).toContain(`${entry}.d.ts`);
    }
  });
});
