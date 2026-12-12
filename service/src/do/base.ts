import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { GENESIS, linkHash, type LedgerEntry } from "../ledger/chain";
import type { Json } from "../lib/hash";

const BASE_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ledger (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, status INTEGER NOT NULL, response TEXT NOT NULL, at INTEGER NOT NULL)`,
];

export abstract class Base extends DurableObject<Env> {
  protected sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env, schema: string[]) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    for (const stmt of [...BASE_SCHEMA, ...schema]) this.sql.exec(stmt);
  }

  protected meta<T>(key: string): T | undefined {
    const row = this.sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0];
    return row ? (JSON.parse(row.value) as T) : undefined;
  }

  protected setMeta(key: string, value: unknown): void {
    this.sql.exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, JSON.stringify(value));
  }

  protected async append(kind: string, body: Json): Promise<LedgerEntry> {
    const last = this.sql.exec<{ seq: number; hash: string }>(`SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1`).toArray()[0];
    const seq = last ? last.seq + 1 : 1;
    const prev = last ? last.hash : GENESIS;
    const at = new Date().toISOString();
    const hash = await linkHash(prev, seq, kind, at, body);
    this.sql.exec(`INSERT INTO ledger (seq, kind, at, body, prev, hash) VALUES (?, ?, ?, ?, ?, ?)`, seq, kind, at, JSON.stringify(body), prev, hash);
    return { seq, kind, at, body, prev, hash };
  }

  async head(): Promise<{ seq: number; hash: string } | null> {
    return this.sql.exec<{ seq: number; hash: string }>(`SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1`).toArray()[0] ?? null;
  }

  async ledger(after = 0, limit = 200): Promise<string> {
    const rows = this.sql
      .exec<{ seq: number; kind: string; at: string; body: string; prev: string; hash: string }>(
        `SELECT seq, kind, at, body, prev, hash FROM ledger WHERE seq > ? ORDER BY seq LIMIT ?`,
        after,
        Math.min(Math.max(limit, 1), 1000),
      )
      .toArray();
    return `[${rows.map((r) => `{"seq":${r.seq},"kind":${JSON.stringify(r.kind)},"at":${JSON.stringify(r.at)},"body":${r.body},"prev":"${r.prev}","hash":"${r.hash}"}`).join(",")}]`;
  }

  async remember(key: string): Promise<{ status: number; response: string } | null> {
    return this.sql.exec<{ status: number; response: string }>(`SELECT status, response FROM idempotency WHERE key = ?`, key).toArray()[0] ?? null;
  }

  async record(key: string, status: number, response: string): Promise<void> {
    this.sql.exec(`INSERT OR IGNORE INTO idempotency (key, status, response, at) VALUES (?, ?, ?, ?)`, key, status, response, Date.now());
    this.sql.exec(`DELETE FROM idempotency WHERE at < ?`, Date.now() - 86_400_000);
  }
}
