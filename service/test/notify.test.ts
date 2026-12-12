import { Webhook } from "standardwebhooks";
import { describe, expect, it } from "vitest";
import { casesFromTraces } from "../src/collect/otlp";
import { pae } from "../src/ledger/attest";
import { newDataKey, newWebhookSecret, openDataKey, seal, unseal } from "../src/lib/crypto";
import { cloudEvent } from "../src/lib/events";
import { jira } from "../src/notify/jira";
import { teams, teamsCard } from "../src/notify/teams";
import { webhook } from "../src/notify/webhook";

const decided = cloudEvent("/w/acme", "change.decided", {
  change: "chg_1",
  project: "support-bot",
  title: "Shorter refund answers",
  links: { jira: "AI-42" },
  arms: [{ arm: "c1", decision: "ship", reasons: ["shown that resolution improves", "shown that latency does not get worse by more than 5.0 points"] }],
}, "chg_1");

describe("webhooks", () => {
  it("verify with the Standard Webhooks reference library", async () => {
    const secret = newWebhookSecret();
    const [d] = await webhook("https://example.com/hook", secret, decided);
    const verified = new Webhook(secret).verify(d.body, d.headers) as { id: string; type: string };
    expect(verified.id).toBe(decided.id);
    expect(verified.type).toBe("dev.sealbox.change.decided");
  });

  it("are rejected when the body is altered", async () => {
    const secret = newWebhookSecret();
    const [d] = await webhook("https://example.com/hook", secret, decided);
    expect(() => new Webhook(secret).verify(d.body.replace("ship", "reject"), d.headers)).toThrow();
  });
});

describe("teams", () => {
  it("posts an adaptive card attachment the Workflows webhook accepts", () => {
    const [d] = teams("https://prod.workflows.example/hook", decided, "https://sealbox.test");
    const body = JSON.parse(d.body);
    expect(body.type).toBe("message");
    expect(body.attachments[0].contentType).toBe("application/vnd.microsoft.card.adaptive");
    const card = teamsCard(decided, "https://sealbox.test");
    expect(card.type).toBe("AdaptiveCard");
    expect(card.version).toBe("1.5");
    expect(JSON.stringify(card)).toContain("Ship: Shorter refund answers");
  });
});

describe("jira", () => {
  it("comments, stores the verdict as an issue property and moves the issue", () => {
    const out = jira({ site: "https://acme.atlassian.net/", email: "bot@acme.test", apiToken: "x".repeat(24), transition: { ship: "31" } }, decided, "https://sealbox.test");
    expect(out.map((d) => `${d.method} ${new URL(d.url).pathname}`)).toEqual([
      "POST /rest/api/3/issue/AI-42/comment",
      "PUT /rest/api/3/issue/AI-42/properties/sealbox",
      "POST /rest/api/3/issue/AI-42/transitions",
    ]);
    expect(JSON.parse(out[0].body).body.type).toBe("doc");
    expect(JSON.parse(out[1].body).verdict).toBe("ship");
    expect(out[0].headers.authorization).toBe(`Basic ${btoa("bot@acme.test:" + "x".repeat(24))}`);
  });

  it("does nothing for changes without a linked issue", () => {
    const e = cloudEvent("/w/acme", "change.decided", { change: "chg_2", arms: [] });
    expect(jira({ site: "https://acme.atlassian.net", email: "a@b.co", apiToken: "y".repeat(20), transition: {} }, e, "https://x")).toEqual([]);
  });
});

describe("envelope encryption", () => {
  it("round trips and binds the ciphertext to its case", async () => {
    const master = "11".repeat(32);
    const { key, wrapped } = await newDataKey(master, "suite:w:s");
    const sealed = await seal(key, '{"answer":"refund"}', "s:7");
    const reopened = await openDataKey(master, "suite:w:s", wrapped);
    expect(await unseal(reopened, sealed, "s:7")).toBe('{"answer":"refund"}');
    await expect(unseal(reopened, sealed, "s:8")).rejects.toThrow();
    await expect(openDataKey("22".repeat(32), "suite:w:s", wrapped)).rejects.toThrow();
  });
});

describe("otlp", () => {
  it("turns gen_ai spans into cases grouped by conversation", () => {
    const body = {
      resourceSpans: [
        {
          resource: { attributes: [{ key: "service.name", value: { stringValue: "support-bot" } }] },
          scopeSpans: [
            {
              spans: [
                {
                  traceId: "t1",
                  attributes: [
                    { key: "gen_ai.operation.name", value: { stringValue: "chat" } },
                    { key: "gen_ai.request.model", value: { stringValue: "claude-sonnet-5-5" } },
                    { key: "gen_ai.conversation.id", value: { stringValue: "conv-9" } },
                    { key: "gen_ai.input.messages", value: { stringValue: '[{"role":"user","parts":[{"type":"text","content":"Where is my refund?"}]}]' } },
                  ],
                },
                { traceId: "t2", attributes: [{ key: "http.method", value: { stringValue: "GET" } }] },
              ],
            },
          ],
        },
      ],
    };
    const cases = casesFromTraces(body);
    expect(cases).toHaveLength(1);
    expect(cases[0].cluster).toBe("conv-9");
    expect(cases[0].tags).toEqual(["op:chat", "model:claude-sonnet-5-5"]);
    expect(JSON.stringify(cases[0].input)).toContain("Where is my refund?");
  });
});

describe("dsse", () => {
  it("builds the pre authentication encoding from the spec", () => {
    const text = new TextDecoder().decode(pae("application/vnd.in-toto+json", new TextEncoder().encode("{}")));
    expect(text).toBe("DSSEv1 28 application/vnd.in-toto+json 2 {}");
  });
});
