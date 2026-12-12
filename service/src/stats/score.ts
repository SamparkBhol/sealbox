import type { Json } from "../lib/hash";

export type Scorer =
  | { kind: "exact"; field?: string; caseSensitive?: boolean }
  | { kind: "number"; field?: string; tolerance: number; scale: number }
  | { kind: "fields"; fields: string[] }
  | { kind: "contains"; field?: string; terms: string[] }
  | { kind: "regex"; field?: string; pattern: string; flags?: string }
  | { kind: "token_f1"; field?: string }
  | { kind: "latency"; budgetMs: number }
  | { kind: "cost"; budget: number }
  | { kind: "flag"; meta: string; good: boolean }
  | { kind: "judge" }
  | { kind: "review" };

export interface Answer {
  output: Json;
  meta?: { latencyMs?: number; cost?: number; [key: string]: Json | undefined };
}

export const PAIRWISE = new Set(["judge", "review"]);

function pick(value: Json, field?: string): Json {
  if (!field) return value;
  let cur: Json = value;
  for (const part of field.split(".")) {
    if (cur && typeof cur === "object" && !Array.isArray(cur)) cur = (cur as Record<string, Json>)[part] ?? null;
    else return null;
  }
  return cur;
}

function text(value: Json): string {
  if (value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

function tokens(s: string): string[] {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter(Boolean);
}

function tokenF1(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.length && !y.length) return 1;
  if (!x.length || !y.length) return 0;
  const counts = new Map<string, number>();
  for (const t of y) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of x) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      common++;
      counts.set(t, c - 1);
    }
  }
  if (!common) return 0;
  const p = common / x.length;
  const r = common / y.length;
  return (2 * p * r) / (p + r);
}

function same(a: Json, b: Json, caseSensitive = false): boolean {
  if (typeof a === "number" && typeof b === "number") return a === b;
  const x = text(a).trim();
  const y = text(b).trim();
  return caseSensitive ? x === y : x.toLowerCase() === y.toLowerCase();
}

export function score(scorer: Scorer, answer: Answer, reference: Json): number {
  const out = answer.output;
  switch (scorer.kind) {
    case "exact":
      return same(pick(out, scorer.field), pick(reference, scorer.field), scorer.caseSensitive) ? 1 : 0;
    case "number": {
      const p = Number(pick(out, scorer.field));
      const y = Number(pick(reference, scorer.field));
      if (!Number.isFinite(p) || !Number.isFinite(y)) return 0;
      const err = Math.max(0, Math.abs(p - y) - scorer.tolerance);
      return 1 - Math.min(1, err / scorer.scale);
    }
    case "fields": {
      if (!scorer.fields.length) return 0;
      const hits = scorer.fields.filter((f) => same(pick(out, f), pick(reference, f))).length;
      return hits / scorer.fields.length;
    }
    case "contains": {
      const body = text(pick(out, scorer.field)).toLowerCase();
      if (!scorer.terms.length) return 1;
      return scorer.terms.filter((t) => body.includes(t.toLowerCase())).length / scorer.terms.length;
    }
    case "regex":
      return new RegExp(scorer.pattern, scorer.flags ?? "").test(text(pick(out, scorer.field))) ? 1 : 0;
    case "token_f1":
      return tokenF1(text(pick(out, scorer.field)), text(pick(reference, scorer.field)));
    case "latency": {
      const ms = Number(answer.meta?.latencyMs);
      return Number.isFinite(ms) ? 1 - Math.min(1, Math.max(0, ms) / scorer.budgetMs) : 0;
    }
    case "cost": {
      const c = Number(answer.meta?.cost);
      return Number.isFinite(c) ? 1 - Math.min(1, Math.max(0, c) / scorer.budget) : 0;
    }
    case "flag":
      return Boolean(answer.meta?.[scorer.meta]) === scorer.good ? 1 : 0;
    case "judge":
    case "review":
      throw new Error(`${scorer.kind} is pairwise and is not scored per answer`);
  }
}

export function pairDiff(scorer: Scorer, candidate: Answer, baseline: Answer, reference: Json): number {
  return score(scorer, candidate, reference) - score(scorer, baseline, reference);
}

export function preference(choice: "candidate" | "baseline" | "tie"): number {
  return choice === "candidate" ? 1 : choice === "baseline" ? -1 : 0;
}
