import { confidenceSequence, eValue, initialState, meanEffect, observe, type BettingState, type Interval, type Range } from "./betting";

export type Test = "superiority" | "noninferiority";

export interface Rule {
  key: string;
  metric: string;
  test: Test;
  margin: number;
  slice?: string;
  name?: string;
}

export interface Policy {
  alpha: number;
  primary: Rule;
  guardrails: Rule[];
  maxClusters: number;
}

export type Decision = "running" | "ship" | "reject" | "hold";

export interface RuleState {
  rule: Rule;
  state: BettingState;
}

export interface RuleView {
  key: string;
  metric: string;
  test: Test;
  margin: number;
  slice?: string;
  name?: string;
  n: number;
  effect: number;
  eValue: number;
  interval: Interval;
  passed: boolean;
  failed: boolean;
}

export interface Verdict {
  decision: Decision;
  reasons: string[];
  rules: RuleView[];
  threshold: number;
}

export function nullFor(rule: Rule): number {
  return rule.test === "superiority" ? 0 : -rule.margin;
}

export function rules(policy: Policy): Rule[] {
  return [policy.primary, ...policy.guardrails];
}

export function start(policy: Policy, range: (rule: Rule) => Range): RuleState[] {
  return rules(policy).map((rule) => ({ rule, state: initialState(nullFor(rule), range(rule)) }));
}

export function advance(states: RuleState[], rule: string, value: number, alpha: number): RuleState[] {
  return states.map((s) => (s.rule.key === rule ? { rule: s.rule, state: observe(s.state, value, alpha) } : s));
}

function view(s: RuleState, alpha: number, threshold: number): RuleView {
  const e = eValue(s.state);
  const interval = confidenceSequence(s.state, alpha);
  const bar = nullFor(s.rule);
  return {
    key: s.rule.key,
    metric: s.rule.metric,
    test: s.rule.test,
    margin: s.rule.margin,
    slice: s.rule.slice,
    name: s.rule.name,
    n: s.state.n,
    effect: meanEffect(s.state),
    eValue: e,
    interval,
    passed: e >= threshold && interval.low > bar,
    failed: interval.high <= bar,
  };
}

function label(v: RuleView): string {
  const named = v.name ?? v.metric;
  const base = /^[A-Z][a-z]/.test(named) ? named[0].toLowerCase() + named.slice(1) : named;
  const scope = v.slice ? `${base} on ${v.slice.replace(/^[a-z]+:/, "")}` : base;
  return v.test === "superiority" ? `${scope} improves` : `${scope} does not get worse by more than ${(v.margin * 100).toFixed(1).replace(/\.0$/, "")} points`;
}

export function decide(states: RuleState[], policy: Policy, threshold: number, clusters: number): Verdict {
  const views = states.map((s) => view(s, policy.alpha, threshold));
  const primary = views[0];
  const guards = views.slice(1);
  const reasons: string[] = [];
  const broken = views.filter((v) => v.failed);
  if (broken.length) {
    for (const v of broken) reasons.push(`ruled out that ${label(v)}`);
    return { decision: "reject", reasons, rules: views, threshold };
  }
  if (views.every((v) => v.passed)) {
    reasons.push(`shown that ${label(primary)}`);
    for (const g of guards) reasons.push(`shown that ${label(g)}`);
    return { decision: "ship", reasons, rules: views, threshold };
  }
  if (clusters >= policy.maxClusters) {
    for (const v of views.filter((x) => !x.passed)) reasons.push(`not yet shown that ${label(v)}`);
    return { decision: "hold", reasons, rules: views, threshold };
  }
  return { decision: "running", reasons, rules: views, threshold };
}
