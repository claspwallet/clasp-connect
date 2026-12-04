/**
 * The RainbowKit compatibility pin. The type-only import is erased at
 * runtime — node never loads RainbowKit's React/CSS — but `npm run
 * typecheck` compiles the assignment below against the real
 * @rainbow-me/rainbowkit 2.2.x Wallet type, which is the whole point:
 * claspWallet() must satisfy their shape without depending on their package.
 */
import { describe, expect, it } from "vitest";
import type { Wallet, WalletDetailsParams, WalletList } from "@rainbow-me/rainbowkit";
import { claspWallet } from "./rainbowkit";

// The compile-time pin: if RainbowKit's Wallet shape drifts away from the
// descriptor, typecheck fails here rather than in an integrator's app.
const rkCompat: Wallet = claspWallet();
void rkCompat;

// The pin that matters to an integrator: `wallets: [claspWallet]` is how the README, and
// RainbowKit's own docs, add a wallet. RainbowKit does not export its `CreateWalletFn`,
// but `wallets` is an array of it. A parameter type that shares no property with what
// RainbowKit passes is refused here (TS2322; that was 0.4.0), and `wallets: [claspWallet]`
// then fails to compile under `strict`.
type CreateWalletFn = WalletList[number]["wallets"][number];
const create: CreateWalletFn = claspWallet;
const list: WalletList = [{ groupName: "Recommended", wallets: [claspWallet] }];
void create;
void list;

// And it stays typed for the one option it has.
claspWallet({ timeoutMs: 60_000 });
// @ts-expect-error timeoutMs is a number
claspWallet({ timeoutMs: "slow" });
// @ts-expect-error there is no such option: the wallet URL is deliberately not one
claspWallet({ walletUrl: "https://example.com" });

describe("claspWallet", () => {
  it("is a website wallet: installed, named, waxed", () => {
    const w = claspWallet();
    expect(w.installed).toBe(true);
    expect(w.id).toBe("clasp");
    expect(w.name).toBe("Clasp");
    expect(w.iconBackground).toBe("#CE1A56");
    expect(w.iconUrl).toBe("https://claspwallet.com/icon.svg");
  });

  it("accepts what RainbowKit passes it, and reads nothing from it", () => {
    const w = claspWallet({ projectId: "abc", walletConnectParameters: { metadata: { name: "x" } } });
    expect(w.id).toBe("clasp");
  });

  it("carries RainbowKit's walletDetails through to the connector", () => {
    const w = claspWallet();
    const details = {
      rkDetails: { isRainbowKitConnector: true },
    } as unknown as WalletDetailsParams;
    const create = w.createConnector(details);
    const connector = create({
      chains: [
        {
          id: 1449000,
          name: "XRPL EVM Testnet",
          nativeCurrency: { decimals: 18, name: "XRP", symbol: "XRP" },
          rpcUrls: { default: { http: ["https://rpc.testnet.xrplevm.org"] } },
        },
      ],
      emitter: { uid: "t", emit: () => {} },
      storage: null,
    } as unknown as Parameters<typeof create>[0]);
    expect(connector.id).toBe("clasp");
    expect(
      (connector as unknown as { rkDetails: { isRainbowKitConnector: boolean } })
        .rkDetails,
    ).toEqual({ isRainbowKitConnector: true });
  });
});
