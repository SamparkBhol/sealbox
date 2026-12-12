import { get } from "../api";
import bench from "../data/bench.json";
import { useLoad } from "../parts/load";
import { Stamp } from "../parts/ui";
import { Link } from "../router";

const SOURCES = [
  {
    title: "Test cases",
    who: "for prompts, models and agents",
    text: "Your code answers cases it has never seen. Scoring happens against references your team cannot peek at, so nobody tunes to the test by accident.",
  },
  {
    title: "Benchmark runs",
    who: "for training and research",
    text: "Both versions run on the same fresh seeds. Seed luck cancels out and a two point gain stops being a coin toss.",
  },
  {
    title: "Live traffic",
    who: "for features and rollouts",
    text: "Users are split by a feature flag that Sealbox controls. The rollout only grows while every guardrail holds.",
  },
  {
    title: "People",
    who: "for tone, taste and expert calls",
    text: "Reviewers pick between two unlabelled outputs. An AI judge can do most of the work while a sample of human picks keeps it honest.",
  },
];

const PEOPLE = [
  {
    title: "Support and operations leads",
    text: "Review replies in a quiet queue, one key press each. Read the verdict in Teams, Sheets or Salesforce in plain words, with no charts to interpret.",
  },
  {
    title: "Engineers",
    text: "Open a change from a pull request or a Jira issue. A runner feeds fresh cases, and the pipeline gate answers yes or no. Rollout controllers read the same gate.",
  },
  {
    title: "Researchers",
    text: "Error control that survives peeking and many comparisons, intervals that stay valid at every look, and a ledger you can replay offline to recompute every verdict.",
  },
];

const PLACES = [
  ["Jira", "the verdict lands on the issue and can move it"],
  ["Microsoft Teams", "a card in the channel when something is decided"],
  ["Azure DevOps", "a pipeline task that fails on do not ship"],
  ["Salesforce", "the verdict on any record, and reviews inside a Flow"],
  ["Google Sheets", "send rows as cases and pull verdicts into cells"],
  ["Argo Rollouts and Flagger", "promotion waits for the gate"],
  ["OpenFeature", "the traffic split comes from Sealbox"],
  ["OpenTelemetry", "real conversations become test cases"],
  ["Agents over MCP", "an agent can ask whether its own change should ship"],
  ["Cairn", "an autonomous research loop keeps a commit only after it wins on fresh seeds"],
  ["Inspect, LM Evaluation Harness and promptfoo", "existing eval logs become evidence"],
  ["Python and TypeScript", "clients, a command line and offline checks"],
];

const short: Record<string, string> = {
  "single run on reused validation": "Single run on a reused test set",
  "sequential test on reused validation": "Careful statistics on a reused test set",
  sealbox: "Sealbox",
};

function Notebooks() {
  const load = useLoad(() => get<{ projects: { slug: string; project: string; name: string }[] }>("/public").then((r) => r.projects), []);
  if (load.state !== "ready" || !load.data.length) return null;
  return (
    <section id="notebooks">
      <h2>Open notebooks</h2>
      <p>Teams that publish their decisions. Every number on these pages can be checked from the ledger.</p>
      <ul className="ledger">
        {load.data.map((p) => (
          <li key={`${p.slug}/${p.project}`}>
            <span className="idx" />
            <Link href={`/n/${p.slug}/${p.project}`}>{p.name}</Link>
            <span className="muted small">{p.slug}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Home() {
  const rows = Object.entries(bench.summary);
  return (
    <>
      <section className="hero">
        <div>
          <h1>Is this change better, and how soon can we know?</h1>
          <p className="lede">
            Sealbox decides whether a change should ship. Give it test cases, benchmark runs, live traffic or the judgement of your own people. It answers ship, do not ship or
            not proven as soon as the evidence is strong enough, and never on a lucky streak.
          </p>
          <div className="actions">
            <a className="btn primary" href="#watch">
              Watch a team use it
            </a>
            <Link className="btn" href="/signin">
              Start a workspace
            </Link>
          </div>
          <span className="margin-note">free to run, open source, nothing to install</span>
        </div>
        <aside className="sticky example">
          <h3>Ship prompt v13</h3>
          <p className="muted small">Support bot, change 14, against prompt v12</p>
          <ul className="plain">
            <li>shown that correct answers improve, by 23 points</li>
            <li>shown that replies under two seconds get no more than 10 points worse</li>
            <li>shown that Hindi tickets do not get worse</li>
          </ul>
          <p className="small">
            Decided after 192 fresh tickets. <Stamp decision="ship" />
          </p>
        </aside>
      </section>

      <section id="watch">
        <h2>Two minutes with a support team</h2>
        <figure className="frame blue figure video">
          <video controls preload="metadata" poster="/media/walkthrough.jpg" width={1280} height={720}>
            <source src="/media/walkthrough.mp4" type="video/mp4" />
          </video>
          <figcaption>A support lead, an engineer and a researcher make one decision together, from a Jira issue to a signed verdict.</figcaption>
        </figure>
      </section>

      <section>
        <h2>Four kinds of evidence, one answer</h2>
        <p>
          Most teams already have the evidence. What they lack is a rule for when it is enough. Sealbox applies one policy to all of it, a main goal plus guardrails that must
          not break, and keeps checking as evidence arrives.
        </p>
        <div className="notes4">
          {SOURCES.map((s) => (
            <article key={s.title} className="sticky">
              <h3>{s.title}</h3>
              <p className="muted small">{s.who}</p>
              <p>{s.text}</p>
            </article>
          ))}
        </div>
      </section>

      <section>
        <h2>What happens to a change</h2>
        <ol className="steps">
          <li>
            <strong>Propose</strong>
            Name what runs today, up to five things to try, what better means and what must not get worse.
          </li>
          <li>
            <strong>Collect</strong>
            Evidence arrives from runners, users or reviewers. Every piece is written to a ledger the moment it lands.
          </li>
          <li>
            <strong>Decide</strong>
            Each rule keeps a running tally of evidence. A version ships when every rule clears the bar, and stops early when it clearly loses.
          </li>
          <li>
            <strong>Act</strong>
            The verdict reaches Jira, Teams and your pipelines, the feature flag moves, and a signed copy goes to a public transparency log.
          </li>
        </ol>
      </section>

      <section>
        <h2>Built for the people who make the call</h2>
        <div className="cols3">
          {PEOPLE.map((p) => (
            <div key={p.title}>
              <h3>{p.title}</h3>
              <p>{p.text}</p>
            </div>
          ))}
        </div>
      </section>

      <section>
        <h2>Works where you already work</h2>
        <ul className="places">
          {PLACES.map(([name, what]) => (
            <li key={name}>
              <b>{name}</b> {what}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Why a bar matters</h2>
        <p>
          An agent proposed {bench.steps} changes to a forest cover classifier, ten times over. Each rule below decided which changes to keep. The real gain was then measured on
          100,000 rows that no rule ever touched.
        </p>
        <table className="rules bench">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col">Kept</th>
              <th scope="col">Kept but no better</th>
              <th scope="col">Gain it claimed</th>
              <th scope="col">Gain that was real</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([rule, s]) => (
              <tr key={rule} className={rule === "sealbox" ? "passed" : ""}>
                <th scope="row">{short[rule] ?? rule}</th>
                <td>{s.keeps}</td>
                <td className={s.false_keeps ? "bad" : ""}>{s.false_keeps}</td>
                <td>{(s.mean_claimed_gain * 100).toFixed(2)} pts</td>
                <td>{(s.mean_real_gain * 100).toFixed(2)} pts</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="muted small">Averaged over ten runs. The single run kept seven changes that were no better, in half of the runs. Sealbox kept none, and its claims sat closest to the truth.</p>
      </section>

      <section className="split">
        <div>
          <h2>Why you can trust a verdict</h2>
          <ul className="notes">
            <li>Every draw, score and verdict is chained by hash, so editing history breaks the chain.</li>
            <li>Final verdicts are signed and recorded in Sigstore, a public log nobody can rewrite, us included.</li>
            <li>Anyone can recompute a verdict offline from the ledger with the open source Python package.</li>
            <li>Reference answers are encrypted at rest with a key per suite.</li>
            <li>Workspaces can be pinned to the European Union.</li>
            <li>People sign in with passkeys. Machines get keys that can only do what they need.</li>
          </ul>
        </div>
        <div>
          <h2>What it costs</h2>
          <p>
            Sealbox runs on the Cloudflare free plan. Deploy your own copy at no cost, or use this one within the daily limits. The code is open source under the MIT licence.
          </p>
          <div className="actions">
            <Link className="btn" href="/signin">
              Start a workspace
            </Link>
            <a className="btn" href="https://github.com/SamparkBhol/sealbox">
              Read the code
            </a>
          </div>
        </div>
      </section>
      <Notebooks />
    </>
  );
}
