import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import type { ScopeT } from "../domain/schema";
import { directoryStub } from "./stubs";

export interface Grant {
  kind: "token" | "session";
  id: string;
  workspace: string | null;
  scopes: ScopeT[];
  label: string;
  user: string | null;
}

export interface Allowance {
  capacity: number;
  perSecond: number;
}

const TTL = 60_000;

export class Gate extends DurableObject<Env> {
  private grant: Grant | null = null;
  private loaded = 0;
  private tokens = -1;
  private updated = 0;

  private take(allowance: Allowance, cost: number): { allowed: boolean; retryAfter: number; remaining: number } {
    const now = Date.now();
    if (this.tokens < 0) {
      this.tokens = allowance.capacity;
      this.updated = now;
    }
    this.tokens = Math.min(allowance.capacity, this.tokens + ((now - this.updated) / 1000) * allowance.perSecond);
    this.updated = now;
    if (this.tokens < cost) return { allowed: false, retryAfter: Math.ceil((cost - this.tokens) / allowance.perSecond), remaining: Math.floor(this.tokens) };
    this.tokens -= cost;
    return { allowed: true, retryAfter: 0, remaining: Math.floor(this.tokens) };
  }

  private async load(hash: string): Promise<Grant | null> {
    if (this.grant && Date.now() - this.loaded < TTL) return this.grant;
    const dir = directoryStub(this.env);
    const token = await dir.tokenByHash(hash);
    if (token) {
      this.grant = token.revoked ? null : { kind: "token", id: token.id, workspace: token.workspace, scopes: token.scopes, label: token.label, user: null };
    } else {
      const session = await dir.session(hash);
      this.grant = session ? { kind: "session", id: hash.slice(0, 12), workspace: null, scopes: [], label: session.name, user: session.user } : null;
    }
    this.loaded = Date.now();
    return this.grant;
  }

  async authorize(hash: string, allowance: Allowance, cost: number): Promise<{ ok: true; grant: Grant; remaining: number } | { ok: false; reason: "unknown" | "limited"; retryAfter?: number }> {
    const grant = await this.load(hash);
    if (!grant) return { ok: false, reason: "unknown" };
    const taken = this.take(allowance, cost);
    if (!taken.allowed) return { ok: false, reason: "limited", retryAfter: taken.retryAfter };
    return { ok: true, grant, remaining: taken.remaining };
  }

  async forget(): Promise<void> {
    this.grant = null;
    this.loaded = 0;
  }

  async throttle(allowance: Allowance, cost: number): Promise<{ allowed: boolean; retryAfter: number; remaining: number }> {
    return this.take(allowance, cost);
  }
}
