type AnyValue = { stringValue?: string; intValue?: string | number; doubleValue?: number; boolValue?: boolean; arrayValue?: { values: AnyValue[] }; kvlistValue?: { values: KeyValue[] } };
type KeyValue = { key: string; value: AnyValue };
type Span = { traceId?: string; spanId?: string; name?: string; attributes?: KeyValue[] };
export type OtlpTraces = { resourceSpans?: { resource?: { attributes?: KeyValue[] }; scopeSpans?: { spans?: Span[] }[] }[] };

function value(v: AnyValue | undefined): unknown {
  if (!v) return null;
  if (v.stringValue !== undefined) return v.stringValue;
  if (v.intValue !== undefined) return Number(v.intValue);
  if (v.doubleValue !== undefined) return v.doubleValue;
  if (v.boolValue !== undefined) return v.boolValue;
  if (v.arrayValue) return v.arrayValue.values.map(value);
  if (v.kvlistValue) return Object.fromEntries(v.kvlistValue.values.map((kv) => [kv.key, value(kv.value)]));
  return null;
}

function attrs(list: KeyValue[] | undefined): Record<string, unknown> {
  return Object.fromEntries((list ?? []).map((kv) => [kv.key, value(kv.value)]));
}

function parseMaybe(x: unknown): unknown {
  if (typeof x !== "string") return x;
  try {
    return JSON.parse(x);
  } catch {
    return x;
  }
}

export interface TraceCase {
  input: unknown;
  cluster: string;
  tags: string[];
  source: string;
}

const OPERATIONS = new Set(["chat", "text_completion", "generate_content", "invoke_agent", "execute_tool"]);

export function casesFromTraces(body: OtlpTraces, limit = 500): TraceCase[] {
  const out: TraceCase[] = [];
  for (const rs of body.resourceSpans ?? []) {
    const resource = attrs(rs.resource?.attributes);
    for (const ss of rs.scopeSpans ?? []) {
      for (const span of ss.spans ?? []) {
        const a = attrs(span.attributes);
        const op = String(a["gen_ai.operation.name"] ?? "");
        if (!OPERATIONS.has(op)) continue;
        const input = parseMaybe(a["gen_ai.input.messages"] ?? a["gen_ai.prompt"] ?? null);
        if (input === null) continue;
        const model = String(a["gen_ai.request.model"] ?? "");
        const tags = [`op:${op}`.slice(0, 40), ...(model ? [`model:${model}`.toLowerCase().replace(/[^a-z0-9:_-]/g, "-").slice(0, 40)] : [])];
        out.push({
          input: { messages: input, system: parseMaybe(a["gen_ai.system_instructions"] ?? null), service: resource["service.name"] ?? null },
          cluster: String(a["gen_ai.conversation.id"] ?? span.traceId ?? span.spanId ?? crypto.randomUUID()).slice(0, 120),
          tags,
          source: "otlp",
        });
        if (out.length >= limit) return out;
      }
    }
  }
  return out;
}
