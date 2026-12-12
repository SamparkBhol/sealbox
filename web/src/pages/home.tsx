import { publicProjects } from "../api";
import bench from "../data/bench.json";
import { ClaimChart } from "../parts/charts";
import { useLoad } from "../parts/load";
import { Link } from "../router";

const short: Record<string, string> = {
  "single run on reused validation": "single run",
  "sequential test on reused validation": "sequential, reused set",
  sealbox: "sealbox",
};

export function Home() {
  const projects = useLoad(publicProjects, []);
  const rules = Object.entries(bench.summary).map(([rule, s]) => ({ rule: short[rule] ?? rule, claimed: s.mean_claimed_gain, real: s.mean_real_gain }));
  const naive = bench.summary["single run on reused validation"];
  const sealed = bench.summary.sealbox;

  return (
    <>
      <section className="hero">
        <div>
          <h1>Your agent says it got better. Make it prove that on labels it has never seen.</h1>
          <p className="lede">
            Sealbox holds the test set for autonomous research loops. The agent commits to its predictions first, then the service draws fresh sealed labels, scores the
            change against its parent and keeps it only when the evidence clears a bar that controls false discoveries across the whole run.
          </p>
          <div className="actions">
            <Link className="btn primary" href="/connect">
              Connect an agent
            </Link>
            <a className="btn" href="#notebooks">
              Read a live notebook
            </a>
          </div>
          <span className="margin-note">no peeking, no reruns, no quiet retries</span>
        </div>
        <figure className="frame blue figure">
          <ClaimChart rules={rules} />
          <figcaption>
            <span className="legend">
              <i className="swatch" /> what the loop reported
              <i className="swatch hatched" /> what held up on 100,000 untouched rows
            </span>
            {bench.steps} proposals per run on covertype, {naive.replications} runs per rule. Single run kept {naive.keeps} changes, {naive.false_keeps} of them no better
            on held out rows. Sealbox kept {sealed.keeps}, none of them false, and its claims came closest to the truth.
          </figcaption>
        </figure>
      </section>

      <section>
        <h2>How one decision is made</h2>
        <ol className="steps">
          <li>
            <strong>Commit</strong>
            The agent predicts the whole sealed pool and sends only a Merkle root of those predictions, with the gain it claims.
          </li>
          <li>
            <strong>Draw</strong>
            The service picks a batch of examples nobody has scored before and marks them spent for good.
          </li>
          <li>
            <strong>Reveal</strong>
            The agent opens its predictions for that batch, and its parent's, with Merkle proofs. A prediction that does not match the root is refused.
          </li>
          <li>
            <strong>Bet</strong>
            Each paired score difference moves a betting e process and narrows an interval for the true gain.
          </li>
          <li>
            <strong>Decide</strong>
            Keep when the e value passes the online e BH bar and the interval sits above zero. Drop when the interval falls to zero or the allowance runs out.
          </li>
          <li>
            <strong>Anchor</strong>
            Every step lands in a hash chained ledger whose head is signed into Sigstore Rekor every half hour.
          </li>
        </ol>
      </section>

      <section id="notebooks">
        <h2>Live notebooks</h2>
        {projects.state === "loading" && <p className="empty">opening the drawer…</p>}
        {projects.state === "error" && <p className="bad">Could not list notebooks. {projects.message}</p>}
        {projects.state === "ready" && projects.data.length === 0 && <p className="empty">No public notebooks yet. Make one with the CLI and pass --public.</p>}
        {projects.state === "ready" && projects.data.length > 0 && (
          <ul className="ledger">
            {projects.data.map((p, i) => (
              <li key={p.id}>
                <span className="idx">{i + 1}</span>
                <Link href={`/p/${p.slug}`}>{p.name}</Link>
                <span className="muted">{p.kind === "labels" ? "sealed labels" : "fresh seeds"}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="split">
        <div className="sticky">
          <h3>Why this exists</h3>
          <p>
            Agents that tune against one fixed validation set keep changes that only fit its noise. Jalaian and Dasari found single run acceptance kept about half of
            changes that did nothing. A sequential test on the same set fixes the noise but not the reuse.
          </p>
        </div>
        <ul className="notes">
          <li>Waudby Smith and Ramdas, estimating means of bounded random variables by betting, 2023.</li>
          <li>Xu and Ramdas, online multiple testing with e values, AISTATS 2024.</li>
          <li>Fischer and Ramdas, an online generalization of the e BH procedure, 2024.</li>
          <li>Dwork and colleagues, the reusable holdout, Science 2015.</li>
          <li>Blum and Hardt, the ladder, ICML 2015.</li>
          <li>Jalaian and Dasari, your research loop is measuring noise, NeurIPS 2026.</li>
        </ul>
      </section>
    </>
  );
}
