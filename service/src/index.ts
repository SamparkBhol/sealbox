import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env";
import { registry, vault, type AppEnv } from "./http/context";
import { Fault } from "./http/fault";
import { accessLog, apiHeaders, errorResponse, requestId } from "./http/middleware";
import { api } from "./routes/api";
import { mcp } from "./routes/mcp";

export { Gate } from "./do/gate";
export { Registry } from "./do/registry";
export { Vault } from "./do/vault";

const app = new Hono<AppEnv>();

app.use("*", requestId, accessLog);
app.use("/v1/*", apiHeaders);
app.use("/v1/public/*", cors({ origin: "*", allowMethods: ["GET"], exposeHeaders: ["etag", "x-request-id"] }));
app.use(
  "/mcp/*",
  cors({ origin: "*", allowMethods: ["POST", "GET"], allowHeaders: ["authorization", "content-type", "mcp-protocol-version"], exposeHeaders: ["x-request-id"] }),
);
app.route("/v1", api);
app.route("/mcp", mcp);
app.notFound((c) => {
  if (c.req.path.startsWith("/v1") || c.req.path.startsWith("/mcp")) throw new Fault(404, "not_found", "No such route.");
  return c.env.ASSETS.fetch(c.req.raw);
});
app.onError((err, c) => errorResponse(c, err));

async function anchorAll(env: Env): Promise<void> {
  const projects = await registry(env).allProjects();
  for (const p of projects) {
    try {
      await vault(env, p.id).anchorHead();
    } catch (err) {
      console.error(JSON.stringify({ anchor: p.slug, error: err instanceof Error ? err.message : String(err) }));
    }
  }
}

export default {
  fetch: app.fetch,
  scheduled(_event, env, ctx) {
    ctx.waitUntil(anchorAll(env));
  },
} satisfies ExportedHandler<Env>;
