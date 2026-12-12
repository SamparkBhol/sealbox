import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseAllDocuments } from "yaml";

type Doc = Record<string, any>;

function load(name: string): Doc[] {
  const docs = parseAllDocuments(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
  for (const d of docs) expect(d.errors, name).toEqual([]);
  return docs.map((d) => d.toJS());
}

const evaluate = (expr: string, result: string) => new Function("result", `return ${expr};`)(result);

describe("argo rollouts", () => {
  const [template] = load("argo-analysis-template.yaml");
  const [rollout] = load("argo-rollout.yaml");
  const metric = template.spec.metrics[0];

  it("is a valid analysis template with a web provider", () => {
    expect(template.apiVersion).toBe("argoproj.io/v1alpha1");
    expect(["AnalysisTemplate", "ClusterAnalysisTemplate"]).toContain(template.kind);
    expect(metric.provider.web.method).toBe("GET");
    expect(metric.provider.web.jsonPath).toBe("{$.verdict}");
    expect(typeof metric.interval).toBe("string");
    expect(Number.isInteger(metric.count)).toBe(true);
    expect(metric.inconclusiveLimit).toBe(metric.count - 1);
  });

  it("calls the gate route and only fills args it declares", () => {
    const web = metric.provider.web;
    const url = new URL(web.url.replace(/\{\{args\.([\w-]+)\}\}/g, (_: string, k: string) => (k === "sealbox-url" ? "https://sealbox.test" : `x${k}`)));
    expect(url.pathname).toMatch(/^\/v1\/w\/[^/]+\/gate$/);
    expect(url.searchParams.get("change")).not.toBeNull();
    const declared = new Set(template.spec.args.map((a: Doc) => a.name));
    for (const m of JSON.stringify(template.spec.metrics).matchAll(/\{\{args\.([\w-]+)\}\}/g)) expect(declared.has(m[1])).toBe(true);
    expect(web.headers.find((h: Doc) => h.key === "Authorization").value).toBe("Bearer {{args.sealbox-key}}");
  });

  it("passes on ship, fails on reject or hold and keeps waiting while running", () => {
    const verdicts = { ship: [true, false], reject: [false, true], hold: [false, true], running: [false, false] } as const;
    for (const [v, [pass, fail]] of Object.entries(verdicts)) {
      expect(evaluate(metric.successCondition, v), v).toBe(pass);
      expect(evaluate(metric.failureCondition, v), v).toBe(fail);
    }
  });

  it("is wired into a canary step with every arg the template needs", () => {
    const step = rollout.spec.strategy.canary.steps.find((s: Doc) => s.analysis).analysis;
    expect(step.templates[0].templateName).toBe(template.metadata.name);
    expect(step.templates[0].clusterScope).toBe(template.kind === "ClusterAnalysisTemplate");
    const given = new Set(step.args.map((a: Doc) => a.name));
    for (const a of template.spec.args) if (!("value" in a) && !("valueFrom" in a)) expect(given.has(a.name), a.name).toBe(true);
    expect(rollout.spec.selector.matchLabels).toEqual(rollout.spec.template.metadata.labels);
  });
});

describe("flagger", () => {
  const [canary] = load("flagger-canary.yaml");
  const [patch] = load("flagger-loadtester-env.yaml");
  const [secret] = load("sealbox-secret.yaml");

  it("holds promotion on the status gate through the load tester", () => {
    expect(canary.apiVersion).toBe("flagger.app/v1beta1");
    const hook = canary.spec.analysis.webhooks.find((w: Doc) => w.name === "sealbox-gate");
    expect(hook.type).toBe("confirm-promotion");
    expect(hook.metadata.type).toBe("bash");
    expect(hook.metadata.cmd).toContain("curl -sf");
    expect(hook.metadata.cmd).toContain("format=status");
    expect(hook.metadata.cmd).toContain("$SEALBOX_KEY");
    expect(hook.metadata.cmd).not.toMatch(/sbx_[0-9a-f]{48}/);
  });

  it("gives the load tester the key from the secret", () => {
    const env = patch.spec.template.spec.containers[0].env;
    const key = env.find((e: Doc) => e.name === "SEALBOX_KEY").valueFrom.secretKeyRef;
    expect(key.name).toBe(secret.metadata.name);
    expect(Object.keys(secret.stringData)).toContain(key.key);
    expect(env.find((e: Doc) => e.name === "SEALBOX_URL").value).toMatch(/^https:\/\//);
  });
});

describe("live gate", () => {
  it.skipIf(!process.env.SEALBOX_URL)("answers the shapes these manifests expect", async () => {
    const url = process.env.SEALBOX_URL!;
    const post = async (p: string, key: string, body: unknown) =>
      (await fetch(url + p, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<any>;
    const slug = `k8s${Date.now().toString(36)}`;
    const { key } = await post("/v1/admin/workspaces", process.env.SEALBOX_ADMIN_KEY ?? "local-admin-key", { name: "K8s check", slug, owner: "k8s" });
    await post(`/v1/w/${slug}/projects`, key, { name: "Bot", slug: "bot" });
    const ch = await post(`/v1/w/${slug}/changes`, key, { project: "bot", title: "t", baseline: { name: "a" }, candidates: [{ name: "b" }], metrics: [{ key: "ms", label: "ms", source: "runs", direction: "lower", scale: 100 }], policy: { primary: { metric: "ms" } } });
    const id = ch.change.config.id;
    const json = await (await fetch(`${url}/v1/w/${slug}/gate?change=${id}`, { headers: { authorization: `Bearer ${key}` } })).json();
    expect(json.verdict).toBe("running");
    const [template] = load("argo-analysis-template.yaml");
    expect(evaluate(template.spec.metrics[0].successCondition, json.verdict)).toBe(false);
    expect(evaluate(template.spec.metrics[0].failureCondition, json.verdict)).toBe(false);
    const status = await fetch(`${url}/v1/w/${slug}/gate?change=${id}&format=status`, { headers: { authorization: `Bearer ${key}` } });
    expect(status.status).toBe(409);
  });
});
