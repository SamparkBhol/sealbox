import { Hono } from "hono";
import { z } from "zod";
import {
  AddCases,
  CreateChange,
  CreateProject,
  CreateSuite,
  PairItems,
  ReviewChoice,
  SubmitAnswers,
  SubmitRuns,
  TrafficEvents,
} from "../domain/schema";
import { changeStub, directoryStub, suiteStub, workspaceStub } from "../do/stubs";
import type { ChangeConfig } from "../do/change";
import { newId } from "../lib/ids";
import { londThreshold } from "../stats/online";
import { plan } from "../stats/power";
import { Fault } from "../http/fault";
import { actor, body, type AppEnv, type Ctx } from "../http/middleware";
import { define } from "../http/registry";
import { attestation, cyclonedx } from "../ledger/attest";

export const work = new Hono<AppEnv>();

const ws = (c: Ctx) => c.get("workspace")!;

async function changeFor(c: Ctx) {
  const id = c.req.param("change")!;
  const project = await workspaceStub(c.env, ws(c).id).changeProject(id);
  if (!project) throw new Fault(404, "change_missing", "No such change in this workspace.");
  return changeStub(c.env, ws(c).id, id);
}

function json(c: Ctx, text: string, key: string) {
  return c.newResponse(`{"${key}":${text}}`, 200, { "content-type": "application/json" });
}

define(work, { method: "post", path: "/w/:ws/projects", summary: "Create a project", tag: "projects", access: { scopes: ["write"] }, body: CreateProject }, async (c) => {
  const input = await body(c, CreateProject);
  const p = await workspaceStub(c.env, ws(c).id).createProject(input, actor(c));
  if (p.isPublic) await directoryStub(c.env).setPublic(ws(c).id, p.slug, p.name, true);
  return c.json({ project: p }, 201);
});

define(work, { method: "get", path: "/w/:ws/projects", summary: "List projects", tag: "projects", access: { scopes: ["read"] } }, async (c) => {
  return c.json({ projects: await workspaceStub(c.env, ws(c).id).projects() });
});

define(work, { method: "get", path: "/w/:ws/projects/:project", summary: "A project and its recent changes", tag: "projects", access: { scopes: ["read"] } }, async (c) => {
  const stub = workspaceStub(c.env, ws(c).id);
  const project = await stub.project(c.req.param("project")!);
  if (!project) throw new Fault(404, "project_missing", "No such project.");
  return c.json({ project, changes: await stub.changes({ project: project.slug, limit: 100 }) });
});

define(
  work,
  { method: "patch", path: "/w/:ws/projects/:project", summary: "Make a project public or private", tag: "projects", access: { scopes: ["admin"] }, body: z.object({ isPublic: z.boolean() }) },
  async (c) => {
    const { isPublic } = await body(c, z.object({ isPublic: z.boolean() }));
    const p = await workspaceStub(c.env, ws(c).id).setProjectVisibility(c.req.param("project")!, isPublic, actor(c));
    await directoryStub(c.env).setPublic(ws(c).id, p.slug, p.name, isPublic);
    return c.json({ project: p });
  },
);

define(work, { method: "post", path: "/w/:ws/suites", summary: "Create a suite of test cases", tag: "suites", access: { scopes: ["cases"] }, body: CreateSuite }, async (c) => {
  const input = await body(c, CreateSuite);
  const id = newId("ste");
  await workspaceStub(c.env, ws(c).id).registerSuite({ slug: input.slug, id, name: input.name, mode: input.mode }, actor(c));
  const cfg = await suiteStub(c.env, ws(c).id, input.slug).setup({ id, workspace: ws(c).id, slug: input.slug, name: input.name, mode: input.mode, instructions: input.instructions });
  return c.json({ suite: cfg }, 201);
});

define(work, { method: "get", path: "/w/:ws/suites", summary: "List suites", tag: "suites", access: { scopes: ["read"] } }, async (c) => {
  const list = await workspaceStub(c.env, ws(c).id).suites();
  const stats = await Promise.all(list.map((s) => suiteStub(c.env, ws(c).id, s.slug).stats()));
  return c.json({ suites: stats });
});

async function suiteOf(c: Ctx) {
  const slug = c.req.param("suite")!;
  if (!(await workspaceStub(c.env, ws(c).id).suite(slug))) throw new Fault(404, "suite_missing", "No such suite.");
  return suiteStub(c.env, ws(c).id, slug);
}

define(
  work,
  { method: "get", path: "/w/:ws/suites/:suite", summary: "Suite health and how many decisions it can still support", tag: "suites", access: { scopes: ["read"] }, query: { project: "plan with this project's error budget" } },
  async (c) => {
  const stats = await (await suiteOf(c)).stats();
  const slug = c.req.query("project");
  const project = slug ? await workspaceStub(c.env, ws(c).id).project(slug) : null;
  const threshold = project ? londThreshold(0.05, project.changes + 1, project.horizon, project.shipped) : londThreshold(0.05, 1, 200, 0);
  return c.json({ suite: stats, plan: plan(stats.unspentClusters, [0.02, 0.05, 0.1], 0.5, threshold) });
  },
);

define(work, { method: "post", path: "/w/:ws/suites/:suite/cases", summary: "Add cases", tag: "suites", access: { scopes: ["cases"] }, body: AddCases }, async (c) => {
  const input = await body(c, AddCases);
  await workspaceStub(c.env, ws(c).id).consume("cases", input.cases.length);
  return c.json(await (await suiteOf(c)).addCases(input.cases as never, actor(c)), 201);
});

define(work, { method: "post", path: "/w/:ws/suites/:suite/seal", summary: "Seal the cases added since the last seal", tag: "suites", access: { scopes: ["cases"] } }, async (c) => {
  return c.json({ sealed: await (await suiteOf(c)).sealPending() });
});

define(
  work,
  { method: "get", path: "/w/:ws/suites/:suite/cases", summary: "Browse cases. Sealed suites only show cases already used", tag: "suites", access: { scopes: ["read"] }, query: { after: "case id to start after", limit: "page size" } },
  async (c) => {
    const after = Number(c.req.query("after") ?? -1);
    const limit = Number(c.req.query("limit") ?? 100);
    const stub = await suiteOf(c);
    const sealed = (await stub.stats()).config.mode === "sealed";
    return c.json({ cases: await stub.cases({ spentOnly: sealed, after: Number.isFinite(after) ? after : -1, limit: Number.isFinite(limit) ? limit : 100 }) });
  },
);

define(work, { method: "get", path: "/w/:ws/suites/:suite/ledger", summary: "Suite ledger", tag: "suites", access: { scopes: ["read"] }, query: { after: "sequence" } }, async (c) => {
  return json(c, await (await suiteOf(c)).ledger(Number(c.req.query("after") ?? 0) || 0, 500), "entries");
});

define(work, { method: "post", path: "/w/:ws/changes", summary: "Propose a change and start deciding it", tag: "changes", access: { scopes: ["write"] }, body: CreateChange }, async (c) => {
  const input = await body(c, CreateChange);
  const w = ws(c);
  const wstub = workspaceStub(c.env, w.id);
  if (input.suite && !(await wstub.suite(input.suite))) throw new Fault(404, "suite_missing", `No suite called ${input.suite}.`);
  const opened = await wstub.openChange(input.project, input.title, actor(c), input.links.jira);
  const cfg: ChangeConfig = {
    id: opened.id,
    workspace: w.id,
    project: input.project,
    index: opened.index,
    horizon: opened.horizon,
    priorShips: opened.priorShips,
    title: input.title,
    description: input.description,
    suite: input.suite ?? null,
    metrics: input.metrics,
    policy: input.policy,
    rollout: input.rollout ?? null,
    links: input.links as Record<string, string>,
    createdBy: actor(c),
    createdAt: new Date().toISOString(),
    isPublic: opened.isPublic,
  };
  try {
    const view = await changeStub(c.env, w.id, opened.id).setup(cfg, input.baseline, input.candidates);
    await wstub.emit("change.opened", opened.id, { change: opened.id, project: input.project, title: input.title, links: input.links });
    return c.json({ change: view }, 201);
  } catch (err) {
    await wstub.closeChange(opened.id);
    throw err;
  }
});

define(work, { method: "get", path: "/w/:ws/changes", summary: "List changes", tag: "changes", access: { scopes: ["read"] }, query: { project: "project slug", status: "running or decided" } }, async (c) => {
  return c.json({ changes: await workspaceStub(c.env, ws(c).id).changes({ project: c.req.query("project"), status: c.req.query("status"), limit: 200 }) });
});

define(work, { method: "get", path: "/w/:ws/changes/:change", summary: "A change, its arms and the live verdict", tag: "changes", access: { scopes: ["read"] } }, async (c) => {
  return c.json({ change: await (await changeFor(c)).view() });
});

define(work, { method: "post", path: "/w/:ws/changes/:change/stop", summary: "Stop a change without a decision", tag: "changes", access: { scopes: ["write"] } }, async (c) => {
  return c.json({ change: await (await changeFor(c)).abort(actor(c)) });
});

define(
  work,
  { method: "post", path: "/w/:ws/changes/:change/draws", summary: "Draw fresh cases to answer", tag: "evidence", access: { scopes: ["runner", "write"] }, body: z.object({ clusters: z.number().int().min(1).max(64).default(16) }) },
  async (c) => {
    const { clusters } = await body(c, z.object({ clusters: z.number().int().min(1).max(64).default(16) }));
    return c.json(await (await changeFor(c)).drawCases(clusters));
  },
);

define(work, { method: "post", path: "/w/:ws/changes/:change/answers", summary: "Submit answers for a draw", tag: "evidence", access: { scopes: ["runner", "write"] }, body: SubmitAnswers }, async (c) => {
  const input = await body(c, SubmitAnswers);
  return c.json({ change: await (await changeFor(c)).submitAnswers(input.draw, input.answers as never) });
});

define(
  work,
  { method: "post", path: "/w/:ws/changes/:change/seeds", summary: "Get fresh seeds for paired benchmark runs", tag: "evidence", access: { scopes: ["runner"] }, body: z.object({ count: z.number().int().min(1).max(64).default(8) }) },
  async (c) => {
    const { count } = await body(c, z.object({ count: z.number().int().min(1).max(64).default(8) }));
    return c.json(await (await changeFor(c)).drawSeeds(count));
  },
);

define(work, { method: "post", path: "/w/:ws/changes/:change/runs", summary: "Report paired benchmark results", tag: "evidence", access: { scopes: ["runner"] }, body: SubmitRuns }, async (c) => {
  const input = await body(c, SubmitRuns);
  return c.json({ change: await (await changeFor(c)).submitRuns(input.draw, input.results) });
});

define(work, { method: "post", path: "/w/:ws/changes/:change/events", summary: "Send live traffic outcomes", tag: "evidence", access: { scopes: ["events"] }, body: TrafficEvents }, async (c) => {
  const input = await body(c, TrafficEvents);
  await workspaceStub(c.env, ws(c).id).consume("events", input.events.length);
  return c.json(await (await changeFor(c)).track(input.events), 202);
});

define(work, { method: "post", path: "/w/:ws/changes/:change/pairs", summary: "Add items for blind side by side review", tag: "evidence", access: { scopes: ["write", "cases"] }, body: PairItems }, async (c) => {
  const input = await body(c, PairItems);
  return c.json({ change: await (await changeFor(c)).addPairs(input.items as never) }, 201);
});

define(work, { method: "get", path: "/w/:ws/changes/:change/tasks", summary: "Review tasks", tag: "reviews", access: { scopes: ["read"] }, query: { status: "open or done" } }, async (c) => {
  const status = c.req.query("status") === "done" ? "done" : "open";
  return c.json({ tasks: await (await changeFor(c)).tasks(status, 200) });
});

define(work, { method: "get", path: "/w/:ws/reviews/next", summary: "The next blind review waiting for you", tag: "reviews", access: { scopes: ["review"] } }, async (c) => {
  const w = ws(c);
  const running = await workspaceStub(c.env, w.id).changes({ status: "running", limit: 50 });
  for (const ch of running) {
    const task = await changeStub(c.env, w.id, ch.id).nextTask(actor(c));
    if (task) return c.json({ change: { id: ch.id, title: ch.title, project: ch.project }, task });
  }
  return c.json({ change: null, task: null });
});

define(work, { method: "post", path: "/w/:ws/changes/:change/tasks/:task", summary: "Record a blind review", tag: "reviews", access: { scopes: ["review"] }, body: ReviewChoice }, async (c) => {
  const input = await body(c, ReviewChoice);
  await workspaceStub(c.env, ws(c).id).consume("reviews", 1);
  const p = c.get("principal")!;
  return c.json({ change: await (await changeFor(c)).review(c.req.param("task")!, input.choice, p.user ?? `key:${p.name}`, input.note) });
});

define(work, { method: "get", path: "/w/:ws/changes/:change/ledger", summary: "Change ledger", tag: "changes", access: { scopes: ["read"] }, query: { after: "sequence" } }, async (c) => {
  return json(c, await (await changeFor(c)).ledger(Number(c.req.query("after") ?? 0) || 0, Math.min(1000, Number(c.req.query("limit") ?? 1000) || 1000)), "entries");
});

define(work, { method: "get", path: "/w/:ws/changes/:change/trace", summary: "Evidence over time for every arm and rule", tag: "changes", access: { scopes: ["read"] } }, async (c) => {
  return c.json({ trace: await (await changeFor(c)).trace() });
});

define(work, { method: "get", path: "/w/:ws/changes/:change/attestation", summary: "Signed in-toto attestation of the verdict", tag: "changes", access: { scopes: ["read"] } }, async (c) => {
  const stub = await changeFor(c);
  return c.json(await attestation(c.env, ws(c), await stub.view(), await stub.anchored()));
});

define(work, { method: "get", path: "/w/:ws/changes/:change/cyclonedx", summary: "CycloneDX model card with the measured results", tag: "changes", access: { scopes: ["read"] } }, async (c) => {
  const view = await (await changeFor(c)).view();
  return c.json(cyclonedx(ws(c), view), 200, { "content-type": "application/vnd.cyclonedx+json" });
});
