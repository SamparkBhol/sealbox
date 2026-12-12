import { describe, expect, it } from "vitest";
import { pairDiff, score } from "../src/stats/score";

describe("scorers", () => {
  it("compare fields, numbers, text and meta", () => {
    expect(score({ kind: "exact", field: "label" }, { output: { label: " Refund " } }, { label: "refund" })).toBe(1);
    expect(score({ kind: "number", tolerance: 1, scale: 10 }, { output: 16 }, 10)).toBeCloseTo(0.5);
    expect(score({ kind: "fields", fields: ["a", "b.c"] }, { output: { a: 1, b: { c: "x" } } }, { a: 1, b: { c: "y" } })).toBe(0.5);
    expect(score({ kind: "contains", terms: ["policy", "refund"] }, { output: "Our refund policy" }, null)).toBe(1);
    expect(score({ kind: "regex", pattern: "^\\d{4}$" }, { output: "2026" }, null)).toBe(1);
    expect(score({ kind: "token_f1" }, { output: "the cat sat" }, "the cat sat down")).toBeCloseTo(0.857, 2);
    expect(score({ kind: "latency", budgetMs: 2000 }, { output: null, meta: { latencyMs: 500 } }, null)).toBe(0.75);
    expect(score({ kind: "flag", meta: "refused", good: false }, { output: null, meta: { refused: true } }, null)).toBe(0);
  });

  it("diffs candidate against baseline", () => {
    expect(pairDiff({ kind: "exact" }, { output: "a" }, { output: "b" }, "a")).toBe(1);
    expect(pairDiff({ kind: "exact" }, { output: "b" }, { output: "a" }, "a")).toBe(-1);
  });
});
