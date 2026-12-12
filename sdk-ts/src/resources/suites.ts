import type { Json, LedgerEntry, NewCase, NewSuite, SuiteConfig, SuiteStats } from "../types.js";
import { seg, type Caller } from "./caller.js";

const BATCH = 500;

export interface SuitePlan {
  suite: SuiteStats;
  plan: unknown;
}

export interface SpentCase {
  id: number;
  cluster: string;
  input: Json;
  reference: Json | null;
  tags: string[];
  spentBy: string | null;
}

export function suites(c: Caller) {
  const base = `/v1/w/${seg(c.ws)}/suites`;
  const one = (slug: string) => `${base}/${seg(slug)}`;
  return {
    create: async (input: NewSuite) => (await c.send<{ suite: SuiteConfig }>("POST", base, input)).suite,
    list: async () => (await c.get<{ suites: SuiteStats[] }>(base)).suites,
    get: (slug: string) => c.get<SuitePlan>(one(slug)),
    async addCases(slug: string, cases: NewCase[]): Promise<{ added: number; first: number }> {
      let added = 0;
      let first = -1;
      for (let i = 0; i < cases.length; i += BATCH) {
        const r = await c.send<{ added: number; first: number }>("POST", `${one(slug)}/cases`, { cases: cases.slice(i, i + BATCH) });
        if (first < 0) first = r.first;
        added += r.added;
      }
      return { added, first };
    },
    seal: async (slug: string) => (await c.send<{ sealed: { epoch: number; clusters: number } | null }>("POST", `${one(slug)}/seal`)).sealed,
    spent: async (slug: string, after = -1, limit = 100) => (await c.get<{ cases: SpentCase[] }>(`${one(slug)}/cases`, { after, limit })).cases,
    ledger: async (slug: string, after = 0) => (await c.get<{ entries: LedgerEntry[] }>(`${one(slug)}/ledger`, { after })).entries,
    otlp: (slug: string, traces: unknown) => c.send<{ added: number }>("POST", `${one(slug)}/otlp/v1/traces`, traces),
    huggingface: (slug: string, spec: { dataset: string; config?: string; split?: string; input: string[]; reference?: string[]; cluster?: string; offset?: number; limit?: number }) =>
      c.send<{ added: number; first?: number }>("POST", `${one(slug)}/import/huggingface`, spec),
  };
}
