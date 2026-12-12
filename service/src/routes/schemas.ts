import { z } from "zod";

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]{2,39}$/, "lowercase letters, digits and hyphens, 3 to 40 characters");
const hex64 = z.string().regex(/^[0-9a-f]{64}$/, "64 lowercase hex characters");

const labelMetric = z.discriminatedUnion("type", [
  z.object({ type: z.literal("accuracy") }),
  z.object({ type: z.literal("absolute_error"), scale: z.number().positive() }),
]);

const seedMetric = z
  .object({ direction: z.enum(["maximize", "minimize"]), low: z.number(), high: z.number() })
  .refine((m) => m.high > m.low, "high must be above low");

export const createProject = z
  .object({
    slug,
    name: z.string().min(1).max(80),
    kind: z.enum(["labels", "seeds"]),
    isPublic: z.boolean().default(false),
    alpha: z.number().gt(0).lt(0.5).default(0.05),
    horizon: z.number().int().min(1).max(10000).default(100),
    batch: z.number().int().min(1).max(256).default(64),
    cap: z.number().int().min(8).max(100000).default(2048),
    labelMetric: labelMetric.optional(),
    seedMetric: seedMetric.optional(),
  })
  .refine((p) => (p.kind === "labels" ? !!p.labelMetric : !!p.seedMetric), "labels projects need labelMetric, seeds projects need seedMetric");

export const updateProject = z.object({ isPublic: z.boolean() });

export const mintToken = z.object({
  scope: z.enum(["agent", "runner"]),
  label: z.string().min(1).max(60),
});

export const sealLabels = z.object({
  digest: hex64,
  labels: z
    .array(z.object({ id: z.number().int().min(0), label: z.string().min(1).max(64) }))
    .min(1)
    .max(2000),
});

export const commitCandidate = z.object({
  name: z.string().min(1).max(120),
  commitment: z.string().regex(/^[0-9a-f]{7,64}$/, "a Merkle root or a commit hash in lowercase hex"),
  claim: z.number().min(-1).max(1).nullable().default(null),
  baseline: z.boolean().default(false),
});

const proofStep = z.object({ side: z.enum(["l", "r"]), hash: hex64 });

export const revealBatch = z.object({
  items: z
    .array(
      z.object({
        id: z.number().int().min(0),
        value: z.string().max(64),
        proof: z.array(proofStep).max(40),
        parentValue: z.string().max(64),
        parentProof: z.array(proofStep).max(40),
      }),
    )
    .min(1)
    .max(256),
});

export const seedResults = z.object({
  results: z
    .array(z.object({ seed: z.number().int().min(0), candidate: z.number().finite(), parent: z.number().finite() }))
    .min(1)
    .max(256),
});
