import type { Env } from "../env";
import type { MetricT, PolicySpecT } from "../domain/schema";
import { Fault } from "../http/fault";
import { randomToken, type Json } from "../lib/hash";
import type { ProofStep } from "../lib/merkle";
import { londThreshold } from "../stats/online";
import { advance, decide, start, type Policy, type Rule, type RuleState, type Verdict } from "../stats/policy";
import { blendRange, blended, sampleForExpert } from "../stats/ppi";
import { clustersNeeded } from "../stats/power";
import { preference, type Answer } from "../stats/score";
import { anchorStatement, statement } from "../ledger/attest";
import type { AnchorReceipt } from "../ledger/rekor";
import { Base } from "./base";
import { suiteStub, workspaceStub } from "./stubs";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS rules (arm TEXT NOT NULL, key TEXT NOT NULL, state TEXT NOT NULL, PRIMARY KEY (arm, key))`,
  `CREATE TABLE IF NOT EXISTS slots (arm TEXT NOT NULL, rule TEXT NOT NULL, cluster TEXT NOT NULL, expected INTEGER NOT NULL, count INTEGER NOT NULL, sum REAL NOT NULL, PRIMARY KEY (arm, rule, cluster))`,
  `CREATE TABLE IF NOT EXISTS draws (id TEXT PRIMARY KEY, kind TEXT NOT NULL, items TEXT NOT NULL, at TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, arm TEXT NOT NULL, metric TEXT NOT NULL, rule_keys TEXT NOT NULL, cluster TEXT NOT NULL, expected INTEGER NOT NULL, context TEXT NOT NULL, left_arm TEXT NOT NULL, left_out TEXT NOT NULL, right_out TEXT NOT NULL, judge REAL, status TEXT NOT NULL, choice TEXT, reviewer TEXT, note TEXT, created_at TEXT NOT NULL, decided_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS tasks_open ON tasks (status, created_at)`,
  `CREATE TABLE IF NOT EXISTS queue (arm TEXT NOT NULL, metric TEXT NOT NULL, seq INTEGER NOT NULL, unit TEXT NOT NULL, value REAL NOT NULL, PRIMARY KEY (arm, metric, seq))`,
  `CREATE TABLE IF NOT EXISTS trace (id INTEGER PRIMARY KEY AUTOINCREMENT, arm TEXT NOT NULL, rule TEXT NOT NULL, n INTEGER NOT NULL, e REAL NOT NULL, low REAL NOT NULL, high REAL NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS trace_rule ON trace (arm, rule, id)`,
  `CREATE TABLE IF NOT EXISTS arms (arm TEXT PRIMARY KEY, name TEXT NOT NULL, ref TEXT, commitment TEXT, decision TEXT NOT NULL, verdict TEXT, decided_at TEXT, weight REAL NOT NULL DEFAULT 0)`,
];

export interface ChangeConfig {
  id: string;
  workspace: string;
  project: string;
  index: number;
  horizon: number;
  priorShips: number;
  title: string;
  description: string;
  suite: string | null;
  metrics: MetricT[];
  policy: PolicySpecT;
  rollout: { flag: string; stages: number[] } | null;
  links: Record<string, string>;
  createdBy: string;
  createdAt: string;
  isPublic: boolean;
}

export interface ArmView {
  arm: string;
  name: string;
  ref: string | null;
  decision: Verdict["decision"];
  verdict: Verdict | null;
  decidedAt: string | null;
  weight: number;
}

export interface ChangeView {
  config: ChangeConfig;
  status: "running" | "decided";
  arms: ArmView[];
  threshold: number;
  openTasks: number;
  notes: string[];
  head: { seq: number; hash: string } | null;
  anchor: AnchorReceipt | null;
}

export const BASELINE = "baseline";
const QUEUE_CAP = 2000;

function ruleKey(r: { metric: string; slice?: string }): string {
  return r.slice ? `${r.metric}@${r.slice}` : r.metric;
}

function toPolicy(spec: PolicySpecT, metrics: MetricT[] = []): Policy {
  const name = (key: string) => metrics.find((m) => m.key === key)?.label;
  const primary: Rule = { key: ruleKey(spec.primary), metric: spec.primary.metric, test: spec.primary.test, margin: spec.primary.margin, slice: spec.primary.slice, name: name(spec.primary.metric) };
  const guardrails: Rule[] = spec.guardrails.map((g) => ({ key: ruleKey(g), metric: g.metric, test: g.test, margin: g.margin, slice: g.slice, name: name(g.metric) }));
  return { alpha: spec.alpha, primary, guardrails, maxClusters: spec.maxClusters };
}

export class Change extends Base {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, SCHEMA);
  }

  private config(): ChangeConfig {
    const cfg = this.meta<ChangeConfig>("config");
    if (!cfg) throw new Fault(404, "change_missing", "No such change.");
    return cfg;
  }

  private policy(): Policy {
    const cfg = this.config();
    return toPolicy(cfg.policy, cfg.metrics);
  }

  private metric(key: string): MetricT {
    const m = this.config().metrics.find((x) => x.key === key);
    if (!m) throw new Fault(500, "metric_missing", `Metric ${key} is not defined.`);
    return m;
  }

  private candidates(): string[] {
    return this.sql.exec<{ arm: string }>(`SELECT arm FROM arms WHERE arm != ? ORDER BY arm`, BASELINE).toArray().map((r) => r.arm);
  }

  private running(): string[] {
    return this.sql.exec<{ arm: string }>(`SELECT arm FROM arms WHERE arm != ? AND decision = 'running' ORDER BY arm`, BASELINE).toArray().map((r) => r.arm);
  }

  private threshold(): number {
    const cfg = this.config();
    const k = this.candidates().length;
    return k * londThreshold(cfg.policy.alpha, cfg.index, cfg.horizon, cfg.priorShips);
  }

  async setup(cfg: ChangeConfig, baseline: { name: string; ref?: string; commitment?: string }, candidates: { name: string; ref?: string; commitment?: string }[]): Promise<ChangeView> {
    if (this.meta("config")) return this.view();
    for (const r of [cfg.policy.primary, ...cfg.policy.guardrails]) {
      const m = cfg.metrics.find((x) => x.key === r.metric);
      if (!m) throw new Fault(422, "unknown_metric", `The policy uses ${r.metric}, which is not in metrics.`);
      if (r.slice && m.source !== "cases") throw new Fault(422, "slice_needs_cases", `Slices only apply to metrics scored on cases (${r.metric}).`);
    }
    if (cfg.metrics.some((m) => m.source === "cases") && !cfg.suite) throw new Fault(422, "suite_needed", "Metrics scored on cases need a suite.");
    this.setMeta("config", cfg);
    const weight = cfg.rollout ? cfg.rollout.stages[0] / candidates.length : 0;
    this.sql.exec(`INSERT INTO arms (arm, name, ref, commitment, decision, weight) VALUES (?, ?, ?, ?, 'baseline', ?)`, BASELINE, baseline.name, baseline.ref ?? null, baseline.commitment ?? null, 1 - weight * candidates.length);
    candidates.forEach((c, i) => {
      this.sql.exec(`INSERT INTO arms (arm, name, ref, commitment, decision, weight) VALUES (?, ?, ?, ?, 'running', ?)`, `c${i + 1}`, c.name, c.ref ?? null, c.commitment ?? null, weight);
    });
    const policy = toPolicy(cfg.policy, cfg.metrics);
    for (const arm of this.candidates()) {
      const states = start(policy, (rule) => {
        const m = cfg.metrics.find((x) => x.key === rule.metric)!;
        return m.source === "reviews" ? blendRange({ rate: m.expertRate }) : { lo: -1, hi: 1 };
      });
      for (const s of states) this.sql.exec(`INSERT INTO rules (arm, key, state) VALUES (?, ?, ?)`, arm, s.rule.key, JSON.stringify(s.state));
    }
    await this.append("change.created", JSON.parse(JSON.stringify({ config: cfg, baseline, candidates })) as Json);
    if (cfg.rollout) await this.publishFlag();
    return this.view();
  }

  private states(arm: string): RuleState[] {
    const policy = this.policy();
    const rows = new Map(this.sql.exec<{ key: string; state: string }>(`SELECT key, state FROM rules WHERE arm = ?`, arm).toArray().map((r) => [r.key, JSON.parse(r.state)]));
    return [policy.primary, ...policy.guardrails].map((rule) => ({ rule, state: rows.get(rule.key) }));
  }

  private saveStates(arm: string, states: RuleState[]): void {
    for (const s of states) this.sql.exec(`UPDATE rules SET state = ? WHERE arm = ? AND key = ?`, JSON.stringify(s.state), arm, s.rule.key);
  }

  private rulesFor(metric: string, tags: string[] | null): Rule[] {
    const policy = this.policy();
    return [policy.primary, ...policy.guardrails].filter((r) => r.metric === metric && (!r.slice || (tags !== null && tags.includes(r.slice))));
  }

  private feed(arm: string, observations: { rule: string; value: number }[]): void {
    if (!observations.length) return;
    const alpha = this.config().policy.alpha;
    let states = this.states(arm);
    for (const o of observations) states = advance(states, o.rule, o.value, alpha);
    this.saveStates(arm, states);
    this.mark(arm, states);
  }

  private mark(arm: string, states: RuleState[]): void {
    const clip = (x: number) => Math.max(-1e6, Math.min(1e6, x));
    for (const r of decide(states, this.policy(), this.threshold(), states[0].state.n).rules) {
      if (!r.n) continue;
      this.sql.exec(`INSERT INTO trace (arm, rule, n, e, low, high) VALUES (?, ?, ?, ?, ?, ?)`, arm, r.key, r.n, clip(Math.log10(Math.max(r.eValue, 1e-9))), clip(r.interval.low), clip(r.interval.high));
      const count = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM trace WHERE arm = ? AND rule = ?`, arm, r.key).one().n;
      if (count > 400) {
        this.sql.exec(`DELETE FROM trace WHERE id IN (SELECT id FROM trace WHERE arm = ? AND rule = ? ORDER BY id LIMIT 300) AND id % 2 = 0`, arm, r.key);
      }
    }
  }

  async trace(): Promise<Record<string, Record<string, [number, number, number, number][]>>> {
    const out: Record<string, Record<string, [number, number, number, number][]>> = {};
    for (const row of this.sql.exec<{ arm: string; rule: string; n: number; e: number; low: number; high: number }>(`SELECT arm, rule, n, e, low, high FROM trace ORDER BY id`)) {
      ((out[row.arm] ??= {})[row.rule] ??= []).push([row.n, row.e, row.low, row.high]);
    }
    return out;
  }

  private slot(arm: string, rule: string, cluster: string, expected: number, value: number): number | null {
    const row = this.sql.exec<{ expected: number; count: number; sum: number }>(`SELECT expected, count, sum FROM slots WHERE arm = ? AND rule = ? AND cluster = ?`, arm, rule, cluster).toArray()[0];
    const count = (row?.count ?? 0) + 1;
    const sum = (row?.sum ?? 0) + value;
    const exp = row?.expected ?? expected;
    if (count >= exp) {
      if (row) this.sql.exec(`DELETE FROM slots WHERE arm = ? AND rule = ? AND cluster = ?`, arm, rule, cluster);
      return sum / count;
    }
    this.sql.exec(
      `INSERT INTO slots (arm, rule, cluster, expected, count, sum) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(arm, rule, cluster) DO UPDATE SET count = excluded.count, sum = excluded.sum`,
      arm,
      rule,
      cluster,
      exp,
      count,
      sum,
    );
    return null;
  }

  async drawCases(clusters: number): Promise<{ draw: string; arms: string[]; cases: { id: number; cluster: string; input: Json }[] }> {
    const cfg = this.config();
    if (!cfg.suite) throw new Fault(409, "no_suite", "This change has no suite to draw from.");
    if (!this.running().length) throw new Fault(409, "decided", "Every candidate is decided already.");
    const open = this.sql.exec<{ id: string; items: string }>(`SELECT id, items FROM draws WHERE kind = 'cases' AND done = 0`).toArray()[0];
    if (open) {
      const drawn = JSON.parse(open.items) as { draw: string; cases: { id: number; cluster: string; input: Json }[] };
      return { draw: open.id, arms: [BASELINE, ...this.running()], cases: drawn.cases };
    }
    const size = Math.max(1, Math.min(clusters, 64));
    const drawn = await suiteStub(this.env, cfg.workspace, cfg.suite).draw(cfg.id, size);
    this.sql.exec(`INSERT INTO draws (id, kind, items, at, done) VALUES (?, 'cases', ?, ?, 0)`, drawn.draw, JSON.stringify(drawn), new Date().toISOString());
    await this.append("cases.drawn", { draw: drawn.draw, cases: drawn.cases.map((c) => c.id) });
    return { draw: drawn.draw, arms: [BASELINE, ...this.running()], cases: drawn.cases.map((c) => ({ id: c.id, cluster: c.cluster, input: c.input })) };
  }

  async submitAnswers(
    drawId: string,
    answers: { case: number; arms: Record<string, Answer>; judge?: Record<string, "candidate" | "baseline" | "tie" | Record<string, "candidate" | "baseline" | "tie">>; proofs?: Record<string, ProofStep[]> }[],
  ): Promise<ChangeView> {
    const cfg = this.config();
    const draw = this.sql.exec<{ items: string; done: number }>(`SELECT items, done FROM draws WHERE id = ? AND kind = 'cases'`, drawId).toArray()[0];
    if (!draw) throw new Fault(404, "draw_missing", "No such draw.");
    if (draw.done) throw new Fault(409, "draw_done", "This draw was answered already.");
    const arms = this.running();
    const commitments = Object.fromEntries(
      this.sql.exec<{ arm: string; commitment: string | null }>(`SELECT arm, commitment FROM arms`).toArray().filter((r) => r.commitment).map((r) => [r.arm, r.commitment!]),
    );
    const caseMetrics = cfg.metrics.filter((m) => m.source === "cases").map((m) => ({ key: m.key, scorer: (m as Extract<MetricT, { source: "cases" }>).scorer }));
    const scored = await suiteStub(this.env, cfg.workspace, cfg.suite!).score(drawId, cfg.id, caseMetrics, BASELINE, arms, answers, commitments);
    const byCluster = new Map<string, number>();
    for (const s of scored) byCluster.set(s.cluster, (byCluster.get(s.cluster) ?? 0) + 1);
    const reviewMetrics = cfg.metrics.filter((m) => m.source === "reviews") as Extract<MetricT, { source: "reviews" }>[];
    const inputs = new Map(
      (JSON.parse(this.sql.exec<{ items: string }>(`SELECT items FROM draws WHERE id = ?`, drawId).one().items).cases as { id: number; input: Json }[]).map((c) => [c.id, c.input]),
    );
    const evidence: Json[] = [];
    let tasks = 0;
    for (const arm of arms) {
      const obs: { rule: string; value: number }[] = [];
      for (const s of scored) {
        for (const [metric, diff] of Object.entries(s.diffs[arm] ?? {})) {
          for (const rule of this.rulesFor(metric, s.tags)) {
            const sliceCount = rule.slice ? scored.filter((x) => x.cluster === s.cluster && x.tags.includes(rule.slice!)).length : byCluster.get(s.cluster)!;
            const v = this.slot(arm, rule.key, s.cluster, sliceCount, diff);
            if (v !== null) obs.push({ rule: rule.key, value: v });
          }
        }
        const answer = answers.find((a) => a.case === s.case)!;
        for (const m of reviewMetrics) {
          const given = answer.judge?.[m.key];
          const judgeChoice = typeof given === "string" ? given : given?.[arm];
          const judge = judgeChoice ? preference(judgeChoice) : null;
          if (m.expertRate < 1 && judge === null) throw new Fault(422, "judge_missing", `Metric ${m.key} blends a judge with experts, so every case needs a judge choice.`);
          const u = crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
          const rules = this.rulesFor(m.key, null);
          if (sampleForExpert(u, { rate: m.expertRate })) {
            this.createTask(arm, m.key, rules.map((r) => r.key), s.cluster, byCluster.get(s.cluster)!, inputs.get(s.case) ?? null, answer.arms[arm].output as Json, answer.arms[BASELINE].output as Json, judge);
            tasks++;
          } else {
            for (const rule of rules) {
              const v = this.slot(arm, rule.key, s.cluster, byCluster.get(s.cluster)!, judge!);
              if (v !== null) obs.push({ rule: rule.key, value: v });
            }
          }
        }
      }
      this.feed(arm, obs);
      evidence.push({ arm, observations: obs as unknown as Json });
    }
    this.sql.exec(`UPDATE draws SET done = 1 WHERE id = ?`, drawId);
    await this.append("evidence.cases", { draw: drawId, evidence, tasks });
    if (tasks) await this.notify("review.requested", { tasks });
    return this.settle();
  }

  private createTask(arm: string, metric: string, ruleKeys: string[], cluster: string, expected: number, context: Json, candidate: Json, baseline: Json, judge: number | null): string {
    const id = `tsk_${randomToken(8)}`;
    const flip = crypto.getRandomValues(new Uint8Array(1))[0] & 1;
    this.sql.exec(
      `INSERT INTO tasks (id, arm, metric, rule_keys, cluster, expected, context, left_arm, left_out, right_out, judge, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
      id,
      arm,
      metric,
      JSON.stringify(ruleKeys),
      cluster,
      expected,
      JSON.stringify(context),
      flip ? arm : BASELINE,
      JSON.stringify(flip ? candidate : baseline),
      JSON.stringify(flip ? baseline : candidate),
      judge,
      new Date().toISOString(),
    );
    return id;
  }

  async addPairs(items: { context: Json; arms: Record<string, Json>; cluster?: string }[]): Promise<ChangeView> {
    const cfg = this.config();
    const reviewMetrics = cfg.metrics.filter((m) => m.source === "reviews") as Extract<MetricT, { source: "reviews" }>[];
    if (!reviewMetrics.length) throw new Fault(409, "no_review_metric", "This change has no metric scored by reviews.");
    if (reviewMetrics.some((m) => m.expertRate < 1)) throw new Fault(409, "judge_needed", "Pairs added directly are reviewed by people only. Use expertRate 1.");
    const arms = this.running();
    let n = 0;
    const sizes = new Map<string, number>();
    items.forEach((item, i) => {
      const key = item.cluster ?? `pair-${i}`;
      sizes.set(key, (sizes.get(key) ?? 0) + 1);
    });
    const stamp = Date.now().toString(36);
    for (const [i, item] of items.entries()) {
      if (!(BASELINE in item.arms)) throw new Fault(422, "missing_arm", "Each item needs a baseline output.");
      const local = item.cluster ?? `pair-${i}`;
      const cluster = `${stamp}:${local}`;
      for (const arm of arms) {
        if (!(arm in item.arms)) throw new Fault(422, "missing_arm", `Each item needs an output for ${arm}.`);
        for (const m of reviewMetrics) {
          this.createTask(arm, m.key, this.rulesFor(m.key, null).map((r) => r.key), cluster, sizes.get(local)!, item.context, item.arms[arm], item.arms[BASELINE], null);
          n++;
        }
      }
    }
    await this.append("pairs.added", { items: items.length, tasks: n });
    await this.notify("review.requested", { tasks: n });
    return this.view();
  }

  async nextTask(reviewer: string): Promise<{ id: string; question: string; context: Json; left: Json; right: Json } | null> {
    const cfg = this.config();
    const row = this.sql
      .exec<{ id: string; metric: string; context: string; left_out: string; right_out: string }>(`SELECT id, metric, context, left_out, right_out FROM tasks WHERE status = 'open' ORDER BY created_at LIMIT 1`)
      .toArray()[0];
    if (!row) return null;
    const m = cfg.metrics.find((x) => x.key === row.metric) as Extract<MetricT, { source: "reviews" }>;
    void reviewer;
    return { id: row.id, question: m.question, context: JSON.parse(row.context), left: JSON.parse(row.left_out), right: JSON.parse(row.right_out) };
  }

  async review(taskId: string, choice: "left" | "right" | "tie", reviewer: string, note?: string): Promise<ChangeView> {
    const row = this.sql
      .exec<{ arm: string; metric: string; rule_keys: string; cluster: string; expected: number; left_arm: string; judge: number | null; status: string }>(
        `SELECT arm, metric, rule_keys, cluster, expected, left_arm, judge, status FROM tasks WHERE id = ?`,
        taskId,
      )
      .toArray()[0];
    if (!row) throw new Fault(404, "task_missing", "No such review task.");
    if (row.status !== "open") throw new Fault(409, "task_done", "Someone already reviewed this.");
    const decision = this.sql.exec<{ decision: string }>(`SELECT decision FROM arms WHERE arm = ?`, row.arm).one().decision;
    const picked = choice === "tie" ? "tie" : (choice === "left") === (row.left_arm !== BASELINE) ? "candidate" : "baseline";
    const expert = preference(picked);
    this.sql.exec(`UPDATE tasks SET status = 'done', choice = ?, reviewer = ?, note = ?, decided_at = ? WHERE id = ?`, picked, reviewer, note ?? null, new Date().toISOString(), taskId);
    const obs: { rule: string; value: number }[] = [];
    if (decision === "running") {
      const m = this.metric(row.metric) as Extract<MetricT, { source: "reviews" }>;
      const value = m.expertRate >= 1 ? expert : blended(row.judge ?? 0, expert, true, { rate: m.expertRate });
      for (const rule of JSON.parse(row.rule_keys) as string[]) {
        const v = this.slot(row.arm, rule, row.cluster, row.expected, value);
        if (v !== null) obs.push({ rule, value: v });
      }
      this.feed(row.arm, obs);
    }
    await this.append("review.recorded", { task: taskId, arm: row.arm, metric: row.metric, cluster: row.cluster, choice: picked, reviewer, judge: row.judge, observations: obs as unknown as Json });
    return this.settle();
  }

  async drawSeeds(count: number): Promise<{ draw: string; arms: string[]; seeds: number[] }> {
    if (!this.config().metrics.some((m) => m.source === "runs")) throw new Fault(409, "no_run_metric", "This change has no metric measured by runs.");
    if (!this.running().length) throw new Fault(409, "decided", "Every candidate is decided already.");
    const open = this.sql.exec<{ id: string; items: string }>(`SELECT id, items FROM draws WHERE kind = 'seeds' AND done = 0`).toArray()[0];
    if (open) return { draw: open.id, arms: [BASELINE, ...this.running()], seeds: JSON.parse(open.items) };
    const seeds = [...crypto.getRandomValues(new Uint32Array(Math.max(1, Math.min(count, 64))))].map((v) => v & 0x7fffffff);
    const id = `drw_${randomToken(8)}`;
    this.sql.exec(`INSERT INTO draws (id, kind, items, at, done) VALUES (?, 'seeds', ?, ?, 0)`, id, JSON.stringify(seeds), new Date().toISOString());
    await this.append("seeds.issued", { draw: id, seeds });
    return { draw: id, arms: [BASELINE, ...this.running()], seeds };
  }

  async submitRuns(drawId: string, results: { seed: number; arms: Record<string, Record<string, number>> }[]): Promise<ChangeView> {
    const cfg = this.config();
    const draw = this.sql.exec<{ items: string; done: number }>(`SELECT items, done FROM draws WHERE id = ? AND kind = 'seeds'`, drawId).toArray()[0];
    if (!draw) throw new Fault(404, "draw_missing", "No such seed draw.");
    if (draw.done) throw new Fault(409, "draw_done", "These seeds were reported already.");
    const seeds = JSON.parse(draw.items) as number[];
    const given = new Map(results.map((r) => [r.seed, r]));
    if (given.size !== seeds.length || seeds.some((s) => !given.has(s))) throw new Fault(422, "seed_mismatch", "Report every issued seed exactly once.", { seeds });
    const metrics = cfg.metrics.filter((m) => m.source === "runs") as Extract<MetricT, { source: "runs" }>[];
    const evidence: Json[] = [];
    for (const arm of this.running()) {
      const obs: { rule: string; value: number }[] = [];
      for (const seed of seeds) {
        const r = given.get(seed)!;
        for (const m of metrics) {
          const c = r.arms[arm]?.[m.key];
          const b = r.arms[BASELINE]?.[m.key];
          if (!Number.isFinite(c) || !Number.isFinite(b)) throw new Fault(422, "missing_value", `Seed ${seed} lacks ${m.key} for ${arm} or the baseline.`);
          const diff = Math.max(-1, Math.min(1, ((m.direction === "higher" ? 1 : -1) * (c - b)) / m.scale));
          for (const rule of this.rulesFor(m.key, null)) obs.push({ rule: rule.key, value: diff });
        }
      }
      this.feed(arm, obs);
      evidence.push({ arm, observations: obs as unknown as Json });
    }
    this.sql.exec(`UPDATE draws SET done = 1 WHERE id = ?`, drawId);
    await this.append("evidence.runs", { draw: drawId, results: results as unknown as Json, evidence });
    return this.settle();
  }

  async track(events: { unit: string; arm: string; metric: string; value: number }[]): Promise<{ accepted: number; paired: number }> {
    const cfg = this.config();
    const metrics = new Map((cfg.metrics.filter((m) => m.source === "traffic") as Extract<MetricT, { source: "traffic" }>[]).map((m) => [m.key, m]));
    const arms = new Set(this.sql.exec<{ arm: string }>(`SELECT arm FROM arms`).toArray().map((r) => r.arm));
    const running = new Set(this.running());
    const obsByArm = new Map<string, { rule: string; value: number }[]>();
    if (!running.size) return { accepted: 0, paired: 0 };
    let accepted = 0;
    const fresh = new Map<string, number[]>();
    for (const e of events) {
      const m = metrics.get(e.metric);
      if (!m || !arms.has(e.arm) || !Number.isFinite(e.value)) continue;
      accepted++;
      const k = `${e.arm}\u0000${e.metric}`;
      (fresh.get(k) ?? fresh.set(k, []).get(k)!).push(e.value);
    }
    for (const [key, m] of metrics) {
      const lanes = new Map<string, { stored: { seq: number; value: number }[]; added: number[]; used: number; top: number }>();
      for (const arm of arms) {
        if (arm !== BASELINE && !running.has(arm)) continue;
        const stored = this.sql.exec<{ seq: number; value: number }>(`SELECT seq, value FROM queue WHERE arm = ? AND metric = ? ORDER BY seq`, arm, key).toArray();
        lanes.set(arm, { stored, added: fresh.get(`${arm}\u0000${key}`) ?? [], used: 0, top: stored.length ? stored[stored.length - 1].seq : 0 });
      }
      const take = (arm: string): number | null => {
        const l = lanes.get(arm)!;
        if (l.used >= l.stored.length + l.added.length) return null;
        const v = l.used < l.stored.length ? l.stored[l.used].value : l.added[l.used - l.stored.length];
        l.used++;
        return v;
      };
      const left = (arm: string) => {
        const l = lanes.get(arm)!;
        return l.stored.length + l.added.length - l.used;
      };
      let progress = true;
      while (progress) {
        progress = false;
        for (const arm of running) {
          if (!left(arm) || !left(BASELINE)) continue;
          const c = take(arm)!;
          const b = take(BASELINE)!;
          const diff = Math.max(-1, Math.min(1, ((m.direction === "higher" ? 1 : -1) * (c - b)) / m.scale));
          const list = obsByArm.get(arm) ?? [];
          for (const rule of this.rulesFor(key, null)) list.push({ rule: rule.key, value: diff });
          obsByArm.set(arm, list);
          progress = true;
        }
      }
      for (const [arm, l] of lanes) {
        const usedStored = Math.min(l.used, l.stored.length);
        if (usedStored) this.sql.exec(`DELETE FROM queue WHERE arm = ? AND metric = ? AND seq <= ?`, arm, key, l.stored[usedStored - 1].seq);
        const rest = l.added.slice(Math.max(0, l.used - l.stored.length)).slice(-QUEUE_CAP);
        let seq = l.top;
        for (const value of rest) this.sql.exec(`INSERT INTO queue (arm, metric, seq, unit, value) VALUES (?, ?, ?, ?, ?)`, arm, key, ++seq, "", value);
        if (seq - QUEUE_CAP > 0 && l.stored.length - usedStored + rest.length > QUEUE_CAP) this.sql.exec(`DELETE FROM queue WHERE arm = ? AND metric = ? AND seq <= ?`, arm, key, seq - QUEUE_CAP);
      }
    }
    let paired = 0;
    for (const [arm, obs] of obsByArm) {
      this.feed(arm, obs);
      paired += obs.length;
    }
    if (paired) {
      await this.append("evidence.traffic", { events: accepted, pairs: [...obsByArm].map(([arm, obs]) => ({ arm, observations: obs })) as unknown as Json });
      await this.settle();
      await this.progressRollout();
    }
    return { accepted, paired };
  }

  private async progressRollout(): Promise<void> {
    const cfg = this.config();
    if (!cfg.rollout) return;
    const stages = cfg.rollout.stages;
    const running = this.running();
    if (!running.length) return;
    const per = Math.max(1, Math.floor(cfg.policy.maxClusters / stages.length));
    let changed = false;
    for (const arm of running) {
      const states = this.states(arm);
      const view = decide(states, this.policy(), this.threshold(), states[0].state.n);
      const harm = view.rules.slice(1).some((r) => r.interval.high <= -r.margin);
      if (harm) continue;
      const stage = Math.min(stages.length - 1, Math.floor(states[0].state.n / per));
      const weight = stages[stage] / this.candidates().length;
      const current = this.sql.exec<{ weight: number }>(`SELECT weight FROM arms WHERE arm = ?`, arm).one().weight;
      if (weight > current) {
        this.sql.exec(`UPDATE arms SET weight = ? WHERE arm = ?`, weight, arm);
        changed = true;
      }
    }
    if (changed) await this.publishFlag();
  }

  private async publishFlag(): Promise<void> {
    const cfg = this.config();
    if (!cfg.rollout) return;
    const arms = this.sql.exec<{ arm: string; weight: number }>(`SELECT arm, weight FROM arms ORDER BY arm`).toArray();
    const candidates = arms.filter((a) => a.arm !== BASELINE);
    const total = candidates.reduce((s, a) => s + a.weight, 0);
    this.sql.exec(`UPDATE arms SET weight = ? WHERE arm = ?`, Math.max(0, 1 - total), BASELINE);
    const weights = Object.fromEntries(this.sql.exec<{ arm: string; weight: number }>(`SELECT arm, weight FROM arms`).toArray().map((a) => [a.arm, a.weight]));
    await workspaceStub(this.env, cfg.workspace).setFlag(cfg.rollout.flag, { change: cfg.id, weights });
    await this.append("rollout.weights", { flag: cfg.rollout.flag, weights });
  }

  private async settle(): Promise<ChangeView> {
    const cfg = this.config();
    const policy = this.policy();
    const threshold = this.threshold();
    const decided: { arm: string; verdict: Verdict }[] = [];
    for (const arm of this.running()) {
      const states = this.states(arm);
      const verdict = decide(states, policy, threshold, states[0].state.n);
      if (verdict.decision === "running") continue;
      const now = new Date().toISOString();
      this.sql.exec(`UPDATE arms SET decision = ?, verdict = ?, decided_at = ? WHERE arm = ?`, verdict.decision, JSON.stringify(verdict), now, arm);
      if (cfg.rollout) this.sql.exec(`UPDATE arms SET weight = ? WHERE arm = ?`, verdict.decision === "ship" ? 1 : 0, arm);
      decided.push({ arm, verdict });
    }
    for (const d of decided) {
      await this.append("arm.decided", { arm: d.arm, verdict: d.verdict as unknown as Json });
      this.sql.exec(`UPDATE tasks SET status = 'void' WHERE arm = ? AND status = 'open'`, d.arm);
    }
    if (decided.length) {
      if (cfg.rollout) await this.publishFlag();
      const view = await this.view();
      await workspaceStub(this.env, cfg.workspace).recordDecision(cfg.project, cfg.id, cfg.index, decided.map((d) => ({ arm: d.arm, decision: d.verdict.decision })));
      if (view.status === "decided") this.ctx.waitUntil(this.anchorVerdict());
      await this.notify(view.status === "decided" ? "change.decided" : "arm.decided", {
        arms: decided.map((d) => ({ arm: d.arm, decision: d.verdict.decision, reasons: d.verdict.reasons })) as unknown as Json,
      });
      return view;
    }
    return this.view();
  }

  async abort(by: string): Promise<ChangeView> {
    const running = this.running();
    for (const arm of running) this.sql.exec(`UPDATE arms SET decision = 'hold', decided_at = ?, verdict = ? WHERE arm = ?`, new Date().toISOString(), JSON.stringify({ decision: "hold", reasons: [`stopped by ${by}`], rules: [], threshold: this.threshold() }), arm);
    this.sql.exec(`UPDATE tasks SET status = 'void' WHERE status = 'open'`);
    await this.append("change.stopped", { by });
    if (this.config().rollout) {
      for (const arm of running) this.sql.exec(`UPDATE arms SET weight = 0 WHERE arm = ?`, arm);
      await this.publishFlag();
    }
    await this.notify("change.decided", { stopped: true });
    return this.view();
  }

  async anchored(): Promise<Record<string, unknown> | null> {
    return this.meta<Record<string, unknown>>("anchored") ?? null;
  }

  private async anchorVerdict(): Promise<void> {
    try {
      const view = await this.view();
      const ws = await workspaceStub(this.env, view.config.workspace).info();
      const stmt = statement(ws, view);
      if (this.env.ANCHOR === "off") {
        this.setMeta("anchored", stmt);
        return;
      }
      const receipt = await anchorStatement(this.env, stmt);
      this.setMeta("anchored", stmt);
      this.setMeta("anchor", receipt);
      await this.append("verdict.anchored", receipt as unknown as Json);
    } catch (err) {
      console.error(JSON.stringify({ anchor: this.config().id, error: err instanceof Error ? err.message : String(err) }));
    }
  }

  private async notify(type: string, data: Json): Promise<void> {
    const cfg = this.config();
    await workspaceStub(this.env, cfg.workspace).emit(type, cfg.id, { change: cfg.id, project: cfg.project, title: cfg.title, links: cfg.links, ...(data as Record<string, Json>) });
  }

  private notes(threshold: number): string[] {
    const cfg = this.config();
    const out: string[] = [];
    for (const g of cfg.policy.guardrails) {
      const needed = clustersNeeded(g.margin, 0.5, threshold, 2, (1 - g.margin) / 2);
      const label = cfg.metrics.find((m) => m.key === g.metric)?.label ?? g.metric;
      if (needed > cfg.policy.maxClusters) {
        out.push(`${label} allows a ${(g.margin * 100).toFixed(1)} point drop. Proving that takes about ${Number.isFinite(needed) ? needed.toLocaleString("en") : "unlimited"} observations even when nothing changed, more than the ${cfg.policy.maxClusters.toLocaleString("en")} allowed. Widen the margin or allow more.`);
      }
    }
    return out;
  }

  async view(): Promise<ChangeView> {
    const cfg = this.config();
    const threshold = this.threshold();
    const policy = this.policy();
    const arms = this.sql
      .exec<{ arm: string; name: string; ref: string | null; decision: string; verdict: string | null; decided_at: string | null; weight: number }>(`SELECT * FROM arms ORDER BY arm`)
      .toArray()
      .map((a) => {
        let verdict: Verdict | null = a.verdict ? (JSON.parse(a.verdict) as Verdict) : null;
        if (!verdict && a.arm !== BASELINE) {
          const states = this.states(a.arm);
          verdict = decide(states, policy, threshold, states[0].state.n);
        }
        return { arm: a.arm, name: a.name, ref: a.ref, decision: a.decision as Verdict["decision"], verdict, decidedAt: a.decided_at, weight: a.weight };
      });
    return {
      config: cfg,
      status: this.running().length ? "running" : "decided",
      arms,
      threshold,
      openTasks: this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM tasks WHERE status = 'open'`).one().n,
      notes: this.notes(threshold),
      head: await this.head(),
      anchor: this.meta<AnchorReceipt>("anchor") ?? null,
    };
  }

  async tasks(status: "open" | "done", limit: number): Promise<Json[]> {
    return this.sql
      .exec<Record<string, SqlStorageValue>>(`SELECT id, arm, metric, cluster, status, choice, reviewer, created_at, decided_at FROM tasks WHERE status = ? ORDER BY created_at LIMIT ?`, status, Math.min(limit, 500))
      .toArray() as unknown as Json[];
  }
}
