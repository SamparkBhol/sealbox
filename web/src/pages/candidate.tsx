import { ledger, pct, summary, times } from "../api";
import { EvidenceChart, IntervalChart, type EvidencePoint } from "../parts/charts";
import { useLoad } from "../parts/load";
import { Link } from "../router";
import { Stamp } from "./project";

async function fetchCandidate(slug: string, index: number) {
  const [s, entries] = await Promise.all([summary(slug), ledger(slug)]);
  const c = s.candidates.find((x) => x.index === index);
  if (!c) throw new Error(`Candidate ${index} is not in this notebook.`);
  const points: EvidencePoint[] = entries
    .filter((e) => e.kind === "evidence.updated" && e.body.index === index)
    .map((e) => {
      const b = e.body as { samples: number; eValue: number; interval: { low: number; high: number } };
      return { n: b.samples, e: b.eValue, low: b.interval.low, high: b.interval.high };
    });
  const parent = c.parent === null ? null : s.candidates.find((x) => x.index === c.parent) ?? null;
  return { s, c, points, parent };
}

export function CandidatePage({ slug, index }: { slug: string; index: number }) {
  const load = useLoad(() => fetchCandidate(slug, index), [slug, index]);
  if (load.state === "loading") return <p className="empty">finding the entry…</p>;
  if (load.state === "error") return <p className="bad">{load.message}</p>;
  const { s, c, points, parent } = load.data;

  if (c.index === 0)
    return (
      <section>
        <h1>{c.name}</h1>
        <p className="lede">The baseline is kept without a test. Every later candidate has to beat whatever is kept at the time it is committed.</p>
        <p className="muted">Commitment {c.commitment}</p>
      </section>
    );

  const verdict =
    c.status === "kept"
      ? `Kept after ${c.samples.toLocaleString("en")} fresh labels. The evidence reached ${times(c.eValue)} against a bar of ${times(c.threshold ?? Infinity)}, and the interval for the gain stayed above zero.`
      : c.status === "dropped"
        ? c.interval.high <= 0
          ? `Dropped early. The interval for the gain fell to zero or below after ${c.samples.toLocaleString("en")} labels, so more labels could not have saved it.`
          : `Dropped after spending its allowance of ${c.samples.toLocaleString("en")} labels without clearing the bar.`
        : `Still scoring. ${c.samples.toLocaleString("en")} labels so far.`;

  return (
    <>
      <section className="hero">
        <div>
          <p className="margin-note">
            <Link href={`/p/${slug}`}>{s.project.name}</Link>, candidate {c.index}
          </p>
          <h1>{c.name}</h1>
          <p className="lede">{verdict}</p>
          <div className="facts">
            <div>
              <b>{c.claim === null ? "none" : pct(c.claim)}</b>
              what the agent claimed
            </div>
            <div>
              <b>{pct(c.effect)}</b>
              measured on fresh labels
            </div>
            <div>
              <b>
                {pct(c.interval.low)} to {pct(c.interval.high)}
              </b>
              where the true gain lies, {Math.round((1 - s.config.alpha) * 100)}% for all time
            </div>
            <div>
              <b>
                <Stamp c={c} />
              </b>
              {parent ? (
                <>
                  against <Link href={`/p/${slug}/c/${parent.index}`}>{parent.name}</Link>
                </>
              ) : (
                "no parent"
              )}
            </div>
          </div>
        </div>
        <div className="frame">
          <EvidenceChart points={points} threshold={c.threshold} label={`Evidence for ${c.name} rising toward the keep bar`} />
        </div>
      </section>
      <section className="split">
        <div className="frame blue">
          <IntervalChart points={points} claim={c.claim} />
        </div>
        <div>
          <h2>Reading the two charts</h2>
          <p>
            The pencil line is the wealth of a bettor who wagers that this candidate beats its parent, one sealed label at a time. Under no real gain that wealth
            stays below the red bar with probability at least {1 - s.config.alpha}, however long it is watched.
          </p>
          <p>
            The hatched band is a confidence sequence for the gain. It is valid at every batch at once, so stopping as soon as it looks good is allowed. The yellow
            stroke is the claim the agent made before any label was drawn.
          </p>
          <p className="muted">Commitment {c.commitment}</p>
        </div>
      </section>
    </>
  );
}
