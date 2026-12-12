import { OpenFeature } from "@openfeature/server-sdk";
import { afterEach, describe, expect, it } from "vitest";
import { SealboxProvider } from "../src/openfeature.js";
import type { Flag, TrafficEvent } from "../src/types.js";

const flag = (weights: Record<string, number>): Flag => ({ key: "checkout_button", change: "chg_9", weights, updatedAt: "2026-12-12T00:00:00Z" });

function source(list: Flag[][]) {
  let calls = 0;
  const posted: { change: string; events: TrafficEvent[] }[] = [];
  return {
    calls: () => calls,
    posted,
    flags: async () => list[Math.min(calls++, list.length - 1)],
    changes: { events: async (change: string, events: TrafficEvent[]) => (posted.push({ change, events }), { accepted: events.length, paired: 0 }) },
  };
}

afterEach(async () => {
  await OpenFeature.close();
});

describe("openfeature provider", () => {
  it("splits by targeting key and reports SPLIT with the arm as variant", async () => {
    const src = source([[flag({ baseline: 0.5, c1: 0.5 })]]);
    await OpenFeature.setProviderAndWait(new SealboxProvider(src, { values: { checkout_button: { baseline: "grey", c1: "green" } } }));
    const client = OpenFeature.getClient();
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const d = await client.getStringDetails("checkout_button", "grey", { targetingKey: `user-${i}` });
      expect(d.reason).toBe("SPLIT");
      expect(d.value).toBe(d.variant === "c1" ? "green" : "grey");
      expect(d.flagMetadata.change).toBe("chg_9");
      seen.add(d.variant!);
    }
    expect([...seen].sort()).toEqual(["baseline", "c1"]);
    const again = await client.getStringValue("checkout_button", "grey", { targetingKey: "user-7" });
    expect(again).toBe(await client.getStringValue("checkout_button", "grey", { targetingKey: "user-7" }));
    expect(await client.getBooleanValue("checkout_button", false, { targetingKey: "user-1" })).toBe((await client.getStringDetails("checkout_button", "", { targetingKey: "user-1" })).variant === "c1");
  });

  it("falls back to the default for unknown flags and missing targeting keys", async () => {
    await OpenFeature.setProviderAndWait(new SealboxProvider(source([[]])));
    const client = OpenFeature.getClient();
    const missing = await client.getStringDetails("nope", "off", { targetingKey: "u" });
    expect(missing.value).toBe("off");
    expect(missing.errorCode).toBe("FLAG_NOT_FOUND");
    const anon = await client.getStringDetails("nope", "off", {});
    expect(anon.errorCode).toBe("TARGETING_KEY_MISSING");
  });

  it("caches flags for the ttl and picks up the next rollout stage after it", async () => {
    let now = 0;
    const src = source([[flag({ baseline: 1, c1: 0 })], [flag({ baseline: 0, c1: 1 })]]);
    await OpenFeature.setProviderAndWait(new SealboxProvider(src, { now: () => now }));
    const client = OpenFeature.getClient();
    expect(await client.getStringValue("checkout_button", "x", { targetingKey: "u1" })).toBe("baseline");
    now = 10_000;
    expect(await client.getStringValue("checkout_button", "x", { targetingKey: "u1" })).toBe("baseline");
    expect(src.calls()).toBe(1);
    now = 16_000;
    expect(await client.getStringValue("checkout_button", "x", { targetingKey: "u1" })).toBe("c1");
  });

  it("turns tracked outcomes into traffic events for the change behind the flag", async () => {
    const src = source([[flag({ baseline: 0.5, c1: 0.5 })]]);
    const provider = new SealboxProvider(src, { outcomes: { flushMs: 0 } });
    await OpenFeature.setProviderAndWait(provider);
    const client = OpenFeature.getClient();
    const arm = (await client.getStringDetails("checkout_button", "", { targetingKey: "user-3" })).variant;
    client.track("convert", { targetingKey: "user-3" }, { flag: "checkout_button", value: 1 });
    client.track("convert", { targetingKey: "user-4" }, { value: 1 });
    await provider.settled();
    expect(src.posted).toEqual([{ change: "chg_9", events: [{ unit: "user-3", arm, metric: "convert", value: 1 }] }]);
  });
});
