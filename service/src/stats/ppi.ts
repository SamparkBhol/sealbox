import type { Range } from "./betting";

export interface Blend {
  rate: number;
}

export function blendRange(blend: Blend | null): Range {
  if (!blend || blend.rate >= 1) return { lo: -1, hi: 1 };
  const b = 1 + 2 / blend.rate;
  return { lo: -b, hi: b };
}

export function blended(judge: number, expert: number | null, sampled: boolean, blend: Blend): number {
  if (blend.rate >= 1) {
    if (expert === null) throw new Error("expert score missing");
    return expert;
  }
  if (!sampled) return judge;
  if (expert === null) throw new Error("expert score missing for a sampled case");
  return judge + (expert - judge) / blend.rate;
}

export function sampleForExpert(u: number, blend: Blend): boolean {
  return blend.rate >= 1 || u < blend.rate;
}
