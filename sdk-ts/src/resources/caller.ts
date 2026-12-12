import type { Query } from "../http.js";

export interface Caller {
  get<T>(path: string, query?: Query): Promise<T>;
  send<T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, idempotencyKey?: string): Promise<T>;
  raw<T>(method: string, path: string, init: { body?: unknown; query?: Query; accept?: number[] }): Promise<{ status: number; data: T }>;
  ws: string;
}

export const seg = (value: string) => encodeURIComponent(value);
