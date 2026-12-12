export interface BettingState {
  n: number;
  sum: number;
  sumSqDev: number;
  mean: number;
  variance: number;
  logCapital: number;
  sumLambdaCs: number;
  sumLambdaX: number;
  sumPenalty: number;
}

export const NULL_MEAN = 0.5;
export const BET_CAP = 0.5;
export const CS_CAP = 0.5;

export function initialState(): BettingState {
  return {
    n: 0,
    sum: 0,
    sumSqDev: 0,
    mean: 0.5,
    variance: 0.25,
    logCapital: 0,
    sumLambdaCs: 0,
    sumLambdaX: 0,
    sumPenalty: 0,
  };
}

export function toUnit(diff: number): number {
  const clipped = Math.max(-1, Math.min(1, diff));
  return (clipped + 1) / 2;
}

export function betSize(state: BettingState): number {
  const gap = state.mean - NULL_MEAN;
  const raw = gap / (state.variance + gap * gap);
  return Math.max(0, Math.min(BET_CAP / NULL_MEAN, raw));
}

export function csLambda(state: BettingState, alpha: number): number {
  const t = state.n + 1;
  const value = Math.sqrt((2 * Math.log(2 / alpha)) / (state.variance * t * Math.log(1 + t)));
  return Math.min(value, CS_CAP);
}

function psiE(lambda: number): number {
  return (-Math.log(1 - lambda) - lambda) / 4;
}

export function update(state: BettingState, x: number, alpha: number): BettingState {
  const lambda = betSize(state);
  const lambdaCs = csLambda(state, alpha);
  const v = 4 * (x - state.mean) ** 2;
  const n = state.n + 1;
  const sum = state.sum + x;
  const mean = (0.5 + sum) / (n + 1);
  const sumSqDev = state.sumSqDev + (x - mean) ** 2;
  return {
    n,
    sum,
    sumSqDev,
    mean,
    variance: (0.25 + sumSqDev) / (n + 1),
    logCapital: state.logCapital + Math.log1p(lambda * (x - NULL_MEAN)),
    sumLambdaCs: state.sumLambdaCs + lambdaCs,
    sumLambdaX: state.sumLambdaX + lambdaCs * x,
    sumPenalty: state.sumPenalty + v * psiE(lambdaCs),
  };
}

export function eValue(state: BettingState): number {
  return Math.exp(state.logCapital);
}

export interface Interval {
  low: number;
  high: number;
}

export function confidenceSequence(state: BettingState, alpha: number): Interval {
  if (state.sumLambdaCs === 0) return { low: -1, high: 1 };
  const centre = state.sumLambdaX / state.sumLambdaCs;
  const width = (Math.log(2 / alpha) + state.sumPenalty) / state.sumLambdaCs;
  const low = Math.max(0, centre - width);
  const high = Math.min(1, centre + width);
  return { low: 2 * low - 1, high: 2 * high - 1 };
}

export function meanEffect(state: BettingState): number {
  if (state.n === 0) return 0;
  return 2 * (state.sum / state.n) - 1;
}
