import { DurableObject } from "cloudflare:workers";
import type { Env, Scope } from "../env";

interface Grant {
  tokenId: string;
  scope: Scope;
  project: string;
  label: string;
  revoked: boolean;
}

interface Bucket {
  tokens: number;
  updated: number;
}

export interface Allowance {
  capacity: number;
  perSecond: number;
}

export class Gate extends DurableObject<Env> {
  async issue(grant: Omit<Grant, "revoked">): Promise<void> {
    await this.ctx.storage.put("grant", { ...grant, revoked: false });
  }

  async revoke(): Promise<void> {
    const grant = await this.ctx.storage.get<Grant>("grant");
    if (grant) await this.ctx.storage.put("grant", { ...grant, revoked: true });
  }

  private async take(allowance: Allowance, cost: number): Promise<{ allowed: boolean; retryAfter: number; remaining: number }> {
    const now = Date.now();
    const bucket = (await this.ctx.storage.get<Bucket>("bucket")) ?? { tokens: allowance.capacity, updated: now };
    const refilled = Math.min(allowance.capacity, bucket.tokens + ((now - bucket.updated) / 1000) * allowance.perSecond);
    if (refilled < cost) {
      await this.ctx.storage.put("bucket", { tokens: refilled, updated: now });
      return { allowed: false, retryAfter: Math.ceil((cost - refilled) / allowance.perSecond), remaining: Math.floor(refilled) };
    }
    await this.ctx.storage.put("bucket", { tokens: refilled - cost, updated: now });
    return { allowed: true, retryAfter: 0, remaining: Math.floor(refilled - cost) };
  }

  async authorize(allowance: Allowance, cost: number): Promise<
    { ok: true; grant: Grant; remaining: number } | { ok: false; reason: "unknown" | "revoked" | "limited"; retryAfter?: number }
  > {
    const grant = await this.ctx.storage.get<Grant>("grant");
    if (!grant) return { ok: false, reason: "unknown" };
    if (grant.revoked) return { ok: false, reason: "revoked" };
    const taken = await this.take(allowance, cost);
    if (!taken.allowed) return { ok: false, reason: "limited", retryAfter: taken.retryAfter };
    return { ok: true, grant, remaining: taken.remaining };
  }

  async throttle(allowance: Allowance, cost: number): Promise<{ allowed: boolean; retryAfter: number; remaining: number }> {
    return this.take(allowance, cost);
  }
}
