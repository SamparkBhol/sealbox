import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cloudEvent } from "../../../service/src/lib/events";
import { teams, teamsCard } from "../../../service/src/notify/teams";

const require = createRequire(import.meta.url);
const ac = require("adaptivecards/dist/adaptivecards.js");
const BASE = "https://sealbox.sampark-bhol.workers.dev";

const events = {
  ship: cloudEvent("/w/acme", "change.decided", {
    change: "chg_826ae31c9846f8d409b8",
    project: "support-bot",
    title: "Shorter refund answers",
    arms: [{ arm: "c1", decision: "ship", reasons: ["shown that correct improves", "shown that fast does not drop more than 10.0 points"] }],
  }, "chg_826ae31c9846f8d409b8"),
  reject: cloudEvent("/w/acme", "change.decided", {
    change: "chg_9fbd752162fd3aa4938c",
    project: "checkout",
    title: "Blue checkout button",
    arms: [{ arm: "c2", decision: "reject", reasons: ["shown that conversion drops"] }],
  }, "chg_9fbd752162fd3aa4938c"),
  hold: cloudEvent("/w/acme", "change.decided", { change: "chg_1", title: "Warmer tone", arms: [{ arm: "c1", decision: "hold", reasons: [] }] }, "chg_1"),
  reviews: cloudEvent("/w/acme", "review.requested", { change: "chg_4", project: "support-bot", title: "Warmer tone", tasks: 80 }, "chg_4"),
  stopped: cloudEvent("/w/acme", "change.decided", { change: "chg_5", title: "Old prompt", stopped: true }, "chg_5"),
};

function problems(card: unknown): string[] {
  const parsed = new ac.AdaptiveCard();
  const ctx = new ac.SerializationContext();
  parsed.parse(card, ctx);
  const out: string[] = [];
  for (let i = 0; i < ctx.eventCount; i++) out.push(ctx.getEventAt(i).message);
  for (const e of parsed.validateProperties().validationEvents) out.push(e.message);
  return out;
}

describe("teams cards", () => {
  const cards = Object.fromEntries(Object.entries(events).map(([k, e]) => [k, teamsCard(e, BASE)]));

  it("parse cleanly with the Adaptive Cards renderer", () => {
    for (const [name, card] of Object.entries(cards)) expect(problems(card), name).toEqual([]);
  });

  it("are rejected by the renderer when they are wrong", () => {
    expect(problems({ ...cards.ship, body: [{ type: "TextBlock", text: "x", color: "Purple" }] })).not.toEqual([]);
  });

  it("stay far below the Teams message size limit", () => {
    for (const e of Object.values(events)) expect(teams("https://example.test/hook", e, BASE)[0].body.length).toBeLessThan(28_000);
  });

  it("match the published samples", async () => {
    await expect(JSON.stringify(cards, null, 2) + "\n").toMatchFileSnapshot("../cards.sample.json");
  });
});

describe("power automate workflow", () => {
  const flow = JSON.parse(readFileSync(new URL("../workflow.json", import.meta.url), "utf8"));
  const def = flow.properties.definition;

  it("accepts exactly what Sealbox posts", () => {
    const body = JSON.parse(teams("https://example.test/hook", events.ship, BASE)[0].body);
    const schema = def.triggers.manual.inputs.schema;
    for (const key of schema.required) expect(body).toHaveProperty(key);
    for (const att of body.attachments) for (const key of schema.properties.attachments.items.required) expect(att).toHaveProperty(key);
    expect(def.actions.Send_each_adaptive_card.foreach).toBe("@triggerBody()?['attachments']");
    const post = def.actions.Send_each_adaptive_card.actions.Post_card_in_a_chat_or_channel;
    expect(post.inputs.parameters["body/messageBody"]).toContain("['content']");
    expect(post.inputs.host.operationId).toBe("PostCardToConversation");
    expect(flow.properties.connectionReferences[post.inputs.host.connectionName]).toBeDefined();
  });
});
