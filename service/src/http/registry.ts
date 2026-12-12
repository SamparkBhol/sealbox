import type { Handler, Hono } from "hono";
import type { ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ScopeT } from "../domain/schema";
import { adminKey, allow, idempotent, signedIn, throttlePublic, type AppEnv } from "./middleware";

type Access = { scopes: ScopeT[] } | "session" | "public" | "admin";

export interface RouteSpec {
  method: "get" | "post" | "put" | "patch" | "delete";
  path: string;
  summary: string;
  tag: string;
  access: Access;
  body?: ZodTypeAny;
  query?: Record<string, string>;
}

const specs: RouteSpec[] = [];

export function define(app: Hono<AppEnv>, spec: RouteSpec, handler: Handler<AppEnv>): void {
  specs.push({ ...spec, path: `/v1${spec.path}` });
  const guard =
    spec.access === "public" ? throttlePublic() : spec.access === "admin" ? adminKey() : spec.access === "session" ? signedIn() : allow(...spec.access.scopes);
  if (spec.method === "get") app.get(spec.path, guard, handler);
  else app.on(spec.method.toUpperCase(), spec.path, guard, idempotent(), handler);
}

export function openapi(serverUrl: string): Record<string, unknown> {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const s of specs) {
    const path = s.path.replace(/:([A-Za-z]+)/g, "{$1}");
    const params = [...s.path.matchAll(/:([A-Za-z]+)/g)].map((m) => ({ name: m[1], in: "path", required: true, schema: { type: "string" } }));
    const query = Object.entries(s.query ?? {}).map(([name, description]) => ({ name, in: "query", required: false, description, schema: { type: "string" } }));
    const security =
      s.access === "public" ? [] : s.access === "admin" ? [{ operator: [] }] : s.access === "session" ? [{ session: [] }] : [{ accessKey: [] }, { session: [] }];
    paths[path] ??= {};
    paths[path][s.method] = {
      summary: s.summary,
      tags: [s.tag],
      operationId: `${s.method}${s.path.replace(/\/v1/, "").replace(/[/:{}-]+(\w)/g, (_, ch: string) => ch.toUpperCase()).replace(/[^A-Za-z0-9]/g, "")}`,
      parameters: [...params, ...query],
      security,
      ...(typeof s.access === "object" ? { "x-sealbox-scopes": s.access.scopes } : {}),
      ...(s.body
        ? { requestBody: { required: true, content: { "application/json": { schema: zodToJsonSchema(s.body, { target: "openApi3", $refStrategy: "none" }) } } } }
        : {}),
      responses: {
        "200": { description: "OK", content: { "application/json": { schema: { type: "object" } } } },
        default: { description: "Error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } },
      },
    };
  }
  return {
    openapi: "3.1.0",
    info: { title: "Sealbox API", version: "1.0.0", description: "Decide whether a change is better, on sealed cases, benchmark runs, live traffic and blind reviews." },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: {
        accessKey: { type: "http", scheme: "bearer", description: "Workspace access key, sbx_ followed by 48 hex characters" },
        session: { type: "apiKey", in: "cookie", name: "sbx_session" },
        operator: { type: "http", scheme: "bearer", description: "Operator key for provisioning" },
      },
      schemas: {
        Error: {
          type: "object",
          properties: { error: { type: "object", properties: { code: { type: "string" }, message: { type: "string" }, requestId: { type: "string" }, details: {} } } },
        },
      },
    },
    paths,
  };
}
