import type { Env } from "../env";
import type { RoleT, ScopeT } from "../domain/schema";
import { Fault } from "../http/fault";
import { newId } from "../lib/ids";
import { Base } from "./base";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, user TEXT NOT NULL, public_key TEXT NOT NULL, counter INTEGER NOT NULL, transports TEXT NOT NULL, created_at TEXT NOT NULL, last_used TEXT)`,
  `CREATE INDEX IF NOT EXISTS passkeys_user ON passkeys (user)`,
  `CREATE TABLE IF NOT EXISTS challenges (id TEXT PRIMARY KEY, challenge TEXT NOT NULL, user TEXT, purpose TEXT NOT NULL, expires INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, user TEXT NOT NULL, expires INTEGER NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS workspaces (id TEXT PRIMARY KEY, slug TEXT UNIQUE NOT NULL, name TEXT NOT NULL, region TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS members (workspace TEXT NOT NULL, user TEXT NOT NULL, role TEXT NOT NULL, joined_at TEXT NOT NULL, PRIMARY KEY (workspace, user))`,
  `CREATE TABLE IF NOT EXISTS tokens (id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, workspace TEXT NOT NULL, scopes TEXT NOT NULL, label TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS invites (hash TEXT PRIMARY KEY, workspace TEXT NOT NULL, role TEXT NOT NULL, created_by TEXT NOT NULL, expires INTEGER NOT NULL, used_by TEXT)`,
  `CREATE TABLE IF NOT EXISTS public_projects (workspace TEXT NOT NULL, project TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY (workspace, project))`,
];

export const ROLE_SCOPES: Record<RoleT, ScopeT[]> = {
  owner: ["admin", "write", "read", "review", "cases", "runner", "events"],
  admin: ["admin", "write", "read", "review", "cases", "runner", "events"],
  engineer: ["write", "read", "review", "cases", "runner", "events"],
  expert: ["read", "review", "cases"],
  viewer: ["read"],
};

export interface WorkspaceRow {
  id: string;
  slug: string;
  name: string;
  region: "auto" | "eu";
  createdAt: string;
}

export interface Credential {
  id: string;
  user: string;
  publicKey: string;
  counter: number;
  transports: string[];
}

export class Directory extends Base {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, SCHEMA);
  }

  async createUser(name: string): Promise<{ id: string; name: string }> {
    const id = newId("usr");
    this.sql.exec(`INSERT INTO users (id, name, created_at) VALUES (?, ?, ?)`, id, name, new Date().toISOString());
    return { id, name };
  }

  async user(id: string): Promise<{ id: string; name: string } | null> {
    return this.sql.exec<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id = ?`, id).toArray()[0] ?? null;
  }

  async saveChallenge(challenge: string, purpose: "register" | "login", user: string | null): Promise<string> {
    const id = newId("chl");
    this.sql.exec(`DELETE FROM challenges WHERE expires < ?`, Date.now());
    this.sql.exec(`INSERT INTO challenges (id, challenge, user, purpose, expires) VALUES (?, ?, ?, ?, ?)`, id, challenge, user, purpose, Date.now() + 5 * 60_000);
    return id;
  }

  async takeChallenge(id: string, purpose: "register" | "login"): Promise<{ challenge: string; user: string | null }> {
    const row = this.sql.exec<{ challenge: string; user: string | null; purpose: string; expires: number }>(`SELECT challenge, user, purpose, expires FROM challenges WHERE id = ?`, id).toArray()[0];
    this.sql.exec(`DELETE FROM challenges WHERE id = ?`, id);
    if (!row || row.purpose !== purpose || row.expires < Date.now()) throw new Fault(400, "challenge_expired", "The sign in attempt expired. Start again.");
    return { challenge: row.challenge, user: row.user };
  }

  async addPasskey(c: Credential): Promise<void> {
    this.sql.exec(`INSERT INTO passkeys (id, user, public_key, counter, transports, created_at) VALUES (?, ?, ?, ?, ?, ?)`, c.id, c.user, c.publicKey, c.counter, JSON.stringify(c.transports), new Date().toISOString());
  }

  async passkey(id: string): Promise<Credential | null> {
    const r = this.sql.exec<{ id: string; user: string; public_key: string; counter: number; transports: string }>(`SELECT * FROM passkeys WHERE id = ?`, id).toArray()[0];
    return r ? { id: r.id, user: r.user, publicKey: r.public_key, counter: r.counter, transports: JSON.parse(r.transports) } : null;
  }

  async passkeysFor(user: string): Promise<Credential[]> {
    return this.sql
      .exec<{ id: string; user: string; public_key: string; counter: number; transports: string }>(`SELECT * FROM passkeys WHERE user = ?`, user)
      .toArray()
      .map((r) => ({ id: r.id, user: r.user, publicKey: r.public_key, counter: r.counter, transports: JSON.parse(r.transports) }));
  }

  async touchPasskey(id: string, counter: number): Promise<void> {
    this.sql.exec(`UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?`, counter, new Date().toISOString(), id);
  }

  async createSession(hash: string, user: string, ttlMs: number): Promise<void> {
    this.sql.exec(`DELETE FROM sessions WHERE expires < ?`, Date.now());
    this.sql.exec(`INSERT INTO sessions (hash, user, expires, created_at) VALUES (?, ?, ?, ?)`, hash, user, Date.now() + ttlMs, new Date().toISOString());
  }

  async session(hash: string): Promise<{ user: string; name: string } | null> {
    return (
      this.sql
        .exec<{ user: string; name: string }>(`SELECT sessions.user, users.name FROM sessions JOIN users ON users.id = sessions.user WHERE sessions.hash = ? AND sessions.expires > ?`, hash, Date.now())
        .toArray()[0] ?? null
    );
  }

  async endSession(hash: string): Promise<void> {
    this.sql.exec(`DELETE FROM sessions WHERE hash = ?`, hash);
  }

  async createWorkspace(w: { slug: string; name: string; region: "auto" | "eu" }, owner: string): Promise<WorkspaceRow> {
    if (this.sql.exec(`SELECT 1 FROM workspaces WHERE slug = ?`, w.slug).toArray().length) throw new Fault(409, "slug_taken", `The workspace address ${w.slug} is taken.`);
    const id = newId(w.region === "eu" ? "wsp_eu" : "wsp");
    const at = new Date().toISOString();
    this.sql.exec(`INSERT INTO workspaces (id, slug, name, region, created_at) VALUES (?, ?, ?, ?, ?)`, id, w.slug, w.name, w.region, at);
    this.sql.exec(`INSERT INTO members (workspace, user, role, joined_at) VALUES (?, ?, 'owner', ?)`, id, owner, at);
    return { id, slug: w.slug, name: w.name, region: w.region, createdAt: at };
  }

  async workspace(key: string): Promise<WorkspaceRow | null> {
    const r = this.sql.exec<{ id: string; slug: string; name: string; region: string; created_at: string }>(`SELECT * FROM workspaces WHERE id = ? OR slug = ?`, key, key).toArray()[0];
    return r ? { id: r.id, slug: r.slug, name: r.name, region: r.region as "auto" | "eu", createdAt: r.created_at } : null;
  }

  async allWorkspaces(): Promise<WorkspaceRow[]> {
    return this.sql
      .exec<{ id: string; slug: string; name: string; region: string; created_at: string }>(`SELECT * FROM workspaces`)
      .toArray()
      .map((r) => ({ id: r.id, slug: r.slug, name: r.name, region: r.region as "auto" | "eu", createdAt: r.created_at }));
  }

  async memberships(user: string): Promise<(WorkspaceRow & { role: RoleT })[]> {
    return this.sql
      .exec<{ id: string; slug: string; name: string; region: string; created_at: string; role: string }>(
        `SELECT workspaces.*, members.role FROM members JOIN workspaces ON workspaces.id = members.workspace WHERE members.user = ? ORDER BY workspaces.created_at`,
        user,
      )
      .toArray()
      .map((r) => ({ id: r.id, slug: r.slug, name: r.name, region: r.region as "auto" | "eu", createdAt: r.created_at, role: r.role as RoleT }));
  }

  async role(workspace: string, user: string): Promise<RoleT | null> {
    return (this.sql.exec<{ role: string }>(`SELECT role FROM members WHERE workspace = ? AND user = ?`, workspace, user).toArray()[0]?.role as RoleT) ?? null;
  }

  async members(workspace: string): Promise<{ user: string; name: string; role: RoleT; joinedAt: string }[]> {
    return this.sql
      .exec<{ user: string; name: string; role: string; joined_at: string }>(`SELECT members.user, users.name, members.role, members.joined_at FROM members JOIN users ON users.id = members.user WHERE members.workspace = ? ORDER BY members.joined_at`, workspace)
      .toArray()
      .map((r) => ({ user: r.user, name: r.name, role: r.role as RoleT, joinedAt: r.joined_at }));
  }

  async setRole(workspace: string, user: string, role: RoleT | null): Promise<void> {
    const current = await this.role(workspace, user);
    if (!current) throw new Fault(404, "member_missing", "That person is not in this workspace.");
    const owners = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM members WHERE workspace = ? AND role = 'owner'`, workspace).one().n;
    if (current === "owner" && role !== "owner" && owners <= 1) throw new Fault(409, "last_owner", "A workspace needs at least one owner.");
    if (role === null) this.sql.exec(`DELETE FROM members WHERE workspace = ? AND user = ?`, workspace, user);
    else this.sql.exec(`UPDATE members SET role = ? WHERE workspace = ? AND user = ?`, role, workspace, user);
  }

  async createInvite(hash: string, workspace: string, role: RoleT, by: string): Promise<void> {
    this.sql.exec(`INSERT INTO invites (hash, workspace, role, created_by, expires) VALUES (?, ?, ?, ?, ?)`, hash, workspace, role, by, Date.now() + 7 * 86_400_000);
  }

  async acceptInvite(hash: string, user: string): Promise<WorkspaceRow & { role: RoleT }> {
    const inv = this.sql.exec<{ workspace: string; role: string; expires: number; used_by: string | null }>(`SELECT workspace, role, expires, used_by FROM invites WHERE hash = ?`, hash).toArray()[0];
    if (!inv || inv.used_by || inv.expires < Date.now()) throw new Fault(410, "invite_invalid", "This invite link was used or has expired. Ask for a new one.");
    this.sql.exec(`UPDATE invites SET used_by = ? WHERE hash = ?`, user, hash);
    this.sql.exec(`INSERT OR IGNORE INTO members (workspace, user, role, joined_at) VALUES (?, ?, ?, ?)`, inv.workspace, user, inv.role, new Date().toISOString());
    const ws = (await this.workspace(inv.workspace))!;
    return { ...ws, role: inv.role as RoleT };
  }

  async addToken(t: { hash: string; workspace: string; scopes: ScopeT[]; label: string; createdBy: string }): Promise<{ id: string }> {
    const id = newId("tok");
    this.sql.exec(`INSERT INTO tokens (id, hash, workspace, scopes, label, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`, id, t.hash, t.workspace, JSON.stringify(t.scopes), t.label, t.createdBy, new Date().toISOString());
    return { id };
  }

  async tokenByHash(hash: string): Promise<{ id: string; workspace: string; scopes: ScopeT[]; label: string; revoked: boolean } | null> {
    const r = this.sql.exec<{ id: string; workspace: string; scopes: string; label: string; revoked: number }>(`SELECT id, workspace, scopes, label, revoked FROM tokens WHERE hash = ?`, hash).toArray()[0];
    return r ? { id: r.id, workspace: r.workspace, scopes: JSON.parse(r.scopes), label: r.label, revoked: r.revoked === 1 } : null;
  }

  async tokens(workspace: string): Promise<{ id: string; label: string; scopes: ScopeT[]; createdBy: string; createdAt: string; revoked: boolean }[]> {
    return this.sql
      .exec<{ id: string; label: string; scopes: string; created_by: string; created_at: string; revoked: number }>(`SELECT id, label, scopes, created_by, created_at, revoked FROM tokens WHERE workspace = ? ORDER BY created_at DESC`, workspace)
      .toArray()
      .map((r) => ({ id: r.id, label: r.label, scopes: JSON.parse(r.scopes), createdBy: r.created_by, createdAt: r.created_at, revoked: r.revoked === 1 }));
  }

  async revokeToken(workspace: string, id: string): Promise<string | null> {
    const r = this.sql.exec<{ hash: string }>(`SELECT hash FROM tokens WHERE id = ? AND workspace = ?`, id, workspace).toArray()[0];
    if (!r) return null;
    this.sql.exec(`UPDATE tokens SET revoked = 1 WHERE id = ?`, id);
    return r.hash;
  }

  async setPublic(workspace: string, project: string, name: string, isPublic: boolean): Promise<void> {
    if (isPublic) this.sql.exec(`INSERT OR REPLACE INTO public_projects (workspace, project, name) VALUES (?, ?, ?)`, workspace, project, name);
    else this.sql.exec(`DELETE FROM public_projects WHERE workspace = ? AND project = ?`, workspace, project);
  }

  async publicProjects(): Promise<{ workspace: string; slug: string; project: string; name: string }[]> {
    return this.sql
      .exec<{ workspace: string; slug: string; project: string; name: string }>(
        `SELECT public_projects.workspace, workspaces.slug, public_projects.project, public_projects.name FROM public_projects JOIN workspaces ON workspaces.id = public_projects.workspace ORDER BY workspaces.slug, public_projects.project`,
      )
      .toArray();
  }
}
