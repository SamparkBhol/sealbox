import { Hono } from "hono";
import { z } from "zod";
import { Subscription } from "../domain/schema";
import { changeStub, suiteStub, workspaceStub } from "../do/stubs";
import { casesFromTraces, type OtlpTraces } from "../collect/otlp";
import { Fault } from "../http/fault";
import { actor, body, type AppEnv, type Ctx } from "../http/middleware";
import { define } from "../http/registry";

export const connect = new Hono<AppEnv>();

const ws = (c: Ctx) => c.get("workspace")!;

define(
  connect,
  { method: "post", path: "/w/:ws/subscriptions", summary: "Send events to a webhook, a Teams channel or Jira", tag: "integrations", access: { scopes: ["admin"] }, body: Subscription.and(z.object({ label: z.string().min(1).max(80) })) },
  async (c) => {
    const raw = (await c.req.json()) as Record<string, unknown>;
    const input = Subscription.parse(raw);
    const label = z.string().min(1).max(80).parse(raw.label ?? input.kind);
    return c.json(await workspaceStub(c.env, ws(c).id).subscribe(input, label, actor(c)), 201);
  },
);

define(connect, { method: "get", path: "/w/:ws/subscriptions", summary: "List subscriptions", tag: "integrations", access: { scopes: ["admin"] } }, async (c) => {
  return c.json({ subscriptions: await workspaceStub(c.env, ws(c).id).subscriptions() });
});

define(connect, { method: "delete", path: "/w/:ws/subscriptions/:id", summary: "Delete a subscription", tag: "integrations", access: { scopes: ["admin"] } }, async (c) => {
  await workspaceStub(c.env, ws(c).id).unsubscribe(c.req.param("id")!, actor(c));
  return c.json({ deleted: c.req.param("id") });
});

define(connect, { method: "get", path: "/w/:ws/deliveries", summary: "Recent deliveries and failures", tag: "integrations", access: { scopes: ["admin"] } }, async (c) => {
  return c.json({ deliveries: await workspaceStub(c.env, ws(c).id).deliveries(100) });
});

const gate = async (c: Ctx) => {
  const stub = workspaceStub(c.env, ws(c).id);
  const id = c.req.query("change") ?? (c.req.query("jira") ? await stub.changeForIssue(c.req.query("jira")!) : null);
  if (!id || !(await stub.changeProject(id))) throw new Fault(404, "change_missing", "No change matches. Pass change or jira.");
  const view = await changeStub(c.env, ws(c).id, id).view();
  const decisions = view.arms.filter((a) => a.arm !== "baseline").map((a) => a.decision);
  const verdict = decisions.includes("ship") ? "ship" : decisions.every((d) => d === "reject") ? "reject" : decisions.some((d) => d === "running") ? "running" : "hold";
  const ship = verdict === "ship";
  const payload = {
    change: id,
    verdict,
    ship,
    done: view.status === "decided",
    arms: view.arms.filter((a) => a.arm !== "baseline").map((a) => ({ arm: a.arm, name: a.name, decision: a.decision, reasons: a.verdict?.reasons ?? [] })),
    url: `${c.env.PUBLIC_URL}/w/${ws(c).slug}/c/${id}`,
  };
  if (c.req.query("format") === "status") return c.json(payload, ship ? 200 : 409);
  return c.json(payload);
};

define(
  connect,
  {
    method: "get",
    path: "/w/:ws/gate",
    summary: "Ship or not for a change, in a shape pipelines and rollout controllers understand",
    tag: "integrations",
    access: { scopes: ["read"] },
    query: { change: "change id", jira: "issue key linked to the change", format: "json (default) or status, which answers 200 to ship and 409 otherwise" },
  },
  gate,
);

define(
  connect,
  {
    method: "post",
    path: "/w/:ws/gate",
    summary: "The same gate for webhooks that only POST, such as Flagger",
    tag: "integrations",
    access: { scopes: ["read"] },
    query: { change: "change id", jira: "issue key linked to the change", format: "json (default) or status, which answers 200 to ship and 409 otherwise" },
  },
  gate,
);

define(connect, { method: "get", path: "/w/:ws/flags", summary: "Traffic split for every flag, for OpenFeature providers", tag: "integrations", access: { scopes: ["events", "read"] } }, async (c) => {
  const flags = await workspaceStub(c.env, ws(c).id).flags();
  c.header("cache-control", "private, max-age=15");
  return c.json({ workspace: ws(c).slug, flags });
});

define(
  connect,
  { method: "post", path: "/w/:ws/suites/:suite/otlp/v1/traces", summary: "Turn OpenTelemetry GenAI spans into cases", tag: "integrations", access: { scopes: ["cases"] } },
  async (c) => {
    const slug = c.req.param("suite")!;
    if (!(await workspaceStub(c.env, ws(c).id).suite(slug))) throw new Fault(404, "suite_missing", "No such suite.");
    if (!(c.req.header("content-type") ?? "").includes("json")) throw new Fault(415, "json_only", "Send OTLP as JSON (http/json).");
    const found = casesFromTraces((await c.req.json()) as OtlpTraces);
    if (!found.length) return c.json({ partialSuccess: {}, added: 0 });
    await workspaceStub(c.env, ws(c).id).consume("cases", found.length);
    const added = await suiteStub(c.env, ws(c).id, slug).addCases(found.map((f) => ({ input: f.input as never, cluster: f.cluster, tags: f.tags, source: f.source })), actor(c));
    return c.json({ partialSuccess: {}, added: added.added });
  },
);

const HfImport = z.object({
  dataset: z.string().regex(/^[\w.-]+(\/[\w.-]+)?$/),
  config: z.string().max(100).default("default"),
  split: z.string().max(100).default("test"),
  input: z.array(z.string().max(100)).min(1).max(10),
  reference: z.array(z.string().max(100)).max(10).default([]),
  cluster: z.string().max(100).optional(),
  offset: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(500).default(100),
});

define(connect, { method: "post", path: "/w/:ws/suites/:suite/import/huggingface", summary: "Import rows from a public Hugging Face dataset", tag: "integrations", access: { scopes: ["cases"] }, body: HfImport }, async (c) => {
  const input = await body(c, HfImport);
  const slug = c.req.param("suite")!;
  if (!(await workspaceStub(c.env, ws(c).id).suite(slug))) throw new Fault(404, "suite_missing", "No such suite.");
  const rows: Record<string, unknown>[] = [];
  for (let offset = input.offset; rows.length < input.limit; offset += 100) {
    const url = new URL("https://datasets-server.huggingface.co/rows");
    url.search = new URLSearchParams({ dataset: input.dataset, config: input.config, split: input.split, offset: String(offset), length: String(Math.min(100, input.limit - rows.length)) }).toString();
    const res = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Fault(502, "hf_failed", `Hugging Face answered ${res.status} for ${input.dataset}.`);
    const page = (await res.json()) as { rows: { row: Record<string, unknown> }[] };
    if (!page.rows.length) break;
    rows.push(...page.rows.map((r) => r.row));
    if (page.rows.length < 100) break;
  }
  const pick = (row: Record<string, unknown>, keys: string[]) => (keys.length === 1 ? row[keys[0]] : Object.fromEntries(keys.map((k) => [k, row[k]])));
  const cases = rows.map((row) => ({
    input: pick(row, input.input) as never,
    reference: input.reference.length ? (pick(row, input.reference) as never) : undefined,
    cluster: input.cluster ? String(row[input.cluster]).slice(0, 120) : undefined,
    tags: [],
    source: `hf:${input.dataset}`.slice(0, 80),
  }));
  if (!cases.length) return c.json({ added: 0 });
  await workspaceStub(c.env, ws(c).id).consume("cases", cases.length);
  return c.json(await suiteStub(c.env, ws(c).id, slug).addCases(cases, actor(c)), 201);
});
