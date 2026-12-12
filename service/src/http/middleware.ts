import type { MiddlewareHandler } from "hono";
import { ZodError, type z, type ZodTypeAny } from "zod";
import type { Scope } from "../env";
import { sha256Hex, timingSafeEqual } from "../lib/hash";
import { gate, registry, vault, type AppEnv, type Ctx } from "./context";
import { Fault } from "./fault";

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
const TOKEN = /^sbx_[oar]_[0-9a-f]{48}$/;

export const AGENT_ALLOWANCE = { capacity: 120, perSecond: 4 };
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
      token: c.get("principal")?.tokenId ?? null,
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
    return c.json({ error: { code: err.code, message: err.message, details: err.details, requestId } }, err.status as 400);
  }
  if (err instanceof ZodError) {
    const details = err.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    return c.json({ error: { code: "invalid_request", message: "The request body does not match the schema.", details, requestId } }, 422);
  }
  console.error(JSON.stringify({ rid: requestId, error: err instanceof Error ? err.stack : String(err) }));
  return c.json({ error: { code: "internal", message: "Something failed on our side. Retry with the same request id.", requestId } }, 500);
}

export async function hashToken(pepper: string, token: string): Promise<string> {
  return sha256Hex(`${pepper}:${token}`);
}

export function requireAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (!presented || !timingSafeEqual(await sha256Hex(presented), await sha256Hex(c.env.ADMIN_KEY))) {
      throw new Fault(401, "unauthorized", "This route needs the admin key.");
    }
    await next();
  };
}

export function requireScope(...scopes: Scope[]): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("authorization") ?? "";
    const token = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (!TOKEN.test(token)) throw new Fault(401, "unauthorized", "Send a Sealbox token as a bearer token.");
    const hash = await hashToken(c.env.TOKEN_PEPPER, token);
    const result = await gate(c.env, hash).authorize(AGENT_ALLOWANCE, 1);
    if (!result.ok) {
      if (result.reason === "limited") {
        c.header("retry-after", String(result.retryAfter ?? 1));
        throw new Fault(429, "rate_limited", "Too many requests for this token. Slow down and retry.");
      }
      throw new Fault(401, "unauthorized", result.reason === "revoked" ? "This token was revoked." : "This token is not recognised.");
    }
    const { grant } = result;
    if (!scopes.includes(grant.scope)) {
      throw new Fault(403, "forbidden", `This route needs a ${scopes.join(" or ")} token, not ${grant.scope}.`);
    }
    const project = await registry(c.env).project(c.req.param("project") ?? "");
    if (!project || project.id !== grant.project) throw new Fault(403, "forbidden", "This token belongs to another project.");
    c.set("principal", { tokenId: grant.tokenId, scope: grant.scope, project: grant.project });
    c.set("project", project);
    c.header("x-ratelimit-remaining", String(result.remaining));
    await next();
  };
}

export function throttlePublic(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const ip = c.req.header("cf-connecting-ip") ?? "unknown";
    const taken = await gate(c.env, `ip:${ip}`).throttle(PUBLIC_ALLOWANCE, 1);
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
    if (!key) return next();
    if (!REQUEST_ID.test(key)) throw new Fault(422, "bad_idempotency_key", "Idempotency keys are 8 to 64 letters, digits, dots, dashes or underscores.");
    const principal = c.get("principal");
    const project = c.get("project");
    if (!principal || !project) return next();
    const scoped = `${principal.tokenId}:${c.req.method}:${new URL(c.req.url).pathname}:${key}`;
    const box = vault(c.env, project.id);
    const seen = await box.remember(scoped);
    if (seen) {
      c.header("idempotent-replay", "true");
      return c.newResponse(seen.response, seen.status as 200, { "content-type": "application/json" });
    }
    await next();
    if (c.res.status < 500) await box.record(scoped, c.res.status, await c.res.clone().text());
  };
}

export async function parse<S extends ZodTypeAny>(c: Ctx, schema: S): Promise<z.output<S>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new Fault(400, "bad_json", "The request body is not valid JSON.");
  }
  return schema.parse(raw);
}
