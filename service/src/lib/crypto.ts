import { fromHex, toHex } from "./hash";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function b64(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of view) s += String.fromCharCode(b);
  return btoa(s);
}

export function unb64(text: string): Uint8Array {
  const s = atob(text);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

export function b64url(bytes: Uint8Array | ArrayBuffer): string {
  return b64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function unb64url(text: string): Uint8Array {
  const pad = text.length % 4 ? "=".repeat(4 - (text.length % 4)) : "";
  return unb64(text.replace(/-/g, "+").replace(/_/g, "/") + pad);
}

async function kek(master: string, scope: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey("raw", fromHex(master), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: encoder.encode("sealbox-kek-v1"), info: encoder.encode(scope) },
    base,
    { name: "AES-KW", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

export async function newDataKey(master: string, scope: string): Promise<{ key: CryptoKey; wrapped: string }> {
  const key = (await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"])) as CryptoKey;
  const wrapped = await crypto.subtle.wrapKey("raw", key, await kek(master, scope), "AES-KW");
  return { key, wrapped: toHex(wrapped) };
}

export async function openDataKey(master: string, scope: string, wrapped: string): Promise<CryptoKey> {
  return crypto.subtle.unwrapKey("raw", fromHex(wrapped), await kek(master, scope), "AES-KW", { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, plaintext: string, aad: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const body = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: encoder.encode(aad) }, key, encoder.encode(plaintext));
  return `${b64url(iv)}.${b64url(body)}`;
}

export async function unseal(key: CryptoKey, sealed: string, aad: string): Promise<string> {
  const [iv, body] = sealed.split(".");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64url(iv), additionalData: encoder.encode(aad) }, key, unb64url(body));
  return decoder.decode(plain);
}

export async function hmac(secret: Uint8Array, message: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(message)));
}

export function newWebhookSecret(): string {
  return `whsec_${b64(crypto.getRandomValues(new Uint8Array(24)))}`;
}

export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const raw = unb64(secret.startsWith("whsec_") ? secret.slice(6) : secret);
  return `v1,${b64(await hmac(raw, `${id}.${timestamp}.${body}`))}`;
}
