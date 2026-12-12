import type { Env } from "../env";
import type { SubscriptionT } from "../domain/schema";
import { Fault } from "../http/fault";
import { newDataKey, newWebhookSecret, openDataKey, seal, unseal } from "../lib/crypto";
import { cloudEvent, type CloudEvent } from "../lib/events";
import type { Json } from "../lib/hash";
import { newId } from "../lib/ids";
import { jira } from "../notify/jira";
import { teams } from "../notify/teams";
import type { Delivery } from "../notify/types";
import { webhook } from "../notify/webhook";
import { Base } from "./base";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS projects (slug TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL, is_public INTEGER NOT NULL, horizon INTEGER NOT NULL, next_index INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS suites (slug TEXT PRIMARY KEY, id TEXT NOT NULL, name TEXT NOT NULL, mode TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS changes (id TEXT PRIMARY KEY, project TEXT NOT NULL, idx INTEGER NOT NULL, title TEXT NOT NULL, status TEXT NOT NULL, outcome TEXT, jira TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, decided_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS changes_project ON changes (project, idx)`,
  `CREATE TABLE IF NOT EXISTS flags (key TEXT PRIMARY KEY, change TEXT NOT NULL, weights TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS subscriptions (id TEXT PRIMARY KEY, kind TEXT NOT NULL, events TEXT NOT NULL, target TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL, failures INTEGER NOT NULL DEFAULT 0, disabled INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, subscription TEXT NOT NULL, event TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, status TEXT NOT NULL, last_error TEXT)`,
  `CREATE INDEX IF NOT EXISTS outbox_due ON outbox (status, next_at)`,
  `CREATE TABLE IF NOT EXISTS usage (day TEXT NOT NULL, kind TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, kind))`,
];

export interface WorkspaceConfig {
  id: string;
  slug: string;
  name: string;
  region: "auto" | "eu";
  createdAt: string;
}

export interface ProjectRow {
  slug: string;
  name: string;
  description: string;
  isPublic: boolean;
  horizon: number;
  createdAt: string;
  changes: number;
  shipped: number;
}

export interface ChangeRow {
  id: string;
  project: string;
  index: number;
  title: string;
  status: string;
  outcome: string | null;
  createdBy: string;
  createdAt: string;
  decidedAt: string | null;
}

const LIMITS: Record<string, number> = { events: 200_000, cases: 20_000, reviews: 20_000, changes: 500, deliveries: 20_000 };
const BACKOFF = [10, 60, 300, 1800, 7200, 21600];

export class Workspace extends Base {
  private dataKey: CryptoKey | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, SCHEMA);
  }

  private config(): WorkspaceConfig {
    const cfg = this.meta<WorkspaceConfig>("config");
    if (!cfg) throw new Fault(404, "workspace_missing", "No such workspace.");
    return cfg;
  }

  private async key(): Promise<CryptoKey> {
    if (this.dataKey) return this.dataKey;
    const cfg = this.config();
    this.dataKey = await openDataKey(this.env.MASTER_KEY, `workspace:${cfg.id}`, this.meta<string>("wrapped_key")!);
    return this.dataKey;
  }

  async setup(cfg: WorkspaceConfig): Promise<WorkspaceConfig> {
    const existing = this.meta<WorkspaceConfig>("config");
    if (existing) return existing;
    const { key, wrapped } = await newDataKey(this.env.MASTER_KEY, `workspace:${cfg.id}`);
    this.dataKey = key;
    this.setMeta("config", cfg);
    this.setMeta("wrapped_key", wrapped);
    await this.append("workspace.created", { id: cfg.id, slug: cfg.slug, region: cfg.region });
    return cfg;
  }

  async info(): Promise<WorkspaceConfig> {
    return this.config();
  }

  async audit(actor: string, action: string, target: string, detail: Json = null): Promise<void> {
    await this.append(action, { actor, target, detail });
  }

  async consume(kind: string, n: number): Promise<void> {
    const day = new Date().toISOString().slice(0, 10);
    const used = this.sql.exec<{ count: number }>(`SELECT count FROM usage WHERE day = ? AND kind = ?`, day, kind).toArray()[0]?.count ?? 0;
    const limit = LIMITS[kind] ?? Infinity;
    if (used + n > limit) throw new Fault(429, "quota_reached", `This workspace used its daily allowance of ${limit} ${kind}. It resets at midnight UTC.`);
    this.sql.exec(`INSERT INTO usage (day, kind, count) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET count = count + excluded.count`, day, kind, n);
  }

  async usage(): Promise<Record<string, { used: number; limit: number }>> {
    const day = new Date().toISOString().slice(0, 10);
    const rows = new Map(this.sql.exec<{ kind: string; count: number }>(`SELECT kind, count FROM usage WHERE day = ?`, day).toArray().map((r) => [r.kind, r.count]));
    return Object.fromEntries(Object.entries(LIMITS).map(([k, limit]) => [k, { used: rows.get(k) ?? 0, limit }]));
  }

  async createProject(p: { slug: string; name: string; description: string; isPublic: boolean; horizon: number }, actor: string): Promise<ProjectRow> {
    if (this.sql.exec(`SELECT 1 FROM projects WHERE slug = ?`, p.slug).toArray().length) throw new Fault(409, "slug_taken", `A project called ${p.slug} exists already.`);
    this.sql.exec(`INSERT INTO projects (slug, name, description, is_public, horizon, next_index, created_at) VALUES (?, ?, ?, ?, ?, 1, ?)`, p.slug, p.name, p.description, p.isPublic ? 1 : 0, p.horizon, new Date().toISOString());
    await this.audit(actor, "project.created", p.slug, p as unknown as Json);
    return (await this.project(p.slug))!;
  }

  async setProjectVisibility(slug: string, isPublic: boolean, actor: string): Promise<ProjectRow> {
    this.sql.exec(`UPDATE projects SET is_public = ? WHERE slug = ?`, isPublic ? 1 : 0, slug);
    await this.audit(actor, "project.visibility", slug, { isPublic });
    const p = await this.project(slug);
    if (!p) throw new Fault(404, "project_missing", "No such project.");
    return p;
  }

  async projects(publicOnly = false): Promise<ProjectRow[]> {
    return this.sql
      .exec<{ slug: string }>(`SELECT slug FROM projects ${publicOnly ? "WHERE is_public = 1" : ""} ORDER BY created_at DESC`)
      .toArray()
      .map((r) => this.projectRow(r.slug)!);
  }

  private projectRow(slug: string): ProjectRow | null {
    const r = this.sql.exec<{ slug: string; name: string; description: string; is_public: number; horizon: number; created_at: string }>(`SELECT * FROM projects WHERE slug = ?`, slug).toArray()[0];
    if (!r) return null;
    const counts = this.sql
      .exec<{ total: number; shipped: number }>(`SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN outcome LIKE '%ship%' THEN 1 ELSE 0 END), 0) AS shipped FROM changes WHERE project = ?`, slug)
      .one();
    return { slug: r.slug, name: r.name, description: r.description, isPublic: r.is_public === 1, horizon: r.horizon, createdAt: r.created_at, changes: counts.total, shipped: counts.shipped };
  }

  async project(slug: string): Promise<ProjectRow | null> {
    return this.projectRow(slug);
  }

  async registerSuite(s: { slug: string; id: string; name: string; mode: string }, actor: string): Promise<void> {
    if (this.sql.exec(`SELECT 1 FROM suites WHERE slug = ?`, s.slug).toArray().length) throw new Fault(409, "slug_taken", `A suite called ${s.slug} exists already.`);
    this.sql.exec(`INSERT INTO suites (slug, id, name, mode, created_at) VALUES (?, ?, ?, ?, ?)`, s.slug, s.id, s.name, s.mode, new Date().toISOString());
    await this.audit(actor, "suite.created", s.slug, s as unknown as Json);
  }

  async suite(slug: string): Promise<{ slug: string; id: string; name: string; mode: string } | null> {
    return this.sql.exec<{ slug: string; id: string; name: string; mode: string }>(`SELECT slug, id, name, mode FROM suites WHERE slug = ?`, slug).toArray()[0] ?? null;
  }

  async suites(): Promise<{ slug: string; id: string; name: string; mode: string; created_at: string }[]> {
    return this.sql.exec<{ slug: string; id: string; name: string; mode: string; created_at: string }>(`SELECT * FROM suites ORDER BY created_at DESC`).toArray();
  }

  async openChange(project: string, title: string, actor: string, jira?: string): Promise<{ id: string; index: number; horizon: number; priorShips: number; isPublic: boolean }> {
    const p = this.sql.exec<{ next_index: number; horizon: number; is_public: number }>(`SELECT next_index, horizon, is_public FROM projects WHERE slug = ?`, project).toArray()[0];
    if (!p) throw new Fault(404, "project_missing", `No project called ${project}.`);
    if (p.next_index > p.horizon) throw new Fault(409, "horizon_reached", `Project ${project} has used all ${p.horizon} decisions it was planned for. Raise its horizon in a new project.`);
    await this.consume("changes", 1);
    const id = newId("chg");
    const priorShips = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM changes WHERE project = ? AND outcome LIKE '%ship%'`, project).one().n;
    this.sql.exec(`UPDATE projects SET next_index = next_index + 1 WHERE slug = ?`, project);
    this.sql.exec(`INSERT INTO changes (id, project, idx, title, status, outcome, jira, created_by, created_at) VALUES (?, ?, ?, ?, 'running', NULL, ?, ?, ?)`, id, project, p.next_index, title, jira ?? null, actor, new Date().toISOString());
    await this.audit(actor, "change.opened", id, { project, index: p.next_index, priorShips });
    return { id, index: p.next_index, horizon: p.horizon, priorShips, isPublic: p.is_public === 1 };
  }

  async recordDecision(project: string, change: string, index: number, arms: { arm: string; decision: string }[]): Promise<void> {
    const row = this.sql.exec<{ outcome: string | null }>(`SELECT outcome FROM changes WHERE id = ?`, change).toArray()[0];
    const outcome: Record<string, string> = row?.outcome ? JSON.parse(row.outcome) : {};
    for (const a of arms) outcome[a.arm] = a.decision;
    this.sql.exec(`UPDATE changes SET outcome = ?, decided_at = ? WHERE id = ?`, JSON.stringify(outcome), new Date().toISOString(), change);
    void project;
    void index;
  }

  async closeChange(change: string): Promise<void> {
    this.sql.exec(`UPDATE changes SET status = 'decided' WHERE id = ?`, change);
  }

  async changes(filter: { project?: string; status?: string; limit: number }): Promise<ChangeRow[]> {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.project) {
      where.push("project = ?");
      args.push(filter.project);
    }
    if (filter.status) {
      where.push("status = ?");
      args.push(filter.status);
    }
    return this.sql
      .exec<{ id: string; project: string; idx: number; title: string; status: string; outcome: string | null; created_by: string; created_at: string; decided_at: string | null }>(
        `SELECT * FROM changes ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`,
        ...args,
        Math.min(filter.limit, 200),
      )
      .toArray()
      .map((r) => ({ id: r.id, project: r.project, index: r.idx, title: r.title, status: r.status, outcome: r.outcome, createdBy: r.created_by, createdAt: r.created_at, decidedAt: r.decided_at }));
  }

  async changeForIssue(key: string): Promise<string | null> {
    return this.sql.exec<{ id: string }>(`SELECT id FROM changes WHERE jira = ? ORDER BY created_at DESC LIMIT 1`, key).toArray()[0]?.id ?? null;
  }

  async changeProject(change: string): Promise<string | null> {
    return this.sql.exec<{ project: string }>(`SELECT project FROM changes WHERE id = ?`, change).toArray()[0]?.project ?? null;
  }

  async setFlag(key: string, value: { change: string; weights: Record<string, number> }): Promise<void> {
    this.sql.exec(
      `INSERT INTO flags (key, change, weights, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET change = excluded.change, weights = excluded.weights, updated_at = excluded.updated_at`,
      key,
      value.change,
      JSON.stringify(value.weights),
      new Date().toISOString(),
    );
    await this.emit("flag.updated", key, { flag: key, change: value.change, weights: value.weights });
  }

  async flags(): Promise<{ key: string; change: string; weights: Record<string, number>; updatedAt: string }[]> {
    return this.sql
      .exec<{ key: string; change: string; weights: string; updated_at: string }>(`SELECT * FROM flags ORDER BY key`)
      .toArray()
      .map((r) => ({ key: r.key, change: r.change, weights: JSON.parse(r.weights), updatedAt: r.updated_at }));
  }

  async subscribe(sub: SubscriptionT, label: string, actor: string): Promise<{ id: string; secret?: string }> {
    const id = newId("sub");
    const key = await this.key();
    let secret: string | undefined;
    let target: Record<string, unknown>;
    if (sub.kind === "webhook") {
      secret = newWebhookSecret();
      target = { url: sub.url, secret };
    } else if (sub.kind === "teams") {
      target = { url: sub.url };
    } else {
      target = { site: sub.site, email: sub.email, apiToken: sub.apiToken, transition: sub.transition };
    }
    this.sql.exec(
      `INSERT INTO subscriptions (id, kind, events, target, label, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      id,
      sub.kind,
      JSON.stringify(sub.events),
      await seal(key, JSON.stringify(target), id),
      label,
      new Date().toISOString(),
    );
    await this.audit(actor, "subscription.created", id, { kind: sub.kind, events: sub.events, label });
    return { id, secret };
  }

  async subscriptions(): Promise<{ id: string; kind: string; events: string[]; label: string; createdAt: string; failures: number; disabled: boolean }[]> {
    return this.sql
      .exec<{ id: string; kind: string; events: string; label: string; created_at: string; failures: number; disabled: number }>(`SELECT id, kind, events, label, created_at, failures, disabled FROM subscriptions ORDER BY created_at`)
      .toArray()
      .map((r) => ({ id: r.id, kind: r.kind, events: JSON.parse(r.events), label: r.label, createdAt: r.created_at, failures: r.failures, disabled: r.disabled === 1 }));
  }

  async unsubscribe(id: string, actor: string): Promise<void> {
    this.sql.exec(`DELETE FROM subscriptions WHERE id = ?`, id);
    this.sql.exec(`DELETE FROM outbox WHERE subscription = ? AND status = 'pending'`, id);
    await this.audit(actor, "subscription.deleted", id);
  }

  async emit(type: string, subject: string, data: Json): Promise<CloudEvent> {
    const cfg = this.config();
    const event = cloudEvent(`/w/${cfg.slug}`, type, data, subject);
    const subs = this.sql.exec<{ id: string; events: string }>(`SELECT id, events FROM subscriptions WHERE disabled = 0`).toArray();
    const now = Date.now();
    let queued = 0;
    for (const s of subs) {
      const events = JSON.parse(s.events) as string[];
      if (!events.includes("*") && !events.includes(type)) continue;
      this.sql.exec(`INSERT INTO outbox (subscription, event, attempts, next_at, status) VALUES (?, ?, 0, ?, 'pending')`, s.id, JSON.stringify(event), now);
      queued++;
    }
    if (type === "change.decided") this.sql.exec(`UPDATE changes SET status = 'decided' WHERE id = ?`, subject);
    if (queued) {
      const alarm = await this.ctx.storage.getAlarm();
      if (alarm === null || alarm > now + 1000) await this.ctx.storage.setAlarm(now + 1000);
    }
    return event;
  }

  private async build(kind: string, target: Record<string, unknown>, event: CloudEvent): Promise<Delivery[]> {
    const base = this.env.PUBLIC_URL;
    if (kind === "webhook") return webhook(target.url as string, target.secret as string, event);
    if (kind === "teams") return teams(target.url as string, event, base);
    if (kind === "jira") return jira(target as never, event, base);
    return [];
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    const due = this.sql
      .exec<{ id: number; subscription: string; event: string; attempts: number }>(`SELECT id, subscription, event, attempts FROM outbox WHERE status = 'pending' AND next_at <= ? ORDER BY id LIMIT 20`, now)
      .toArray();
    const key = await this.key();
    for (const item of due) {
      const sub = this.sql.exec<{ kind: string; target: string }>(`SELECT kind, target FROM subscriptions WHERE id = ?`, item.subscription).toArray()[0];
      if (!sub) {
        this.sql.exec(`UPDATE outbox SET status = 'dropped' WHERE id = ?`, item.id);
        continue;
      }
      try {
        await this.consume("deliveries", 1);
        const target = JSON.parse(await unseal(key, sub.target, item.subscription)) as Record<string, unknown>;
        const deliveries = await this.build(sub.kind, target, JSON.parse(item.event) as CloudEvent);
        for (const d of deliveries) {
          const res = await fetch(d.url, { method: d.method, headers: d.headers, body: d.body, signal: AbortSignal.timeout(10_000) });
          if (!res.ok) throw new Error(`${d.method} ${new URL(d.url).host} answered ${res.status}`);
        }
        this.sql.exec(`UPDATE outbox SET status = 'sent', attempts = attempts + 1, last_error = NULL WHERE id = ?`, item.id);
        this.sql.exec(`UPDATE subscriptions SET failures = 0 WHERE id = ?`, item.subscription);
      } catch (err) {
        const attempts = item.attempts + 1;
        const message = err instanceof Error ? err.message : String(err);
        if (attempts >= BACKOFF.length) {
          this.sql.exec(`UPDATE outbox SET status = 'failed', attempts = ?, last_error = ? WHERE id = ?`, attempts, message, item.id);
          this.sql.exec(`UPDATE subscriptions SET failures = failures + 1, disabled = CASE WHEN failures + 1 >= 20 THEN 1 ELSE 0 END WHERE id = ?`, item.subscription);
        } else {
          const jitter = Math.floor(Math.random() * 1000);
          this.sql.exec(`UPDATE outbox SET attempts = ?, next_at = ?, last_error = ? WHERE id = ?`, attempts, now + BACKOFF[attempts] * 1000 + jitter, message, item.id);
        }
      }
    }
    this.sql.exec(`DELETE FROM outbox WHERE status IN ('sent', 'dropped') AND next_at < ?`, now - 7 * 86_400_000);
    const next = this.sql.exec<{ at: number | null }>(`SELECT MIN(next_at) AS at FROM outbox WHERE status = 'pending'`).one().at;
    if (next !== null) await this.ctx.storage.setAlarm(Math.max(next, Date.now() + 1000));
  }

  async deliveries(limit: number): Promise<{ id: number; subscription: string; type: string; status: string; attempts: number; lastError: string | null }[]> {
    return this.sql
      .exec<{ id: number; subscription: string; event: string; status: string; attempts: number; last_error: string | null }>(`SELECT * FROM outbox ORDER BY id DESC LIMIT ?`, Math.min(limit, 200))
      .toArray()
      .map((r) => ({ id: r.id, subscription: r.subscription, type: (JSON.parse(r.event) as CloudEvent).type, status: r.status, attempts: r.attempts, lastError: r.last_error }));
  }
}
