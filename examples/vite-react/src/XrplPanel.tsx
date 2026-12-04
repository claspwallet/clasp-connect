import { useCallback, useEffect, useState } from "react";
import { ClaspError, type ClaspLedger } from "clasp-connect";
import { ClaspButton, useClasp } from "clasp-connect/react";

// Anyone's test address will do; the payment is 1 test XRP (or 1 test XAH on Xahau).
const DESTINATION = "rEzuT5Grm7tyFYP4QqX58pcvfCaJjKzcnG";

const LEDGERS: { id: ClaspLedger; label: string; coin: string; explorer: (hash: string) => string }[] = [
  { id: "xrpl", label: "XRP Ledger", coin: "XRP", explorer: (h) => `https://testnet.xrpl.org/transactions/${h}` },
  { id: "xahau", label: "Xahau", coin: "XAH", explorer: (h) => `https://xahau-testnet.xrplwin.com/tx/${h}` },
];

/**
 * A fresh one-time challenge from "your server" (dev-server.ts). It is fetched BEFORE the
 * click on purpose: the Clasp window can only open from a click, with nothing awaited first.
 */
function useChallenge() {
  const [challenge, setChallenge] = useState<string | null>(null);
  const refresh = useCallback(() => {
    setChallenge(null);
    fetch("/api/challenge")
      .then((res) => res.json())
      .then((body: { challenge: string }) => setChallenge(body.challenge));
  }, []);
  useEffect(refresh, [refresh]);
  return { challenge, refresh };
}

export function XrplPanel() {
  const { address, ledger: connectedLedger, status, error, signIn, signAndSubmit, disconnect } = useClasp();
  const { challenge, refresh } = useChallenge();
  const [pick, setPick] = useState<ClaspLedger>("xrpl");
  const [verified, setVerified] = useState<string | null>(null);
  const [paid, setPaid] = useState<{ hash: string; url: string } | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const ledger = address ? (connectedLedger ?? "xrpl") : pick;
  const info = LEDGERS.find((l) => l.id === ledger)!;
  const busy = status === "connecting" || status === "signing";
  // A closed window is the person's answer, not a problem to report.
  const problem = note ?? (error && error.code !== "user_rejected" ? error.message : null);

  // Sign in. Clasp is called first thing in the click; the challenge was fetched before it.
  const onSignIn = async () => {
    if (!challenge) return;
    setPaid(null);
    setNote(null);
    setVerified(null);
    try {
      const result = await signIn({ challenge, ledger });
      // Hand the result to your server. It checks the proof; the page can't be trusted to.
      const res = await fetch("/api/login", { method: "POST", body: JSON.stringify(result) });
      if (res.ok) setVerified(((await res.json()) as { address: string }).address);
      else setNote("The server did not accept the sign-in.");
    } catch {
      // The failure is already in `error`, and the button says so.
    } finally {
      refresh(); // a challenge works once
    }
  };

  // Pay 1 test coin. Xahau names its ledger and network; the XRP Ledger needs neither
  // here, because <ClaspProvider network="testnet"> already says which network.
  const onPay = async () => {
    if (!address) return;
    setPaid(null);
    setNote(null);
    const tx = { TransactionType: "Payment", Destination: DESTINATION, Amount: "1000000" }; // drops
    try {
      const result =
        ledger === "xahau"
          ? await signAndSubmit({ network: "testnet", ledger: "xahau", address, tx })
          : await signAndSubmit({ address, tx });
      setPaid({ hash: result.hash, url: info.explorer(result.hash) });
    } catch (e) {
      setNote(e instanceof ClaspError ? e.message : String(e));
    }
  };

  const onDisconnect = () => {
    disconnect();
    setVerified(null);
    setPaid(null);
    setNote(null);
  };

  return (
    <section>
      <h2>XRP Ledger and Xahau</h2>
      <p className="dim">
        <code>ClaspProvider</code>, <code>ClaspButton</code> and <code>useClasp</code> from{" "}
        <code>clasp-connect/react</code>. One passkey opens the same <code>r…</code> address on both
        ledgers.
      </p>

      {!address && (
        <div className="seg" role="group" aria-label="Ledger">
          {LEDGERS.map((l) => (
            <button key={l.id} type="button" aria-pressed={pick === l.id} onClick={() => setPick(l.id)}>
              {l.label}
            </button>
          ))}
        </div>
      )}

      <div className="row">
        <ClaspButton onClick={address ? onDisconnect : onSignIn} disabled={!address && !challenge} />
        {address && (
          <button type="button" onClick={onPay} disabled={busy}>
            Pay 1 test {info.coin}
          </button>
        )}
      </div>

      {address && (
        <p>
          {verified ? (
            <>
              Signed in as <code>{verified}</code> on {info.label}. Your server checked the proof.
            </>
          ) : (
            <>
              Connected as <code>{address}</code> on {info.label}, restored from your last visit.
              Nothing has been checked this visit.
            </>
          )}
        </p>
      )}
      {paid && (
        <p>
          Sent. <a href={paid.url}>See it on the explorer</a>
        </p>
      )}
      {problem && <p className="problem">{problem}</p>}

      <p className="dim">
        To try the payment you need test funds. In Clasp open Settings, tick "Show test networks"
        under Advanced, and choose Testnet. For Xahau, an account opens with 1 XAH; the README has the
        faucet.
      </p>
    </section>
  );
}
