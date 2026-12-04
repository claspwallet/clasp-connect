import { createConfig, http } from "wagmi";
import { claspConnector, xrplevm, xrplevmTestnet } from "clasp-connect/wagmi";

// The whole Clasp integration for wagmi is the last line. Testnet comes first, so
// connect() uses it unless you name another chain.
export const config = createConfig({
  chains: [xrplevmTestnet, xrplevm],
  transports: { [xrplevmTestnet.id]: http(), [xrplevm.id]: http() },
  connectors: [claspConnector()],
});
