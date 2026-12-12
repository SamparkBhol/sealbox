import * as assert from "assert";
import * as http from "http";
import * as path from "path";
import { describe, it } from "node:test";
import { MockTestRunner } from "azure-pipelines-task-lib/mock-test";
import { awaitGate, readGate } from "../src/gate";
import type { Gate, Settings } from "../src/types";

const script = path.join(__dirname, "mock.js");
const taskJson = path.join(__dirname, "..", "..", "task.json");

const gate = (verdict: Gate["verdict"], done = verdict !== "running"): Gate => ({
  change: "chg_1",
  verdict,
  ship: verdict === "ship",
  done,
  arms: [{ arm: "c1", name: "prompt v13", decision: verdict, reasons: verdict === "ship" ? ["shown that correct improves"] : [] }],
  url: "https://sealbox.test/w/acme/c/chg_1",
});

async function runTask(fixture: unknown): Promise<MockTestRunner> {
  process.env.SEALBOX_FIXTURE = JSON.stringify(fixture);
  const tr = new MockTestRunner(script, taskJson);
  tr.nodePath = process.execPath;
  await tr.runAsync();
  return tr;
}

const base = { url: "https://sealbox.test", key: "sbx_secret", workspace: "acme" };

describe("SealboxGate task", () => {
  it("passes and publishes outputs when the change ships", async () => {
    const tr = await runTask({ inputs: { ...base, change: "chg_1", failOn: "notShip" }, gate: gate("ship") });
    assert.ok(tr.succeeded, tr.stdout);
    assert.ok(tr.stdout.includes("##vso[task.setvariable variable=SEALBOX_VERDICT;isOutput=true;issecret=false;]ship"));
    assert.ok(tr.stdout.includes("##vso[task.uploadsummary]"));
    assert.ok(tr.stdout.includes("c1 (prompt v13): ship because shown that correct improves"));
  });

  it("fails when the change is shown worse, whatever failOn says", async () => {
    const tr = await runTask({ inputs: { ...base, jira: "sup-42", failOn: "reject" }, gate: gate("reject") });
    assert.ok(tr.failed);
    assert.ok(tr.errorIssues.some((m) => m.includes("worse")), tr.stdout);
  });

  it("fails while undecided when failOn is notShip and warns when failOn is reject", async () => {
    const strict = await runTask({ inputs: { ...base, change: "chg_1", failOn: "notShip" }, gate: gate("running") });
    assert.ok(strict.failed);
    const lenient = await runTask({ inputs: { ...base, change: "chg_1", failOn: "reject" }, gate: gate("running") });
    assert.ok(lenient.succeeded);
    assert.ok(lenient.stdout.includes("result=SucceededWithIssues"), lenient.stdout);
  });

  it("reads the address and key from a service connection", async () => {
    const tr = await runTask({
      inputs: { connection: "sb", workspace: "acme", change: "chg_1", failOn: "notShip" },
      env: { ENDPOINT_URL_sb: "https://sealbox.test", ENDPOINT_AUTH_PARAMETER_sb_APITOKEN: "sbx_from_connection" },
      gate: gate("ship"),
    });
    assert.ok(tr.succeeded, tr.stdout);
  });

  it("explains a missing target instead of calling the api", async () => {
    const tr = await runTask({ inputs: { ...base, failOn: "notShip" }, gate: gate("ship") });
    assert.ok(tr.failed);
    assert.ok(tr.errorIssues.some((m) => m.endsWith("NoTarget")), tr.stdout);
    assert.ok(!tr.stdout.includes("task.uploadsummary"));
  });
});

describe("gate client", () => {
  it("retries a busy server, sends the key and polls until decided", async () => {
    const seen: { url: string; auth: string }[] = [];
    let calls = 0;
    const server = http.createServer((req, res) => {
      seen.push({ url: req.url ?? "", auth: req.headers.authorization ?? "" });
      calls++;
      if (calls === 1) return void res.writeHead(503).end("{}");
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(gate(calls < 4 ? "running" : "ship")));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    const s: Settings = { url: `http://127.0.0.1:${port}`, key: "sbx_k", workspace: "acme", target: { jira: "SUP-42" }, failOn: "notShip", waitMs: 60_000, pollMs: 10 };
    try {
      const first = await readGate(s);
      assert.strictEqual(first.verdict, "running");
      const final = await awaitGate(s);
      assert.strictEqual(final.verdict, "ship");
      assert.strictEqual(seen[0].url, "/v1/w/acme/gate?jira=SUP-42");
      assert.ok(seen.every((x) => x.auth === "Bearer sbx_k"));
    } finally {
      server.close();
    }
  });
});

describe("live server", { skip: !process.env.SEALBOX_URL }, () => {
  it("fails a stage for a change that is still running", async () => {
    const url = process.env.SEALBOX_URL!;
    const slug = `ado${Date.now().toString(36)}`;
    const post = async (p: string, key: string, body: unknown) =>
      (await fetch(url + p, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
    const { key } = await post("/v1/admin/workspaces", process.env.SEALBOX_ADMIN_KEY ?? "local-admin-key", { name: "ADO check", slug, owner: "ado" });
    await post(`/v1/w/${slug}/projects`, key, { name: "Web", slug: "web" });
    const ch = await post(`/v1/w/${slug}/changes`, key, {
      project: "web",
      title: "Faster search",
      baseline: { name: "a" },
      candidates: [{ name: "b" }],
      metrics: [{ key: "ms", label: "Latency", source: "runs", direction: "lower", scale: 100 }],
      policy: { primary: { metric: "ms" } },
      links: { jira: "WEB-7" },
    });
    const tr = await runTask({ inputs: { url, key, workspace: slug, jira: "WEB-7", failOn: "notShip" } });
    assert.ok(tr.failed, tr.stdout);
    assert.ok(tr.stdout.includes(`SEALBOX_CHANGE;isOutput=true;issecret=false;]${ch.change.config.id}`), tr.stdout);
    assert.ok(tr.stdout.includes(`##vso[task.setsecret]${key}`), "the key is registered as a secret so the agent masks it");
  });
});
