import { Hono } from "hono";
import { z, type ZodTypeAny } from "zod";
import { zodToJsonSchema } from "zod-to-json-schema";
import type { ScopeT } from "../domain/schema";
import { ReviewChoice, SubmitAnswers } from "../domain/schema";
import { changeStub, suiteStub, workspaceStub } from "../do/stubs";
import type { WorkspaceRow } from "../do/directory";
import type { Env } from "../env";
import { Fault } from "../http/fault";
import { allow, type AppEnv, type Principal } from "../http/middleware";

const PROTOCOL = "2025-06-18";

interface Tool {
  name: string;
  description: string;
  scope: ScopeT;
  input: ZodTypeAny;
  run: (ctx: { env: Env; ws: WorkspaceRow; who: Principal }, args: never) => Promise<unknown>;
}

const changeArg = z.object({ change: z.string().min(1) });

async function ownedChange(env: Env, ws: WorkspaceRow, change: string) {
  if (!(await workspaceStub(env, ws.id).changeProject(change))) throw new Fault(404, "change_missing", "No such change in this workspace.");
  return changeStub(env, ws.id, change);
}

const tools: Tool[] = [
  {
    name: "list_projects",
    description: "Projects in this workspace with how many changes each has decided and shipped.",
    scope: "read",
    input: z.object({}),
    run: ({ env, ws }) => workspaceStub(env, ws.id).projects(),
  },
  {
    name: "list_changes",
    description: "Recent changes, optionally for one project or only those still running.",
    scope: "read",
    input: z.object({ project: z.string().optional(), status: z.enum(["running", "decided"]).optional() }),
    run: ({ env, ws }, a: { project?: string; status?: string }) => workspaceStub(env, ws.id).changes({ ...a, limit: 50 }),
  },
  {
    name: "get_change",
    description: "The live verdict of a change: each candidate, every rule with its effect, interval and evidence, and the reasons in plain words.",
    scope: "read",
    input: changeArg,
    run: async ({ env, ws }, a: { change: string }) => (await ownedChange(env, ws, a.change)).view(),
  },
  {
    name: "should_ship",
    description: "One word answer for a change: ship, reject, hold or running, with the reasons.",
    scope: "read",
    input: changeArg,
    run: async ({ env, ws }, a: { change: string }) => {
      const view = await (await ownedChange(env, ws, a.change)).view();
      const arms = view.arms.filter((x) => x.arm !== "baseline");
      const verdict = arms.some((x) => x.decision === "ship") ? "ship" : arms.every((x) => x.decision === "reject") ? "reject" : arms.some((x) => x.decision === "running") ? "running" : "hold";
      return { verdict, arms: arms.map((x) => ({ arm: x.arm, name: x.name, decision: x.decision, reasons: x.verdict?.reasons ?? [] })) };
    },
  },
  {
    name: "draw_cases",
    description: "Draw fresh, never used cases for a change. Answer each case with every arm listed, then call submit_answers. Unanswered draws are returned again.",
    scope: "runner",
    input: changeArg.extend({ clusters: z.number().int().min(1).max(64).default(8) }),
    run: async ({ env, ws }, a: { change: string; clusters: number }) => (await ownedChange(env, ws, a.change)).drawCases(a.clusters),
  },
  {
    name: "submit_answers",
    description: "Submit the outputs of every arm for a draw. Sealbox scores them on the server against sealed references and updates the evidence.",
    scope: "runner",
    input: changeArg.merge(SubmitAnswers),
    run: async ({ env, ws }, a: { change: string; draw: string; answers: never }) => (await ownedChange(env, ws, a.change)).submitAnswers(a.draw, a.answers),
  },
  {
    name: "next_review",
    description: "Fetch one blind side by side review. Left and right are shuffled; judge which output answers the question better.",
    scope: "review",
    input: z.object({}),
    run: async ({ env, ws, who }) => {
      for (const ch of await workspaceStub(env, ws.id).changes({ status: "running", limit: 50 })) {
        const task = await changeStub(env, ws.id, ch.id).nextTask(who.user ?? who.id);
        if (task) return { change: ch.id, title: ch.title, task };
      }
      return { change: null, task: null };
    },
  },
  {
    name: "submit_review",
    description: "Record a blind review: left, right or tie.",
    scope: "review",
    input: changeArg.extend({ task: z.string() }).merge(ReviewChoice),
    run: async ({ env, ws, who }, a: { change: string; task: string; choice: "left" | "right" | "tie"; note?: string }) =>
      (await ownedChange(env, ws, a.change)).review(a.task, a.choice, `mcp:${who.name}`, a.note),
  },
  {
    name: "suite_health",
    description: "How many fresh cases a suite has left and how many decisions that supports at small, medium and large effects.",
    scope: "read",
    input: z.object({ suite: z.string() }),
    run: async ({ env, ws }, a: { suite: string }) => {
      if (!(await workspaceStub(env, ws.id).suite(a.suite))) throw new Fault(404, "suite_missing", "No such suite.");
      return suiteStub(env, ws.id, a.suite).stats();
    },
  },
];

const rpc = z.object({
  jsonrpc: z.literal("2.0"),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.unknown()).optional(),
});

export const mcp = new Hono<AppEnv>();

mcp.get("/:ws", (c) => c.json({ error: "Use POST with JSON-RPC 2.0 messages." }, 405));

mcp.post("/:ws", allow(), async (c) => {
  let message: z.infer<typeof rpc>;
  try {
    message = rpc.parse(await c.req.json());
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (message.id === undefined) return c.body(null, 202);
  const who = c.get("principal")!;
  const ws = c.get("workspace")!;
  const usable = tools.filter((t) => who.scopes.includes(t.scope));
  const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id: message.id, result });
  const fail = (code: number, text: string) => c.json({ jsonrpc: "2.0", id: message.id, error: { code, message: text } });

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "sealbox", version: "1.0.0" },
        instructions:
          "Sealbox decides whether a change is better. Draw fresh cases, answer them with every arm, submit, and read the verdict. Evidence stays valid however often you check, so poll get_change freely.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: usable.map((t) => ({ name: t.name, description: t.description, inputSchema: zodToJsonSchema(t.input, { $refStrategy: "none" }) })) });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const tool = usable.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Unknown tool ${name}`);
      try {
        const args = tool.input.parse(message.params?.arguments ?? {});
        const result = await tool.run({ env: c.env, ws, who }, args as never);
        return reply({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false });
      } catch (err) {
        const text =
          err instanceof Fault ? `${err.code}: ${err.text}` : err instanceof z.ZodError ? `Arguments do not match: ${err.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` : err instanceof Error && err.message.startsWith("Fault:") ? err.message.slice(7) : "Tool failed.";
        return reply({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method ${message.method} not found`);
  }
});
