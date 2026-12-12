import { useMemo, useState } from "react";
import { get, post, type Change, type Project, type SuiteStats } from "../api";
import { useLoad } from "../parts/load";
import { Field, Problem, Show, Snippet, useAction } from "../parts/ui";
import { navigate } from "../router";

type Kind = "cases" | "runs" | "traffic" | "reviews";

const KINDS: { kind: Kind; title: string; text: string }[] = [
  { kind: "cases", title: "A prompt, model or agent", text: "Answer fresh test cases with both versions and score them against sealed references." },
  { kind: "runs", title: "A training or benchmark run", text: "Run both versions on the same fresh seeds and compare the numbers they report." },
  { kind: "traffic", title: "A live feature", text: "Split real users, watch outcomes, and grow the rollout only while nothing is harmed." },
  { kind: "reviews", title: "Something people judge", text: "Show reviewers two outputs side by side without saying which is new." },
];

const SCORERS = [
  { kind: "exact", label: "Matches the reference exactly" },
  { kind: "contains", label: "Mentions every required term" },
  { kind: "token_f1", label: "Overlaps the reference wording" },
  { kind: "number", label: "Number within a tolerance" },
  { kind: "regex", label: "Matches a pattern" },
];

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 32) || "metric";

export function NewChangePage({ ws }: { ws: string }) {
  const preset = new URLSearchParams(window.location.search).get("project") ?? "";
  const load = useLoad(() => Promise.all([get<{ projects: Project[] }>(`/w/${ws}/projects`), get<{ suites: SuiteStats[] }>(`/w/${ws}/suites`)]), [ws]);
  return <Show load={load}>{([p, s]) => <Form ws={ws} projects={p.projects} suites={s.suites} preset={preset} />}</Show>;
}

function Form({ ws, projects, suites, preset }: { ws: string; projects: Project[]; suites: SuiteStats[]; preset: string }) {
  const [kind, setKind] = useState<Kind>("cases");
  const [project, setProject] = useState(preset || projects[0]?.slug || "");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [baseline, setBaseline] = useState("current");
  const [candidates, setCandidates] = useState<string[]>(["new"]);
  const [suite, setSuite] = useState(suites[0]?.config.slug ?? "");
  const [label, setLabel] = useState("");
  const [scorer, setScorer] = useState("exact");
  const [field, setField] = useState("");
  const [terms, setTerms] = useState("");
  const [pattern, setPattern] = useState("");
  const [tolerance, setTolerance] = useState(0);
  const [direction, setDirection] = useState<"higher" | "lower">("higher");
  const [scale, setScale] = useState(1);
  const [guard, setGuard] = useState(false);
  const [guardLabel, setGuardLabel] = useState("Latency");
  const [guardBudget, setGuardBudget] = useState(2000);
  const [guardScale, setGuardScale] = useState(1000);
  const [margin, setMargin] = useState(5);
  const [flag, setFlag] = useState("");
  const [stages, setStages] = useState("0.05, 0.2, 0.5, 1");
  const [question, setQuestion] = useState("Which answer would you rather send to the customer?");
  const [expertRate, setExpertRate] = useState(1);
  const [reviewSuite, setReviewSuite] = useState("");
  const [jira, setJira] = useState("");
  const [pr, setPr] = useState("");
  const [alpha, setAlpha] = useState(0.05);
  const [maxClusters, setMaxClusters] = useState(4000);

  const request = useMemo(() => {
    const name = label || (kind === "reviews" ? "Preferred" : kind === "cases" ? "Correct" : "Primary metric");
    const key = slugify(name);
    const metrics: Record<string, unknown>[] = [];
    const guardrails: Record<string, unknown>[] = [];
    if (kind === "cases") {
      const sc: Record<string, unknown> = { kind: scorer };
      if (field) sc.field = field;
      if (scorer === "contains") sc.terms = terms.split(",").map((t) => t.trim()).filter(Boolean);
      if (scorer === "regex") sc.pattern = pattern || ".+";
      if (scorer === "number") Object.assign(sc, { tolerance, scale: Math.max(scale, 1e-9) });
      metrics.push({ key, label: name, source: "cases", scorer: sc });
      if (guard) {
        metrics.push({ key: "latency", label: guardLabel, source: "cases", scorer: { kind: "latency", budgetMs: guardBudget } });
        guardrails.push({ metric: "latency", margin: margin / 100 });
      }
    }
    if (kind === "runs" || kind === "traffic") {
      metrics.push({ key, label: name, source: kind, direction, scale });
      if (guard) {
        metrics.push({ key: slugify(guardLabel), label: guardLabel, source: kind, direction: "lower", scale: guardScale });
        guardrails.push({ metric: slugify(guardLabel), margin: margin / 100 });
      }
    }
    if (kind === "reviews") metrics.push({ key, label: name, source: "reviews", question, expertRate: reviewSuite ? expertRate : 1 });
    const body: Record<string, unknown> = {
      project,
      title,
      description,
      baseline: { name: baseline },
      candidates: candidates.filter(Boolean).map((n) => ({ name: n })),
      metrics,
      policy: { alpha, primary: { metric: key }, guardrails, maxClusters },
      links: { ...(jira ? { jira } : {}), ...(pr ? { pr } : {}) },
    };
    if (kind === "cases") body.suite = suite;
    if (kind === "reviews" && reviewSuite) body.suite = reviewSuite;
    if (kind === "traffic" && flag) body.rollout = { flag, stages: stages.split(",").map((s) => Number(s.trim())).filter((x) => x > 0 && x <= 1) };
    return body;
  }, [kind, project, title, description, baseline, candidates, suite, label, scorer, field, terms, pattern, tolerance, direction, scale, guard, guardLabel, guardBudget, guardScale, margin, flag, stages, question, expertRate, reviewSuite, jira, pr, alpha, maxClusters]);

  const submit = useAction(async () => {
    const r = await post<{ change: Change }>(`/w/${ws}/changes`, request);
    navigate(`/w/${ws}/c/${r.change.config.id}`);
  });

  if (!projects.length) return <p className="empty">Create a project on the workspace page first. Changes belong to a project.</p>;

  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        void submit.run();
      }}
    >
      <h1>Propose a change</h1>
      <fieldset>
        <legend>What are you changing?</legend>
        <div className="choices">
          {KINDS.map((k) => (
            <label key={k.kind} className={`choice ${kind === k.kind ? "on" : ""}`}>
              <input type="radio" name="kind" checked={kind === k.kind} onChange={() => setKind(k.kind)} />
              <strong>{k.title}</strong>
              <span>{k.text}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset>
        <legend>The change</legend>
        <div className="grid2">
          <Field label="Project">
            <select value={project} onChange={(e) => setProject(e.target.value)}>
              {projects.map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Title" hint="What someone reading the verdict should see">
            <input value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={160} placeholder="Shorter refund answers" />
          </Field>
        </div>
        <Field label="Why" hint="Optional">
          <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} maxLength={4000} />
        </Field>
        <div className="grid2">
          <Field label="What runs today">
            <input value={baseline} onChange={(e) => setBaseline(e.target.value)} required maxLength={80} />
          </Field>
          <div className="field">
            <span className="label">What you want to try</span>
            {candidates.map((c, i) => (
              <div key={i} className="row">
                <input
                  aria-label={`Candidate ${i + 1}`}
                  value={c}
                  onChange={(e) => setCandidates(candidates.map((x, j) => (j === i ? e.target.value : x)))}
                  required
                  maxLength={80}
                />
                {candidates.length > 1 && (
                  <button type="button" className="link" onClick={() => setCandidates(candidates.filter((_, j) => j !== i))}>
                    remove
                  </button>
                )}
              </div>
            ))}
            {candidates.length < 5 && (
              <button type="button" className="link" onClick={() => setCandidates([...candidates, ""])}>
                add another version
              </button>
            )}
            <span className="hint">Up to five. Each one is judged against what runs today.</span>
          </div>
        </div>
      </fieldset>

      <fieldset>
        <legend>What counts as better</legend>
        {kind === "cases" && (
          <div className="grid2">
            <Field label="Test cases">
              <select value={suite} onChange={(e) => setSuite(e.target.value)} required>
                {suites.map((s) => (
                  <option key={s.config.slug} value={s.config.slug}>
                    {s.config.name} ({s.unspentClusters.toLocaleString("en")} fresh)
                  </option>
                ))}
              </select>
            </Field>
            <Field label="A good answer">
              <select value={scorer} onChange={(e) => setScorer(e.target.value)}>
                {SCORERS.map((s) => (
                  <option key={s.kind} value={s.kind}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Field to compare" hint="Leave empty to compare the whole answer">
              <input value={field} onChange={(e) => setField(e.target.value)} placeholder="answer" />
            </Field>
            {scorer === "contains" && (
              <Field label="Required terms" hint="Comma separated">
                <input value={terms} onChange={(e) => setTerms(e.target.value)} />
              </Field>
            )}
            {scorer === "regex" && (
              <Field label="Pattern">
                <input value={pattern} onChange={(e) => setPattern(e.target.value)} />
              </Field>
            )}
            {scorer === "number" && (
              <Field label="Tolerance">
                <input type="number" step="any" min={0} value={tolerance} onChange={(e) => setTolerance(Number(e.target.value))} />
              </Field>
            )}
          </div>
        )}
        {(kind === "runs" || kind === "traffic") && (
          <div className="grid2">
            <Field label="Metric name">
              <input value={label} onChange={(e) => setLabel(e.target.value)} placeholder={kind === "runs" ? "Accuracy" : "Checkout rate"} />
            </Field>
            <Field label="Better means">
              <select value={direction} onChange={(e) => setDirection(e.target.value as "higher" | "lower")}>
                <option value="higher">higher</option>
                <option value="lower">lower</option>
              </select>
            </Field>
            <Field label="A meaningful swing" hint="How far apart two values can sensibly be. Differences are measured in points of this.">
              <input type="number" step="any" min={0} value={scale} onChange={(e) => setScale(Number(e.target.value))} />
            </Field>
            {kind === "traffic" && (
              <>
                <Field label="Feature flag" hint="Optional. Sealbox sets the split.">
                  <input value={flag} onChange={(e) => setFlag(e.target.value)} pattern="[a-z][a-z0-9_]{0,31}" placeholder="new_checkout" />
                </Field>
                <Field label="Rollout stages" hint="Share of users at each step">
                  <input value={stages} onChange={(e) => setStages(e.target.value)} />
                </Field>
              </>
            )}
          </div>
        )}
        {kind === "reviews" && (
          <div className="grid2">
            <Field label="Question reviewers answer">
              <input value={question} onChange={(e) => setQuestion(e.target.value)} maxLength={300} />
            </Field>
            <Field label="Outputs come from">
              <select value={reviewSuite} onChange={(e) => setReviewSuite(e.target.value)}>
                <option value="">pairs we upload</option>
                {suites.map((s) => (
                  <option key={s.config.slug} value={s.config.slug}>
                    answers to {s.config.name}
                  </option>
                ))}
              </select>
            </Field>
            {reviewSuite && (
              <Field label="Share reviewed by people" hint="Below 1, an AI judge reviews the rest and people correct its bias">
                <input type="number" step="0.05" min={0.05} max={1} value={expertRate} onChange={(e) => setExpertRate(Number(e.target.value))} />
              </Field>
            )}
          </div>
        )}
        {kind !== "reviews" && (
          <div className="guard">
            <label className="check">
              <input type="checkbox" checked={guard} onChange={(e) => setGuard(e.target.checked)} />
              Also make sure {kind === "cases" ? "answers stay fast" : "a second metric does not get worse"}
            </label>
            {guard && (
              <div className="grid2">
                <Field label="Guardrail name">
                  <input value={guardLabel} onChange={(e) => setGuardLabel(e.target.value)} />
                </Field>
                {kind === "cases" ? (
                  <Field label="Time budget in ms">
                    <input type="number" min={1} value={guardBudget} onChange={(e) => setGuardBudget(Number(e.target.value))} />
                  </Field>
                ) : (
                  <Field label="A meaningful swing">
                    <input type="number" step="any" min={0} value={guardScale} onChange={(e) => setGuardScale(Number(e.target.value))} />
                  </Field>
                )}
                <Field label="Allowed drop in points">
                  <input type="number" step="0.5" min={0} max={50} value={margin} onChange={(e) => setMargin(Number(e.target.value))} />
                </Field>
              </div>
            )}
          </div>
        )}
      </fieldset>

      <details>
        <summary>Links and limits</summary>
        <div className="grid2">
          <Field label="Jira issue" hint="The verdict is posted back to it">
            <input value={jira} onChange={(e) => setJira(e.target.value.toUpperCase())} pattern="[A-Z][A-Z0-9_]+-\d+" placeholder="SUP-42" />
          </Field>
          <Field label="Pull request">
            <input type="url" value={pr} onChange={(e) => setPr(e.target.value)} />
          </Field>
          <Field label="Wrong ships allowed per 100" hint="Across the whole project, not just this change">
            <input type="number" step="1" min={1} max={20} value={Math.round(alpha * 100)} onChange={(e) => setAlpha(Number(e.target.value) / 100)} />
          </Field>
          <Field label="Give up after" hint="Observations before the change ends as not proven">
            <input type="number" min={16} max={100000} value={maxClusters} onChange={(e) => setMaxClusters(Number(e.target.value))} />
          </Field>
        </div>
      </details>

      <details>
        <summary>The same request as an API call</summary>
        <Snippet label="request" code={`POST /v1/w/${ws}/changes\n\n${JSON.stringify(request, null, 2)}`} />
      </details>

      <div className="actions">
        <button className="btn primary" disabled={submit.busy || !title || !project}>
          Start deciding
        </button>
      </div>
      <Problem error={submit.error} />
    </form>
  );
}
