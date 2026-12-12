import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { ZodError, type z, type ZodTypeAny } from "zod";
import type { Env } from "../env";
import type { RoleT, ScopeT } from "../domain/schema";
import { ROLE_SCOPES, type WorkspaceRow } from "../do/directory";
import { directoryStub, gateStub, workspaceStub } from "../do/stubs";
import { sha256Hex, timingSafeEqual } from "../lib/hash";
import { Fault } from "./fault";

export interface Principal {
  kind: "token" | "session";
  id: string;
  user: string | null;
  name: string;
  scopes: ScopeT[];
  role: RoleT | null;
}

export type AppEnv = {
  Bindings: Env;
  Variables: {
    requestId: string;
    principal?: Principal;
    workspace?: WorkspaceRow;
  };
};

export type Ctx = Context<AppEnv>;

export const SESSION_COOKIE = "sbx_session";
const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const TOKEN = /^sbx_[0-9a-f]{48}$/;
const SESSION = /^[0-9a-f]{64}$/;

export const ALLOWANCE = { capacity: 240, perSecond: 8 };
export const PUBLIC_ALLOWANCE = { capacity: 60, perSecond: 2 };

export const requestId: MiddlewareHandler<AppEnv> = async (c, next) => {
  const incoming = c.req.header("x-request-id");
  const id = incoming && REQUEST_ID.test(incoming) ? incoming : crypto.randomUUID();
  c.set("requestId", id);
  await next();
  c.header("x-request-id", id);
};

export const accessLog: MiddlewareHandler<AppEnv> = async (c, next) => {
  const started = Date.now();
  await next();
  console.log(
    JSON.stringify({
      at: new Date().toISOString(),
      rid: c.get("requestId"),
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      ms: Date.now() - started,
      who: c.get("principal")?.id ?? null,
      ws: c.get("workspace")?.slug ?? null,
    }),
  );
};

export const apiHeaders: MiddlewareHandler<AppEnv> = async (c, next) => {
  await next();
  c.header("x-content-type-options", "nosniff");
  c.header("referrer-policy", "no-referrer");
  if (!c.res.headers.has("cache-control")) c.header("cache-control", "no-store");
};

export function errorResponse(c: Ctx, err: unknown): Response {
  const requestId = c.get("requestId");
  if (err instanceof Fault) {
    return c.json({ error: { code: err.code, message: err.text, details: err.details, requestId } }, err.status as 400);
  }
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return c.json({ error: { code: "invalid_request", message: "The request does not match the schema.", details, requestId } }, 422);
  }
  const remote = err as { remote?: boolean; message?: string };
  const known = remote?.message?.match(/^Fault: (\d{3}) ([a-z_]+): (.*)$/s);
  if (known) return c.json({ error: { code: known[2], message: known[3], requestId } }, Number(known[1]) as 400);
  console.error(JSON.stringify({ rid: requestId, error: err instanceof Error ? err.stack : String(err) }));
  return c.json({ error: { code: "internal", message: "Something failed on our side. Retry with the same request id.", requestId } }, 500);
}

export async function hashSecret(pepper: string, secret: string): Promise<string> {
  return sha256Hex(`${pepper}:${secret}`);
}

function presented(c: Ctx): { secret: string; via: "bearer" | "cookie" } | null {
  const header = c.req.header("authorization") ?? "";
  if (header.startsWith("Bearer ")) return { secret: header.slice(7).trim(), via: "bearer" };
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie ? { secret: cookie, via: "cookie" } : null;
}

export async function resolve(c: Ctx): Promise<Principal | null> {
  const p = presented(c);
  if (!p) return null;
  if (!(p.via === "bearer" ? TOKEN.test(p.secret) || SESSION.test(p.secret) : SESSION.test(p.secret))) throw new Fault(401, "unauthorized", "The credential is malformed.");
  if (p.via === "cookie" && !["GET", "HEAD"].includes(c.req.method) && c.req.header("x-sealbox-csrf") !== "1") {
    throw new Fault(403, "csrf", "Browser requests that change data must send the x-sealbox-csrf header.");
  }
  const hash = await hashSecret(c.env.TOKEN_PEPPER, p.secret);
  const result = await gateStub(c.env, hash).authorize(hash, ALLOWANCE, 1);
  if (!result.ok) {
    if (result.reason === "limited") {
      c.header("retry-after", String(result.retryAfter ?? 1));
      throw new Fault(429, "rate_limited", "Too many requests. Slow down and retry.");
    }
    throw new Fault(401, "unauthorized", "This credential is not recognised or was revoked.");
  }
  c.header("x-ratelimit-remaining", String(result.remaining));
  const g = result.grant;
  return { kind: g.kind, id: g.id, user: g.user, name: g.label, scopes: g.scopes, role: null };
}

export function signedIn(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const p = await resolve(c);
    if (!p || p.kind !== "session") throw new Fault(401, "unauthorized", "Sign in first.");
    c.set("principal", p);
    await next();
  };
}

export function allow(...scopes: ScopeT[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const slug = c.req.param("ws");
    if (!slug) throw new Fault(500, "route", "Route has no workspace.");
    const p = await resolve(c);
    if (!p) throw new Fault(401, "unauthorized", "Send an access key as a bearer token, or sign in.");
    const ws = await directoryStub(c.env).workspace(slug);
    if (!ws) throw new Fault(404, "workspace_missing", "No such workspace.");
    if (p.kind === "token") {
      const token = await directoryStub(c.env).tokenByHash(await hashSecret(c.env.TOKEN_PEPPER, presented(c)!.secret));
      if (!token || token.workspace !== ws.id) throw new Fault(403, "forbidden", "This access key belongs to another workspace.");
    } else {
      const role = await directoryStub(c.env).role(ws.id, p.user!);
      if (!role) throw new Fault(403, "forbidden", "You are not a member of this workspace.");
      p.role = role;
      p.scopes = ROLE_SCOPES[role];
    }
    if (scopes.length && !scopes.some((s) => p.scopes.includes(s))) {
      throw new Fault(403, "forbidden", `This needs one of these permissions: ${scopes.join(", ")}.`);
    }
    c.set("principal", p);
    c.set("workspace", ws);
    await next();
  };
}

export function throttlePublic(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    const taken = await gateStub(c.env, `ip:${ip}`).throttle(PUBLIC_ALLOWANCE, 1);
    if (!taken.allowed) {
      c.header("retry-after", String(taken.retryAfter));
      throw new Fault(429, "rate_limited", "Too many requests from this address. Retry shortly.");
    }
    await next();
  };
}

export function idempotent(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const key = c.req.header("idempotency-key");
    if (!key || c.req.method === "GET") return next();
    if (!REQUEST_ID.test(key)) throw new Fault(422, "bad_idempotency_key", "Idempotency keys are 8 to 64 letters, digits, dots, dashes or underscores.");
    const principal = c.get("principal");
    const ws = c.get("workspace");
    if (!principal || !ws) return next();
    const scoped = `${principal.id}:${c.req.method}:${new URL(c.req.url).pathname}:${key}`;
    const box = workspaceStub(c.env, ws.id);
    const seen = await box.remember(scoped);
    if (seen) {
      c.header("idempotent-replay", "true");
      return c.newResponse(seen.response, seen.status as 200, { "content-type": "application/json" });
    }
    await next();
    if (c.res.status < 500) await box.record(scoped, c.res.status, await c.res.clone().text());
  };
}

export async function body<S extends ZodTypeAny>(c: Ctx, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new Fault(400, "bad_json", "The request body is not valid JSON.");
  }
  return schema.parse(raw);
}

export function adminKey(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const given = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!given || !timingSafeEqual(await sha256Hex(given), await sha256Hex(c.env.ADMIN_KEY))) throw new Fault(401, "unauthorized", "This route needs the operator key.");
    await next();
  };
}

export function actor(c: Ctx): string {
  const p = c.get("principal");
  return p ? (p.user ?? `token:${p.id}`) : "anonymous";
}
