import { useEffect, useMemo, useState } from "react";
import { ago, get, ledger, post, times, type Arm, type Change, type Entry, type Metric, type RuleView, type Trace } from "../api";
import { ARM_COLORS, EvidenceChart, IntervalRow } from "../parts/charts";
import { Problem, Snippet, Stamp, points, useAction } from "../parts/ui";
import { Link } from "../router";

const HEADLINE: Record<string, (name: string) => string> = {
  ship: (n) => `Ship ${n}`,
  reject: (n) => `Do not ship ${n}`,
  hold: (n) => `${n} is not proven`,
  running: (n) => `Still deciding ${n}`,
};

function ruleLabel(rule: RuleView, metrics: Metric[]): string {
  const m = metrics.find((x) => x.key === rule.metric);
  const name = m?.label ?? rule.metric;
  const where = rule.slice ? ` on ${rule.slice.replace(/^[a-z]+:/, "")}` : "";
  return rule.test === "superiority" ? `${name}${where} improves` : `${name}${where} gets no more than ${(rule.margin * 100).toFixed(1).replace(/\.0$/, "")} points worse`;
}

function useChange(base: string) {
  const [change, setChange] = useState<Change | null>(null);
  const [trace, setTrace] = useState<Trace>({});
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    Promise.all([get<{ change: Change }>(base), get<{ trace: Trace }>(`${base}/trace`)]).then(
      ([c, t]) => {
        if (!live) return;
        setChange(c.change);
        setTrace(t.trace);
        setError(null);
      },
      (err: Error) => live && setError(err.message),
    );
    return () => {
      live = false;
    };
  }, [base, tick]);
  useEffect(() => {
    if (change?.status !== "running") return;
    const t = setInterval(() => setTick((n) => n + 1), 6000);
    return () => clearInterval(t);
  }, [change?.status]);
  return { change, trace, error, reload: () => setTick((n) => n + 1), setChange };
}

function ArmCard({ arm, color, metrics }: { arm: Arm; color: string; metrics: Metric[] }) {
  const v = arm.verdict;
  return (
    <article className={`verdict ${arm.decision}`}>
      <header>
        <h3 style={{ color }}>{HEADLINE[arm.decision](arm.name)}</h3>
        <Stamp decision={arm.decision} />
      </header>
      {v && v.reasons.length > 0 && (
        <ul className="reasons">
          {v.reasons.map((r) => (
            <li key={r}>{r}</li>
          ))}
        </ul>
      )}
      {v && (
        <table className="rules">
          <thead>
            <tr>
              <th scope="col">Rule</th>
              <th scope="col">Seen</th>
              <th scope="col">Effect</th>
              <th scope="col">Plausible range</th>
              <th scope="col">Evidence</th>
            </tr>
          </thead>
          <tbody>
            {v.rules.map((r) => (
              <tr key={r.key} className={r.passed ? "passed" : r.failed ? "failed" : ""}>
                <th scope="row">{ruleLabel(r, metrics)}</th>
                <td>{r.n.toLocaleString("en")}</td>
                <td>{points(r.effect)}</td>
                <td>
                  <IntervalRow rule={r} color={color} />
                </td>
                <td>
                  {times(r.eValue)}
                  <span className="muted"> of {times(v.threshold)}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {arm.decidedAt && <p className="muted small">Decided {ago(arm.decidedAt)}</p>}
    </article>
  );
}

function Feed({ change, ws }: { change: Change; ws: string }) {
  const origin = window.location.origin;
  const id = change.config.id;
  const sources = new Set(change.config.metrics.map((m) => m.source));
  return (
    <section>
      <h2>Feed it evidence</h2>
      <div className="split">
        {sources.has("cases") && (
          <div>
            <h3>Answer fresh cases</h3>
            <p>Your code answers each drawn case once per version. The scoring happens here, against references your runner never sees.</p>
            <Snippet
              label="python runner"
              code={`pip install "sealbox @ git+https://github.com/SamparkBhol/sealbox#subdirectory=python"\n\nfrom sealbox import Client, decide\n\nclient = Client("${origin}", key, "${ws}")\n\ndef answer(case, arm):\n    return my_bot(case, version=arm)\n\ndecide(client, "${id}", answer)`}
            />
          </div>
        )}
        {sources.has("runs") && (
          <div>
            <h3>Run paired seeds</h3>
            <p>Each seed runs on both versions, so noise from the seed cancels out.</p>
            <Snippet label="python benchmark" code={`from sealbox import Client, benchmark\n\nclient = Client("${origin}", key, "${ws}")\n\ndef run(seed, arm):\n    return {"acc": train_and_score(seed, arm)}\n\nbenchmark(client, "${id}", run)`} />
          </div>
        )}
        {sources.has("traffic") && (
          <div>
            <h3>Send live outcomes</h3>
            <p>
              {change.config.rollout ? `Flag ${change.config.rollout.flag} grows in stages and only moves forward while nothing is harmed. ` : ""}
              Post one row per user and metric.
            </p>
            <Snippet
              label="traffic events"
              code={`curl -X POST ${origin}/v1/w/${ws}/changes/${id}/events \\\n  -H "authorization: Bearer $SEALBOX_KEY" \\\n  -H "content-type: application/json" \\\n  -d '{"events":[{"unit":"user_81","arm":"c1","metric":"${change.config.metrics.find((m) => m.source === "traffic")?.key ?? "metric"}","value":1}]}'`}
            />
          </div>
        )}
        {sources.has("reviews") && (
          <div>
            <h3>Ask people</h3>
            <p>
              {change.openTasks
                ? `${change.openTasks} blind comparisons are waiting. Reviewers never see which side is new.`
                : "Reviews appear here when outputs are added for comparison."}
            </p>
            <Link className="btn" href={`/w/${ws}/review`}>
              Open the review queue
            </Link>
          </div>
        )}
        <div>
          <h3>Gate a pipeline</h3>
          <p>Answers 200 when a version should ship and 409 otherwise. Works for CI, Argo Rollouts and Flagger.</p>
          <Snippet label="gate" code={`curl -fsS "${origin}/v1/w/${ws}/gate?change=${id}&format=status" \\\n  -H "authorization: Bearer $SEALBOX_KEY"`} />
        </div>
      </div>
    </section>
  );
}

function Ledger({ path }: { path: string }) {
  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (open && !entries) void ledger(path).then(setEntries);
  }, [open, entries, path]);
  return (
    <details className="ledger-box" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>Every step, chained by hash</summary>
      {entries ? (
        <ol className="ledger">
          {entries.map((e) => (
            <li key={e.seq}>
              <span className="idx">{e.seq}</span>
              <span>
                {e.kind.replace(/\./g, " ")} <span className="muted small">{ago(e.at)}</span>
              </span>
              <code className="hash" title={e.hash}>
                {e.hash.slice(0, 10)}
              </code>
            </li>
          ))}
        </ol>
      ) : (
        <p className="empty">Reading the ledger</p>
      )}
    </details>
  );
}

export function ChangeBody({ base, ws, editable, verifyHref }: { base: string; ws: string; editable: boolean; verifyHref: string }) {
  const { change, trace, error, setChange } = useChange(base);
  const [rule, setRule] = useState<string | null>(null);
  const stop = useAction(async () => setChange((await post<{ change: Change }>(`${base}/stop`)).change));
  const candidates = useMemo(() => change?.arms.filter((a) => a.arm !== "baseline") ?? [], [change]);
  if (error && !change) return <p className="error">{error}</p>;
  if (!change) return <p className="empty">Turning the page</p>;
  const cfg = change.config;
  const rules = [cfg.policy.primary, ...cfg.policy.guardrails].map((r) => (r.slice ? `${r.metric}@${r.slice}` : r.metric));
  const active = rule ?? rules[0];
  const series = candidates.map((a, i) => ({ arm: a.arm, name: a.name, color: ARM_COLORS[i % ARM_COLORS.length], points: trace[a.arm]?.[active] ?? [] }));
  const baseline = change.arms.find((a) => a.arm === "baseline");
  return (
    <>
      <section className="change-head">
        <p className="crumbs">
          <Link href={editable ? `/w/${ws}/p/${cfg.project}` : `/n/${ws}/${cfg.project}`}>{cfg.project}</Link> <span className="muted">change {cfg.index}</span>
        </p>
        <h1>{cfg.title}</h1>
        {cfg.description && <p className="lede">{cfg.description}</p>}
        <p className="muted">
          {baseline ? `Against ${baseline.name}. ` : ""}Opened {ago(cfg.createdAt)}. Error rate held at {(cfg.policy.alpha * 100).toFixed(0)} in 100 across this project.
          {cfg.links.jira ? ` Linked to ${cfg.links.jira}.` : ""}
          {cfg.links.pr ? (
            <>
              {" "}
              <a href={cfg.links.pr}>Pull request</a>.
            </>
          ) : null}
        </p>
        {change.notes?.map((n) => (
          <p key={n} className="margin-note warn">
            {n}
          </p>
        ))}
      </section>
      <section className="arms">
        {candidates.map((a, i) => (
          <ArmCard key={a.arm} arm={a} color={ARM_COLORS[i % ARM_COLORS.length]} metrics={cfg.metrics} />
        ))}
      </section>
      <section>
        <h2>How the evidence grew</h2>
        {rules.length > 1 && (
          <div className="tabs" role="tablist">
            {rules.map((r) => (
              <button key={r} role="tab" aria-selected={r === active} onClick={() => setRule(r)}>
                {cfg.metrics.find((m) => m.key === r.split("@")[0])?.label ?? r}
                {r.includes("@") ? ` on ${r.split("@")[1]}` : ""}
              </button>
            ))}
          </div>
        )}
        <figure className="frame blue figure">
          <EvidenceChart series={series} threshold={change.threshold} title="Evidence for each version over time" />
          <figcaption>
            A version ships when its line clears the bar on every rule. The bar sits at {times(change.threshold)} because this is change {cfg.index} of {cfg.horizon} planned for
            the project{cfg.priorShips ? ` and ${cfg.priorShips} earlier changes shipped` : ""}. Peeking is free, the line can be read at any time.
          </figcaption>
        </figure>
      </section>
      {editable && change.status === "running" && <Feed change={change} ws={ws} />}
      <section className="split">
        <div>
          <h2>Proof</h2>
          <p>
            Every draw, score and verdict is written to a hash chained ledger.
            {change.anchor ? ` The final verdict sits in the public Sigstore log at index ${change.anchor.logIndex}.` : change.status === "decided" ? " The verdict is signed." : ""}
          </p>
          <p>
            <Link className="btn" href={verifyHref}>
              Check it yourself
            </Link>
          </p>
          <Ledger path={`${base}/ledger`} />
        </div>
        {editable && change.status === "running" && (
          <div>
            <h2>Stop early</h2>
            <p>Stopping records that no decision was made. Nothing ships and the project keeps its error budget.</p>
            <button className="btn" disabled={stop.busy} onClick={() => void stop.run()}>
              Stop this change
            </button>
            <Problem error={stop.error} />
          </div>
        )}
      </section>
    </>
  );
}

export function ChangePage({ ws, change }: { ws: string; change: string }) {
  return <ChangeBody base={`/w/${ws}/changes/${change}`} ws={ws} editable verifyHref={`/verify?w=${ws}&c=${change}`} />;
}

export function PublicChangePage({ ws, change }: { ws: string; change: string }) {
  return <ChangeBody base={`/public/${ws}/changes/${change}`} ws={ws} editable={false} verifyHref={`/verify?w=${ws}&c=${change}&public=1`} />;
}
