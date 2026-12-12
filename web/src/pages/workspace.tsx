import { useState } from "react";
import { ago, get, outcome, patch, post, type Change, type ChangeRow, type Project } from "../api";
import { Meter } from "../parts/charts";
import { useLoad } from "../parts/load";
import { Field, Problem, Show, Stamp, useAction } from "../parts/ui";
import { Link, navigate } from "../router";

interface Overview {
  projects: Project[];
  running: (ChangeRow & { openTasks: number; arms: Change["arms"] })[];
  decided: ChangeRow[];
  usage: Record<string, { used: number; limit: number }>;
  name: string;
}

async function overview(ws: string): Promise<Overview> {
  const [info, projects, running, decided] = await Promise.all([
    get<{ workspace: { name: string }; usage: Overview["usage"] }>(`/w/${ws}`),
    get<{ projects: Project[] }>(`/w/${ws}/projects`),
    get<{ changes: ChangeRow[] }>(`/w/${ws}/changes?status=running`),
    get<{ changes: ChangeRow[] }>(`/w/${ws}/changes?status=decided`),
  ]);
  const views = await Promise.all(running.changes.slice(0, 12).map((c) => get<{ change: Change }>(`/w/${ws}/changes/${c.id}`).then((r) => r.change)));
  return {
    name: info.workspace.name,
    usage: info.usage,
    projects: projects.projects,
    running: running.changes.slice(0, 12).map((c, i) => ({ ...c, openTasks: views[i].openTasks, arms: views[i].arms })),
    decided: decided.changes.slice(0, 8),
  };
}

function NewProject({ ws }: { ws: string }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const act = useAction(async () => {
    await post(`/w/${ws}/projects`, { name, slug: slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") });
    navigate(`/w/${ws}/p/${slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`);
  });
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run();
      }}
    >
      <Field label="Project name" hint="One product or model whose changes share an error budget">
        <input value={name} onChange={(e) => setName(e.target.value)} required minLength={1} maxLength={80} placeholder="Support bot" />
      </Field>
      <Field label="Short name" hint="Used in links">
        <input value={slug} onChange={(e) => setSlug(e.target.value)} pattern="[a-z0-9][a-z0-9-]{1,39}" placeholder="support-bot" />
      </Field>
      <button className="btn" disabled={act.busy}>
        Create project
      </button>
      <Problem error={act.error} />
    </form>
  );
}

export function WorkspacePage({ ws }: { ws: string }) {
  const load = useLoad(() => overview(ws), [ws]);
  return (
    <Show load={load}>
      {(o) => {
        const waiting = o.running.reduce((s, c) => s + c.openTasks, 0);
        return (
          <>
            <section className="hero tight">
              <div>
                <h1>{o.name}</h1>
                <p className="lede">
                  {o.running.length ? `${o.running.length} ${o.running.length === 1 ? "change is" : "changes are"} being decided.` : "Nothing is being decided right now."}{" "}
                  {waiting ? `${waiting} blind comparisons are waiting for a person.` : ""}
                </p>
                <div className="actions">
                  <Link className="btn primary" href={`/w/${ws}/new`}>
                    Propose a change
                  </Link>
                  {waiting > 0 && (
                    <Link className="btn" href={`/w/${ws}/review`}>
                      Review {waiting} pairs
                    </Link>
                  )}
                </div>
              </div>
              <aside className="sticky">
                <h3>Today</h3>
                {Object.entries(o.usage).map(([k, u]) => (
                  <div key={k} className="usage">
                    <span>
                      {k} <span className="muted">{u.used.toLocaleString("en")} of {u.limit.toLocaleString("en")}</span>
                    </span>
                    <Meter value={u.used} max={u.limit} label={`${k} used today`} />
                  </div>
                ))}
              </aside>
            </section>

            <section>
              <h2>Being decided</h2>
              {o.running.length ? (
                <ul className="ledger">
                  {o.running.map((c) => (
                    <li key={c.id}>
                      <span className="idx">{c.index}</span>
                      <span>
                        <Link href={`/w/${ws}/c/${c.id}`}>{c.title}</Link> <span className="muted small">{c.project}</span>
                        {c.openTasks > 0 && <span className="muted small"> {c.openTasks} to review</span>}
                      </span>
                      <span className="stamps">
                        {c.arms
                          .filter((a) => a.arm !== "baseline")
                          .map((a) => (
                            <Stamp key={a.arm} decision={a.decision} />
                          ))}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="empty">Propose a change to start collecting evidence.</p>
              )}
            </section>

            <section className="split">
              <div>
                <h2>Projects</h2>
                {o.projects.length ? (
                  <ul className="ledger">
                    {o.projects.map((p) => (
                      <li key={p.slug}>
                        <span className="idx" />
                        <span>
                          <Link href={`/w/${ws}/p/${p.slug}`}>{p.name}</Link>
                          <span className="muted small">
                            {" "}
                            {p.changes} {p.changes === 1 ? "change" : "changes"}, {p.shipped} shipped
                          </span>
                        </span>
                        <span className="muted small">{p.isPublic ? "public" : ""}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="empty">No projects yet.</p>
                )}
                <NewProject ws={ws} />
              </div>
              <div>
                <h2>Recently decided</h2>
                {o.decided.length ? (
                  <ul className="ledger">
                    {o.decided.map((c) => (
                      <li key={c.id}>
                        <span className="idx">{c.index}</span>
                        <span>
                          <Link href={`/w/${ws}/c/${c.id}`}>{c.title}</Link> <span className="muted small">{ago(c.decidedAt)}</span>
                        </span>
                        <Stamp decision={outcome(c)} />
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="empty">Decisions land here.</p>
                )}
              </div>
            </section>
          </>
        );
      }}
    </Show>
  );
}

export function ProjectPage({ ws, project, publicView = false }: { ws: string; project: string; publicView?: boolean }) {
  const load = useLoad(
    () =>
      publicView
        ? get<{ project: Project; changes: ChangeRow[] }>(`/public/${ws}/projects/${project}`)
        : get<{ project: Project; changes: ChangeRow[] }>(`/w/${ws}/projects/${project}`),
    [ws, project, publicView],
  );
  const share = useAction(async (isPublic: boolean) => {
    await patch(`/w/${ws}/projects/${project}`, { isPublic });
    window.location.reload();
  });
  return (
    <Show load={load}>
      {({ project: p, changes }) => (
        <>
          <section className="hero tight">
            <div>
              <h1>{p.name}</h1>
              {p.description && <p className="lede">{p.description}</p>}
              <p className="muted">
                {changes.length} of {p.horizon} planned changes used. {p.shipped} shipped. Each new change raises the bar a little so that, across all of them, wrong ships stay
                rare.
              </p>
              {!publicView && (
                <div className="actions">
                  <Link className="btn primary" href={`/w/${ws}/new?project=${p.slug}`}>
                    Propose a change
                  </Link>
                  <button className="btn" disabled={share.busy} onClick={() => void share.run(!p.isPublic)}>
                    {p.isPublic ? "Make private" : "Publish as a notebook"}
                  </button>
                </div>
              )}
              {!publicView && p.isPublic && (
                <p className="muted small">
                  Public at <Link href={`/n/${ws}/${p.slug}`}>/n/{ws}/{p.slug}</Link>
                </p>
              )}
              <Problem error={share.error} />
            </div>
          </section>
          <section>
            <h2>Changes</h2>
            {changes.length ? (
              <ul className="ledger">
                {changes.map((c) => (
                  <li key={c.id}>
                    <span className="idx">{c.index}</span>
                    <span>
                      <Link href={publicView ? `/n/${ws}/c/${c.id}` : `/w/${ws}/c/${c.id}`}>{c.title}</Link> <span className="muted small">{ago(c.createdAt)}</span>
                    </span>
                    <Stamp decision={outcome(c)} />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="empty">No changes yet.</p>
            )}
          </section>
        </>
      )}
    </Show>
  );
}
