import { describe, expect, it } from "vitest";
import { Outcomes } from "../src/outcomes.js";

describe("outcome exporter", () => {
  it("batches per change and keeps failed batches for the next flush", async () => {
    const sent: { change: string; n: number; key?: string }[] = [];
    let fail = true;
    const sink = {
      events: async (change: string, events: unknown[], key?: string) => {
        if (fail) throw new Error("down");
        sent.push({ change, n: events.length, key });
        return { accepted: events.length, paired: 0 };
      },
    };
    const out = new Outcomes(sink, { maxBatch: 400, flushMs: 0 });
    for (let i = 0; i < 300; i++) out.record("chg_a", { unit: `u${i}`, arm: "c1", metric: "convert", value: 1 });
    for (let i = 0; i < 50; i++) out.record("chg_b", { unit: `u${i}`, arm: "baseline", metric: "convert", value: 0 });
    await out.flush();
    expect(out.pending()).toBe(350);
    fail = false;
    for (let i = 0; i < 600; i++) out.record("chg_a", { unit: `v${i}`, arm: "c1", metric: "convert", value: 0 });
    await out.close();
    expect(out.pending()).toBe(0);
    expect(sent.filter((s) => s.change === "chg_a").reduce((n, s) => n + s.n, 0)).toBe(900);
    expect(sent.find((s) => s.change === "chg_b")?.n).toBe(50);
    expect(sent.every((s) => s.n <= 400 && typeof s.key === "string")).toBe(true);
  });
});
