/**
 * wagmi's `CreateConnectorFn`, found from wherever this package is installed. A declaration file written by
 * hand, and copied into dist/ by the build, because tsc drops the two `@ts-ignore`s from what it emits.
 * Types only: neither import below is a dependency, and nothing here exists at runtime.
 *
 * The connector must carry the type the app's own `createConfig` checks against. A React app has `wagmi`,
 * and npm nests wagmi 3's `@wagmi/core` inside it, where a file in clasp-connect cannot see it: in 0.6.0
 * every type from that import was `any` in a clean wagmi 3 project. An app on `@wagmi/core` alone has no
 * `wagmi`. So: wagmi's type when `wagmi` resolves, else `@wagmi/core`'s, else `any`.
 */
/* eslint-disable @typescript-eslint/ban-ts-comment -- each import fails in some apps and not in others, so
   only @ts-ignore fits: @ts-expect-error would be an error wherever the import resolves. */
// @ts-ignore -- absent in an app that uses @wagmi/core without wagmi
import type { CreateConnectorFn as FromWagmi } from "wagmi";
// @ts-ignore -- absent where npm nests it inside wagmi (wagmi 3)
import type { CreateConnectorFn as FromCore } from "@wagmi/core";

// An import that doesn't resolve is `any`, and only `any` takes `unknown`. Test the bare import: passed through
// a helper type, an unresolved one turns the whole answer into `any`.
export type CreateConnectorFn<provider = unknown> = unknown extends FromWagmi
  ? FromCore<provider>
  : FromWagmi<provider>;
