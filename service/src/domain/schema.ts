import { z } from "zod";

const json: z.ZodType<unknown> = z.lazy(() => z.union([z.string(), z.number(), z.boolean(), z.null(), z.array(json), z.record(json)]));

export const Json = json;
export const Slug = z.string().regex(/^[a-z0-9][a-z0-9-]{1,39}$/, "lowercase letters, digits and dashes, 2 to 40 long");
export const Key = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, "lowercase key starting with a letter");
const Field = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/).optional();

export const Role = z.enum(["owner", "admin", "engineer", "expert", "viewer"]);
export const Scope = z.enum(["admin", "write", "read", "review", "cases", "runner", "events"]);

export const Scorer = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("exact"), field: Field, caseSensitive: z.boolean().optional() }),
  z.object({ kind: z.literal("number"), field: Field, tolerance: z.number().min(0).default(0), scale: z.number().positive() }),
  z.object({ kind: z.literal("fields"), fields: z.array(z.string().min(1).max(64)).min(1).max(50) }),
  z.object({ kind: z.literal("contains"), field: Field, terms: z.array(z.string().min(1).max(200)).max(50) }),
  z.object({ kind: z.literal("regex"), field: Field, pattern: z.string().min(1).max(500), flags: z.string().regex(/^[imsu]*$/).optional() }),
  z.object({ kind: z.literal("token_f1"), field: Field }),
  z.object({ kind: z.literal("latency"), budgetMs: z.number().positive() }),
  z.object({ kind: z.literal("cost"), budget: z.number().positive() }),
  z.object({ kind: z.literal("flag"), meta: z.string().min(1).max(64), good: z.boolean() }),
]);

export const Metric = z.discriminatedUnion("source", [
  z.object({ key: Key, label: z.string().min(1).max(80), source: z.literal("cases"), scorer: Scorer }),
  z.object({
    key: Key,
    label: z.string().min(1).max(80),
    source: z.literal("runs"),
    direction: z.enum(["higher", "lower"]),
    scale: z.number().positive(),
    unit: z.string().max(16).optional(),
  }),
  z.object({
    key: Key,
    label: z.string().min(1).max(80),
    source: z.literal("traffic"),
    direction: z.enum(["higher", "lower"]),
    scale: z.number().positive(),
    unit: z.string().max(16).optional(),
  }),
  z.object({
    key: Key,
    label: z.string().min(1).max(80),
    source: z.literal("reviews"),
    question: z.string().min(1).max(300),
    expertRate: z.number().gt(0).max(1).default(1),
  }),
]);

export const Rule = z.object({
  metric: Key,
  test: z.enum(["superiority", "noninferiority"]).default("superiority"),
  margin: z.number().min(0).max(0.5).default(0),
  slice: z.string().regex(/^[a-z0-9:_-]{1,40}$/).optional(),
});

export const PolicySpec = z.object({
  alpha: z.number().gt(0).max(0.2).default(0.05),
  primary: Rule,
  guardrails: z.array(Rule.extend({ test: z.literal("noninferiority").default("noninferiority") })).max(12).default([]),
  maxClusters: z.number().int().min(16).max(100000).default(4000),
});

export const Version = z.object({
  name: z.string().min(1).max(80),
  ref: z.string().max(200).optional(),
  commitment: z.string().regex(/^[0-9a-f]{64}$/).optional(),
});

export const Links = z
  .object({
    jira: z.string().regex(/^[A-Z][A-Z0-9_]+-\d+$/).optional(),
    pr: z.string().url().optional(),
    ado: z.string().max(200).optional(),
    salesforce: z.string().regex(/^[a-zA-Z0-9]{15,18}$/).optional(),
  })
  .default({});

export const Rollout = z.object({
  flag: Key,
  stages: z.array(z.number().gt(0).max(1)).min(1).max(8),
});

export const CreateWorkspace = z.object({
  name: z.string().min(2).max(80),
  slug: Slug,
  region: z.enum(["auto", "eu"]).default("auto"),
});

export const CreateProject = z.object({
  name: z.string().min(1).max(80),
  slug: Slug,
  description: z.string().max(500).default(""),
  isPublic: z.boolean().default(false),
  horizon: z.number().int().min(1).max(10000).default(200),
});

export const CreateSuite = z.object({
  name: z.string().min(1).max(80),
  slug: Slug,
  mode: z.enum(["sealed", "open"]).default("sealed"),
  instructions: z.string().max(2000).default(""),
});

export const CaseInput = z.object({
  input: json,
  reference: json.optional(),
  cluster: z.string().min(1).max(120).optional(),
  tags: z.array(z.string().regex(/^[a-z0-9:_-]{1,40}$/)).max(12).default([]),
  source: z.string().max(80).optional(),
});

export const AddCases = z.object({ cases: z.array(CaseInput).min(1).max(500) });

export const CreateChange = z.object({
  project: Slug,
  title: z.string().min(1).max(160),
  description: z.string().max(4000).default(""),
  suite: Slug.optional(),
  baseline: Version,
  candidates: z.array(Version).min(1).max(5),
  metrics: z.array(Metric).min(1).max(16),
  policy: PolicySpec,
  rollout: Rollout.optional(),
  links: Links,
});

export const Answer = z.object({
  output: json,
  meta: z.record(json).optional(),
});

export const SubmitAnswers = z.object({
  draw: z.string().min(1).max(64),
  answers: z
    .array(
      z.object({
        case: z.number().int().min(0),
        arms: z.record(Answer),
        judge: z.record(z.union([z.enum(["candidate", "baseline", "tie"]), z.record(z.enum(["candidate", "baseline", "tie"]))])).optional(),
        proofs: z.record(z.array(z.object({ side: z.enum(["l", "r"]), hash: z.string().regex(/^[0-9a-f]{64}$/) }))).optional(),
      }),
    )
    .min(1)
    .max(256),
});

export const SubmitRuns = z.object({
  draw: z.string().min(1).max(64),
  results: z
    .array(
      z.object({
        seed: z.number().int().min(0),
        arms: z.record(z.record(z.number())),
      }),
    )
    .min(1)
    .max(256),
});

export const TrafficEvents = z.object({
  events: z
    .array(
      z.object({
        unit: z.string().min(1).max(128),
        arm: z.string().min(1).max(40),
        metric: Key,
        value: z.number(),
      }),
    )
    .min(1)
    .max(1000),
});

export const ReviewChoice = z.object({
  choice: z.enum(["left", "right", "tie"]),
  note: z.string().max(1000).optional(),
});

export const PairItems = z.object({
  items: z
    .array(
      z.object({
        context: json,
        arms: z.record(json),
        cluster: z.string().max(120).optional(),
      }),
    )
    .min(1)
    .max(200),
});

export const CreateToken = z.object({
  label: z.string().min(1).max(80),
  scopes: z.array(Scope).min(1),
});

export const Invite = z.object({ role: Role });

export const Subscription = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("webhook"), url: z.string().url().startsWith("https://"), events: z.array(z.string().max(60)).default(["*"]) }),
  z.object({ kind: z.literal("teams"), url: z.string().url().startsWith("https://"), events: z.array(z.string().max(60)).default(["*"]) }),
  z.object({
    kind: z.literal("jira"),
    site: z.string().url().startsWith("https://"),
    email: z.string().email(),
    apiToken: z.string().min(10).max(400),
    transition: z.object({ ship: z.string().max(20).optional(), reject: z.string().max(20).optional() }).default({}),
    events: z.array(z.string().max(60)).default(["*"]),
  }),
]);

export type MetricT = z.output<typeof Metric>;
export type RuleT = z.output<typeof Rule>;
export type PolicySpecT = z.output<typeof PolicySpec>;
export type CreateChangeT = z.output<typeof CreateChange>;
export type CaseInputT = z.output<typeof CaseInput>;
export type SubscriptionT = z.output<typeof Subscription>;
export type RoleT = z.output<typeof Role>;
export type ScopeT = z.output<typeof Scope>;
