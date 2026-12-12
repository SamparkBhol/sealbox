import type { Flag, Gate, Json, LedgerEntry, Role, Scope, Subscription, Workspace } from "../types.js";
import { seg, type Caller } from "./caller.js";

export interface KeyRow {
  id: string;
  label: string;
  scopes: Scope[];
  createdBy: string;
  createdAt: string;
  revoked: boolean;
}

export function workspace(c: Caller) {
  const base = `/v1/w/${seg(c.ws)}`;
  return {
    info: () => c.get<{ workspace: Workspace; role: Role | null; scopes: Scope[]; usage: Record<string, { used: number; limit: number }> }>(base),
    members: async () => (await c.get<{ members: Json[] }>(`${base}/members`)).members,
    setRole: (user: string, role: Role | null) => c.send<{ members: Json[] }>("PATCH", `${base}/members/${seg(user)}`, { role }),
    invite: (role: Role) => c.send<{ url: string; expiresInDays: number }>("POST", `${base}/invites`, { role }),
    keys: {
      create: (label: string, scopes: Scope[]) => c.send<{ id: string; key: string; scopes: Scope[] }>("POST", `${base}/keys`, { label, scopes }),
      list: async () => (await c.get<{ keys: KeyRow[] }>(`${base}/keys`)).keys,
      revoke: (id: string) => c.send<{ revoked: string }>("DELETE", `${base}/keys/${seg(id)}`),
    },
    subscriptions: {
      create: (sub: Subscription) => c.send<{ id: string; secret?: string }>("POST", `${base}/subscriptions`, sub),
      list: async () => (await c.get<{ subscriptions: Json[] }>(`${base}/subscriptions`)).subscriptions,
      remove: (id: string) => c.send<{ deleted: string }>("DELETE", `${base}/subscriptions/${seg(id)}`),
    },
    deliveries: async () => (await c.get<{ deliveries: Json[] }>(`${base}/deliveries`)).deliveries,
    audit: async (after = 0) => (await c.get<{ entries: LedgerEntry[] }>(`${base}/audit`, { after })).entries,
    gate: async (by: { change: string } | { jira: string }) => (await c.raw<Gate>("GET", `${base}/gate`, { query: by })).data,
    flags: async () => (await c.get<{ workspace: string; flags: Flag[] }>(`${base}/flags`)).flags,
  };
}
