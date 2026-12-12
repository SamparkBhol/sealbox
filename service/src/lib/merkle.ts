import { concat, fromHex, sha256, toHex } from "./hash";

const LEAF = new Uint8Array([0]);
const NODE = new Uint8Array([1]);
const encoder = new TextEncoder();

export function leafPayload(id: number, value: string): string {
  return `${id}:${value}`;
}

export async function leafHash(id: number, value: string): Promise<Uint8Array> {
  return sha256(concat(LEAF, encoder.encode(leafPayload(id, value))));
}

async function nodeHash(left: Uint8Array, right: Uint8Array): Promise<Uint8Array> {
  return sha256(concat(NODE, left, right));
}

export interface ProofStep {
  side: "l" | "r";
  hash: string;
}

export async function verifyProof(
  root: string,
  id: number,
  value: string,
  proof: ProofStep[],
): Promise<boolean> {
  let current = await leafHash(id, value);
  for (const step of proof) {
    if (!/^[0-9a-f]{64}$/.test(step.hash)) return false;
    const sibling = fromHex(step.hash);
    current = step.side === "l" ? await nodeHash(sibling, current) : await nodeHash(current, sibling);
  }
  return toHex(current) === root;
}

export async function buildRoot(values: string[]): Promise<string> {
  if (values.length === 0) throw new Error("empty tree");
  let level = await Promise.all(values.map((v, i) => leafHash(i, v)));
  while (level.length > 1) {
    const next: Uint8Array[] = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(i + 1 < level.length ? await nodeHash(level[i], level[i + 1]) : level[i]);
    }
    level = next;
  }
  return toHex(level[0]);
}
