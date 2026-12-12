import { describe, expect, it } from "vitest";
import { confidenceSequence, eValue, initialState, toUnit, update } from "../src/stats/betting";
import { londThreshold, onlineEBH } from "../src/stats/online";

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

function diffSampler(rand: () => number, pBetter: number, pWorse: number) {
  return () => {
    const u = rand();
    if (u < pBetter) return 1;
    if (u < pBetter + pWorse) return -1;
    return 0;
  };
}

describe("betting e-process", () => {
  it("rarely crosses 1/alpha when the candidate is no better", () => {
    const alpha = 0.05;
    const runs = 2000;
    let crossed = 0;
    for (let r = 0; r < runs; r++) {
      const draw = diffSampler(rng(r + 1), 0.06, 0.06);
      let state = initialState();
      for (let i = 0; i < 400; i++) {
        state = update(state, toUnit(draw()), alpha);
        if (eValue(state) >= 1 / alpha) {
          crossed++;
          break;
        }
      }
    }
    expect(crossed / runs).toBeLessThanOrEqual(alpha);
  });

  it("stays below 1/alpha far more often when the candidate is worse", () => {
    const alpha = 0.05;
    let crossed = 0;
    for (let r = 0; r < 1000; r++) {
      const draw = diffSampler(rng(r + 7), 0.03, 0.09);
      let state = initialState();
      for (let i = 0; i < 400; i++) state = update(state, toUnit(draw()), alpha);
      if (eValue(state) >= 1 / alpha) crossed++;
    }
    expect(crossed).toBe(0);
  });

  it("finds a real gain", () => {
    const alpha = 0.05;
    let found = 0;
    for (let r = 0; r < 200; r++) {
      const draw = diffSampler(rng(r + 99), 0.12, 0.04);
      let state = initialState();
      for (let i = 0; i < 1500; i++) {
        state = update(state, toUnit(draw()), alpha);
        if (eValue(state) >= 1 / alpha) {
          found++;
          break;
        }
      }
    }
    expect(found / 200).toBeGreaterThan(0.9);
  });
});

describe("confidence sequence", () => {
  it("covers the true effect at every step in nearly all runs", () => {
    const alpha = 0.05;
    const truth = 0.1 - 0.05;
    let missed = 0;
    for (let r = 0; r < 500; r++) {
      const draw = diffSampler(rng(1000 + r), 0.1, 0.05);
      let state = initialState();
      for (let i = 0; i < 600; i++) {
        state = update(state, toUnit(draw()), alpha);
        const { low, high } = confidenceSequence(state, alpha);
        if (truth < low || truth > high) {
          missed++;
          break;
        }
      }
    }
    expect(missed / 500).toBeLessThanOrEqual(alpha);
  });

  it("shrinks as evidence grows", () => {
    const alpha = 0.05;
    const draw = diffSampler(rng(5), 0.1, 0.05);
    let state = initialState();
    const widths: number[] = [];
    for (let i = 1; i <= 2000; i++) {
      state = update(state, toUnit(draw()), alpha);
      if (i % 500 === 0) {
        const { low, high } = confidenceSequence(state, alpha);
        widths.push(high - low);
      }
    }
    for (let i = 1; i < widths.length; i++) expect(widths[i]).toBeLessThan(widths[i - 1]);
  });
});

describe("run wide control", () => {
  it("raises the bar for later candidates only through the horizon", () => {
    expect(londThreshold(0.05, 1, 100, 0)).toBeCloseTo(2000);
    expect(londThreshold(0.05, 7, 100, 3)).toBeCloseTo(500);
    expect(londThreshold(0.05, 101, 100, 0)).toBe(Infinity);
  });

  it("online e-BH keeps a superset of e-LOND", () => {
    const rand = rng(42);
    for (let trial = 0; trial < 200; trial++) {
      const tested = Array.from({ length: 30 }, (_, i) => ({ index: i + 1, e: rand() < 0.3 ? 400 + rand() * 4000 : rand() * 3 }));
      const lond = new Set<number>();
      for (const t of tested) if (t.e >= londThreshold(0.1, t.index, 30, [...lond].filter((k) => k < t.index).length)) lond.add(t.index);
      const ebh = onlineEBH(tested, 0.1, 30);
      for (const k of lond) expect(ebh.has(k)).toBe(true);
    }
  });

  it("holds the false keep rate across a whole run of null candidates", () => {
    const alpha = 0.1;
    const horizon = 40;
    let runsWithFalseKeep = 0;
    for (let r = 0; r < 300; r++) {
      let keeps = 0;
      for (let index = 1; index <= horizon; index++) {
        const draw = diffSampler(rng(r * 1000 + index), 0.05, 0.05);
        let state = initialState();
        for (let i = 0; i < 300; i++) {
          state = update(state, toUnit(draw()), alpha);
          if (eValue(state) >= londThreshold(alpha, index, horizon, keeps)) {
            keeps++;
            break;
          }
        }
      }
      if (keeps > 0) runsWithFalseKeep++;
    }
    expect(runsWithFalseKeep / 300).toBeLessThanOrEqual(alpha);
  });
});
