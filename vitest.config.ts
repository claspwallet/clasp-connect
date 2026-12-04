import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

/**
 * The package's own test run (`npm test` inside sdk/, which is also all the public mirror has).
 * Inside the Clasp repo the root vitest.config.ts runs these same files. The default environment
 * stays Node: the one file that needs a DOM (react.test.tsx) says so with an
 * `@vitest-environment jsdom` comment. JSX compiles with the automatic runtime, as tsconfig.json
 * sets it for the build.
 *
 * Three tests compare against the wallet's own code (the proof signer, the mark) when the app sits
 * beside this folder. That code imports through the app's `@` alias, so it is given here only
 * when the app is there; the public mirror has neither the app nor the alias.
 */
const app = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  oxc: { jsx: { runtime: "automatic" } },
  resolve: { alias: existsSync(`${app}lib/proof.ts`) ? { "@": app.replace(/\/$/, "") } : {} },
  test: { include: ["src/**/*.test.{ts,tsx}"] },
});
