import { canonical, sha256Hex, type Json } from "../lib/hash";

export const GENESIS = "0".repeat(64);

export interface LedgerEntry {
  seq: number;
  kind: string;
  at: string;
  body: Json;
  prev: string;
  hash: string;
}

export async function linkHash(prev: string, seq: number, kind: string, at: string, body: Json): Promise<string> {
  return sha256Hex(`${prev}\n${canonical({ seq, kind, at, body })}`);
}

export async function verifyChain(entries: LedgerEntry[], start = GENESIS): Promise<{ ok: boolean; at?: number }> {
  let prev = start;
  for (const e of entries) {
    if (e.prev !== prev) return { ok: false, at: e.seq };
    const expected = await linkHash(prev, e.seq, e.kind, e.at, e.body);
    if (expected !== e.hash) return { ok: false, at: e.seq };
    prev = e.hash;
  }
  return { ok: true };
}

export function anchorMessage(project: string, seq: number, head: string): string {
  return `sealbox:${project}:${seq}:${head}`;
}
