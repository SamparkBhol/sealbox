export function gamma(index: number, horizon: number): number {
  return index >= 1 && index <= horizon ? 1 / horizon : 0;
}

export function londThreshold(alpha: number, index: number, horizon: number, priorKeeps: number): number {
  const g = gamma(index, horizon);
  if (g === 0) return Infinity;
  return 1 / (alpha * g * (priorKeeps + 1));
}

export interface Tested {
  index: number;
  e: number;
}

export function onlineEBH(tested: Tested[], alpha: number, horizon: number): Set<number> {
  const t = tested.length;
  let best = 0;
  for (let k = t; k >= 1; k--) {
    let count = 0;
    for (const item of tested) {
      const g = gamma(item.index, horizon);
      if (g > 0 && item.e >= 1 / (k * alpha * g)) count++;
    }
    if (count >= k) {
      best = k;
      break;
    }
  }
  const kept = new Set<number>();
  if (best === 0) return kept;
  for (const item of tested) {
    const g = gamma(item.index, horizon);
    if (g > 0 && item.e >= 1 / (best * alpha * g)) kept.add(item.index);
  }
  return kept;
}
