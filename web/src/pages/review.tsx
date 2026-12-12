import { useCallback, useEffect, useState } from "react";
import { get, post, type Task } from "../api";
import { Problem } from "../parts/ui";
import { Link } from "../router";

interface Next {
  change: { id: string; title: string; project: string } | null;
  task: Task | null;
}

function Shown({ value }: { value: unknown }) {
  if (typeof value === "string") return <p className="said">{value}</p>;
  return (
    <pre>
      <code>{JSON.stringify(value, null, 2)}</code>
    </pre>
  );
}

export function ReviewPage({ ws }: { ws: string }) {
  const [next, setNext] = useState<Next | null>(null);
  const [done, setDone] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setNext(await get<Next>(`/w/${ws}/reviews/next`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, [ws]);

  useEffect(() => {
    void load();
  }, [load]);

  const choose = useCallback(
    async (choice: "left" | "right" | "tie") => {
      if (!next?.task || !next.change || busy) return;
      setBusy(true);
      try {
        await post(`/w/${ws}/changes/${next.change.id}/tasks/${next.task.id}`, { choice });
        setDone((n) => n + 1);
        await load();
      } catch (err) {
        setError((err as Error).message);
        await load();
      } finally {
        setBusy(false);
      }
    },
    [next, busy, ws, load],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === "1" || e.key === "ArrowLeft") void choose("left");
      if (e.key === "2" || e.key === "ArrowRight") void choose("right");
      if (e.key === "0" || e.key === "t") void choose("tie");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choose]);

  if (!next) return <>{error ? <p className="error">{error}</p> : <p className="empty">Finding the next comparison</p>}</>;
  if (!next.task || !next.change)
    return (
      <section>
        <h1>Nothing waiting</h1>
        <p>{done ? `You reviewed ${done} pairs. Every open comparison has an answer now.` : "No change is asking for reviews right now."}</p>
        <Link className="btn" href={`/w/${ws}`}>
          Back to the workspace
        </Link>
      </section>
    );
  const t = next.task;
  return (
    <section className="review">
      <p className="crumbs">
        <Link href={`/w/${ws}/c/${next.change.id}`}>{next.change.title}</Link>
        <span className="muted"> {done ? `${done} reviewed this sitting` : "Neither side is labelled. Pick on merit."}</span>
      </p>
      <h1>{t.question}</h1>
      {t.context !== null && t.context !== undefined && (
        <div className="context">
          <Shown value={t.context} />
        </div>
      )}
      <div className="pair" aria-busy={busy}>
        <button className="side" disabled={busy} onClick={() => void choose("left")}>
          <span className="tag">A</span>
          <Shown value={t.left} />
          <span className="kbd">press 1</span>
        </button>
        <button className="side" disabled={busy} onClick={() => void choose("right")}>
          <span className="tag">B</span>
          <Shown value={t.right} />
          <span className="kbd">press 2</span>
        </button>
      </div>
      <p className="tie">
        <button className="btn" disabled={busy} onClick={() => void choose("tie")}>
          They are about the same
        </button>
        <span className="kbd">press 0</span>
      </p>
      <Problem error={error} />
    </section>
  );
}
