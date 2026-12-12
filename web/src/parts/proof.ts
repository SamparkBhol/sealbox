import type { Attestation, Entry } from "../api";

export const GENESIS = "0".repeat(64);

export function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  const o = value as Record<string, unknown>;
  return `{${Object.keys(o)
    .sort()
    .filter((k) => o[k] !== undefined)
    .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
    .join(",")}}`;
}

export async function sha256Hex(text: string | Uint8Array): Promise<string> {
  const bytes = typeof text === "string" ? new TextEncoder().encode(text) : text;
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));
  return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function checkChain(entries: Entry[]): Promise<{ ok: boolean; at?: number }> {
  let prev = GENESIS;
  for (const e of entries) {
    if (e.prev !== prev) return { ok: false, at: e.seq };
    const expected = await sha256Hex(`${prev}\n${canonical({ seq: e.seq, kind: e.kind, at: e.at, body: e.body })}`);
    if (expected !== e.hash) return { ok: false, at: e.seq };
    prev = e.hash;
  }
  return { ok: true };
}

function unb64(s: string): Uint8Array {
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}

function derToRaw(der: Uint8Array): Uint8Array {
  let i = 2;
  const read = () => {
    if (der[i] !== 0x02) throw new Error("bad signature encoding");
    const len = der[i + 1];
    let v = der.slice(i + 2, i + 2 + len);
    i += 2 + len;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = read();
  const s = read();
  const raw = new Uint8Array(64);
  raw.set(r);
  raw.set(s, 32);
  return raw;
}

function pae(type: string, body: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(`DSSEv1 ${type.length} ${type} ${body.length} `);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

export async function checkSignature(att: Attestation, pem: string): Promise<boolean> {
  const spki = unb64(pem.replace(/-----[^-]+-----|\s/g, ""));
  const key = await crypto.subtle.importKey("spki", spki as BufferSource, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  const payload = unb64(att.envelope.payload);
  const sig = derToRaw(unb64(att.envelope.signatures[0]?.sig ?? ""));
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, sig as BufferSource, pae(att.envelope.payloadType, payload) as BufferSource);
}

export function decodePayload(att: Attestation): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(unb64(att.envelope.payload))) as Record<string, unknown>;
}
