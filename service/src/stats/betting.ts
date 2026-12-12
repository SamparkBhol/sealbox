export interface Range {
  lo: number;
  hi: number;
}

export interface BettingState {
  lo: number;
  hi: number;
  m: number;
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

export const BET_CAP = 0.5;
export const CS_CAP = 0.5;

export const UNIT: Range = { lo: -1, hi: 1 };

export function initialState(nullMean = 0, range: Range = UNIT): BettingState {
  if (!(range.hi > range.lo)) throw new RangeError("empty range");
  const m = (nullMean - range.lo) / (range.hi - range.lo);
  if (!(m > 0 && m < 1)) throw new RangeError("null mean must lie inside the range");
  return {
    lo: range.lo,
    hi: range.hi,
    m,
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

export function toUnit(value: number, state: Pick<BettingState, "lo" | "hi"> = UNIT): number {
  const clipped = Math.max(state.lo, Math.min(state.hi, value));
  return (clipped - state.lo) / (state.hi - state.lo);
}

function fromUnit(u: number, state: Pick<BettingState, "lo" | "hi">): number {
  return state.lo + u * (state.hi - state.lo);
}

export function betSize(state: BettingState): number {
  const gap = state.mean - state.m;
  const raw = gap / (state.variance + gap * gap);
  return Math.max(0, Math.min(BET_CAP / state.m, raw));
}

export function csLambda(state: BettingState, alpha: number): number {
  const t = state.n + 1;
  const value = Math.sqrt((2 * Math.log(2 / alpha)) / (state.variance * t * Math.log(1 + t)));
  return Math.min(value, CS_CAP);
}

function psiE(lambda: number): number {
  return (-Math.log(1 - lambda) - lambda) / 4;
}

export function observe(state: BettingState, value: number, alpha: number): BettingState {
  const x = toUnit(value, state);
  const lambda = betSize(state);
  const lambdaCs = csLambda(state, alpha);
  const v = 4 * (x - state.mean) ** 2;
  const n = state.n + 1;
  const sum = state.sum + x;
  const mean = (0.5 + sum) / (n + 1);
  const sumSqDev = state.sumSqDev + (x - mean) ** 2;
  return {
    ...state,
    n,
    sum,
    sumSqDev,
    mean,
    variance: (0.25 + sumSqDev) / (n + 1),
    logCapital: state.logCapital + Math.log1p(lambda * (x - state.m)),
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
  if (state.sumLambdaCs === 0) return { low: state.lo, high: state.hi };
  const centre = state.sumLambdaX / state.sumLambdaCs;
  const width = (Math.log(2 / alpha) + state.sumPenalty) / state.sumLambdaCs;
  return {
    low: fromUnit(Math.max(0, centre - width), state),
    high: fromUnit(Math.min(1, centre + width), state),
  };
}

export function meanEffect(state: BettingState): number {
  if (state.n === 0) return 0;
  return fromUnit(state.sum / state.n, state);
}
