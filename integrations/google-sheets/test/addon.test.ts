import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { html, liveRoute, serverFunctions, sheets, type Request } from "./harness";

function topLevelCalls(rest: string): string[] {
  const names: string[] = [];
  let depth = 0;
  for (let i = 0; i < rest.length; i++) {
    const ch = rest[i];
    if (ch === "(" || ch === "{" || ch === "[") depth++;
    else if (ch === ")" || ch === "}" || ch === "]") depth--;
    else if (depth === 0 && ch === ";") break;
    else if (depth === 0 && ch === ".") {
      const m = /^\.(\w+)\(/.exec(rest.slice(i));
      if (m) names.push(m[1]);
    }
  }
  return names;
}

const settings = { doc: { "sealbox.workspace": "acme", "sealbox.sheetKey": "sbx_sheet" }, user: { "sealbox.userKey": "sbx_user" } };
const ok = (body: unknown) => () => ({ status: 200, body });

describe("menu and settings", () => {
  it("adds the menu on open and opens the sidebars", () => {
    const s = sheets(ok({}));
    s.ctx.onOpen({});
    expect(s.ui.menu).toEqual(["Send selected rows as cases:sendSelectionPrompt", "Review answers:showReviews", "Settings:showSettings"]);
    for (const item of s.ui.menu) expect(typeof s.ctx[item.split(":")[1]]).toBe("function");
    s.ctx.showSettings();
    s.ctx.showReviews();
    expect(s.ui.sidebars).toEqual(["Settings", "Review"]);
  });

  it("keeps the shared key on the document and the personal key with the user", () => {
    const s = sheets(ok({}));
    const view = s.ctx.saveSettings({ url: "https://sealbox.test/", workspace: "acme", sheetKey: " sbx_read ", userKey: "sbx_mine" });
    expect(s.doc).toEqual({ "sealbox.url": "https://sealbox.test/", "sealbox.workspace": "acme", "sealbox.sheetKey": "sbx_read" });
    expect(s.user).toEqual({ "sealbox.userKey": "sbx_mine" });
    expect(view).toEqual({ url: "https://sealbox.test", workspace: "acme", hasSheetKey: true, hasUserKey: true });
    expect(JSON.stringify(view)).not.toContain("sbx_");
    expect(() => s.ctx.saveSettings({ url: "http://plain.test", workspace: "acme" })).toThrow(/https/);
    expect(() => s.ctx.saveSettings({ url: "https://x.test", workspace: "Acme Corp" })).toThrow(/workspace/);
  });

  it("asks for settings before calling Sealbox", () => {
    const s = sheets(ok({}));
    expect(() => s.ctx.nextReview()).toThrow(/Settings/);
    expect(s.requests).toHaveLength(0);
  });
});

describe("sending rows as cases", () => {
  const selection = [
    ["question", "language", "reference", "cluster", "tags"],
    ["Where is my refund?", "en", "refund_status", "cust-1", "lang:en, Refund"],
    ["Mera refund kab aayega?", "hi", "refund_status", "cust-1", "lang:hi"],
    ["", "", "", "", ""],
    [new Date("2026-12-01T10:00:00Z"), "en", "", "", "bad tag!"],
  ];

  it("turns the header row into inputs, references, clusters and tags", () => {
    const s = sheets((r) => ({ status: 201, body: { added: r.body.cases.length, first: 0 } }), { ...settings, selection });
    expect(s.ctx.sendSelectionAsCases("tickets")).toEqual({ added: 3, suite: "tickets" });
    const [req] = s.requests;
    expect(req.url).toBe("https://sealbox.sampark-bhol.workers.dev/v1/w/acme/suites/tickets/cases");
    expect(req.headers.Authorization).toBe("Bearer sbx_user");
    expect(req.headers["Idempotency-Key"]).toMatch(/^[A-Za-z0-9._-]{8,64}$/);
    expect(req.body.cases[0]).toEqual({ input: { question: "Where is my refund?", language: "en" }, reference: "refund_status", cluster: "cust-1", tags: ["lang:en", "refund"] });
    expect(req.body.cases[2]).toEqual({ input: { question: "2026-12-01T10:00:00.000Z", language: "en" }, tags: [] });
  });

  it("splits big selections into batches the api accepts", () => {
    const big = [["prompt", "reference.answer", "reference.unit"], ...Array.from({ length: 1201 }, (_, i) => [`q${i}`, i, "kg"])];
    const s = sheets((r) => ({ status: 201, body: { added: r.body.cases.length, first: 0 } }), { ...settings, selection: big });
    expect(s.ctx.sendSelectionAsCases("weights").added).toBe(1201);
    expect(s.requests.map((r) => r.body.cases.length)).toEqual([500, 500, 201]);
    expect(s.requests[0].body.cases[0]).toEqual({ input: "q0", reference: { answer: 0, unit: "kg" } });
  });

  it("reports the result through the prompt flow", () => {
    const s = sheets((r) => ({ status: 201, body: { added: r.body.cases.length, first: 0 } }), { ...settings, selection });
    s.ui.promptAnswer = { button: "OK", text: "tickets" };
    s.ctx.sendSelectionPrompt();
    expect(s.ui.alerts[0]).toMatch(/^Sent 3 cases to tickets/);
    s.ui.promptAnswer = { button: "OK", text: "Bad Suite" };
    s.ctx.sendSelectionPrompt();
    expect(s.ui.alerts[1]).toMatch(/lowercase/);
  });
});

describe("SEALBOX_VERDICT", () => {
  const gate = { change: "chg_1", verdict: "ship", ship: true, done: true, url: "https://sealbox.test/w/acme/c/chg_1", arms: [{ arm: "c1", name: "v13", decision: "ship", reasons: ["shown that correct improves", "shown that fast does not drop more than 5.0 points"] }] };

  it("looks up by change id or Jira key with the shared sheet key and caches", () => {
    const s = sheets(ok(gate), settings);
    expect(s.ctx.SEALBOX_VERDICT("sup-42")).toBe("ship");
    expect(s.ctx.SEALBOX_VERDICT("sup-42")).toBe("ship");
    expect(s.ctx.SEALBOX_VERDICT("chg_1", "reasons")).toBe("shown that correct improves. shown that fast does not drop more than 5.0 points");
    expect(s.ctx.SEALBOX_VERDICT("chg_1", "url")).toBe(gate.url);
    expect(s.requests.map((r: Request) => r.url.split("/acme")[1])).toEqual(["/gate?jira=SUP-42", "/gate?change=chg_1"]);
    expect(s.requests.every((r: Request) => r.headers.Authorization === "Bearer sbx_sheet")).toBe(true);
  });

  it("fills a whole column at once and leaves blanks blank", () => {
    const s = sheets(ok(gate), settings);
    expect(s.ctx.SEALBOX_VERDICT([["chg_1"], [""], ["SUP-9"]])).toEqual([["ship"], [""], ["ship"]]);
  });

  it("shows the api error text in the cell", () => {
    const s = sheets(() => ({ status: 404, body: { error: { code: "change_missing", message: "No change matches. Pass change or jira." } } }), settings);
    expect(() => s.ctx.SEALBOX_VERDICT("chg_x")).toThrow("Sealbox answered 404: No change matches. Pass change or jira.");
  });

  it("retries a busy server", () => {
    let n = 0;
    const s = sheets(() => (n++ === 0 ? { status: 503 } : { status: 200, body: gate }), settings);
    expect(s.ctx.SEALBOX_VERDICT("chg_1")).toBe("ship");
    expect(s.requests).toHaveLength(2);
  });
});

describe("blind reviews", () => {
  it("shows the next task and records a choice with the personal key", () => {
    const task = { change: { id: "chg_4", title: "Warmer tone", project: "support-bot" }, task: { id: "tsk_9", question: "Which reply would you send?", context: { ticket: "T1" }, left: "warm 1", right: { text: "plain 1" } } };
    const s = sheets((r) => (r.method === "GET" ? { status: 200, body: s.requests.length > 2 ? { change: null, task: null } : task } : { status: 200, body: { change: { status: "running" } } }), settings);
    const next = s.ctx.nextReview();
    expect(next).toEqual({ change: "chg_4", title: "Warmer tone", task: "tsk_9", question: "Which reply would you send?", context: '{\n  "ticket": "T1"\n}', left: "warm 1", right: '{\n  "text": "plain 1"\n}' });
    const out = s.ctx.recordReview("chg_4", "tsk_9", "left", "kinder");
    expect(s.requests[1]).toMatchObject({ method: "POST", url: "https://sealbox.sampark-bhol.workers.dev/v1/w/acme/changes/chg_4/tasks/tsk_9", body: { choice: "left", note: "kinder" } });
    expect(s.requests[1].headers.Authorization).toBe("Bearer sbx_user");
    expect(out.status).toBe("running");
    expect(() => s.ctx.recordReview("chg_4", "tsk_9", "both")).toThrow(/left, right or tie/);
  });
});

describe("sidebars and manifest", () => {
  it("only call server functions that exist", () => {
    const names = serverFunctions();
    for (const file of ["Settings.html", "Review.html"]) {
      const calls = html(file).split("google.script.run").slice(1).flatMap(topLevelCalls).filter((n) => !n.startsWith("with"));
      expect(calls.length, file).toBeGreaterThan(0);
      for (const c of calls) expect(names.has(c), `${file} calls ${c}`).toBe(true);
    }
  });

  it("asks for the narrowest scopes and only reaches Sealbox", () => {
    const manifest = JSON.parse(readFileSync(new URL("../src/appsscript.json", import.meta.url), "utf8"));
    expect(manifest.runtimeVersion).toBe("V8");
    expect(manifest.oauthScopes).toEqual([
      "https://www.googleapis.com/auth/spreadsheets.currentonly",
      "https://www.googleapis.com/auth/script.external_request",
      "https://www.googleapis.com/auth/script.container.ui",
    ]);
    expect(manifest.urlFetchWhitelist).toEqual(["https://sealbox.sampark-bhol.workers.dev/"]);
  });
});

describe("live server", () => {
  it.skipIf(!process.env.SEALBOX_URL)("sends rows and reads the verdict for real", { timeout: 60_000 }, () => {
    const url = process.env.SEALBOX_URL!;
    const live = liveRoute();
    const slug = `sheet${Date.now().toString(36)}`;
    const prov = live({ url: `${url}/v1/admin/workspaces`, method: "POST", headers: { authorization: `Bearer ${process.env.SEALBOX_ADMIN_KEY ?? "local-admin-key"}` }, body: { name: "Sheet check", slug, owner: "sheet" } });
    const key = (prov.body as { key: string }).key;
    const auth = { authorization: `Bearer ${key}` };
    live({ url: `${url}/v1/w/${slug}/projects`, method: "POST", headers: auth, body: { name: "Bot", slug: "bot" } });
    live({ url: `${url}/v1/w/${slug}/suites`, method: "POST", headers: auth, body: { name: "Tickets", slug: "tickets" } });
    const change = live({ url: `${url}/v1/w/${slug}/changes`, method: "POST", headers: auth, body: { project: "bot", title: "t", baseline: { name: "a" }, candidates: [{ name: "b" }], metrics: [{ key: "ms", label: "ms", source: "runs", direction: "lower", scale: 100 }], policy: { primary: { metric: "ms" } }, links: { jira: "BOT-1" } } });
    const s = sheets(live, { doc: { "sealbox.url": url, "sealbox.workspace": slug, "sealbox.sheetKey": key }, user: { "sealbox.userKey": key }, selection: [["question", "reference"], ["hi", "hello"], ["bye", "goodbye"]] });
    expect(s.ctx.sendSelectionAsCases("tickets")).toEqual({ added: 2, suite: "tickets" });
    expect(s.ctx.SEALBOX_VERDICT("bot-1")).toBe("running");
    expect(s.ctx.SEALBOX_VERDICT((change.body as any).change.config.id, "url")).toContain(slug);
    expect(s.ctx.nextReview()).toBeNull();
  });
});
