export interface Transport {
  url: string;
  key?: string;
  fetch?: typeof fetch;
  retries?: number;
  timeoutMs?: number;
  userAgent?: string;
  sleep?: (ms: number) => Promise<void>;
}

export class SealboxError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId: string | null;
  readonly details: unknown;

  constructor(status: number, code: string, message: string, requestId: string | null, details?: unknown) {
    super(message);
    this.name = "SealboxError";
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

export type Query = Record<string, string | number | boolean | undefined>;

const RETRY_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export function newKey(): string {
  return globalThis.crypto.randomUUID();
}

function backoff(attempt: number, retryAfter: string | null): number {
  const hinted = Number(retryAfter);
  if (Number.isFinite(hinted) && hinted > 0) return Math.min(hinted * 1000, 30_000);
  return Math.min(250 * 2 ** attempt, 8000) * (0.5 + Math.random() / 2);
}

export function target(base: string, path: string, query?: Query): string {
  const url = new URL(base.replace(/\/+$/, "") + path);
  for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) url.searchParams.set(k, String(v));
  return url.toString();
}

export async function request<T>(t: Transport, method: string, path: string, init: { body?: unknown; query?: Query; idempotencyKey?: string; accept?: number[] } = {}): Promise<{ status: number; data: T }> {
  const doFetch = t.fetch ?? globalThis.fetch;
  const sleep = t.sleep ?? wait;
  const retries = t.retries ?? 4;
  const mutating = method !== "GET" && method !== "HEAD";
  const headers: Record<string, string> = { accept: "application/json" };
  if (t.key) headers.authorization = `Bearer ${t.key}`;
  if (t.userAgent) headers["user-agent"] = t.userAgent;
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (mutating) headers["idempotency-key"] = init.idempotencyKey ?? newKey();
  const url = target(t.url, path, init.query);
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);
  for (let attempt = 0; ; attempt++) {
    let res: Response;
    try {
      res = await doFetch(url, { method, headers, body: payload, signal: AbortSignal.timeout(t.timeoutMs ?? 30_000) });
    } catch (err) {
      if (attempt < retries) {
        await sleep(backoff(attempt, null));
        continue;
      }
      throw new SealboxError(0, "network", err instanceof Error ? err.message : String(err), null);
    }
    if (RETRY_STATUS.has(res.status) && attempt < retries && !(init.accept ?? []).includes(res.status)) {
      await sleep(backoff(attempt, res.headers.get("retry-after")));
      continue;
    }
    const text = await res.text();
    const data = text ? JSON.parse(text) : null;
    if (res.ok || (init.accept ?? []).includes(res.status)) return { status: res.status, data: data as T };
    const e = (data && typeof data === "object" && "error" in data ? (data as { error: { code?: string; message?: string; requestId?: string; details?: unknown } }).error : {}) ?? {};
    throw new SealboxError(res.status, e.code ?? "http_error", e.message ?? `Request failed with ${res.status}`, e.requestId ?? res.headers.get("x-request-id"), e.details);
  }
}
