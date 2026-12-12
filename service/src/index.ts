import { Hono } from "hono";
import { cors } from "hono/cors";
import type { Env } from "./env";
import { Fault } from "./http/fault";
import { media } from "./http/media";
import { accessLog, apiHeaders, errorResponse, requestId, type AppEnv } from "./http/middleware";
import { auth } from "./routes/auth";
import { connect } from "./routes/connect";
import { mcp } from "./routes/mcp";
import { open } from "./routes/public";
import { work } from "./routes/work";

export { Change } from "./do/change";
export { Directory } from "./do/directory";
export { Gate } from "./do/gate";
export { Suite } from "./do/suite";
export { Workspace } from "./do/workspace";

const app = new Hono<AppEnv>();

app.use("*", requestId, accessLog);
app.use("/v1/*", apiHeaders);
app.use("/v1/public/*", cors({ origin: "*", allowMethods: ["GET"], exposeHeaders: ["x-request-id"] }));
app.use("/v1/openapi.json", cors({ origin: "*", allowMethods: ["GET"] }));
app.use(
  "/v1/w/*",
  cors({
    origin: (origin) => (origin === "null" || !origin ? "" : origin),
    allowMethods: ["GET", "POST", "PATCH", "DELETE"],
    allowHeaders: ["authorization", "content-type", "idempotency-key", "x-request-id"],
    exposeHeaders: ["x-request-id", "x-ratelimit-remaining", "retry-after"],
    credentials: false,
  }),
);
app.use("/mcp/*", cors({ origin: "*", allowMethods: ["POST", "GET"], allowHeaders: ["authorization", "content-type", "mcp-protocol-version"], exposeHeaders: ["x-request-id"] }));

app.route("/v1", open);
app.route("/v1", auth);
app.route("/v1", work);
app.route("/v1", connect);
app.route("/mcp", mcp);
app.get("/media/*", media);

app.notFound((c) => {
  if (c.req.path.startsWith("/v1") || c.req.path.startsWith("/mcp")) throw new Fault(404, "not_found", "No such route.");
  return c.env.ASSETS.fetch(c.req.raw);
});
app.onError((err, c) => errorResponse(c, err));

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Env>;
