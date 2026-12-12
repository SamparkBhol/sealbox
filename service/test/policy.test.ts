import { describe, expect, it } from "vitest";
import { confidenceSequence, eValue, initialState, observe } from "../src/stats/betting";
import { pairedClustered } from "../src/stats/fixed";
import { clustersNeeded } from "../src/stats/power";
import { advance, decide, start, type Policy } from "../src/stats/policy";
import { blendRange, blended, sampleForExpert } from "../src/stats/ppi";

function rng(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function ternary(rand: () => number, up: number, down: number) {
  return () => {
    const u = rand();
    return u < up ? 1 : u < up + down ? -1 : 0;
  };
}

const policy: Policy = {
  alpha: 0.05,
  primary: { key: "quality", metric: "quality", test: "superiority", margin: 0 },
  guardrails: [{ key: "latency", metric: "latency", test: "noninferiority", margin: 0.05 }],
  maxClusters: 3000,
};

describe("non-inferiority", () => {
  it("rarely passes when the true drop sits exactly at the margin", () => {
    const alpha = 0.05;
    let passed = 0;
    for (let r = 0; r < 600; r++) {
      const draw = ternary(rng(r + 3), 0.1, 0.15);
      let state = initialState(-0.05);
      for (let i = 0; i < 2000; i++) {
        state = observe(state, draw(), alpha);
        if (eValue(state) >= 1 / alpha && confidenceSequence(state, alpha).low > -0.05) {
          passed++;
          break;
        }
      }
    }
    expect(passed / 600).toBeLessThanOrEqual(alpha);
  });

  it("passes quickly when nothing changes", () => {
    const draw = ternary(rng(9), 0.05, 0.05);
    let state = initialState(-0.05);
    let n = 0;
    while (eValue(state) < 20 && n < 5000) {
      state = observe(state, draw(), 0.05);
      n++;
    }
    expect(n).toBeLessThan(1500);
  });
});

describe("gate policy", () => {
  function run(seed: number, quality: [number, number], latency: [number, number]) {
    const q = ternary(rng(seed), ...quality);
    const l = ternary(rng(seed + 50_000), ...latency);
    let states = start(policy, () => ({ lo: -1, hi: 1 }));
    for (let i = 0; i < policy.maxClusters; i++) {
      states = advance(states, "quality", q(), policy.alpha);
      states = advance(states, "latency", l(), policy.alpha);
      const v = decide(states, policy, 40, i + 1);
      if (v.decision !== "running") return v;
    }
    return decide(states, policy, 40, policy.maxClusters);
  }

  it("ships a real improvement that keeps latency", () => {
    let ship = 0;
    for (let r = 0; r < 60; r++) if (run(r * 7 + 1, [0.15, 0.05], [0.05, 0.05]).decision === "ship") ship++;
    expect(ship / 60).toBeGreaterThan(0.9);
  });

  it("rejects an improvement that breaks the latency guardrail", () => {
    let shipped = 0;
    for (let r = 0; r < 60; r++) if (run(r * 13 + 5, [0.15, 0.05], [0.02, 0.2]).decision === "ship") shipped++;
    expect(shipped).toBe(0);
  });

  it("explains itself", () => {
    const v = run(77, [0.15, 0.05], [0.05, 0.05]);
    expect(v.reasons.join(" ")).toMatch(/quality improves/);
    expect(v.reasons.join(" ")).toMatch(/latency does not get worse by more than 5.0 points/);
  });
});

describe("judge plus experts", () => {
  it("is unbiased and keeps error control when the judge is biased", () => {
    const alpha = 0.05;
    const rate = 0.25;
    let crossed = 0;
    for (let r = 0; r < 400; r++) {
      const rand = rng(r + 400);
      let state = initialState(0, blendRange({ rate }));
      for (let i = 0; i < 1500; i++) {
        const truth = rand() < 0.5 ? 1 : -1;
        const judge = rand() < 0.75 ? 1 : truth;
        const sampled = sampleForExpert(rand(), { rate });
        state = observe(state, blended(judge, sampled ? truth : null, sampled, { rate }), alpha);
        if (eValue(state) >= 1 / alpha) {
          crossed++;
          break;
        }
      }
    }
    expect(crossed / 400).toBeLessThanOrEqual(alpha);
  });

  it("needs fewer expert reviews than experts alone when the judge is good", () => {
    function reviews(rate: number, seed: number): number {
      const rand = rng(seed);
      let state = initialState(0, blendRange({ rate }));
      let expert = 0;
      for (let i = 0; i < 20000; i++) {
        const truth = rand() < 0.62 ? 1 : -1;
        const judge = rand() < 0.95 ? truth : -truth;
        const sampled = sampleForExpert(rand(), { rate });
        if (sampled) expert++;
        state = observe(state, blended(judge, sampled ? truth : null, sampled, { rate }), 0.05);
        if (eValue(state) >= 40) return expert;
      }
      return expert;
    }
    let alone = 0;
    let blend = 0;
    for (let s = 0; s < 30; s++) {
      alone += reviews(1, s + 1);
      blend += reviews(0.3, s + 1);
    }
    expect(blend).toBeLessThan(alone * 0.7);
  });
});

describe("clustered fixed runs", () => {
  it("covers at the nominal rate when cases within a cluster move together", () => {
    let missed = 0;
    for (let r = 0; r < 400; r++) {
      const rand = rng(r + 9000);
      const diffs: { cluster: string; diff: number }[] = [];
      for (let g = 0; g < 40; g++) {
        const shift = rand() < 0.5 ? 0.4 : -0.4;
        for (let k = 0; k < 6; k++) diffs.push({ cluster: `g${g}`, diff: Math.max(-1, Math.min(1, shift + (rand() - 0.5))) });
      }
      const res = pairedClustered(diffs, 0.05);
      if (res.low > 0 || res.high < 0) missed++;
    }
    expect(missed / 400).toBeLessThan(0.08);
  });
});

describe("power planner", () => {
  it("is within a factor of two of simulation", () => {
    const effect = 0.1;
    const planned = clustersNeeded(effect, 0.55, 40);
    const steps: number[] = [];
    for (let r = 0; r < 40; r++) {
      const draw = ternary(rng(r + 77), 0.2, 0.1);
      let state = initialState();
      let n = 0;
      while (eValue(state) < 40 && n < 20000) {
        state = observe(state, draw(), 0.05);
        n++;
      }
      steps.push(n);
    }
    steps.sort((a, b) => a - b);
    const median = steps[20];
    expect(planned).toBeGreaterThan(median / 2);
    expect(planned).toBeLessThan(median * 2);
  });
});
