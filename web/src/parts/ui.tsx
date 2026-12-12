import { useState, type ReactNode } from "react";
import type { Decision } from "../api";
import type { Load } from "./load";

const WORDS: Record<Decision, string> = { ship: "ship", reject: "do not ship", hold: "not proven", running: "deciding" };

export function Stamp({ decision }: { decision: Decision | "baseline" }) {
  if (decision === "baseline") return <span className="stamp baseline">baseline</span>;
  return <span className={`stamp ${decision}`}>{WORDS[decision]}</span>;
}

export function Show<T>({ load, children, empty }: { load: Load<T>; children: (data: T) => ReactNode; empty?: string }) {
  if (load.state === "loading") return <p className="empty">{empty ?? "Turning the page"}</p>;
  if (load.state === "error") return <p className="error">{load.message}</p>;
  return <>{children(load.data)}</>;
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

export function Snippet({ code, label }: { code: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="snippet">
      <button
        className="copy"
        aria-label={`Copy ${label}`}
        onClick={() => {
          void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1400);
          });
        }}
      >
        {copied ? "copied" : "copy"}
      </button>
      <pre>
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function useAction<A extends unknown[]>(fn: (...args: A) => Promise<unknown>): { run: (...args: A) => Promise<void>; busy: boolean; error: string | null; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return {
    busy,
    error,
    clear: () => setError(null),
    run: async (...args: A) => {
      setBusy(true);
      setError(null);
      try {
        await fn(...args);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
  };
}

export function Problem({ error }: { error: string | null }) {
  return error ? (
    <p className="error" role="alert">
      {error}
    </p>
  ) : null;
}

export function points(x: number): string {
  const v = x * 100;
  return `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
}
