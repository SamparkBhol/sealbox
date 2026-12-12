import type { CaseAnswer, Change, ChangeRow, Draw, Json, LedgerEntry, NewChange, PairItem, RunResult, Seeds, TrafficEvent } from "../types.js";
import { seg, type Caller } from "./caller.js";

export function changes(c: Caller) {
  const base = `/v1/w/${seg(c.ws)}/changes`;
  const one = (id: string) => `${base}/${seg(id)}`;
  return {
    create: async (input: NewChange) => (await c.send<{ change: Change }>("POST", base, input)).change,
    list: async (filter: { project?: string; status?: "running" | "decided" } = {}) => (await c.get<{ changes: ChangeRow[] }>(base, filter)).changes,
    get: async (id: string) => (await c.get<{ change: Change }>(one(id))).change,
    stop: async (id: string) => (await c.send<{ change: Change }>("POST", `${one(id)}/stop`)).change,
    draw: (id: string, clusters = 16) => c.send<Draw>("POST", `${one(id)}/draws`, { clusters }),
    answer: async (id: string, draw: string, answers: CaseAnswer[]) => (await c.send<{ change: Change }>("POST", `${one(id)}/answers`, { draw, answers })).change,
    seeds: (id: string, count = 8) => c.send<Seeds>("POST", `${one(id)}/seeds`, { count }),
    runs: async (id: string, draw: string, results: RunResult[]) => (await c.send<{ change: Change }>("POST", `${one(id)}/runs`, { draw, results })).change,
    events: (id: string, events: TrafficEvent[], idempotencyKey?: string) => c.send<{ accepted: number; paired: number }>("POST", `${one(id)}/events`, { events }, idempotencyKey),
    pairs: async (id: string, items: PairItem[]) => (await c.send<{ change: Change }>("POST", `${one(id)}/pairs`, { items })).change,
    tasks: async (id: string, status: "open" | "done" = "open") => (await c.get<{ tasks: Json[] }>(`${one(id)}/tasks`, { status })).tasks,
    ledger: async (id: string, after = 0) => (await c.get<{ entries: LedgerEntry[] }>(`${one(id)}/ledger`, { after })).entries,
    attestation: (id: string) => c.get<{ envelope: { payloadType: string; payload: string; signatures: { keyid: string; sig: string }[] }; statement: Json; rekor: Json; publicKey: string }>(`${one(id)}/attestation`),
    cyclonedx: (id: string) => c.get<Record<string, Json>>(`${one(id)}/cyclonedx`),
  };
}
