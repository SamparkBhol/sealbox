import type { Flag } from "./types.js";

const BASELINE = "baseline";
const SPAN = 2 ** 64;

export async function bucket(flag: string, unit: string): Promise<number> {
  const digest = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${flag}:${unit}`)));
  const high = new DataView(digest.buffer).getBigUint64(0, false);
  return Number(high) / SPAN;
}

export function pick(weights: Record<string, number>, u: number): string {
  const arms = Object.keys(weights).sort();
  let acc = 0;
  for (const arm of arms) {
    acc += weights[arm];
    if (u < acc) return arm;
  }
  const live = arms.filter((a) => weights[a] > 0);
  return live.length ? live[live.length - 1] : BASELINE;
}

export async function assign(flag: Pick<Flag, "key" | "weights">, unit: string): Promise<string> {
  return pick(flag.weights, await bucket(flag.key, unit));
}
