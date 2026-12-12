import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

type Node = Record<string, any>;

const read = (name: string) => JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
const cheat = read("smart-values.json");
const rules: Node[] = ["start-change.json", "sync-verdict.json"].flatMap((f) => read(f).rules);

function walk(node: Node, out: Node[] = []): Node[] {
  out.push(node);
  for (const c of [...(node.components ?? []), ...(node.children ?? []), ...(node.conditions ?? [])]) walk(c, out);
  if (node.trigger) walk(node.trigger, out);
  return out;
}

const all = rules.flatMap((r) => walk(r));
const webRequests = all.filter((n) => n.type === "jira.issue.outgoing.webhook");

function render(text: string, values: Record<string, string>, base?: string): string {
  const out = text.replace(/\{\{(.+?)\}\}/g, (_, expr: string) => {
    if (!(expr in values)) throw new Error(`smart value ${expr} is not in the cheat sheet`);
    return values[expr];
  });
  return base ? out.replace("https://sealbox.sampark-bhol.workers.dev/v1/w/your-workspace", base) : out;
}

const examples: Record<string, string> = Object.fromEntries(Object.entries(cheat.smartValues).map(([k, v]: [string, any]) => [k, v.example]));

const ROUTES: [string, RegExp][] = [
  ["POST", /^\/v1\/w\/[a-z0-9][a-z0-9-]{1,39}\/changes$/],
  ["GET", /^\/v1\/w\/[a-z0-9][a-z0-9-]{1,39}\/gate$/],
];

function checkChange(body: Node): string[] {
  const p: string[] = [];
  const slug = /^[a-z0-9][a-z0-9-]{1,39}$/;
  const key = /^[a-z][a-z0-9_]{0,31}$/;
  if (!slug.test(body.project)) p.push("project slug");
  if (typeof body.title !== "string" || !body.title.length || body.title.length > 160) p.push("title");
  if (body.description !== undefined && (typeof body.description !== "string" || body.description.length > 4000)) p.push("description");
  if (body.suite !== undefined && !slug.test(body.suite)) p.push("suite slug");
  if (!body.baseline?.name) p.push("baseline");
  if (!Array.isArray(body.candidates) || body.candidates.length < 1 || body.candidates.length > 5 || body.candidates.some((c: Node) => !c.name)) p.push("candidates");
  const metrics = new Map<string, Node>((body.metrics ?? []).map((m: Node) => [m.key, m]));
  if (!metrics.size || metrics.size > 16) p.push("metrics");
  for (const m of metrics.values()) {
    if (!key.test(m.key) || !m.label) p.push(`metric ${m.key}`);
    if (!["cases", "runs", "traffic", "reviews"].includes(m.source)) p.push(`metric ${m.key} source`);
    if (m.source === "cases" && !["exact", "number", "fields", "contains", "regex", "token_f1", "latency", "cost", "flag"].includes(m.scorer?.kind)) p.push(`metric ${m.key} scorer`);
    if (m.source === "cases" && !body.suite) p.push("case metrics need a suite");
  }
  for (const r of [body.policy?.primary, ...(body.policy?.guardrails ?? [])]) {
    if (!r || !metrics.has(r.metric)) p.push(`rule ${r?.metric}`);
    if (r?.margin !== undefined && (r.margin < 0 || r.margin > 0.5)) p.push(`rule ${r.metric} margin`);
  }
  if (body.links?.jira !== undefined && !/^[A-Z][A-Z0-9_]+-\d+$/.test(body.links.jira)) p.push("jira key");
  return p;
}

describe("jira automation templates", () => {
  it("use only smart values documented in the cheat sheet", () => {
    for (const m of JSON.stringify(rules).matchAll(/\{\{(.+?)\}\}/g)) expect(cheat.smartValues, m[1]).toHaveProperty([m[1].replace(/\\"/g, '"')]);
  });

  it("refer only to documented fields and statuses", () => {
    for (const n of all) {
      for (const op of n.value?.operations ?? []) expect(cheat.fields).toHaveProperty([op.field.value]);
      if (n.value?.destinationStatus) expect(cheat.statuses).toHaveProperty([n.value.destinationStatus.value]);
      for (const s of n.value?.toStatus ?? []) expect(cheat.statuses).toHaveProperty([s.value]);
    }
    for (const m of JSON.stringify(rules).matchAll(/issue\.(Sealbox [a-z]+)/g)) expect(cheat.fields).toHaveProperty([m[1]]);
  });

  it("call real Sealbox routes with the key in a secured header", () => {
    expect(webRequests).toHaveLength(2);
    for (const w of webRequests) {
      const url = new URL(render(w.value.url, examples, "https://sealbox.test/v1/w/acme"));
      expect(ROUTES.some(([m, re]) => m === w.value.method && re.test(url.pathname)), `${w.value.method} ${url.pathname}`).toBe(true);
      const auth = w.value.headers.find((h: Node) => h.name === "Authorization");
      expect(auth.value).toBe("Bearer {{secrets.sealbox}}");
      expect(auth.headerSecure).toBe(true);
      for (const h of w.value.headers) if (h.name === "Idempotency-Key") expect(render(h.value, examples)).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    }
  });

  it("send a body that matches the create change schema", () => {
    const post = webRequests.find((w) => w.value.method === "POST")!;
    const body = JSON.parse(render(post.value.customBody, examples));
    expect(checkChange(body)).toEqual([]);
    expect(body.links.jira).toBe("SUP-42");
  });

  it("keep a body valid when the issue text has quotes and new lines", () => {
    const post = webRequests.find((w) => w.value.method === "POST")!;
    const nasty = { ...examples, "issue.summary.asJsonString": JSON.stringify('Say "refund" twice\nthen stop') };
    expect(checkChange(JSON.parse(render(post.value.customBody, nasty)))).toEqual([]);
  });

  it("branch only on verdicts the gate can return", () => {
    const compared = all.filter((n) => n.type === "jira.comparator.condition").map((n) => n.value);
    expect(compared.map((c) => c.second).sort()).toEqual(["reject", "ship"]);
    for (const c of compared) expect(c.first).toBe("{{webResponse.body.verdict}}");
  });
});

describe("live server", () => {
  it.skipIf(!process.env.SEALBOX_URL)("accepts the start rule body and answers the sync rule", async () => {
    const url = process.env.SEALBOX_URL!;
    const call = async (method: string, p: string, key: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(url + p, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
      return { status: res.status, data: (await res.json()) as any };
    };
    const slug = `jira${Date.now().toString(36)}`;
    const { data } = await call("POST", "/v1/admin/workspaces", process.env.SEALBOX_ADMIN_KEY ?? "local-admin-key", { name: "Jira check", slug, owner: "jira" });
    const key = data.key;
    await call("POST", `/v1/w/${slug}/projects`, key, { name: "Support", slug: "sup" });
    await call("POST", `/v1/w/${slug}/suites`, key, { name: "Tickets", slug: "tickets" });
    const base = `${url}/v1/w/${slug}`;
    const post = webRequests.find((w) => w.value.method === "POST")!;
    const headers = Object.fromEntries(post.value.headers.filter((h: Node) => h.name !== "Authorization").map((h: Node) => [h.name.toLowerCase(), render(h.value, examples)]));
    const created = await call("POST", new URL(render(post.value.url, examples, base)).pathname, key, render(post.value.customBody, examples), headers);
    expect(created.status, JSON.stringify(created.data)).toBe(201);
    const replay = await call("POST", new URL(render(post.value.url, examples, base)).pathname, key, render(post.value.customBody, examples), headers);
    expect(replay.data.change.config.id).toBe(created.data.change.config.id);
    const get = webRequests.find((w) => w.value.method === "GET")!;
    const gate = await fetch(render(get.value.url, examples, base), { headers: { authorization: `Bearer ${key}` } });
    const verdict = (await gate.json()) as any;
    expect(verdict.change).toBe(created.data.change.config.id);
    expect(verdict.verdict).toBe("running");
  });
});
