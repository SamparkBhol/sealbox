import { describe, expect, it } from "vitest";
import { Shuffle } from "../src/lib/shuffle";
import { GENESIS, linkHash, verifyChain, type LedgerEntry } from "../src/ledger/chain";
import { rawToDer } from "../src/ledger/rekor";
import { concat, sha256, toHex } from "../src/lib/hash";
import { buildRoot, leafHash, verifyProof, type ProofStep } from "../src/lib/merkle";

async function proofs(values: string[]): Promise<ProofStep[][]> {
  let level = await Promise.all(values.map((v, i) => leafHash(i, v)));
  const positions = values.map((_, i) => i);
  const out: ProofStep[][] = values.map(() => []);
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      if (i + 1 < level.length) next.push(await sha256(concat(new Uint8Array([1]), level[i], level[i + 1])));
      else next.push(level[i]);
    }
    for (let leaf = 0; leaf < values.length; leaf++) {
      const pos = positions[leaf];
      const sibling = pos ^ 1;
      if (sibling < level.length) out[leaf].push({ side: pos % 2 === 0 ? "r" : "l", hash: toHex(level[sibling]) });
      positions[leaf] = pos >> 1;
    }
    level = next;
  }
  return out;
}

describe("merkle commitments", () => {
  it("accepts every committed value and rejects a changed one", async () => {
    const values = Array.from({ length: 37 }, (_, i) => String((i * 7) % 5));
    const root = await buildRoot(values);
    const all = await proofs(values);
    for (let i = 0; i < values.length; i++) expect(await verifyProof(root, i, values[i], all[i])).toBe(true);
    expect(await verifyProof(root, 3, "9", all[3])).toBe(false);
    expect(await verifyProof(root, 4, values[3], all[3])).toBe(false);
  });
});

describe("ledger chain", () => {
  it("detects an edited entry", async () => {
    const entries: LedgerEntry[] = [];
    let prev = GENESIS;
    for (let seq = 1; seq <= 5; seq++) {
      const body = { index: seq, note: `entry ${seq}` };
      const at = `2026-12-12T00:00:0${seq}Z`;
      const hash = await linkHash(prev, seq, "test", at, body);
      entries.push({ seq, kind: "test", at, body, prev, hash });
      prev = hash;
    }
    expect((await verifyChain(entries)).ok).toBe(true);
    entries[2] = { ...entries[2], body: { index: 3, note: "edited" } };
    expect(await verifyChain(entries)).toEqual({ ok: false, at: 3 });
  });
});

describe("signature encoding", () => {
  it("turns a raw P-256 signature into DER", () => {
    const raw = new Uint8Array(64);
    raw[0] = 0x80;
    raw[32] = 0x01;
    const der = rawToDer(raw);
    expect(der[0]).toBe(0x30);
    expect(der[2]).toBe(0x02);
    expect(der[3]).toBe(33);
    expect(der.length).toBe(2 + 2 + 33 + 2 + 32);
  });
});

describe("shuffle", () => {
  it("visits every example exactly once", async () => {
    for (const size of [1, 5, 300, 2049]) {
      const s = Shuffle.fromHex("ab".repeat(32), size);
      const seen = new Set<number>();
      for (let k = 0; k < size; k++) seen.add(await s.at(k));
      expect(seen.size).toBe(size);
      expect(Math.max(...seen)).toBe(size - 1);
    }
  }, 30000);

  it("depends on the key", async () => {
    const a = Shuffle.fromHex("01".repeat(32), 1000);
    const b = Shuffle.fromHex("02".repeat(32), 1000);
    const xs = await Promise.all([...Array(20).keys()].map((k) => a.at(k)));
    const ys = await Promise.all([...Array(20).keys()].map((k) => b.at(k)));
    expect(xs).not.toEqual(ys);
  });
});
