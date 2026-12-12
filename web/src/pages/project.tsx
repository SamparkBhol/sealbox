import { pct, summary, times, type Candidate } from "../api";
import { useLoad } from "../parts/load";
import { Link } from "../router";

export function Stamp({ c }: { c: Candidate }) {
  return <span className={`stamp ${c.status}`}>{c.status === "open" ? "still scoring" : c.status}</span>;
}

export function ProjectPage({ slug }: { slug: string }) {
  const load = useLoad(() => summary(slug), [slug]);
  if (load.state === "loading") return <p className="empty">turning to the page…</p>;
  if (load.state === "error") return <p className="bad">{load.message}</p>;
  const s = load.data;
  const kept = s.candidates.filter((c) => c.status === "kept" && c.index > 0).length;
  const dropped = s.candidates.filter((c) => c.status === "dropped").length;

  return (
    <>
      <section>
        <h1>{s.project.name}</h1>
        <p className="lede">
          {s.project.kind === "labels" ? "Scored on sealed labels drawn fresh for every batch." : "Scored by a trusted runner on seeds issued fresh for every batch."} Error
          rate {s.config.alpha} across up to {s.config.horizon} candidates, {s.config.batch} examples per batch, at most {s.config.cap.toLocaleString("en")} per candidate.
        </p>
        <div className="facts">
          <div>
            <b>{s.candidates.length - 1}</b>
            candidates committed
          </div>
          <div>
            <b>{kept}</b>
            kept, {dropped} dropped
          </div>
          <div>
            <b>{s.pool.unspent.toLocaleString("en")}</b>
            fresh labels left of {s.pool.total.toLocaleString("en")}
          </div>
          <div>
            <b>{s.anchor ? `#${s.anchor.seq}` : "none yet"}</b>
            {s.anchor ? (
              <a href={`https://search.sigstore.dev/?logIndex=${s.anchor.logIndex}`}>last anchor in Rekor</a>
            ) : (
              "anchor in Rekor"
            )}
          </div>
        </div>
        <div className="actions">
          <Link className="btn primary" href={`/verify/${slug}`}>
            Check this ledger yourself
          </Link>
        </div>
      </section>

      <section>
        <h2>Candidates</h2>
        <ul className="ledger">
          {[...s.candidates].reverse().map((c) => (
            <li key={c.index}>
              <span className="idx">{c.index}</span>
              <span>
                <Link href={`/p/${slug}/c/${c.index}`}>{c.name}</Link>
                <span className="muted">
                  {" "}
                  {c.index === 0
                    ? "baseline"
                    : `claimed ${c.claim === null ? "nothing" : pct(c.claim)}, measured ${pct(c.effect)} on ${c.samples.toLocaleString("en")} labels, evidence ${times(c.eValue)}`}
                </span>
              </span>
              <Stamp c={c} />
            </li>
          ))}
        </ul>
      </section>
    </>
  );
}
