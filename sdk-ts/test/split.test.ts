import { describe, expect, it } from "vitest";
import { assign, bucket, pick } from "../src/split.js";

const weights = { c2: 0.25, baseline: 0.5, c1: 0.25 };

describe("traffic split", () => {
  it("lands every unit in the same arm as the Python provider", async () => {
    const vectors: [string, string, string, number][] = [
      ["checkout_button", "user-1", "baseline", 0.3527909725767408],
      ["checkout_button", "user-3", "c1", 0.6826560706968074],
      ["checkout_button", "user-6", "c2", 0.8498544750862287],
      ["checkout_button", "user-9", "baseline", 0.04464439574822724],
      ["result_card", "visitor-42", "baseline", 0.3768944137930548],
      ["tone", "नमस्ते", "baseline", 0.0760421923441879],
      ["tone", "Priya", "baseline", 0.13431481466727876],
    ];
    for (const [flag, unit, arm, u] of vectors) {
      expect(await bucket(flag, unit)).toBe(u);
      expect(await assign({ key: flag, weights }, unit)).toBe(arm);
    }
  });

  it("follows the weights", async () => {
    const out: Record<string, number> = {};
    for (let i = 0; i < 20000; i++) {
      const a = await assign({ key: "checkout_button", weights: { baseline: 0.8, c1: 0.1, c2: 0.1 } }, `user-${i}`);
      out[a] = (out[a] ?? 0) + 1;
    }
    expect(out.baseline / 20000).toBeCloseTo(0.8, 1);
    expect(out.c1 / 20000).toBeCloseTo(0.1, 1);
    expect(out.c2 / 20000).toBeCloseTo(0.1, 1);
  });

  it("falls back to the last live arm, then to baseline", () => {
    expect(pick({ baseline: 0, c1: 1, c2: 0 }, 0.54)).toBe("c1");
    expect(pick({ baseline: 0.1, c1: 0.1 }, 0.54)).toBe("c1");
    expect(pick({ baseline: 0, c1: 0 }, 0.54)).toBe("baseline");
  });
});
