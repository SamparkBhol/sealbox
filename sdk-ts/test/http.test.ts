import { describe, expect, it } from "vitest";
import { Sealbox, SealboxError } from "../src/index.js";
import { fakeFetch, json } from "./fake.js";

const noSleep = async () => {};

describe("client", () => {
  it("sends the key, the workspace path and an idempotency key that survives retries", async () => {
    const f = fakeFetch([() => json(503, {}), () => json(429, {}, { "retry-after": "1" }), () => json(201, { project: { slug: "bot" } })]);
    const sb = new Sealbox({ url: "https://sb.test/", key: "sbx_k", workspace: "acme", fetch: f.fn, sleep: noSleep });
    const p = await sb.projects.create({ name: "Bot", slug: "bot" });
    expect(p.slug).toBe("bot");
    expect(f.seen).toHaveLength(3);
    expect(f.seen[0].url).toBe("https://sb.test/v1/w/acme/projects");
    expect(f.seen[0].headers.authorization).toBe("Bearer sbx_k");
    const keys = new Set(f.seen.map((s) => s.headers["idempotency-key"]));
    expect(keys.size).toBe(1);
    expect([...keys][0]).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
  });

  it("turns api errors into SealboxError with code and request id", async () => {
    const f = fakeFetch([() => json(409, { error: { code: "change_decided", message: "Already decided.", requestId: "rid-1" } })]);
    const sb = new Sealbox({ url: "https://sb.test", key: "k", workspace: "acme", fetch: f.fn, sleep: noSleep });
    const err = await sb.changes.draw("chg_1").catch((e) => e);
    expect(err).toBeInstanceOf(SealboxError);
    expect(err.status).toBe(409);
    expect(err.code).toBe("change_decided");
    expect(err.requestId).toBe("rid-1");
  });

  it("retries network failures then gives up", async () => {
    const f = fakeFetch([() => Promise.reject(new TypeError("fetch failed"))]);
    const sb = new Sealbox({ url: "https://sb.test", workspace: "acme", fetch: f.fn, sleep: noSleep, retries: 2 });
    const err = await sb.projects.list().catch((e) => e);
    expect(err.code).toBe("network");
    expect(f.seen).toHaveLength(3);
  });

  it("splits large case uploads into batches of 500", async () => {
    const f = fakeFetch([(r) => json(201, { added: (r.body as { cases: unknown[] }).cases.length, first: 0 })]);
    const sb = new Sealbox({ url: "https://sb.test", workspace: "acme", fetch: f.fn });
    const out = await sb.suites.addCases("tickets", Array.from({ length: 1200 }, (_, i) => ({ input: i })));
    expect(out.added).toBe(1200);
    expect(f.seen.map((s) => (s.body as { cases: unknown[] }).cases.length)).toEqual([500, 500, 200]);
  });

  it("reads the gate without throwing on a refusal", async () => {
    const f = fakeFetch([() => json(200, { change: "chg_1", verdict: "reject", ship: false, done: true, arms: [], url: "u" })]);
    const sb = new Sealbox({ url: "https://sb.test", workspace: "acme", fetch: f.fn });
    const g = await sb.gate({ jira: "SUP-42" });
    expect(g.verdict).toBe("reject");
    expect(f.seen[0].url).toBe("https://sb.test/v1/w/acme/gate?jira=SUP-42");
  });

  it("drives a change through draws and answers until it is decided", async () => {
    const running = { status: "running", arms: [] };
    const decided = { status: "decided", arms: [] };
    const f = fakeFetch([
      () => json(200, { change: running }),
      () => json(200, { draw: "d1", arms: ["baseline", "c1"], cases: [{ id: 3, cluster: "a", input: { q: 1 } }] }),
      () => json(200, { change: running }),
      () => json(200, { draw: "d2", arms: ["baseline", "c1"], cases: [{ id: 4, cluster: "b", input: { q: 2 } }] }),
      () => json(200, { change: decided }),
    ]);
    const sb = new Sealbox({ url: "https://sb.test", workspace: "acme", fetch: f.fn });
    const calls: string[] = [];
    const out = await sb.evaluate("chg_1", { answer: async (arm, input) => (calls.push(`${arm}:${JSON.stringify(input)}`), { output: arm }) });
    expect(out.status).toBe("decided");
    expect(calls).toEqual(['baseline:{"q":1}', 'c1:{"q":1}', 'baseline:{"q":2}', 'c1:{"q":2}']);
    expect(f.seen[2].body).toEqual({ draw: "d1", answers: [{ case: 3, arms: { baseline: { output: "baseline" }, c1: { output: "c1" } } }] });
  });
});
