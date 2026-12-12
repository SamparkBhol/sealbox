export type LabelMetric = { type: "accuracy" } | { type: "absolute_error"; scale: number };
export type SeedMetric = { direction: "maximize" | "minimize"; low: number; high: number };

export function scoreLabel(metric: LabelMetric, prediction: string, label: string): number {
  if (metric.type === "accuracy") return prediction.trim() === label.trim() ? 1 : 0;
  const p = Number(prediction);
  const y = Number(label);
  if (!Number.isFinite(p) || !Number.isFinite(y)) return 0;
  return 1 - Math.min(1, Math.abs(p - y) / metric.scale);
}

export function seedDiff(metric: SeedMetric, candidate: number, parent: number): number {
  const span = metric.high - metric.low;
  const raw = (candidate - parent) / span;
  return metric.direction === "maximize" ? raw : -raw;
}
