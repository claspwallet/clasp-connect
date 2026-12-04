// @vitest-environment jsdom
/**
 * The examples under sdk/examples/ are what a new integrator copies first, so they are held to
 * a few plain rules. Whether their code compiles is docs-compile.test.ts's job; this file checks
 * the things a compiler can't: that the HTML example is one self-contained page that a static
 * host can serve, that it can't spend real money, that its pinned version is not stale, and
 * that the React example wires the package the way the README says.
 *
 * It reads files and parses HTML; it opens nothing and fetches nothing.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SDK_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const HTML = join(SDK_DIR, "examples", "html", "index.html");
const REACT = join(SDK_DIR, "examples", "vite-react");
const pkg = JSON.parse(readFileSync(join(SDK_DIR, "package.json"), "utf8")) as { version: string };

/** `1.2.3` as numbers, so 0.10.0 is newer than 0.9.0. */
function parts(version: string): number[] {
  return version.split(".").map((n) => Number.parseInt(n, 10));
}
function atLeast(version: string, floor: string): boolean {
  const [a, b] = [parts(version), parts(floor)];
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return true;
}

describe("examples/html/index.html", () => {
  const source = readFileSync(HTML, "utf8");
  // Parsed, never run: DOMParser does not execute the page's module script.
  const doc = new DOMParser().parseFromString(source, "text/html");
  const scripts = [...doc.querySelectorAll("script")];

  it("is one page: a single module script, and nothing else to load", () => {
    expect(scripts).toHaveLength(1);
    expect(scripts[0].getAttribute("type")).toBe("module");
    expect(scripts[0].getAttribute("src")).toBeNull();
    // No stylesheet, image or script to fetch: everything is inline, so a static host serves it whole.
    expect(doc.querySelectorAll("link[href], img[src], iframe[src], script[src]")).toHaveLength(0);
    expect(doc.querySelector("style")).not.toBeNull();
  });

  it("is a readable page on a phone", () => {
    expect(doc.documentElement.getAttribute("lang")).toBe("en");
    expect(doc.querySelector('meta[name="viewport"]')?.getAttribute("content")).toContain("width=device-width");
    expect(doc.title).not.toBe("");
    expect(doc.querySelectorAll("h1")).toHaveLength(1);
  });

  it("imports the package from esm.sh at a pinned version that is not older than this one", () => {
    const text = scripts[0].textContent ?? "";
    const imports = [...text.matchAll(/from\s+"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
    expect(imports).toHaveLength(1);
    const pinned = /^https:\/\/esm\.sh\/clasp-connect@(\d+\.\d+\.\d+)$/.exec(imports[0])?.[1];
    expect(pinned, `the import is ${imports[0]}`).toBeDefined();
    // The page is the public playground: a pin older than the package would run last release's SDK.
    // Bump the one line in examples/html/index.html when the package's version moves past it.
    expect(
      atLeast(pinned!, pkg.version),
      `examples/html/index.html pins clasp-connect@${pinned}, behind sdk/package.json's ${pkg.version}: bump the import`,
    ).toBe(true);
  });

  it("only touches elements that exist", () => {
    const text = scripts[0].textContent ?? "";
    const ids = [...text.matchAll(/getElementById\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(ids.length).toBeGreaterThanOrEqual(4);
    for (const id of ids) expect(doc.getElementById(id), `#${id}`).not.toBeNull();
  });

  it("names the testnet once, on the client, and cannot reach mainnet", () => {
    expect(source).toContain('new ClaspConnect({ network: "testnet" })');
    expect(source.toLowerCase()).not.toContain("mainnet");
  });

  it("shows the four things the example is for: connect, sign in, pay, Xahau", () => {
    const text = scripts[0].textContent ?? "";
    expect(text).toContain("clasp.connect()");
    expect(text).toMatch(/clasp\.connect\(\{\s*challenge/);
    expect(text).toContain("clasp.signAndSubmit(");
    expect(text).toContain('ledger: "xahau"');
    // The SDK checks the Xahau answer itself since 0.6.0; the page must not teach a check of its own.
    expect(text).not.toContain('ledger !== "xahau"');
  });
});

describe("examples/vite-react", () => {
  const read = (file: string) => readFileSync(join(REACT, file), "utf8");
  const manifest = JSON.parse(read("package.json")) as {
    dependencies: Record<string, string>;
    scripts: Record<string, string>;
  };

  it("runs the package beside it, and says how to start", () => {
    expect(manifest.dependencies["clasp-connect"]).toBe("file:../..");
    for (const script of ["dev", "build", "preview", "typecheck"]) expect(manifest.scripts[script]).toBeDefined();
    // `npm install && npm run dev` from a fresh clone builds the package it points at first.
    expect(manifest.scripts.predev).toContain("build-sdk.mjs");
    expect(manifest.scripts.prebuild).toContain("build-sdk.mjs");
    expect(existsSync(join(SDK_DIR, "examples", "build-sdk.mjs"))).toBe(true);
  });

  it("sets the test network once, on the provider, and uses all three entry points", () => {
    const app = read("src/App.tsx");
    expect(app).toContain('<ClaspProvider network="testnet">');
    expect(app).toContain('from "clasp-connect/react"');
    expect(app).toContain('import "clasp-connect/react/styles.css"');
    expect(read("src/wagmi.ts")).toContain("claspConnector()");
    expect(read("dev-server.ts")).toContain('from "clasp-connect/server"');
  });

  it("can't reach mainnet by accident", () => {
    for (const file of ["src/App.tsx", "src/XrplPanel.tsx", "src/EvmPanel.tsx", "src/wagmi.ts"]) {
      expect(read(file).replace(/\/\/.*$/gm, "").toLowerCase(), file).not.toContain('"mainnet"');
    }
  });

  it("checks sign-ins on the server with a one-use challenge cookie, never one the page made up", () => {
    const server = read("dev-server.ts");
    expect(server).toContain("HttpOnly");
    expect(server).toContain("verifySignIn(");
    expect(server).toContain("Max-Age=0");
    expect(read("src/XrplPanel.tsx")).not.toMatch(/challenge:\s*crypto\.randomUUID/);
  });
});

describe("each example's README", () => {
  it("gives the commands that run it", () => {
    const html = readFileSync(join(SDK_DIR, "examples", "html", "README.md"), "utf8");
    expect(html).toContain("cd examples/html");
    expect(html).toContain("npm start");
    const react = readFileSync(join(REACT, "README.md"), "utf8");
    for (const line of ["cd examples/vite-react", "npm install", "npm run dev"]) expect(react).toContain(line);
    expect(react).toContain("http://localhost:5173");
  });

  it("starts the HTML example from its own package.json", () => {
    const manifest = JSON.parse(readFileSync(join(SDK_DIR, "examples", "html", "package.json"), "utf8")) as {
      scripts: Record<string, string>;
      dependencies: Record<string, string>;
    };
    expect(manifest.scripts.start).toContain("serve");
    expect(manifest.dependencies["clasp-connect"]).toBe("file:../..");
  });
});
