import { useMemo } from "react";
import { pct, times } from "../api";
import { Rough, sketch } from "./sketch";

export interface EvidencePoint {
  n: number;
  e: number;
  low: number;
  high: number;
}

const W = 640;
const H = 300;
const PAD = { left: 56, right: 24, top: 24, bottom: 44 };

function scale(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  return (v: number) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
}

export function EvidenceChart({ points, threshold, label }: { points: EvidencePoint[]; threshold: number | null; label: string }) {
  const shapes = useMemo(() => {
    const maxN = Math.max(64, ...points.map((p) => p.n));
    const logs = points.map((p) => Math.log10(Math.max(p.e, 1e-3)));
    const bar = threshold && Number.isFinite(threshold) ? Math.log10(threshold) : 3;
    const top = Math.max(bar + 0.6, ...logs);
    const bottom = Math.min(-1, ...logs);
    const x = scale([0, maxN], [PAD.left, W - PAD.right]);
    const y = scale([bottom, top], [H - PAD.bottom, PAD.top]);
    const path: [number, number][] = [[x(0), y(0)], ...points.map((p, i) => [x(p.n), y(logs[i])] as [number, number])];
    const ticks = [];
    for (let t = Math.ceil(bottom); t <= Math.floor(top); t++) ticks.push(t);
    return {
      axis: sketch.linear([[PAD.left, PAD.top], [PAD.left, H - PAD.bottom], [W - PAD.right, H - PAD.bottom]], { roughness: 0.6, seed: 3 }),
      bar: sketch.line(PAD.left, y(bar), W - PAD.right, y(bar), { roughness: 0.4, strokeWidth: 2.2, seed: 5 }),
      unity: sketch.line(PAD.left, y(0), W - PAD.right, y(0), { roughness: 0.3, strokeWidth: 1, seed: 9, strokeLineDash: [4, 6] }),
      line: points.length ? sketch.linear(path, { roughness: 0.9, strokeWidth: 2.6, seed: 11 }) : null,
      barY: y(bar),
      zeroY: y(0),
      ticks: ticks.map((t) => ({ t, y: y(t) })),
      maxN,
      last: points.length ? { x: x(points[points.length - 1].n), y: y(logs[logs.length - 1]) } : null,
    };
  }, [points, threshold]);

  return (
    <svg className="chart draw" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label}>
      <Rough shape={shapes.axis} />
      <g style={{ color: "var(--margin)" }}>
        <Rough shape={shapes.bar} />
      </g>
      <g style={{ color: "var(--pencil)" }}>
        <Rough shape={shapes.unity} />
      </g>
      {shapes.line && (
        <g style={{ color: "var(--hatch)" }} className="ink-line">
          <Rough shape={shapes.line} className="ink" />
        </g>
      )}
      {shapes.ticks.map(({ t, y }) => (
        <text key={t} x={PAD.left - 10} y={y + 5} textAnchor="end" fontSize="15">
          {t === 0 ? "1×" : `10${t < 0 ? "⁻" : ""}${["⁰", "¹", "²", "³", "⁴", "⁵", "⁶", "⁷", "⁸", "⁹"][Math.abs(t)] ?? Math.abs(t)}`}
        </text>
      ))}
      <text x={W - PAD.right} y={shapes.barY - 10} textAnchor="end" fontSize="17" style={{ fill: "var(--margin)" }}>
        the bar to keep it: {threshold ? times(threshold) : "not set"}
      </text>
      <text x={PAD.left + 8} y={shapes.zeroY + 20} fontSize="14" style={{ fill: "var(--pencil)" }}>
        no evidence either way
      </text>
      <text x={(W + PAD.left) / 2} y={H - 8} textAnchor="middle" fontSize="15">
        fresh sealed labels spent
      </text>
      <text x={W - PAD.right} y={H - PAD.bottom + 20} textAnchor="end" fontSize="14">
        {shapes.maxN.toLocaleString("en")}
      </text>
      {shapes.last && <circle cx={shapes.last.x} cy={shapes.last.y} r="5" fill="var(--hatch)" />}
    </svg>
  );
}

export function IntervalChart({ points, claim }: { points: EvidencePoint[]; claim: number | null }) {
  const shapes = useMemo(() => {
    const maxN = Math.max(64, ...points.map((p) => p.n));
    const vals = points.flatMap((p) => [p.low, p.high]).concat(claim ?? 0, 0);
    const lo = Math.max(-1, Math.min(...vals) - 0.02);
    const hi = Math.min(1, Math.max(...vals) + 0.02);
    const x = scale([0, maxN], [PAD.left, W - PAD.right]);
    const y = scale([lo, hi], [H - PAD.bottom, PAD.top]);
    const upper = points.map((p) => [x(p.n), y(p.high)] as [number, number]);
    const lower = points.map((p) => [x(p.n), y(p.low)] as [number, number]).reverse();
    const band = upper.length > 1 ? sketch.path(`M${[...upper, ...lower].map(([a, b]) => `${a},${b}`).join(" L")} Z`, { fill: "x", fillStyle: "hachure", hachureGap: 7, roughness: 0.8, strokeWidth: 1.2, seed: 21 }) : null;
    return {
      axis: sketch.linear([[PAD.left, PAD.top], [PAD.left, H - PAD.bottom], [W - PAD.right, H - PAD.bottom]], { roughness: 0.6, seed: 4 }),
      zero: sketch.line(PAD.left, y(0), W - PAD.right, y(0), { roughness: 0.3, strokeWidth: 1.4, seed: 13 }),
      claim: claim === null ? null : sketch.line(PAD.left, y(claim), W - PAD.right, y(claim), { roughness: 0.5, strokeWidth: 7, seed: 17 }),
      band,
      claimY: claim === null ? 0 : y(claim),
      zeroY: y(0),
      lo,
      hi,
      loY: y(lo),
      hiY: y(hi),
    };
  }, [points, claim]);

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Interval for the gain over the parent, narrowing as labels are spent">
      {shapes.claim && (
        <g style={{ color: "var(--highlight)", opacity: 0.85 }}>
          <Rough shape={shapes.claim} />
        </g>
      )}
      <Rough shape={shapes.axis} />
      <g style={{ color: "var(--pencil)" }}>
        <Rough shape={shapes.zero} />
      </g>
      {shapes.band && (
        <g style={{ color: "var(--hatch)" }}>
          <Rough shape={shapes.band} />
        </g>
      )}
      {claim !== null && (
        <text x={W - PAD.right} y={shapes.claimY - 10} textAnchor="end" fontSize="17">
          what the agent claimed: {pct(claim)}
        </text>
      )}
      <text x={PAD.left + 8} y={shapes.zeroY + 20} fontSize="14" style={{ fill: "var(--pencil)" }}>
        no better than its parent
      </text>
      <text x={PAD.left - 10} y={shapes.hiY + 5} textAnchor="end" fontSize="14">
        {pct(shapes.hi, 0)}
      </text>
      <text x={PAD.left - 10} y={shapes.loY + 5} textAnchor="end" fontSize="14">
        {pct(shapes.lo, 0)}
      </text>
      <text x={(W + PAD.left) / 2} y={H - 8} textAnchor="middle" fontSize="15">
        fresh sealed labels spent
      </text>
    </svg>
  );
}

export interface RuleResult {
  rule: string;
  claimed: number;
  real: number;
}

export function ClaimChart({ rules }: { rules: RuleResult[] }) {
  const w = 520;
  const h = 330;
  const shapes = useMemo(() => {
    const max = Math.max(...rules.flatMap((r) => [r.claimed, r.real]), 0.01) * 1.15;
    const y = scale([0, max], [h - 70, 30]);
    const slot = (w - 40) / rules.length;
    return rules.map((r, i) => {
      const x0 = 30 + i * slot + slot * 0.16;
      const bw = slot * 0.3;
      return {
        r,
        x0,
        bw,
        claimed: sketch.rect(x0, y(r.claimed), bw, y(0) - y(r.claimed), { roughness: 1.4, strokeWidth: 2, seed: 30 + i }),
        real: sketch.rect(x0 + bw + 6, y(r.real), bw, y(0) - y(r.real), { fill: "x", fillStyle: "hachure", hachureGap: 6, roughness: 1.4, strokeWidth: 2, seed: 40 + i }),
        topClaimed: y(r.claimed),
        topReal: y(r.real),
        base: y(0),
      };
    });
  }, [rules]);

  return (
    <svg className="chart" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Claimed gain against real gain for three keep rules">
      {shapes.map((s, i) => (
        <g key={s.r.rule}>
          <Rough shape={s.claimed} />
          <g style={{ color: i === shapes.length - 1 ? "var(--hatch)" : "var(--margin)" }}>
            <Rough shape={s.real} />
          </g>
          <text x={s.x0 + s.bw / 2} y={s.topClaimed - 8} textAnchor="middle" fontSize="16">
            {pct(s.r.claimed)}
          </text>
          <text x={s.x0 + s.bw * 1.5 + 6} y={s.topReal - 8} textAnchor="middle" fontSize="16">
            {pct(s.r.real)}
          </text>
          <text x={s.x0 + s.bw + 3} y={s.base + 26} textAnchor="middle" fontSize="15">
            {s.r.rule}
          </text>
        </g>
      ))}
      <text x={30} y={h - 10} fontSize="14" style={{ fill: "var(--pencil)" }}>
        plain bar is what the loop reported, hatched bar is what held up on 100,000 untouched rows
      </text>
    </svg>
  );
}
