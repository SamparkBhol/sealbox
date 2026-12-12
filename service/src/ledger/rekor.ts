import { sha256Hex } from "../lib/hash";

const REKOR = "https://rekor.sigstore.dev";

function base64(bytes: Uint8Array | string): string {
  const view = typeof bytes === "string" ? new TextEncoder().encode(bytes) : bytes;
  let s = "";
  for (const b of view) s += String.fromCharCode(b);
  return btoa(s);
}

function derInteger(raw: Uint8Array): Uint8Array {
  let i = 0;
  while (i < raw.length - 1 && raw[i] === 0) i++;
  let body = raw.slice(i);
  if (body[0] & 0x80) {
    const padded = new Uint8Array(body.length + 1);
    padded.set(body, 1);
    body = padded;
  }
  return new Uint8Array([0x02, body.length, ...body]);
}

export function rawToDer(signature: Uint8Array): Uint8Array {
  const r = derInteger(signature.slice(0, 32));
  const s = derInteger(signature.slice(32, 64));
  return new Uint8Array([0x30, r.length + s.length, ...r, ...s]);
}

export async function importAnchorKey(jwk: string): Promise<{ privateKey: CryptoKey; publicPem: string }> {
  const parsed = JSON.parse(jwk) as JsonWebKey;
  const privateKey = await crypto.subtle.importKey("jwk", parsed, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const { d: _d, key_ops: _ops, ...pub } = parsed;
  const publicKey = await crypto.subtle.importKey("jwk", { ...pub, key_ops: ["verify"] }, { name: "ECDSA", namedCurve: "P-256" }, true, ["verify"]);
  const spki = new Uint8Array((await crypto.subtle.exportKey("spki", publicKey)) as ArrayBuffer);
  const lines = base64(spki).match(/.{1,64}/g) ?? [];
  const publicPem = `-----BEGIN PUBLIC KEY-----\n${lines.join("\n")}\n-----END PUBLIC KEY-----\n`;
  return { privateKey, publicPem };
}

export interface AnchorReceipt {
  uuid: string;
  logIndex: number;
  integratedTime: number;
  digest: string;
}

export async function anchor(message: string, privateKey: CryptoKey, publicPem: string): Promise<AnchorReceipt> {
  const digest = await sha256Hex(message);
  const raw = new Uint8Array(
    await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, new TextEncoder().encode(message)),
  );
  const body = {
    kind: "hashedrekord",
    apiVersion: "0.0.1",
    spec: {
      signature: { content: base64(rawToDer(raw)), publicKey: { content: base64(publicPem) } },
      data: { hash: { algorithm: "sha256", value: digest } },
    },
  };
  const res = await fetch(`${REKOR}/api/v1/log/entries`, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify(body),
  });
  if (res.status !== 201 && res.status !== 409) throw new Error(`rekor ${res.status}: ${(await res.text()).slice(0, 200)}`);
  if (res.status === 409) {
    const location = res.headers.get("location") ?? "";
    const uuid = location.split("/").pop() ?? "";
    const existing = await fetch(`${REKOR}/api/v1/log/entries/${uuid}`).then((r) => r.json() as Promise<Record<string, { logIndex: number; integratedTime: number }>>);
    const [entryUuid, entry] = Object.entries(existing)[0];
    return { uuid: entryUuid, logIndex: entry.logIndex, integratedTime: entry.integratedTime, digest };
  }
  const created = (await res.json()) as Record<string, { logIndex: number; integratedTime: number }>;
  const [uuid, entry] = Object.entries(created)[0];
  return { uuid, logIndex: entry.logIndex, integratedTime: entry.integratedTime, digest };
}
