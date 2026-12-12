import { OpenFeature } from "@openfeature/server-sdk";
import { describe, expect, it } from "vitest";
import { Sealbox } from "../src/index.js";
import { SealboxProvider } from "../src/openfeature.js";

const url = process.env.SEALBOX_URL;
const admin = process.env.SEALBOX_ADMIN_KEY;

describe.skipIf(!url || !admin)("live server", () => {
  it("runs a benchmark change and a flag rollout end to end", { timeout: 120_000 }, async () => {
    const slug = `sdk${Date.now().toString(36)}`;
    const res = await fetch(`${url}/v1/admin/workspaces`, {
      method: "POST",
      headers: { authorization: `Bearer ${admin}`, "content-type": "application/json" },
      body: JSON.stringify({ name: "SDK check", slug, owner: "sdk" }),
    });
    const { key } = (await res.json()) as { key: string };
    const sb = new Sealbox({ url: url!, key, workspace: slug });
    await sb.projects.create({ name: "Ranker", slug: "ranker", horizon: 20 });

    const bench = await sb.changes.create({
      project: "ranker",
      title: "Rerank with k=8",
      baseline: { name: "k4" },
      candidates: [{ name: "k8" }],
      metrics: [{ key: "ndcg", label: "nDCG", source: "runs", direction: "higher", scale: 0.2 }],
      policy: { primary: { metric: "ndcg" } },
    });
    let r = 0;
    const done = await sb.benchmark(bench.config.id, { count: 32, run: async (arm, seed) => ({ ndcg: 0.6 + ((seed * 7919) % 100) / 5000 + (arm === "c1" ? 0.02 : 0) + (((seed * 104729 + r++) % 7) - 3) / 1000 }) });
    expect(done.status).toBe("decided");
    expect(done.arms.find((a) => a.arm === "c1")?.decision).toBe("ship");
    expect((await sb.gate({ change: bench.config.id })).ship).toBe(true);

    const rollout = await sb.changes.create({
      project: "ranker",
      title: "New result card",
      baseline: { name: "card v1" },
      candidates: [{ name: "card v2" }],
      metrics: [{ key: "click", label: "Click through", source: "traffic", direction: "higher", scale: 1 }],
      policy: { primary: { metric: "click" } },
      rollout: { flag: "result_card", stages: [0.2, 0.5, 1] },
    });
    const provider = new SealboxProvider(sb, { outcomes: { flushMs: 0, maxBatch: 1000 }, ttlMs: 0 });
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();
    let i = 0;
    for (let round = 0; round < 40; round++) {
      for (let j = 0; j < 500; j++, i++) {
        const unit = `visitor-${i}`;
        const arm = (await client.getStringDetails("result_card", "baseline", { targetingKey: unit })).variant ?? "baseline";
        const p = arm === "c1" ? 0.35 : 0.2;
        client.track("click", { targetingKey: unit }, { flag: "result_card", arm, value: ((i * 2654435761) % 1000) / 1000 < p ? 1 : 0 });
      }
      await provider.settled();
      if ((await sb.changes.get(rollout.config.id)).status === "decided") break;
    }
    const final = await sb.changes.get(rollout.config.id);
    await OpenFeature.close();
    expect(final.status).toBe("decided");
    expect(final.arms.find((a) => a.arm === "c1")?.decision).toBe("ship");
    const flags = await sb.flags();
    expect(flags.find((f) => f.key === "result_card")?.weights.c1).toBe(1);
  });
});
