import { BET_CAP } from "./betting";

export interface Plan {
  effect: number;
  perDecision: number;
  decisionsLeft: number;
}

export function clustersNeeded(effect: number, sd: number, threshold: number, range = 2, nullShare = 0.5): number {
  if (effect <= 0) return Infinity;
  const mu = effect / range;
  const s2 = (sd / range) ** 2;
  const bet = Math.min(mu / (s2 + mu * mu), BET_CAP / nullShare);
  const growth = bet * mu - (bet * bet * (s2 + mu * mu)) / 2;
  return growth > 0 ? Math.ceil(Math.log(threshold) / growth) : Infinity;
}

export function plan(remaining: number, effects: number[], sd: number, threshold: number): Plan[] {
  return effects.map((effect) => {
    const perDecision = clustersNeeded(effect, sd, threshold);
    return { effect, perDecision, decisionsLeft: Number.isFinite(perDecision) ? Math.floor(remaining / perDecision) : 0 };
  });
}
