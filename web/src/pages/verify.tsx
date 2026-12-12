import { useEffect, useState } from "react";
import { get, ledger, type Attestation, type Entry } from "../api";
import { checkChain, checkSignature, decodePayload, sha256Hex } from "../parts/proof";
import { Snippet } from "../parts/ui";

type Check = { label: string; state: "pending" | "ok" | "bad" | "skip"; note?: string };

async function run(att: Attestation, entries: Entry[] | null, onStep: (checks: Check[]) => void) {
  const checks: Check[] = [
    { label: "Signed by the Sealbox key published at /v1/anchor-key", state: "pending" },
    { label: "The signed text is the verdict shown below", state: "pending" },
    { label: "Every ledger step links to the one before it", state: "pending" },
    { label: "The verdict points at a step that exists in that ledger", state: "pending" },
    { label: "The verdict is recorded in the public Sigstore log", state: "pending" },
  ];
  const set = (i: number, state: Check["state"], note?: string) => {
    checks[i] = { ...checks[i], state, note };
    onStep([...checks]);
  };
  onStep([...checks]);
  const published = await fetch("/v1/anchor-key").then((r) => (r.ok ? r.text() : ""));
  const pem = published || att.publicKey;
  try {
    set(0, (await checkSignature(att, pem)) ? "ok" : "bad", published ? undefined : "Could not fetch the published key, used the one in the file");
  } catch (err) {
    set(0, "bad", (err as Error).message);
  }
  const payload = decodePayload(att);
  set(1, JSON.stringify(payload) === JSON.stringify(att.statement) ? "ok" : "bad");
  const head = (att.statement.predicate as { ledger?: { seq: number; hash: string } | null })?.ledger ?? null;
  if (entries) {
    const chain = await checkChain(entries);
    set(2, chain.ok ? "ok" : "bad", chain.ok ? `${entries.length} steps` : `breaks at step ${chain.at}`);
    const hit = head ? entries.find((e) => e.seq === head.seq) : null;
    set(3, hit && hit.hash === head!.hash ? "ok" : "bad", head ? `step ${head.seq}` : "no ledger head in the verdict");
  } else {
    set(2, "skip", "Paste mode has no ledger");
    set(3, "skip");
  }
  if (att.rekor) {
    const digest = await sha256Hex(`sealbox-verdict:${JSON.stringify(att.statement)}`);
    const receipt = att.rekor as unknown as { digest?: string; logIndex: number };
    set(4, !receipt.digest || receipt.digest === digest ? "ok" : "bad", `entry ${receipt.logIndex}`);
  } else set(4, "skip", "Anchored once every version is decided");
}

export function VerifyPage() {
  const q = new URLSearchParams(window.location.search);
  const ws = q.get("w");
  const change = q.get("c");
  const isPublic = q.get("public") === "1";
  const [checks, setChecks] = useState<Check[]>([]);
  const [att, setAtt] = useState<Attestation | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ws || !change) return;
    const base = isPublic ? `/public/${ws}/changes/${change}` : `/w/${ws}/changes/${change}`;
    Promise.all([get<Attestation>(`${base}/attestation`), ledger(`${base}/ledger`)])
      .then(async ([a, entries]) => {
        setAtt(a);
        await run(a, entries, setChecks);
      })
      .catch((err: Error) => setError(err.message));
  }, [ws, change, isPublic]);

  const pasted = async () => {
    setError(null);
    try {
      const a = JSON.parse(text) as Attestation;
      setAtt(a);
      await run(a, null, setChecks);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const arms = ((att?.statement.predicate as { arms?: { name: string; decision: string; reasons: string[] }[] })?.arms ?? []) as { name: string; decision: string; reasons: string[] }[];
  const rekor = att?.rekor as { logIndex: number } | null | undefined;

  return (
    <>
      <section>
        <h1>Check a verdict</h1>
        <p className="lede">Everything below runs in your browser. Nothing here trusts the server beyond the files it hands over.</p>
        {!ws && (
          <div className="form">
            <textarea className="paste" rows={6} value={text} onChange={(e) => setText(e.target.value)} placeholder="Paste an attestation file" aria-label="Attestation" />
            <button className="btn" onClick={() => void pasted()}>
              Check it
            </button>
          </div>
        )}
        {error && <p className="error">{error}</p>}
      </section>
      {checks.length > 0 && (
        <section className="split">
          <div>
            <ol className="checks">
              {checks.map((c) => (
                <li key={c.label} className={c.state}>
                  <span className="mark" aria-hidden="true">
                    {c.state === "ok" ? "✓" : c.state === "bad" ? "✗" : c.state === "skip" ? "–" : "…"}
                  </span>
                  <span>
                    {c.label}
                    {c.note && <span className="muted small"> {c.note}</span>}
                  </span>
                </li>
              ))}
            </ol>
            {rekor && (
              <p>
                <a href={`https://search.sigstore.dev/?logIndex=${rekor.logIndex}`}>Open the Sigstore entry</a>
              </p>
            )}
          </div>
          <aside className="sticky">
            <h3>What was signed</h3>
            {arms.map((a) => (
              <div key={a.name}>
                <p>
                  <b>{a.name}</b> {a.decision}
                </p>
                <ul className="plain">
                  {a.reasons.map((r) => (
                    <li key={r}>{r}</li>
                  ))}
                </ul>
              </div>
            ))}
          </aside>
        </section>
      )}
      <section>
        <h2>Recompute it yourself</h2>
        <p>The Python package replays the ledger and reruns the statistics, so you can reach the same verdict without us.</p>
        <Snippet label="offline check" code={`pip install "sealbox[verify] @ git+https://github.com/SamparkBhol/sealbox#subdirectory=python"\n${isPublic ? `sealbox verify ${change ?? "<change>"} --public ${ws ?? "<workspace>"}` : `sealbox -w ${ws ?? "<workspace>"} verify ${change ?? "<change>"}`}`} />
      </section>
    </>
  );
}
