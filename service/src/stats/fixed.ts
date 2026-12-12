export interface FixedResult {
  clusters: number;
  cases: number;
  mean: number;
  se: number;
  low: number;
  high: number;
}

function normalQuantile(p: number): number {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const lowTail = 0.02425;
  if (p < lowTail) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - lowTail) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

export function tQuantile(p: number, df: number): number {
  const z = normalQuantile(p);
  if (!Number.isFinite(df) || df > 1e6) return z;
  const z3 = z ** 3;
  const z5 = z ** 5;
  const z7 = z ** 7;
  return (
    z +
    (z3 + z) / (4 * df) +
    (5 * z5 + 16 * z3 + 3 * z) / (96 * df ** 2) +
    (3 * z7 + 19 * z5 + 17 * z3 - 15 * z) / (384 * df ** 3)
  );
}

export function pairedClustered(diffs: { cluster: string; diff: number }[], alpha: number): FixedResult {
  const groups = new Map<string, { sum: number; n: number }>();
  for (const { cluster, diff } of diffs) {
    const g = groups.get(cluster) ?? { sum: 0, n: 0 };
    g.sum += diff;
    g.n += 1;
    groups.set(cluster, g);
  }
  const g = groups.size;
  const n = diffs.length;
  if (g < 2) return { clusters: g, cases: n, mean: n ? diffs.reduce((s, d) => s + d.diff, 0) / n : 0, se: Infinity, low: -1, high: 1 };
  const mean = diffs.reduce((s, d) => s + d.diff, 0) / n;
  let acc = 0;
  for (const { sum, n: k } of groups.values()) acc += (sum - k * mean) ** 2;
  const se = Math.sqrt((g / (g - 1)) * acc) / n;
  const t = tQuantile(1 - alpha / 2, g - 1);
  return { clusters: g, cases: n, mean, se, low: mean - t * se, high: mean + t * se };
}
