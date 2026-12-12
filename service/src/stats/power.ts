export interface Plan {
  effect: number;
  perDecision: number;
  decisionsLeft: number;
}

export function clustersNeeded(effect: number, sd: number, threshold: number, range = 2): number {
  if (effect <= 0) return Infinity;
  const mu = effect / range;
  const s2 = (sd / range) ** 2;
  const growth = (mu * mu) / (2 * (s2 + mu * mu));
  return Math.ceil(Math.log(threshold) / growth);
}

export function plan(remaining: number, effects: number[], sd: number, threshold: number): Plan[] {
  return effects.map((effect) => {
    const perDecision = clustersNeeded(effect, sd, threshold);
    return { effect, perDecision, decisionsLeft: Number.isFinite(perDecision) ? Math.floor(remaining / perDecision) : 0 };
  });
}
