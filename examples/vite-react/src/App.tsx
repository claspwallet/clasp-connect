import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ClaspProvider } from "clasp-connect/react";
import "clasp-connect/react/styles.css";
import { WagmiProvider } from "wagmi";
import { EvmPanel } from "./EvmPanel";
import { XrplPanel } from "./XrplPanel";
import { config } from "./wagmi";

const queryClient = new QueryClient();

export function App() {
  return (
    // network="testnet" is play money: every call below that names no network uses it.
    <ClaspProvider network="testnet">
      <WagmiProvider config={config}>
        <QueryClientProvider client={queryClient}>
          <main>
            <h1>Clasp with React</h1>
            <p className="dim">
              Two ways in, one passkey. Everything runs on testnet, which is play money.
              Each button opens the Clasp window, where you review the request and
              touch your passkey.
            </p>
            <XrplPanel />
            <EvmPanel />
          </main>
        </QueryClientProvider>
      </WagmiProvider>
    </ClaspProvider>
  );
}
