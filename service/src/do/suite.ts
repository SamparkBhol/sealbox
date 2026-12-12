import type { Env } from "../env";
import { Fault } from "../http/fault";
import { newDataKey, openDataKey, seal, unseal } from "../lib/crypto";
import { canonical, randomToken, type Json } from "../lib/hash";
import { verifyProof, type ProofStep } from "../lib/merkle";
import { Shuffle } from "../lib/shuffle";
import { pairDiff, type Answer, type Scorer } from "../stats/score";
import { Base } from "./base";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS clusters (idx INTEGER PRIMARY KEY, key TEXT UNIQUE NOT NULL, epoch INTEGER, size INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS cases (id INTEGER PRIMARY KEY, cluster INTEGER NOT NULL, input TEXT NOT NULL, reference TEXT, tags TEXT NOT NULL, source TEXT, added_at TEXT NOT NULL, spent_by TEXT)`,
  `CREATE INDEX IF NOT EXISTS cases_cluster ON cases (cluster)`,
  `CREATE TABLE IF NOT EXISTS epochs (epoch INTEGER PRIMARY KEY, first INTEGER NOT NULL, size INTEGER NOT NULL, key TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, sealed_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS draws (id TEXT PRIMARY KEY, change TEXT NOT NULL, cases TEXT NOT NULL, at TEXT NOT NULL, scored INTEGER NOT NULL DEFAULT 0)`,
];

export interface SuiteConfig {
  id: string;
  workspace: string;
  slug: string;
  name: string;
  mode: "sealed" | "open";
  instructions: string;
}

export interface DrawnCase {
  id: number;
  cluster: string;
  input: Json;
  tags: string[];
}

export interface ScoredCase {
  case: number;
  cluster: string;
  tags: string[];
  diffs: Record<string, Record<string, number>>;
}

export interface CaseMetric {
  key: string;
  scorer: Scorer;
}

export interface SuiteStats {
  config: SuiteConfig;
  cases: number;
  clusters: number;
  sealedClusters: number;
  unspentClusters: number;
  pendingClusters: number;
  epochs: number;
  runs: number;
}

export class Suite extends Base {
  private dataKey: CryptoKey | null = null;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, SCHEMA);
  }

  private config(): SuiteConfig {
    const cfg = this.meta<SuiteConfig>("config");
    if (!cfg) throw new Fault(404, "suite_missing", "No such suite.");
    return cfg;
  }

  private async key(): Promise<CryptoKey> {
    if (this.dataKey) return this.dataKey;
    const cfg = this.config();
    const wrapped = this.meta<string>("wrapped_key");
    if (!wrapped) throw new Fault(500, "key_missing", "The suite has no data key.");
    this.dataKey = await openDataKey(this.env.MASTER_KEY, `suite:${cfg.workspace}:${cfg.id}`, wrapped);
    return this.dataKey;
  }

  async setup(cfg: SuiteConfig): Promise<SuiteConfig> {
    const existing = this.meta<SuiteConfig>("config");
    if (existing) return existing;
    const { key, wrapped } = await newDataKey(this.env.MASTER_KEY, `suite:${cfg.workspace}:${cfg.id}`);
    this.dataKey = key;
    this.setMeta("config", cfg);
    this.setMeta("wrapped_key", wrapped);
    this.setMeta("runs", 0);
    await this.append("suite.created", { id: cfg.id, slug: cfg.slug, mode: cfg.mode });
    return cfg;
  }

  async addCases(items: { input: Json; reference?: Json; cluster?: string; tags: string[]; source?: string }[], by: string): Promise<{ added: number; first: number }> {
    const cfg = this.config();
    const key = await this.key();
    const next = this.sql.exec<{ n: number }>(`SELECT COALESCE(MAX(id), -1) + 1 AS n FROM cases`).one().n;
    const at = new Date().toISOString();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const id = next + i;
      const clusterKey = item.cluster ?? `case-${id}`;
      let cluster = this.sql.exec<{ idx: number; epoch: number | null }>(`SELECT idx, epoch FROM clusters WHERE key = ?`, clusterKey).toArray()[0];
      if (!cluster) {
        const idx = this.sql.exec<{ n: number }>(`SELECT COALESCE(MAX(idx), -1) + 1 AS n FROM clusters`).one().n;
        this.sql.exec(`INSERT INTO clusters (idx, key, epoch, size) VALUES (?, ?, NULL, 0)`, idx, clusterKey);
        cluster = { idx, epoch: null };
      } else if (cfg.mode === "sealed" && cluster.epoch !== null) {
        throw new Fault(409, "cluster_sealed", `Cluster ${clusterKey} is already sealed. New cases need a new cluster.`);
      }
      this.sql.exec(`UPDATE clusters SET size = size + 1 WHERE idx = ?`, cluster.idx);
      const reference = item.reference === undefined ? null : await seal(key, canonical(item.reference), `${cfg.id}:${id}`);
      this.sql.exec(
        `INSERT INTO cases (id, cluster, input, reference, tags, source, added_at, spent_by) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)`,
        id,
        cluster.idx,
        JSON.stringify(item.input),
        reference,
        JSON.stringify(item.tags),
        item.source ?? null,
        at,
      );
    }
    await this.append("cases.added", { first: next, count: items.length, by });
    return { added: items.length, first: next };
  }

  async sealPending(): Promise<{ epoch: number; clusters: number } | null> {
    const cfg = this.config();
    if (cfg.mode !== "sealed") throw new Fault(409, "open_suite", "Open suites are never sealed.");
    const pending = this.sql.exec<{ idx: number }>(`SELECT idx FROM clusters WHERE epoch IS NULL ORDER BY idx`).toArray();
    if (!pending.length) return null;
    const epoch = this.sql.exec<{ n: number }>(`SELECT COALESCE(MAX(epoch), 0) + 1 AS n FROM epochs`).one().n;
    const first = pending[0].idx;
    const last = pending[pending.length - 1].idx;
    if (last - first + 1 !== pending.length) throw new Fault(500, "cluster_gap", "Pending clusters are not contiguous.");
    this.sql.exec(`UPDATE clusters SET epoch = ? WHERE epoch IS NULL`, epoch);
    this.sql.exec(`INSERT INTO epochs (epoch, first, size, key, cursor, sealed_at) VALUES (?, ?, ?, ?, 0, ?)`, epoch, first, pending.length, randomToken(32), new Date().toISOString());
    await this.append("suite.sealed", { epoch, first, clusters: pending.length });
    return { epoch, clusters: pending.length };
  }

  async draw(change: string, clusters: number): Promise<{ draw: string; cases: DrawnCase[] }> {
    return this.ctx.blockConcurrencyWhile(async () => {
      const cfg = this.config();
      let picked: number[] = [];
      if (cfg.mode === "open") {
        picked = this.sql.exec<{ idx: number }>(`SELECT idx FROM clusters ORDER BY idx`).toArray().map((r) => r.idx);
        this.setMeta("runs", (this.meta<number>("runs") ?? 0) + 1);
      } else {
        if (!this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM epochs WHERE cursor < size`).one().n) await this.sealPending();
        const epochs = this.sql.exec<{ epoch: number; first: number; size: number; key: string; cursor: number }>(`SELECT * FROM epochs WHERE cursor < size ORDER BY epoch`).toArray();
        for (const e of epochs) {
          if (picked.length >= clusters) break;
          const take = Math.min(clusters - picked.length, e.size - e.cursor);
          const shuffle = Shuffle.fromHex(e.key, e.size);
          for (let k = e.cursor; k < e.cursor + take; k++) picked.push(e.first + (await shuffle.at(k)));
          this.sql.exec(`UPDATE epochs SET cursor = ? WHERE epoch = ?`, e.cursor + take, e.epoch);
        }
        if (!picked.length) throw new Fault(409, "pool_exhausted", "Every sealed case has been used. Add fresh cases to continue.");
      }
      const rows = this.sql
        .exec<{ id: number; input: string; tags: string; key: string }>(
          `SELECT cases.id, cases.input, cases.tags, clusters.key FROM cases JOIN clusters ON clusters.idx = cases.cluster WHERE cases.cluster IN (${picked.map(() => "?").join(",")}) ORDER BY cases.id`,
          ...picked,
        )
        .toArray();
      const id = `drw_${randomToken(8)}`;
      const ids = rows.map((r) => r.id);
      this.sql.exec(`INSERT INTO draws (id, change, cases, at, scored) VALUES (?, ?, ?, ?, 0)`, id, change, JSON.stringify(ids), new Date().toISOString());
      if (cfg.mode === "sealed") this.sql.exec(`UPDATE cases SET spent_by = ? WHERE cluster IN (${picked.map(() => "?").join(",")})`, change, ...picked);
      await this.append("cases.drawn", { draw: id, change, clusters: picked, cases: ids });
      return { draw: id, cases: rows.map((r) => ({ id: r.id, cluster: r.key, input: JSON.parse(r.input) as Json, tags: JSON.parse(r.tags) as string[] })) };
    });
  }

  async score(
    drawId: string,
    change: string,
    metrics: CaseMetric[],
    baseline: string,
    candidates: string[],
    answers: { case: number; arms: Record<string, Answer>; proofs?: Record<string, ProofStep[]> }[],
    commitments: Record<string, string>,
  ): Promise<ScoredCase[]> {
    const cfg = this.config();
    const draw = this.sql.exec<{ change: string; cases: string; scored: number }>(`SELECT change, cases, scored FROM draws WHERE id = ?`, drawId).toArray()[0];
    if (!draw || draw.change !== change) throw new Fault(404, "draw_missing", "No such draw for this change.");
    if (draw.scored) throw new Fault(409, "draw_scored", "This draw was scored already.");
    const expected: number[] = JSON.parse(draw.cases);
    const given = new Map(answers.map((a) => [a.case, a]));
    if (given.size !== expected.length || expected.some((id) => !given.has(id))) {
      throw new Fault(422, "draw_mismatch", "Answer every case in the draw exactly once.", { expected });
    }
    const key = await this.key();
    const out: ScoredCase[] = [];
    for (const id of expected) {
      const a = given.get(id)!;
      for (const arm of [baseline, ...candidates]) {
        if (!a.arms[arm]) throw new Fault(422, "missing_arm", `Case ${id} has no answer for ${arm}.`);
        const root = commitments[arm];
        if (root) {
          const proof = a.proofs?.[arm];
          if (!proof || !(await verifyProof(root, id, canonical(a.arms[arm].output as Json), proof))) {
            throw new Fault(422, "bad_proof", `The answer for ${arm} on case ${id} does not match its commitment.`);
          }
        }
      }
      const row = this.sql.exec<{ reference: string | null; tags: string; key: string }>(
        `SELECT cases.reference, cases.tags, clusters.key FROM cases JOIN clusters ON clusters.idx = cases.cluster WHERE cases.id = ?`,
        id,
      ).one();
      const reference = row.reference ? (JSON.parse(await unseal(key, row.reference, `${cfg.id}:${id}`)) as Json) : null;
      const diffs: Record<string, Record<string, number>> = {};
      for (const arm of candidates) {
        diffs[arm] = {};
        for (const m of metrics) diffs[arm][m.key] = pairDiff(m.scorer, a.arms[arm] as Answer, a.arms[baseline] as Answer, reference);
      }
      out.push({ case: id, cluster: row.key, tags: JSON.parse(row.tags) as string[], diffs });
    }
    this.sql.exec(`UPDATE draws SET scored = 1 WHERE id = ?`, drawId);
    await this.append("cases.scored", { draw: drawId, change, scores: out as unknown as Json });
    return out;
  }

  async cases(opts: { spentOnly: boolean; after: number; limit: number }): Promise<{ id: number; cluster: string; input: Json; reference: Json | null; tags: string[]; spentBy: string | null }[]> {
    const cfg = this.config();
    const key = await this.key();
    const reveal = cfg.mode === "open" || opts.spentOnly;
    const rows = this.sql
      .exec<{ id: number; input: string; reference: string | null; tags: string; spent_by: string | null; key: string }>(
        `SELECT cases.id, cases.input, cases.reference, cases.tags, cases.spent_by, clusters.key FROM cases JOIN clusters ON clusters.idx = cases.cluster
         WHERE cases.id > ? ${cfg.mode === "sealed" && opts.spentOnly ? "AND cases.spent_by IS NOT NULL" : ""} ORDER BY cases.id LIMIT ?`,
        opts.after,
        Math.min(opts.limit, 200),
      )
      .toArray();
    const out = [];
    for (const r of rows) {
      const showRef = reveal && (cfg.mode === "open" || r.spent_by !== null);
      out.push({
        id: r.id,
        cluster: r.key,
        input: cfg.mode === "sealed" && r.spent_by === null ? null : (JSON.parse(r.input) as Json),
        reference: showRef && r.reference ? (JSON.parse(await unseal(key, r.reference, `${cfg.id}:${r.id}`)) as Json) : null,
        tags: JSON.parse(r.tags) as string[],
        spentBy: r.spent_by,
      });
    }
    return out;
  }

  async inputs(ids: number[]): Promise<{ id: number; input: Json }[]> {
    const cfg = this.config();
    if (cfg.mode !== "sealed" || !ids.length) return [];
    return this.sql
      .exec<{ id: number; input: string }>(`SELECT id, input FROM cases WHERE id IN (${ids.map(() => "?").join(",")})`, ...ids)
      .toArray()
      .map((r) => ({ id: r.id, input: JSON.parse(r.input) as Json }));
  }

  async stats(): Promise<SuiteStats> {
    const config = this.config();
    const one = (q: string) => this.sql.exec<{ n: number }>(q).one().n;
    const unspent =
      config.mode === "open"
        ? one(`SELECT COUNT(*) AS n FROM clusters`)
        : one(`SELECT COALESCE(SUM(size - cursor), 0) AS n FROM epochs`) + one(`SELECT COUNT(*) AS n FROM clusters WHERE epoch IS NULL`);
    return {
      config,
      cases: one(`SELECT COUNT(*) AS n FROM cases`),
      clusters: one(`SELECT COUNT(*) AS n FROM clusters`),
      sealedClusters: one(`SELECT COUNT(*) AS n FROM clusters WHERE epoch IS NOT NULL`),
      unspentClusters: unspent,
      pendingClusters: one(`SELECT COUNT(*) AS n FROM clusters WHERE epoch IS NULL`),
      epochs: one(`SELECT COUNT(*) AS n FROM epochs`),
      runs: this.meta<number>("runs") ?? 0,
    };
  }
}
