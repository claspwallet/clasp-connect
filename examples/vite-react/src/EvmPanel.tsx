import { xrplevmTestnet } from "clasp-connect/wagmi";
import { parseEther } from "viem";
import { useAccount, useConnect, useConnectors, useDisconnect, useSendTransaction, useSignMessage } from "wagmi";

export function EvmPanel() {
  const { address } = useAccount();
  const clasp = useConnectors().find((c) => c.id === "clasp");
  const { connect, isPending: connecting, error: connectError } = useConnect();
  const { disconnect } = useDisconnect();
  const { signMessage, data: signature, isPending: signing, error: signError } = useSignMessage();
  const { sendTransaction, data: hash, isPending: sending, error: sendError } = useSendTransaction();
  const problem = connectError ?? signError ?? sendError;
  const explorer = xrplevmTestnet.blockExplorers?.default.url;

  return (
    <section>
      <h2>XRPL EVM</h2>
      <p className="dim">
        wagmi, with <code>claspConnector()</code> from <code>clasp-connect/wagmi</code>. Reads,
        signing and sending are ordinary wagmi hooks.
      </p>

      {!address ? (
        <div className="row">
          {/* From a click, on the test chain: this opens the Clasp window. */}
          <button
            type="button"
            className="primary"
            disabled={!clasp || connecting}
            onClick={() => clasp && connect({ connector: clasp, chainId: xrplevmTestnet.id })}
          >
            Connect on XRPL EVM
          </button>
        </div>
      ) : (
        <>
          <p>
            Connected as <code>{address}</code> on {xrplevmTestnet.name}.
          </p>
          <div className="row">
            <button
              type="button"
              disabled={signing}
              onClick={() => signMessage({ message: "Hello from the Clasp example" })}
            >
              Sign a message
            </button>
            <button
              type="button"
              disabled={sending}
              onClick={() => sendTransaction({ to: address, value: parseEther("0.001") })}
            >
              Send 0.001 test XRP to yourself
            </button>
            <button type="button" onClick={() => disconnect()}>
              Disconnect
            </button>
          </div>
        </>
      )}

      {signature && (
        <p className="wrap">
          Signature: <code>{signature}</code>
        </p>
      )}
      {hash && (
        <p>
          Sent.{" "}
          {explorer ? <a href={`${explorer}/tx/${hash}`}>See it on the explorer</a> : <code>{hash}</code>}
        </p>
      )}
      {problem && <p className="problem">{problem.message}</p>}

      <p className="dim">
        Test XRP for XRPL EVM comes from the faucet on Clasp's Home, once you have chosen Testnet under
        "XRPL EVM network" in Settings.
      </p>
    </section>
  );
}
