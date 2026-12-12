import { useState } from "react";
import { get, post, type Plan, type SuiteStats } from "../api";
import { Meter } from "../parts/charts";
import { useLoad } from "../parts/load";
import { Field, Problem, Show, useAction } from "../parts/ui";
import { Link, navigate } from "../router";

function parseCases(text: string): Record<string, unknown>[] {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith("{") || t.startsWith("[")) {
    const rows = t.startsWith("[") ? (JSON.parse(t) as unknown[]) : t.split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l) as unknown);
    return rows.map((r) => {
      const o = r as Record<string, unknown>;
      return "input" in o ? o : { input: o };
    });
  }
  const lines = t.split(/\r?\n/).filter(Boolean);
  const head = lines[0].split(",").map((h) => h.trim().toLowerCase());
  return lines.slice(1).map((line) => {
    const cells = line.split(",");
    const row: Record<string, string> = {};
    head.forEach((h, i) => (row[h] = (cells[i] ?? "").trim()));
    const { reference, cluster, tags, ...rest } = row;
    return {
      input: Object.keys(rest).length === 1 ? Object.values(rest)[0] : rest,
      ...(reference ? { reference } : {}),
      ...(cluster ? { cluster } : {}),
      ...(tags ? { tags: tags.split(/\s+/).filter(Boolean) } : {}),
    };
  });
}

export function SuitesPage({ ws }: { ws: string }) {
  const load = useLoad(() => get<{ suites: SuiteStats[] }>(`/w/${ws}/suites`), [ws]);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [mode, setMode] = useState<"sealed" | "open">("sealed");
  const create = useAction(async () => {
    const s = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    await post(`/w/${ws}/suites`, { name, slug: s, mode });
    navigate(`/w/${ws}/s/${s}`);
  });
  return (
    <>
      <section>
        <h1>Test cases</h1>
        <p className="lede">
          A sealed suite hands each case to one decision only, then shows it to you. That way nobody can tune a prompt to the test. An open suite reuses every case and counts how
          often it was used.
        </p>
        <Show load={load}>
          {({ suites }) =>
            suites.length ? (
              <ul className="ledger">
                {suites.map((s) => (
                  <li key={s.config.slug}>
                    <span className="idx">{s.config.mode === "sealed" ? "S" : "O"}</span>
                    <span>
                      <Link href={`/w/${ws}/s/${s.config.slug}`}>{s.config.name}</Link>
                      <span className="muted small">
                        {" "}
                        {s.cases.toLocaleString("en")} cases, {s.config.mode === "sealed" ? `${s.unspentClusters.toLocaleString("en")} groups still fresh` : `used ${s.runs} times`}
                      </span>
                    </span>
                    <Meter value={s.unspentClusters} max={Math.max(1, s.clusters)} label="fresh share" />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">No suites yet.</p>
            )
          }
        </Show>
      </section>
      <section>
        <h2>New suite</h2>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void create.run();
          }}
        >
          <Field label="Name">
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="Refund tickets" />
          </Field>
          <Field label="Short name">
            <input value={slug} onChange={(e) => setSlug(e.target.value)} pattern="[a-z0-9][a-z0-9-]{1,39}" placeholder="refunds" />
          </Field>
          <Field label="Kind">
            <select value={mode} onChange={(e) => setMode(e.target.value as "sealed" | "open")}>
              <option value="sealed">sealed, each case used once</option>
              <option value="open">open, reused and counted</option>
            </select>
          </Field>
          <button className="btn" disabled={create.busy}>
            Create suite
          </button>
          <Problem error={create.error} />
        </form>
      </section>
    </>
  );
}

export function SuitePage({ ws, suite }: { ws: string; suite: string }) {
  const [tick, setTick] = useState(0);
  const load = useLoad(() => get<{ suite: SuiteStats; plan: Plan[] }>(`/w/${ws}/suites/${suite}`), [ws, suite, tick]);
  const cases = useLoad(() => get<{ cases: { id: number; cluster: string; input: unknown; reference: unknown; tags: string[]; spentBy: string | null }[] }>(`/w/${ws}/suites/${suite}/cases?limit=20`), [ws, suite, tick]);
  const [text, setText] = useState("");
  const [note, setNote] = useState<string | null>(null);
  const add = useAction(async () => {
    const rows = parseCases(text);
    if (!rows.length) throw new Error("Paste at least one case.");
    let added = 0;
    for (let i = 0; i < rows.length; i += 500) added += (await post<{ added: number }>(`/w/${ws}/suites/${suite}/cases`, { cases: rows.slice(i, i + 500) })).added;
    setText("");
    setNote(`Added ${added} cases. Seal them when the batch is complete.`);
    setTick((n) => n + 1);
  });
  const seal = useAction(async () => {
    const r = await post<{ sealed: { clusters: number } | null }>(`/w/${ws}/suites/${suite}/seal`);
    setNote(r.sealed ? `Sealed ${r.sealed.clusters} groups. They are now hidden until a decision uses them.` : "Nothing new to seal.");
    setTick((n) => n + 1);
  });
  return (
    <Show load={load}>
      {({ suite: s, plan }) => (
        <>
          <section className="hero tight">
            <div>
              <h1>{s.config.name}</h1>
              <div className="facts">
                <div>
                  <b>{s.cases.toLocaleString("en")}</b> cases
                </div>
                <div>
                  <b>{s.unspentClusters.toLocaleString("en")}</b> groups still fresh
                </div>
                <div>
                  <b>{s.pendingClusters.toLocaleString("en")}</b> waiting to be sealed
                </div>
                <div>
                  <b>{s.config.mode === "sealed" ? s.epochs : s.runs}</b> {s.config.mode === "sealed" ? "sealed batches" : "times used"}
                </div>
              </div>
            </div>
            <aside className="sticky">
              <h3>How long it lasts</h3>
              <ul className="plain">
                {plan.map((p) => (
                  <li key={p.effect}>
                    To catch a {(p.effect * 100).toFixed(0)} point gain, about {Number.isFinite(p.perDecision) ? p.perDecision.toLocaleString("en") : "too many"} groups per decision.{" "}
                    <b>{Number.isFinite(p.decisionsLeft) ? p.decisionsLeft : 0} decisions left.</b>
                  </li>
                ))}
              </ul>
            </aside>
          </section>
          <section className="split">
            <div>
              <h2>Add cases</h2>
              <p>
                Paste JSON lines with <code>input</code>, <code>reference</code> and optional <code>cluster</code> and <code>tags</code>, or a CSV with a <code>reference</code>{" "}
                column. Rows that share a cluster are drawn together, like several tickets from one customer.
              </p>
              <textarea className="paste" rows={8} value={text} onChange={(e) => setText(e.target.value)} placeholder={'{"input": {"ticket": "Where is my refund?"}, "reference": {"answer": "refund"}, "cluster": "cust_19"}'} />
              <div className="actions">
                <button className="btn" disabled={add.busy} onClick={() => void add.run()}>
                  Add cases
                </button>
                <button className="btn primary" disabled={seal.busy || s.pendingClusters === 0} onClick={() => void seal.run()}>
                  Seal {s.pendingClusters ? `${s.pendingClusters} groups` : ""}
                </button>
              </div>
              {note && <p className="ok">{note}</p>}
              <Problem error={add.error ?? seal.error} />
            </div>
            <div>
              <h2>{s.config.mode === "sealed" ? "Cases already used" : "Cases"}</h2>
              <Show load={cases}>
                {({ cases: list }) =>
                  list.length ? (
                    <ul className="ledger">
                      {list.map((c) => (
                        <li key={c.id}>
                          <span className="idx">{c.id}</span>
                          <span className="clip">{typeof c.input === "string" ? c.input : JSON.stringify(c.input)}</span>
                          <span className="muted small">{c.spentBy ? "used" : ""}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="empty">{s.config.mode === "sealed" ? "Cases show up here once a decision has used them." : "No cases yet."}</p>
                  )
                }
              </Show>
            </div>
          </section>
        </>
      )}
    </Show>
  );
}
