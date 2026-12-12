import rough from "roughjs";
import type { Options } from "roughjs/bin/core";

const gen = rough.generator();

type Shape = ReturnType<typeof gen.line>;

export function Rough({ shape, className }: { shape: Shape; className?: string }) {
  return (
    <g className={className}>
      {gen.toPaths(shape).map((p, i) => (
        <path key={i} d={p.d} stroke={p.stroke === "none" ? "none" : "currentColor"} strokeWidth={p.strokeWidth} fill={p.fill && p.fill !== "none" ? "currentColor" : "none"} />
      ))}
    </g>
  );
}

const base: Options = { roughness: 1.2, bowing: 1.1, strokeWidth: 1.6, seed: 7 };

export const sketch = {
  line: (x1: number, y1: number, x2: number, y2: number, o: Options = {}) => gen.line(x1, y1, x2, y2, { ...base, ...o }),
  rect: (x: number, y: number, w: number, h: number, o: Options = {}) => gen.rectangle(x, y, w, h, { ...base, ...o }),
  path: (d: string, o: Options = {}) => gen.path(d, { ...base, ...o }),
  curve: (points: [number, number][], o: Options = {}) => gen.curve(points, { ...base, ...o }),
  linear: (points: [number, number][], o: Options = {}) => gen.linearPath(points, { ...base, ...o }),
};

export function Wave() {
  return (
    <svg className="wave" viewBox="0 0 1200 40" preserveAspectRatio="none" aria-hidden="true">
      <path d="M0 22 C 200 6, 400 34, 600 20 S 1000 8, 1200 22" fill="none" stroke="currentColor" strokeWidth="2" />
      <circle cx="420" cy="27" r="6" fill="var(--margin)" />
      <circle cx="960" cy="13" r="6" fill="var(--margin)" />
    </svg>
  );
}
