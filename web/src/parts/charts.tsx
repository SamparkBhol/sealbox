import { useMemo } from "react";
import type { RuleView } from "../api";
import { Rough, sketch } from "./sketch";

export const ARM_COLORS = ["var(--ink)", "var(--hatch)", "var(--margin)", "var(--pencil)", "#8a6d1d"];

const W = 640;
const H = 280;
const PAD = { left: 48, right: 20, top: 20, bottom: 40 };

function scale(domain: [number, number], range: [number, number]) {
  const [d0, d1] = domain;
  const [r0, r1] = range;
  return (v: number) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
}

export interface Series {
  arm: string;
  name: string;
  color: string;
  points: [number, number, number, number][];
}

export function EvidenceChart({ series, threshold, title }: { series: Series[]; threshold: number; title: string }) {
  const drawn = useMemo(() => {
    const all = series.flatMap((s) => s.points);
    const maxN = Math.max(16, ...all.map((p) => p[0]));
    const bar = Math.log10(Math.max(threshold, 1.01));
    const top = Math.max(bar + 0.5, ...all.map((p) => p[1]));
    const bottom = Math.min(-1, ...all.map((p) => p[1]));
    const x = scale([0, maxN], [PAD.left, W - PAD.right]);
    const y = scale([bottom, top], [H - PAD.bottom, PAD.top]);
    const ticks: number[] = [];
    for (let t = Math.ceil(bottom); t <= Math.floor(top); t++) ticks.push(t);
    return {
      x,
      y,
      maxN,
      ticks,
      barY: y(bar),
      axis: sketch.linear([[PAD.left, PAD.top], [PAD.left, H - PAD.bottom], [W - PAD.right, H - PAD.bottom]], { roughness: 0.5, seed: 3 }),
      bar: sketch.line(PAD.left, y(bar), W - PAD.right, y(bar), { roughness: 0.4, strokeWidth: 2.2, seed: 5 }),
      unity: sketch.line(PAD.left, y(0), W - PAD.right, y(0), { roughness: 0.3, strokeWidth: 1, seed: 9, strokeLineDash: [4, 6] }),
      lines: series.map((s, i) => ({
        color: s.color,
        name: s.name,
        shape: s.points.length ? sketch.linear([[x(0), y(0)], ...s.points.map((p) => [x(p[0]), y(p[1])] as [number, number])], { roughness: 0.8, strokeWidth: 2.4, seed: 11 + i }) : null,
        last: s.points[s.points.length - 1] ?? null,
      })),
    };
  }, [series, threshold]);

  return (
    <svg className="chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
      <Rough shape={drawn.axis} />
      {drawn.ticks.map((t) => (
        <text key={t} x={PAD.left - 8} y={drawn.y(t) + 5} textAnchor="end" fontSize="14">
          {t === 0 ? "1" : `1e${t}`}
        </text>
      ))}
      <g style={{ color: "var(--pencil)" }}>
        <Rough shape={drawn.unity} />
      </g>
      <g style={{ color: "var(--margin)" }}>
        <Rough shape={drawn.bar} />
      </g>
      <text x={PAD.left + 10} y={drawn.barY - 8} textAnchor="start" fontSize="16" style={{ fill: "var(--margin)" }}>
        the bar
      </text>
      {drawn.lines.map((l) =>
        l.shape ? (
          <g key={l.name} style={{ color: l.color }}>
            <Rough shape={l.shape} />
            {l.last && (
              <text x={Math.min(drawn.x(l.last[0]) + 6, W - 60)} y={drawn.y(l.last[1]) - 6} fontSize="15" style={{ fill: l.color }}>
                {l.name}
              </text>
            )}
          </g>
        ) : null,
      )}
      <text x={(PAD.left + W - PAD.right) / 2} y={H - 8} textAnchor="middle" fontSize="15">
        observations, up to {drawn.maxN.toLocaleString("en")}
      </text>
    </svg>
  );
}

export function IntervalRow({ rule, color }: { rule: RuleView; color: string }) {
  const lo = Math.max(-1, rule.interval.low);
  const hi = Math.min(1, rule.interval.high);
  const span = Math.max(0.05, Math.abs(lo), Math.abs(hi), rule.margin * 1.4);
  const x = scale([-span, span], [8, 292]);
  const nullAt = rule.test === "superiority" ? 0 : -rule.margin;
  return (
    <svg className="interval" viewBox="0 0 300 36" role="img" aria-label={`Plausible effect from ${(lo * 100).toFixed(1)} to ${(hi * 100).toFixed(1)} points`}>
      <line x1={x(0)} x2={x(0)} y1={4} y2={32} stroke="var(--pencil)" strokeDasharray="3 4" />
      {nullAt !== 0 && <line x1={x(nullAt)} x2={x(nullAt)} y1={4} y2={32} stroke="var(--margin)" strokeWidth={2} />}
      <line x1={x(lo)} x2={x(hi)} y1={18} y2={18} stroke={color} strokeWidth={6} strokeLinecap="round" opacity={0.35} />
      <circle cx={x(Math.max(-span, Math.min(span, rule.effect)))} cy={18} r={5} fill={color} />
    </svg>
  );
}

export function Meter({ value, max, label }: { value: number; max: number; label: string }) {
  const f = max > 0 ? Math.min(1, value / max) : 0;
  return (
    <div className="meter" role="meter" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
      <span style={{ width: `${f * 100}%` }} />
    </div>
  );
}
