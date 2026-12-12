export interface Interval {
  low: number;
  high: number;
}

export interface Candidate {
  index: number;
  name: string;
  parent: number | null;
  commitment: string;
  claim: number | null;
  status: "open" | "kept" | "dropped";
  samples: number;
  eValue: number;
  threshold: number | null;
  effect: number;
  interval: Interval;
  createdAt: string;
  decidedAt: string | null;
}

export interface Project {
  id: string;
  slug: string;
  name: string;
  kind: "labels" | "seeds";
  isPublic: boolean;
  createdAt: string;
}

export interface Anchor {
  seq: number;
  head: string;
  uuid: string;
  logIndex: number;
  integratedTime: number;
  digest: string;
}

export interface Summary {
  project: Project;
  config: { kind: string; alpha: number; horizon: number; batch: number; cap: number };
  incumbent: number | null;
  candidates: Candidate[];
  certified: number[];
  pool: { total: number; unspent: number };
  head: { seq: number; hash: string } | null;
  anchor: Anchor | null;
}

export interface Entry {
  seq: number;
  kind: string;
  at: string;
  body: Record<string, unknown>;
  prev: string;
  hash: string;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(path, { headers: { accept: "application/json" } });
  if (!res.ok) {
    const problem = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
    throw new Error(problem.error?.message ?? `Request failed with ${res.status}`);
  }
  return res.json() as Promise<T>;
}

export const publicProjects = () => get<{ projects: Project[] }>("/v1/public").then((r) => r.projects);
export const summary = (slug: string) => get<Summary>(`/v1/public/${slug}`);

export async function ledger(slug: string): Promise<Entry[]> {
  const out: Entry[] = [];
  let after = 0;
  for (;;) {
    const page = await get<{ entries: Entry[] }>(`/v1/public/${slug}/ledger?after=${after}&limit=500`);
    out.push(...page.entries);
    if (page.entries.length < 500) return out;
    after = page.entries[page.entries.length - 1].seq;
  }
}

export function pct(x: number, digits = 1): string {
  const v = x * 100;
  return `${v > 0 ? "+" : ""}${v.toFixed(digits)}%`;
}

export function times(x: number): string {
  if (!Number.isFinite(x)) return "never";
  if (x >= 1e6) return `${x.toExponential(1).replace("e+", "e")}×`;
  if (x >= 100) return `${Math.round(x).toLocaleString("en")}×`;
  return `${x.toFixed(x < 10 ? 2 : 1)}×`;
}
