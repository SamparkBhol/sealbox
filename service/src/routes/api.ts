import { Hono } from "hono";
import { randomToken, sha256Hex } from "../lib/hash";
import { gate, registry, vault, type AppEnv, type Ctx } from "../http/context";
import { Fault } from "../http/fault";
import { hashToken, idempotent, parse, requireAdmin, requireScope, throttlePublic } from "../http/middleware";
import { importAnchorKey } from "../ledger/rekor";
import { commitCandidate, createProject, mintToken, revealBatch, sealLabels, seedResults, updateProject } from "./schemas";
import type { Scope } from "../env";

export const api = new Hono<AppEnv>();

function index(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Fault(400, "bad_index", "Candidate index must be a whole number.");
  return n;
}

async function issueToken(env: AppEnv["Bindings"], project: string, scope: Scope, label: string) {
  const token = `sbx_${scope[0]}_${randomToken(24)}`;
  const tokenHash = await hashToken(env.TOKEN_PEPPER, token);
  const tokenId = tokenHash.slice(0, 12);
  await gate(env, tokenHash).issue({ tokenId, scope, project, label });
  const record = await registry(env).addToken({ tokenId, tokenHash, project, scope, label });
  return { token, ...record };
}

api.get("/health", (c) => c.json({ ok: true, service: "sealbox", time: new Date().toISOString() }));

api.get("/anchor-key", async (c) => {
  const { publicPem } = await importAnchorKey(c.env.ANCHOR_KEY);
  c.header("cache-control", "public, max-age=3600");
  return c.body(publicPem, 200, { "content-type": "application/x-pem-file" });
});

api.post("/projects", requireAdmin(), async (c) => {
  const body = await parse(c, createProject);
  const id = `prj_${randomToken(8)}`;
  const project = await registry(c.env).createProject({ id, slug: body.slug, name: body.name, kind: body.kind, isPublic: body.isPublic });
  await vault(c.env, id).setup({
    project: id,
    kind: body.kind,
    alpha: body.alpha,
    horizon: body.horizon,
    batch: body.batch,
    cap: body.cap,
    labelMetric: body.labelMetric,
    seedMetric: body.seedMetric,
  });
  const owner = await issueToken(c.env, id, "owner", "owner");
  return c.json({ project, ownerToken: owner.token }, 201);
});

api.get("/projects/:project", requireScope("owner", "agent", "runner"), async (c) => {
  const project = c.get("project")!;
  return c.json({ project, ...(await vault(c.env, project.id).summary()) });
});

api.patch("/projects/:project", requireScope("owner"), async (c) => {
  const body = await parse(c, updateProject);
  return c.json({ project: await registry(c.env).setVisibility(c.get("project")!.id, body.isPublic) });
});

api.post("/projects/:project/tokens", requireScope("owner"), async (c) => {
  const body = await parse(c, mintToken);
  const issued = await issueToken(c.env, c.get("project")!.id, body.scope, body.label);
  return c.json(issued, 201);
});

api.get("/projects/:project/tokens", requireScope("owner"), async (c) => {
  return c.json({ tokens: await registry(c.env).tokens(c.get("project")!.id) });
});

api.delete("/projects/:project/tokens/:tokenId", requireScope("owner"), async (c) => {
  const tokenHash = await registry(c.env).revokeToken(c.get("project")!.id, c.req.param("tokenId"));
  await gate(c.env, tokenHash).revoke();
  return c.json({ revoked: c.req.param("tokenId") });
});

api.post("/projects/:project/labels", requireScope("owner"), idempotent(), async (c) => {
  const body = await parse(c, sealLabels);
  return c.json(await vault(c.env, c.get("project")!.id).seal(body.labels, body.digest));
});

api.post("/projects/:project/labels/close", requireScope("owner"), async (c) => {
  return c.json(await vault(c.env, c.get("project")!.id).closeSeal());
});

api.post("/projects/:project/candidates", requireScope("agent"), idempotent(), async (c) => {
  const body = await parse(c, commitCandidate);
  return c.json(await vault(c.env, c.get("project")!.id).commit(body), 201);
});

api.get("/projects/:project/candidates/:index", requireScope("owner", "agent", "runner"), async (c) => {
  return c.json(await vault(c.env, c.get("project")!.id).candidate(index(c.req.param("index"))));
});

api.post("/projects/:project/candidates/:index/draw", requireScope("agent"), idempotent(), async (c) => {
  const project = c.get("project")!;
  if (project.kind !== "labels") throw new Fault(409, "wrong_kind", "Seed tasks get seeds from the runner route.");
  return c.json(await vault(c.env, project.id).draw(index(c.req.param("index"))));
});

api.post("/projects/:project/candidates/:index/reveal", requireScope("agent"), idempotent(), async (c) => {
  const body = await parse(c, revealBatch);
  return c.json(await vault(c.env, c.get("project")!.id).revealLabels(index(c.req.param("index")), body.items));
});

api.post("/projects/:project/candidates/:index/seeds", requireScope("runner"), idempotent(), async (c) => {
  const project = c.get("project")!;
  if (project.kind !== "seeds") throw new Fault(409, "wrong_kind", "Label tasks draw examples from the draw route.");
  return c.json(await vault(c.env, project.id).draw(index(c.req.param("index"))));
});

api.post("/projects/:project/candidates/:index/results", requireScope("runner"), idempotent(), async (c) => {
  const body = await parse(c, seedResults);
  return c.json(await vault(c.env, c.get("project")!.id).reportSeeds(index(c.req.param("index")), body.results));
});

api.get("/projects/:project/ledger", requireScope("owner", "agent", "runner"), async (c) => {
  const after = Math.max(0, Number(c.req.query("after") ?? 0) || 0);
  const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 200) || 200));
  return c.body(await vault(c.env, c.get("project")!.id).ledger(after, limit), 200, { "content-type": "application/json" });
});

api.post("/projects/:project/anchor", requireScope("owner"), async (c) => {
  return c.json({ anchor: await vault(c.env, c.get("project")!.id).anchorHead() });
});

api.get("/public", throttlePublic(), async (c) => {
  c.header("cache-control", "public, max-age=30");
  return c.json({ projects: await registry(c.env).publicProjects() });
});

async function publicProject(c: Ctx) {
  const project = await registry(c.env).project(c.req.param("slug") ?? "");
  if (!project || !project.isPublic) throw new Fault(404, "project_missing", "No public project with that name.");
  return project;
}

api.get("/public/:slug", throttlePublic(), async (c) => {
  const project = await publicProject(c);
  const summary = await vault(c.env, project.id).summary();
  const etag = `"${await sha256Hex(`${summary.head?.hash ?? "empty"}`)}"`;
  if (c.req.header("if-none-match") === etag) return c.body(null, 304);
  c.header("etag", etag);
  c.header("cache-control", "public, max-age=10");
  return c.json({ project, ...summary });
});

api.get("/public/:slug/ledger", throttlePublic(), async (c) => {
  const project = await publicProject(c);
  const after = Math.max(0, Number(c.req.query("after") ?? 0) || 0);
  const limit = Math.min(500, Math.max(1, Number(c.req.query("limit") ?? 200) || 200));
  c.header("cache-control", "public, max-age=10");
  return c.body(await vault(c.env, project.id).ledger(after, limit), 200, { "content-type": "application/json" });
});
