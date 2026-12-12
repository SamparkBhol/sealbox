import type { Env } from "../env";
import type { ChangeView } from "../do/change";
import { b64 } from "../lib/crypto";
import { anchor, importAnchorKey, rawToDer, type AnchorReceipt } from "./rekor";

export const PREDICATE = "https://sealbox.dev/verdict/v1";
const PAYLOAD_TYPE = "application/vnd.in-toto+json";

export function statement(workspace: { id: string; slug: string }, view: ChangeView): Record<string, unknown> {
  const cfg = view.config;
  return {
    _type: "https://in-toto.io/Statement/v1",
    subject: view.arms.map((a) => ({
      name: `${workspace.slug}/${cfg.project}/${cfg.id}/${a.arm}`,
      digest: { sha256: view.head?.hash ?? "0".repeat(64) },
      annotations: { version: a.name, ref: a.ref ?? "" },
    })),
    predicateType: PREDICATE,
    predicate: {
      workspace: workspace.slug,
      project: cfg.project,
      change: cfg.id,
      title: cfg.title,
      index: cfg.index,
      suite: cfg.suite,
      policy: cfg.policy,
      ledger: view.head,
      decided: view.status === "decided",
      arms: view.arms
        .filter((a) => a.verdict)
        .map((a) => ({
          arm: a.arm,
          name: a.name,
          decision: a.decision,
          reasons: a.verdict!.reasons,
          rules: a.verdict!.rules.map((r) => ({ rule: r.key, test: r.test, margin: r.margin, n: r.n, effect: r.effect, eValue: r.eValue, interval: r.interval })),
          threshold: a.verdict!.threshold,
        })),
    },
  };
}

export function pae(type: string, body: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(`DSSEv1 ${type.length} ${type} ${body.length} `);
  const out = new Uint8Array(head.length + body.length);
  out.set(head);
  out.set(body, head.length);
  return out;
}

export async function envelope(env: Env, stmt: Record<string, unknown>): Promise<{ payloadType: string; payload: string; signatures: { keyid: string; sig: string }[] }> {
  const { privateKey } = await importAnchorKey(env.ANCHOR_KEY);
  const body = new TextEncoder().encode(JSON.stringify(stmt));
  const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, privateKey, pae(PAYLOAD_TYPE, body)));
  return { payloadType: PAYLOAD_TYPE, payload: b64(body), signatures: [{ keyid: "sealbox-anchor", sig: b64(rawToDer(raw)) }] };
}

export async function attestation(env: Env, workspace: { id: string; slug: string }, view: ChangeView, anchored: Record<string, unknown> | null = null) {
  const stmt = anchored ?? statement(workspace, view);
  return { envelope: await envelope(env, stmt), statement: stmt, rekor: view.anchor ?? null, publicKey: (await importAnchorKey(env.ANCHOR_KEY)).publicPem };
}

export async function anchorStatement(env: Env, stmt: Record<string, unknown>): Promise<AnchorReceipt> {
  const { privateKey, publicPem } = await importAnchorKey(env.ANCHOR_KEY);
  return anchor(`sealbox-verdict:${JSON.stringify(stmt)}`, privateKey, publicPem);
}

export function cyclonedx(workspace: { slug: string; name: string }, view: ChangeView): Record<string, unknown> {
  const cfg = view.config;
  return {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${crypto.randomUUID()}`,
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: { components: [{ type: "application", name: "sealbox", version: "1.0.0" }] },
      component: { type: "application", name: `${workspace.slug}/${cfg.project}`, "bom-ref": `${workspace.slug}/${cfg.project}` },
    },
    components: view.arms.map((a) => ({
      type: "machine-learning-model",
      "bom-ref": `${cfg.id}/${a.arm}`,
      name: a.name,
      version: a.ref ?? a.arm,
      modelCard: {
        modelParameters: { task: cfg.title },
        quantitativeAnalysis: {
          performanceMetrics: (a.verdict?.rules ?? []).map((r) => ({
            type: `${r.metric}${r.slice ? ` on ${r.slice}` : ""} change against baseline`,
            value: r.effect.toFixed(4),
            slice: r.slice ?? "all",
            confidenceInterval: { lowerBound: r.interval.low.toFixed(4), upperBound: r.interval.high.toFixed(4) },
          })),
        },
        considerations: {
          performanceTradeoffs: a.verdict?.reasons ?? [],
        },
      },
      properties: [
        { name: "sealbox:decision", value: a.decision },
        { name: "sealbox:change", value: cfg.id },
        { name: "sealbox:ledger", value: view.head?.hash ?? "" },
      ],
    })),
  };
}
