import { DurableObject } from "cloudflare:workers";
import type { Env, Scope } from "../env";
import { Fault } from "../http/fault";
import type { TaskKind } from "./vault";

export interface ProjectRecord {
  id: string;
  slug: string;
  name: string;
  kind: TaskKind;
  isPublic: boolean;
  createdAt: string;
}

export interface TokenRecord {
  tokenId: string;
  project: string;
  scope: Scope;
  label: string;
  createdAt: string;
  revoked: boolean;
}

export class Registry extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL, is_public INTEGER NOT NULL, created_at TEXT NOT NULL)`,
    );
    this.sql.exec(
      `CREATE TABLE IF NOT EXISTS tokens (token_id TEXT PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL, project TEXT NOT NULL, scope TEXT NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`,
    );
  }

  private toProject(row: Record<string, SqlStorageValue>): ProjectRecord {
    return {
      id: row.id as string,
      slug: row.slug as string,
      name: row.name as string,
      kind: row.kind as TaskKind,
      isPublic: row.is_public === 1,
      createdAt: row.created_at as string,
    };
  }

  async createProject(input: Omit<ProjectRecord, "createdAt">): Promise<ProjectRecord> {
    const taken = this.sql.exec(`SELECT 1 FROM projects WHERE slug = ?`, input.slug).toArray().length > 0;
    if (taken) throw new Fault(409, "slug_taken", `A project called ${input.slug} exists already.`);
    const createdAt = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO projects (id, slug, name, kind, is_public, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      input.id,
      input.slug,
      input.name,
      input.kind,
      input.isPublic ? 1 : 0,
      createdAt,
    );
    return { ...input, createdAt };
  }

  async project(key: string): Promise<ProjectRecord | null> {
    const row = this.sql.exec(`SELECT * FROM projects WHERE id = ? OR slug = ?`, key, key).toArray()[0];
    return row ? this.toProject(row) : null;
  }

  async setVisibility(id: string, isPublic: boolean): Promise<ProjectRecord | null> {
    this.sql.exec(`UPDATE projects SET is_public = ? WHERE id = ?`, isPublic ? 1 : 0, id);
    return this.project(id);
  }

  async publicProjects(): Promise<ProjectRecord[]> {
    return this.sql.exec(`SELECT * FROM projects WHERE is_public = 1 ORDER BY created_at DESC`).toArray().map((r) => this.toProject(r));
  }

  async allProjects(): Promise<ProjectRecord[]> {
    return this.sql.exec(`SELECT * FROM projects ORDER BY created_at`).toArray().map((r) => this.toProject(r));
  }

  async addToken(record: Omit<TokenRecord, "createdAt" | "revoked"> & { tokenHash: string }): Promise<TokenRecord> {
    const createdAt = new Date().toISOString();
    this.sql.exec(
      `INSERT INTO tokens (token_id, token_hash, project, scope, label, created_at, revoked) VALUES (?, ?, ?, ?, ?, ?, 0)`,
      record.tokenId,
      record.tokenHash,
      record.project,
      record.scope,
      record.label,
      createdAt,
    );
    return { tokenId: record.tokenId, project: record.project, scope: record.scope, label: record.label, createdAt, revoked: false };
  }

  async tokens(project: string): Promise<TokenRecord[]> {
    return this.sql
      .exec(`SELECT token_id, project, scope, label, created_at, revoked FROM tokens WHERE project = ? ORDER BY created_at`, project)
      .toArray()
      .map((r) => ({
        tokenId: r.token_id as string,
        project: r.project as string,
        scope: r.scope as Scope,
        label: r.label as string,
        createdAt: r.created_at as string,
        revoked: r.revoked === 1,
      }));
  }

  async revokeToken(project: string, tokenId: string): Promise<string> {
    const row = this.sql.exec<{ token_hash: string }>(`SELECT token_hash FROM tokens WHERE project = ? AND token_id = ?`, project, tokenId).toArray()[0];
    if (!row) throw new Fault(404, "token_missing", `No token ${tokenId} in this project.`);
    this.sql.exec(`UPDATE tokens SET revoked = 1 WHERE token_id = ?`, tokenId);
    return row.token_hash;
  }
}
