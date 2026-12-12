import { useState } from "react";
import { ledger, type Entry } from "../api";
import { Link } from "../router";

const GENESIS = "0".repeat(64);

function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj)
    .sort()
    .filter((k) => obj[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`)
    .join(",")}}`;
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

interface Anchor {
  seq: number;
  head: string;
  logIndex: number;
  ok: boolean;
}

interface Result {
  entries: number;
  broken: number | null;
  anchors: Anchor[];
  kept: number;
  dropped: number;
}

async function check(slug: string, onProgress: (n: number) => void): Promise<Result> {
  const entries: Entry[] = await ledger(slug);
  let prev = GENESIS;
  let broken: number | null = null;
  for (const e of entries) {
    const expected = await sha256Hex(`${prev}\n${canonical({ seq: e.seq, kind: e.kind, at: e.at, body: e.body })}`);
    if (e.prev !== prev || expected !== e.hash) {
      broken = e.seq;
      break;
    }
    prev = e.hash;
    if (e.seq % 50 === 0) onProgress(e.seq);
  }
  const bySeq = new Map(entries.map((e) => [e.seq, e.hash]));
  const anchors = entries
    .filter((e) => e.kind === "ledger.anchored")
    .map((e) => {
      const b = e.body as { seq: number; head: string; logIndex: number };
      return { seq: b.seq, head: b.head, logIndex: b.logIndex, ok: bySeq.get(b.seq) === b.head };
    });
  return {
    entries: entries.length,
    broken,
    anchors,
    kept: entries.filter((e) => e.kind === "candidate.kept").length,
    dropped: entries.filter((e) => e.kind === "candidate.dropped").length,
  };
}

export function VerifyPage({ slug }: { slug: string }) {
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = () => {
    setResult(null);
    setError(null);
    setProgress(0);
    check(slug, setProgress).then(setResult, (e: Error) => setError(e.message)).finally(() => setProgress(null));
  };

  return (
    <section className="split">
      <div>
        <h1>Check the ledger yourself</h1>
        <p className="lede">
          Your browser downloads every entry of <Link href={`/p/${slug}`}>{slug}</Link>, rehashes the chain from the first line and compares each anchored head with
          what the ledger says now. Nothing here trusts the server.
        </p>
        <div className="actions">
          <button className="btn primary" onClick={run} disabled={progress !== null}>
            {progress === null ? "Rehash the chain" : `Rehashing, at entry ${progress}`}
          </button>
        </div>
        {error && <p className="bad">{error}</p>}
        {result && (
          <div className="frame">
            {result.broken === null ? (
              <p className="ok">All {result.entries} entries link up. {result.kept} keeps and {result.dropped} drops are in an unbroken chain.</p>
            ) : (
              <p className="bad">The chain breaks at entry {result.broken}. Something before or at that line was changed after it was written.</p>
            )}
            {result.anchors.length === 0 ? (
              <p className="muted">No anchors yet. Heads are signed into Rekor every half hour.</p>
            ) : (
              <ul className="ledger">
                {result.anchors.map((a) => (
                  <li key={a.logIndex}>
                    <span className="idx">{a.seq}</span>
                    <a href={`https://search.sigstore.dev/?logIndex=${a.logIndex}`}>Rekor entry {a.logIndex}</a>
                    <span className={a.ok ? "ok" : "bad"}>{a.ok ? "matches" : "differs"}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
      <div className="sticky">
        <h3>The full check runs offline</h3>
        <p>The Python package also replays every decision from the revealed scores and confirms each anchor signature against Rekor.</p>
        <pre>
          <code>{`pip install "git+https://github.com/SamparkBhol/sealbox#subdirectory=python"\nsealbox verify ${slug}`}</code>
        </pre>
      </div>
    </section>
  );
}
