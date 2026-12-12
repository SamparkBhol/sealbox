export type Decision = "running" | "ship" | "reject" | "hold";

export interface Interval {
  low: number;
  high: number;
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

export interface Arm {
  arm: string;
  name: string;
  ref: string | null;
  decision: Decision;
  verdict: Verdict | null;
  decidedAt: string | null;
  weight: number;
}

export type Metric =
  | { key: string; label: string; source: "cases"; scorer: Record<string, unknown> & { kind: string } }
  | { key: string; label: string; source: "runs" | "traffic"; direction: "higher" | "lower"; scale: number; unit?: string }
  | { key: string; label: string; source: "reviews"; question: string; expertRate: number };

export interface PolicyRule {
  metric: string;
  test: "superiority" | "noninferiority";
  margin: number;
  slice?: string;
}

export interface Change {
  config: {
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
    policy: { alpha: number; primary: PolicyRule; guardrails: PolicyRule[]; maxClusters: number };
    rollout: { flag: string; stages: number[] } | null;
    links: Record<string, string>;
    createdBy: string;
    createdAt: string;
    isPublic: boolean;
  };
  status: "running" | "decided";
  arms: Arm[];
  threshold: number;
  openTasks: number;
  notes: string[];
  head: { seq: number; hash: string } | null;
  anchor: { uuid: string; logIndex: number; integratedTime: number; digest: string } | null;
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

export interface SuiteStats {
  config: { id: string; slug: string; name: string; mode: "sealed" | "open"; instructions: string };
  cases: number;
  clusters: number;
  sealedClusters: number;
  unspentClusters: number;
  pendingClusters: number;
  epochs: number;
  runs: number;
}

export interface Plan {
  effect: number;
  perDecision: number;
  decisionsLeft: number;
}

export interface Workspace {
  id: string;
  slug: string;
  name: string;
  region: "auto" | "eu";
  createdAt: string;
  role?: string;
}

export interface Entry {
  seq: number;
  kind: string;
  at: string;
  body: Record<string, unknown>;
  prev: string;
  hash: string;
}

export interface Task {
  id: string;
  question: string;
  context: unknown;
  left: unknown;
  right: unknown;
}

export type Trace = Record<string, Record<string, [number, number, number, number][]>>;

export interface Attestation {
  envelope: { payloadType: string; payload: string; signatures: { keyid: string; sig: string }[] };
  statement: Record<string, unknown>;
  rekor: { uuid: string; logIndex: number } | null;
  publicKey: string;
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const KEY = "sealbox.key";

export const credentials = {
  key: (): string | null => sessionStorage.getItem(KEY),
  setKey: (key: string | null) => (key ? sessionStorage.setItem(KEY, key) : sessionStorage.removeItem(KEY)),
};

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: "application/json" };
  const key = credentials.key();
  if (key && !path.startsWith("/public") && !path.startsWith("/auth")) headers.authorization = `Bearer ${key}`;
  else if (method !== "GET") headers["x-sealbox-csrf"] = "1";
  if (body !== undefined) headers["content-type"] = "application/json";
  if (method === "POST") headers["idempotency-key"] = crypto.randomUUID();
  const res = await fetch(`/v1${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin" });
  const data = (await res.json().catch(() => ({}))) as { error?: { code?: string; message?: string; details?: unknown } };
  if (!res.ok) {
    const details = Array.isArray(data.error?.details) ? (data.error?.details as { path?: string; message?: string }[]) : [];
    const detail = details.map((d) => [d.path, d.message].filter(Boolean).join(" ")).join("; ");
    throw new ApiError(res.status, data.error?.code ?? "error", [data.error?.message ?? `Request failed with ${res.status}`, detail].filter(Boolean).join(" "));
  }
  return data as T;
}

export const get = <T>(path: string) => call<T>("GET", path);
export const post = <T>(path: string, body?: unknown) => call<T>("POST", path, body ?? {});
export const patch = <T>(path: string, body: unknown) => call<T>("PATCH", path, body);
export const del = <T>(path: string) => call<T>("DELETE", path);

export async function ledger(path: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let after = 0;
  for (;;) {
    const page = await get<{ entries: Entry[] }>(`${path}?after=${after}`);
    out.push(...page.entries);
    if (page.entries.length < 500) return out;
    after = page.entries[page.entries.length - 1].seq;
  }
}

export function outcome(row: ChangeRow): Decision {
  if (row.status === "running") return "running";
  let arms: Record<string, string> = {};
  try {
    arms = row.outcome ? (JSON.parse(row.outcome) as Record<string, string>) : {};
  } catch {
    arms = {};
  }
  const d = Object.values(arms);
  if (d.includes("ship")) return "ship";
  if (d.length && d.every((x) => x === "reject")) return "reject";
  return "hold";
}

export function signed(x: number, digits = 1): string {
  return `${x > 0 ? "+" : ""}${x.toFixed(digits)}`;
}

export function times(x: number): string {
  if (!Number.isFinite(x)) return "never";
  if (x >= 1e6) return `${x.toExponential(1).replace("e+", "e")}×`;
  if (x >= 100) return `${Math.round(x).toLocaleString("en")}×`;
  return `${x.toFixed(x < 10 ? 2 : 1)}×`;
}

export function ago(iso: string | null): string {
  if (!iso) return "";
  const s = (Date.now() - Date.parse(iso)) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString("en", { day: "numeric", month: "short" });
}
