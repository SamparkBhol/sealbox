import { Hono } from "hono";
import { z } from "zod";
import { vault, type AppEnv } from "../http/context";
import { Fault } from "../http/fault";
import { requireScope } from "../http/middleware";
import { commitCandidate, revealBatch } from "./schemas";

const PROTOCOL = "2025-06-18";

interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (box: ReturnType<typeof vault>, args: Record<string, unknown>) => Promise<unknown>;
}

const indexArg = { type: "object", properties: { index: { type: "integer", minimum: 0 } }, required: ["index"] };
const indexOf = (args: Record<string, unknown>) => z.object({ index: z.number().int().min(0) }).parse(args).index;

const tools: Tool[] = [
  {
    name: "project_status",
    description: "Run configuration, current incumbent, every candidate with its evidence, the certified set and how much of the sealed pool is left.",
    inputSchema: { type: "object", properties: {} },
    run: (box) => box.summary(),
  },
  {
    name: "commit_candidate",
    description: "Commit a candidate before any evaluation. For label tasks the commitment is the Merkle root of your predictions on the sealed inputs; for seed tasks it is the git commit of the code. Claim is the gain you expect, as a fraction.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        commitment: { type: "string" },
        claim: { type: ["number", "null"] },
        baseline: { type: "boolean" },
      },
      required: ["name", "commitment"],
    },
    run: (box, args) => box.commit(commitCandidate.parse(args)),
  },
  {
    name: "draw_batch",
    description: "Draw the next batch of fresh sealed examples for a committed candidate. Returns example ids to reveal predictions for.",
    inputSchema: indexArg,
    run: (box, args) => box.draw(indexOf(args)),
  },
  {
    name: "reveal_batch",
    description: "Reveal predictions with Merkle proofs for the drawn ids, for the candidate and its parent. The sealbox client builds this payload.",
    inputSchema: {
      type: "object",
      properties: { index: { type: "integer" }, items: { type: "array" } },
      required: ["index", "items"],
    },
    run: (box, args) => box.revealLabels(indexOf(args), revealBatch.parse(args).items),
  },
  {
    name: "check_claim",
    description: "Compare what was claimed for a candidate with what the sealed evaluation measured, with an anytime valid interval.",
    inputSchema: indexArg,
    run: async (box, args) => {
      const c = await box.candidate(indexOf(args));
      return {
        index: c.index,
        status: c.status,
        claimed: c.claim,
        measured: c.effect,
        interval: c.interval,
        samples: c.samples,
        supported: c.claim === null ? null : c.claim >= c.interval.low && c.claim <= c.interval.high,
      };
    },
  },
  {
    name: "ledger_tail",
    description: "Read ledger entries after a sequence number.",
    inputSchema: { type: "object", properties: { after: { type: "integer" }, limit: { type: "integer" } } },
    run: (box, args) => {
      const parsed = z.object({ after: z.number().int().min(0).default(0), limit: z.number().int().min(1).max(200).default(50) }).parse(args);
      return box.ledger(parsed.after, parsed.limit).then((text) => JSON.parse(text) as unknown);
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

mcp.get("/:project", (c) => c.json({ error: "Use POST with JSON-RPC 2.0 messages." }, 405));

mcp.post("/:project", requireScope("agent"), async (c) => {
  let message: z.infer<typeof rpc>;
  try {
    message = rpc.parse(await c.req.json());
  } catch {
    return c.json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400);
  }
  if (message.id === undefined) return c.body(null, 202);
  const reply = (result: unknown) => c.json({ jsonrpc: "2.0", id: message.id, result });
  const fail = (code: number, text: string) => c.json({ jsonrpc: "2.0", id: message.id, error: { code, message: text } });

  switch (message.method) {
    case "initialize":
      return reply({
        protocolVersion: PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "sealbox", version: "0.1.0" },
        instructions: "Commit before you look. Every evaluation spends fresh sealed labels, and a keep is final only when the evidence clears the run wide threshold.",
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: tools.map(({ run: _run, ...t }) => t) });
    case "tools/call": {
      const name = String(message.params?.name ?? "");
      const tool = tools.find((t) => t.name === name);
      if (!tool) return fail(-32602, `Unknown tool ${name}`);
      try {
        const result = await tool.run(vault(c.env, c.get("project")!.id), (message.params?.arguments as Record<string, unknown>) ?? {});
        return reply({ content: [{ type: "text", text: JSON.stringify(result) }], structuredContent: result, isError: false });
      } catch (err) {
        const text = err instanceof Fault ? `${err.code}: ${err.message}` : err instanceof z.ZodError ? "Arguments do not match the tool schema." : "Tool failed.";
        return reply({ content: [{ type: "text", text }], isError: true });
      }
    }
    default:
      return fail(-32601, `Method ${message.method} not found`);
  }
});
