export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };

export type Role = "owner" | "admin" | "engineer" | "expert" | "viewer";
export type Scope = "admin" | "write" | "read" | "review" | "cases" | "runner" | "events";
export type Direction = "higher" | "lower";
export type Decision = "running" | "ship" | "reject" | "hold";
export type Verdict = "running" | "ship" | "reject" | "hold";

export type Scorer =
  | { kind: "exact"; field?: string; caseSensitive?: boolean }
  | { kind: "number"; field?: string; tolerance?: number; scale: number }
  | { kind: "fields"; fields: string[] }
  | { kind: "contains"; field?: string; terms: string[] }
  | { kind: "regex"; field?: string; pattern: string; flags?: string }
  | { kind: "token_f1"; field?: string }
  | { kind: "latency"; budgetMs: number }
  | { kind: "cost"; budget: number }
  | { kind: "flag"; meta: string; good: boolean };

interface MetricBase {
  key: string;
  label: string;
}

export type Metric =
  | (MetricBase & { source: "cases"; scorer: Scorer })
  | (MetricBase & { source: "runs"; direction: Direction; scale: number; unit?: string })
  | (MetricBase & { source: "traffic"; direction: Direction; scale: number; unit?: string })
  | (MetricBase & { source: "reviews"; question: string; expertRate?: number });

export interface Rule {
  metric: string;
  test?: "superiority" | "noninferiority";
  margin?: number;
  slice?: string;
}

export interface Policy {
  alpha?: number;
  primary: Rule;
  guardrails?: (Rule & { test?: "noninferiority" })[];
  maxClusters?: number;
}

export interface Version {
  name: string;
  ref?: string;
  commitment?: string;
}

export interface Links {
  jira?: string;
  pr?: string;
  ado?: string;
  salesforce?: string;
}

export interface NewProject {
  name: string;
  slug: string;
  description?: string;
  isPublic?: boolean;
  horizon?: number;
}

export interface NewSuite {
  name: string;
  slug: string;
  mode?: "sealed" | "open";
  instructions?: string;
}

export interface NewCase {
  input: Json;
  reference?: Json;
  cluster?: string;
  tags?: string[];
  source?: string;
}

export interface NewChange {
  project: string;
  title: string;
  description?: string;
  suite?: string;
  baseline: Version;
  candidates: Version[];
  metrics: Metric[];
  policy: Policy;
  rollout?: { flag: string; stages: number[] };
  links?: Links;
}

export interface Answer {
  output: Json;
  meta?: Record<string, Json>;
}

export interface CaseAnswer {
  case: number;
  arms: Record<string, Answer>;
  judge?: Record<string, "candidate" | "baseline" | "tie">;
  proofs?: Record<string, { side: "l" | "r"; hash: string }[]>;
}

export interface RunResult {
  seed: number;
  arms: Record<string, Record<string, number>>;
}

export interface TrafficEvent {
  unit: string;
  arm: string;
  metric: string;
  value: number;
}

export interface PairItem {
  context: Json;
  arms: Record<string, Json>;
  cluster?: string;
}

export type Subscription =
  | { kind: "webhook"; label: string; url: string; events?: string[] }
  | { kind: "teams"; label: string; url: string; events?: string[] }
  | { kind: "jira"; label: string; site: string; email: string; apiToken: string; transition?: { ship?: string; reject?: string }; events?: string[] };

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  region: "auto" | "eu";
  createdAt: string;
}

export interface Project {
  slug: string;
  name: string;
  description: string;
  isPublic: boolean;
  horizon: number;
  createdAt: string;
  changes: number;
  shipped: number;
}

export interface ChangeRow {
  id: string;
  project: string;
  index: number;
  title: string;
  status: string;
  outcome: string | null;
  createdBy: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface SuiteConfig {
  id: string;
  workspace: string;
  slug: string;
  name: string;
  mode: "sealed" | "open";
  instructions: string;
}

export interface SuiteStats {
  config: SuiteConfig;
  cases: number;
  clusters: number;
  sealedClusters: number;
  unspentClusters: number;
  pendingClusters: number;
  epochs: number;
  runs: number;
}

export interface RuleView {
  key: string;
  metric: string;
  test: "superiority" | "noninferiority";
  margin: number;
  slice?: string;
  n: number;
  effect: number;
  eValue: number;
  interval: { lo: number; hi: number };
  passed: boolean;
  failed: boolean;
}

export interface ArmVerdict {
  decision: Decision;
  reasons: string[];
  rules: RuleView[];
  threshold: number;
}

export interface Arm {
  arm: string;
  name: string;
  ref: string | null;
  decision: Decision;
  verdict: ArmVerdict | null;
  decidedAt: string | null;
  weight: number;
}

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
  metrics: Metric[];
  policy: Required<Policy>;
  rollout: { flag: string; stages: number[] } | null;
  links: Record<string, string>;
  createdBy: string;
  createdAt: string;
  isPublic: boolean;
}

export interface Change {
  config: ChangeConfig;
  status: "running" | "decided";
  arms: Arm[];
  threshold: number;
  openTasks: number;
  head: { seq: number; hash: string } | null;
  anchor: { uuid: string; logIndex: number; integratedTime: number; digest: string } | null;
}

export interface Draw {
  draw: string;
  arms: string[];
  cases: { id: number; cluster: string; input: Json }[];
}

export interface Seeds {
  draw: string;
  arms: string[];
  seeds: number[];
}

export interface Task {
  id: string;
  question: string;
  context: Json;
  left: Json;
  right: Json;
}

export interface Gate {
  change: string;
  verdict: Verdict;
  ship: boolean;
  done: boolean;
  arms: { arm: string; name: string; decision: Decision; reasons: string[] }[];
  url: string;
}

export interface Flag {
  key: string;
  change: string;
  weights: Record<string, number>;
  updatedAt: string;
}

export interface LedgerEntry {
  seq: number;
  kind: string;
  at: string;
  body: Json;
  prev: string;
  hash: string;
}
