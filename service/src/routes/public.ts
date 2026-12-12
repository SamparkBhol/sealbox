import { Hono } from "hono";
import { changeStub, directoryStub, workspaceStub } from "../do/stubs";
import { importAnchorKey } from "../ledger/rekor";
import { attestation } from "../ledger/attest";
import { Fault } from "../http/fault";
import type { AppEnv, Ctx } from "../http/middleware";
import { define, openapi } from "../http/registry";

export const open = new Hono<AppEnv>();

async function publicWorkspace(c: Ctx) {
  const ws = await directoryStub(c.env).workspace(c.req.param("ws")!);
  if (!ws) throw new Fault(404, "not_found", "Nothing public here.");
  return ws;
}

async function publicChange(c: Ctx) {
  const ws = await publicWorkspace(c);
  const id = c.req.param("change")!;
  const project = await workspaceStub(c.env, ws.id).changeProject(id);
  const p = project ? await workspaceStub(c.env, ws.id).project(project) : null;
  if (!p?.isPublic) throw new Fault(404, "not_found", "Nothing public here.");
  return { ws, stub: changeStub(c.env, ws.id, id) };
}

define(open, { method: "get", path: "/health", summary: "Liveness", tag: "meta", access: "public" }, (c) => c.json({ ok: true, service: "sealbox", at: new Date().toISOString() }));

define(open, { method: "get", path: "/openapi.json", summary: "This API as OpenAPI 3.1", tag: "meta", access: "public" }, (c) => {
  c.header("cache-control", "public, max-age=300");
  return c.json(openapi(`${new URL(c.req.url).origin}`));
});

define(open, { method: "get", path: "/anchor-key", summary: "Public key that signs attestations and Rekor entries", tag: "meta", access: "public" }, async (c) => {
  c.header("cache-control", "public, max-age=3600");
  return c.text((await importAnchorKey(c.env.ANCHOR_KEY)).publicPem, 200, { "content-type": "application/x-pem-file" });
});

define(open, { method: "get", path: "/public", summary: "Public projects", tag: "public", access: "public" }, async (c) => {
  c.header("cache-control", "public, max-age=30");
  return c.json({ projects: await directoryStub(c.env).publicProjects() });
});

define(open, { method: "get", path: "/public/:ws/projects/:project", summary: "A public project and its changes", tag: "public", access: "public" }, async (c) => {
  const ws = await publicWorkspace(c);
  const stub = workspaceStub(c.env, ws.id);
  const project = await stub.project(c.req.param("project")!);
  if (!project?.isPublic) throw new Fault(404, "not_found", "Nothing public here.");
  c.header("cache-control", "public, max-age=15");
  return c.json({ workspace: { slug: ws.slug, name: ws.name }, project, changes: await stub.changes({ project: project.slug, limit: 200 }) });
});

define(open, { method: "get", path: "/public/:ws/changes/:change", summary: "A public change", tag: "public", access: "public" }, async (c) => {
  const { ws, stub } = await publicChange(c);
  c.header("cache-control", "public, max-age=10");
  return c.json({ workspace: { slug: ws.slug, name: ws.name }, change: await stub.view() });
});

define(open, { method: "get", path: "/public/:ws/changes/:change/ledger", summary: "A public change ledger", tag: "public", access: "public", query: { after: "sequence" } }, async (c) => {
  const { stub } = await publicChange(c);
  return c.newResponse(`{"entries":${await stub.ledger(Number(c.req.query("after") ?? 0) || 0, 1000)}}`, 200, { "content-type": "application/json" });
});

define(open, { method: "get", path: "/public/:ws/changes/:change/trace", summary: "Evidence over time for a public change", tag: "public", access: "public" }, async (c) => {
  const { stub } = await publicChange(c);
  c.header("cache-control", "public, max-age=10");
  return c.json({ trace: await stub.trace() });
});

define(open, { method: "get", path: "/public/:ws/changes/:change/attestation", summary: "Signed attestation of a public change", tag: "public", access: "public" }, async (c) => {
  const { ws, stub } = await publicChange(c);
  return c.json(await attestation(c.env, ws, await stub.view(), await stub.anchored()));
});
