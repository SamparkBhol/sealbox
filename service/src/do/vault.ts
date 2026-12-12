import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { anchorMessage, GENESIS, linkHash, type LedgerEntry } from "../ledger/chain";
import { anchor, importAnchorKey } from "../ledger/rekor";
import type { Json } from "../lib/hash";
import { verifyProof, type ProofStep } from "../lib/merkle";
import { Fault } from "../http/fault";
import {
  confidenceSequence,
  eValue,
  initialState,
  meanEffect,
  toUnit,
  update,
  type BettingState,
} from "../stats/betting";
import { londThreshold, onlineEBH } from "../stats/online";
import { scoreLabel, seedDiff, type LabelMetric, type SeedMetric } from "../stats/score";

export type TaskKind = "labels" | "seeds";

export interface VaultConfig {
  project: string;
  kind: TaskKind;
  alpha: number;
  horizon: number;
  batch: number;
  cap: number;
  labelMetric?: LabelMetric;
  seedMetric?: SeedMetric;
}

export type CandidateStatus = "open" | "kept" | "dropped";

export interface CandidateView {
  index: number;
  name: string;
  parent: number | null;
  commitment: string;
  claim: number | null;
  status: CandidateStatus;
  samples: number;
  eValue: number;
  threshold: number | null;
  effect: number;
  interval: { low: number; high: number };
  createdAt: string;
  decidedAt: string | null;
}

interface CandidateRow extends Record<string, SqlStorageValue> {
  idx: number;
  name: string;
  parent: number | null;
  commitment: string;
  claim: number | null;
  status: CandidateStatus;
  state: string;
  threshold: number | null;
  created_at: string;
  decided_at: string | null;
}

export interface RevealItem {
  id: number;
  value: string;
  proof: ProofStep[];
  parentValue: string;
  parentProof: ProofStep[];
}

export interface AnchorRecord {
  seq: number;
  head: string;
  uuid: string;
  logIndex: number;
  integratedTime: number;
  digest: string;
}

export interface SeedResult {
  seed: number;
  candidate: number;
  parent: number;
}

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS examples (id INTEGER PRIMARY KEY, label TEXT NOT NULL, spent_by INTEGER)`,
  `CREATE INDEX IF NOT EXISTS examples_unspent ON examples (spent_by)`,
  `CREATE TABLE IF NOT EXISTS candidates (idx INTEGER PRIMARY KEY, name TEXT NOT NULL, parent INTEGER, commitment TEXT NOT NULL, claim REAL, status TEXT NOT NULL, state TEXT NOT NULL, threshold REAL, created_at TEXT NOT NULL, decided_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS pending (candidate INTEGER PRIMARY KEY, items TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS ledger (seq INTEGER PRIMARY KEY, kind TEXT NOT NULL, at TEXT NOT NULL, body TEXT NOT NULL, prev TEXT NOT NULL, hash TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS idempotency (key TEXT PRIMARY KEY, status INTEGER NOT NULL, response TEXT NOT NULL, at TEXT NOT NULL)`,
];

export class Vault extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    for (const stmt of SCHEMA) this.sql.exec(stmt);
  }

  private meta<T>(key: string): T | null {
    const row = this.sql.exec<{ value: string }>(`SELECT value FROM meta WHERE key = ?`, key).toArray()[0];
    return row ? (JSON.parse(row.value) as T) : null;
  }

  private setMeta(key: string, value: unknown): void {
    this.sql.exec(`INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, key, JSON.stringify(value));
  }

  private config(): VaultConfig {
    const cfg = this.meta<VaultConfig>("config");
    if (!cfg) throw new Fault(404, "project_missing", "This project has not been set up.");
    return cfg;
  }

  private async append(kind: string, body: Json): Promise<LedgerEntry> {
    const last = this.sql.exec<{ seq: number; hash: string }>(`SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1`).toArray()[0];
    const seq = last ? last.seq + 1 : 1;
    const prev = last ? last.hash : GENESIS;
    const at = new Date().toISOString();
    const hash = await linkHash(prev, seq, kind, at, body);
    this.sql.exec(`INSERT INTO ledger (seq, kind, at, body, prev, hash) VALUES (?, ?, ?, ?, ?, ?)`, seq, kind, at, JSON.stringify(body), prev, hash);
    return { seq, kind, at, body, prev, hash };
  }

  async setup(cfg: VaultConfig): Promise<{ created: boolean }> {
    if (this.meta("config")) return { created: false };
    this.setMeta("config", cfg);
    this.setMeta("incumbent", null);
    await this.append("project.created", JSON.parse(JSON.stringify(cfg)) as Json);
    return { created: true };
  }

  async seal(labels: { id: number; label: string }[], digest: string): Promise<{ sealed: number; total: number }> {
    const cfg = this.config();
    if (cfg.kind !== "labels") throw new Fault(409, "wrong_kind", "Only label tasks hold sealed labels.");
    if (this.meta("sealed_digest")) throw new Fault(409, "already_sealed", "Labels were sealed already and cannot be replaced.");
    const pendingDigest = this.meta<string>("pending_digest");
    if (pendingDigest && pendingDigest !== digest) throw new Fault(409, "digest_mismatch", "Every upload chunk must carry the same dataset digest.");
    this.setMeta("pending_digest", digest);
    for (const row of labels) {
      this.sql.exec(`INSERT INTO examples (id, label, spent_by) VALUES (?, ?, NULL) ON CONFLICT(id) DO NOTHING`, row.id, row.label);
    }
    const total = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM examples`).one().n;
    return { sealed: labels.length, total };
  }

  async closeSeal(): Promise<{ total: number }> {
    const digest = this.meta<string>("pending_digest");
    if (!digest) throw new Fault(409, "nothing_sealed", "Upload labels before closing the seal.");
    if (this.meta("sealed_digest")) throw new Fault(409, "already_sealed", "The seal is closed already.");
    const total = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM examples`).one().n;
    const max = this.sql.exec<{ m: number }>(`SELECT COALESCE(MAX(id), -1) AS m FROM examples`).one().m;
    if (max !== total - 1) throw new Fault(422, "ids_not_dense", "Example ids must run from 0 without gaps.");
    this.setMeta("pool_size", total);
    this.setMeta("pool_spent", 0);
    this.setMeta("sealed_digest", digest);
    await this.append("labels.sealed", { examples: total, digest });
    return { total };
  }

  private row(index: number): CandidateRow {
    const row = this.sql.exec<CandidateRow>(`SELECT * FROM candidates WHERE idx = ?`, index).toArray()[0];
    if (!row) throw new Fault(404, "candidate_missing", `No candidate ${index} in this project.`);
    return row;
  }

  private view(row: CandidateRow, alpha: number): CandidateView {
    const state = JSON.parse(row.state) as BettingState;
    return {
      index: row.idx,
      name: row.name,
      parent: row.parent,
      commitment: row.commitment,
      claim: row.claim,
      status: row.status,
      samples: state.n,
      eValue: eValue(state),
      threshold: row.threshold,
      effect: meanEffect(state),
      interval: confidenceSequence(state, alpha),
      createdAt: row.created_at,
      decidedAt: row.decided_at,
    };
  }

  async commit(input: { name: string; commitment: string; claim: number | null; baseline: boolean }): Promise<CandidateView> {
    const cfg = this.config();
    if (cfg.kind === "labels" && !this.meta("sealed_digest")) throw new Fault(409, "not_sealed", "Seal the labels before committing candidates.");
    const incumbent = this.meta<number | null>("incumbent");
    const count = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM candidates`).one().n;
    if (input.baseline) {
      if (count > 0) throw new Fault(409, "baseline_exists", "The baseline is set by the first commit only.");
    } else if (incumbent === null) {
      throw new Fault(409, "no_baseline", "Commit a baseline before any candidate.");
    }
    const index = input.baseline ? 0 : count;
    if (index > cfg.horizon) throw new Fault(409, "horizon_reached", `This run allows ${cfg.horizon} candidates.`);
    const now = new Date().toISOString();
    const status: CandidateStatus = input.baseline ? "kept" : "open";
    this.sql.exec(
      `INSERT INTO candidates (idx, name, parent, commitment, claim, status, state, threshold, created_at, decided_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      index,
      input.name,
      input.baseline ? null : incumbent,
      input.commitment,
      input.claim,
      status,
      JSON.stringify(initialState()),
      null,
      now,
      input.baseline ? now : null,
    );
    if (input.baseline) this.setMeta("incumbent", 0);
    await this.append(input.baseline ? "baseline.committed" : "candidate.committed", {
      index,
      name: input.name,
      parent: input.baseline ? null : incumbent,
      commitment: input.commitment,
      claim: input.claim,
    });
    return this.view(this.row(index), cfg.alpha);
  }

  async draw(index: number): Promise<{ index: number; ids?: number[]; seeds?: number[] }> {
    const cfg = this.config();
    const row = this.row(index);
    if (row.status !== "open") throw new Fault(409, "decided", `Candidate ${index} is ${row.status} already.`);
    const existing = this.sql.exec<{ items: string }>(`SELECT items FROM pending WHERE candidate = ?`, index).toArray()[0];
    if (existing) {
      const items = JSON.parse(existing.items) as number[];
      return cfg.kind === "labels" ? { index, ids: items } : { index, seeds: items };
    }
    const state = JSON.parse(row.state) as BettingState;
    const size = Math.min(cfg.batch, cfg.cap - state.n);
    if (size <= 0) throw new Fault(409, "cap_reached", "This candidate has used its evaluation allowance.");
    let items: number[];
    if (cfg.kind === "labels") {
      const total = this.meta<number>("pool_size") ?? 0;
      const spent = this.meta<number>("pool_spent") ?? 0;
      if (total - spent < size) throw new Fault(409, "pool_exhausted", "The sealed pool has no fresh labels left.");
      const picked = new Set<number>();
      let attempts = 0;
      while (picked.size < size && attempts < size * 64) {
        attempts++;
        const id = crypto.getRandomValues(new Uint32Array(1))[0] % total;
        if (picked.has(id)) continue;
        const row = this.sql.exec<{ spent_by: number | null }>(`SELECT spent_by FROM examples WHERE id = ?`, id).toArray()[0];
        if (row && row.spent_by === null) picked.add(id);
      }
      if (picked.size < size) {
        const rest = this.sql
          .exec<{ id: number }>(`SELECT id FROM examples WHERE spent_by IS NULL LIMIT ?`, size * 4)
          .toArray()
          .map((r) => r.id)
          .filter((id) => !picked.has(id));
        while (picked.size < size && rest.length) picked.add(rest.splice(crypto.getRandomValues(new Uint32Array(1))[0] % rest.length, 1)[0]);
      }
      this.setMeta("pool_spent", spent + picked.size);
      items = [...picked].sort((a, b) => a - b);
      for (const id of items) this.sql.exec(`UPDATE examples SET spent_by = ? WHERE id = ?`, index, id);
    } else {
      items = [...crypto.getRandomValues(new Uint32Array(size))].map((v) => v & 0x7fffffff);
    }
    this.sql.exec(`INSERT INTO pending (candidate, items) VALUES (?, ?)`, index, JSON.stringify(items));
    await this.append(cfg.kind === "labels" ? "labels.drawn" : "seeds.issued", { index, items });
    return cfg.kind === "labels" ? { index, ids: items } : { index, seeds: items };
  }

  private async settle(cfg: VaultConfig, row: CandidateRow, state: BettingState, revealed: Json): Promise<CandidateView> {
    this.sql.exec(`DELETE FROM pending WHERE candidate = ?`, row.idx);
    const e = eValue(state);
    const priorKeeps = this.sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM candidates WHERE status = 'kept' AND idx > 0 AND idx < ?`, row.idx).one().n;
    const threshold = londThreshold(cfg.alpha, row.idx, cfg.horizon, priorKeeps);
    const interval = confidenceSequence(state, cfg.alpha);
    let status: CandidateStatus = "open";
    if (e >= threshold && interval.low > 0) status = "kept";
    else if (state.n >= cfg.cap || interval.high <= 0) status = "dropped";
    const now = new Date().toISOString();
    this.sql.exec(
      `UPDATE candidates SET state = ?, status = ?, threshold = ?, decided_at = ? WHERE idx = ?`,
      JSON.stringify(state),
      status,
      threshold,
      status === "open" ? null : now,
      row.idx,
    );
    await this.append("evidence.updated", {
      index: row.idx,
      revealed,
      samples: state.n,
      eValue: e,
      threshold,
      effect: meanEffect(state),
      interval: { low: interval.low, high: interval.high },
    });
    if (status !== "open") {
      if (status === "kept") this.setMeta("incumbent", row.idx);
      await this.append(status === "kept" ? "candidate.kept" : "candidate.dropped", {
        index: row.idx,
        eValue: e,
        threshold,
        priorKeeps,
        effect: meanEffect(state),
        interval: { low: interval.low, high: interval.high },
        claim: row.claim,
      });
    }
    return this.view(this.row(row.idx), cfg.alpha);
  }

  async revealLabels(index: number, items: RevealItem[]): Promise<CandidateView> {
    const cfg = this.config();
    if (cfg.kind !== "labels" || !cfg.labelMetric) throw new Fault(409, "wrong_kind", "This project scores seeds, not labels.");
    const row = this.row(index);
    if (row.status !== "open") throw new Fault(409, "decided", `Candidate ${index} is ${row.status} already.`);
    const pending = this.sql.exec<{ items: string }>(`SELECT items FROM pending WHERE candidate = ?`, index).toArray()[0];
    if (!pending) throw new Fault(409, "nothing_drawn", "Draw a batch before revealing predictions.");
    const expected = JSON.parse(pending.items) as number[];
    const byId = new Map(items.map((it) => [it.id, it]));
    if (byId.size !== expected.length || expected.some((id) => !byId.has(id))) {
      throw new Fault(422, "batch_mismatch", "Reveal exactly the examples that were drawn, once each.");
    }
    const parent = this.row(row.parent ?? 0);
    let state = JSON.parse(row.state) as BettingState;
    const revealed: { id: number; candidate: number; parent: number }[] = [];
    for (const id of expected) {
      const it = byId.get(id)!;
      const okCandidate = await verifyProof(row.commitment, id, it.value, it.proof);
      const okParent = await verifyProof(parent.commitment, id, it.parentValue, it.parentProof);
      if (!okCandidate || !okParent) throw new Fault(422, "bad_proof", `Example ${id} does not match the committed predictions.`);
      const label = this.sql.exec<{ label: string }>(`SELECT label FROM examples WHERE id = ?`, id).one().label;
      const sc = scoreLabel(cfg.labelMetric, it.value, label);
      const sp = scoreLabel(cfg.labelMetric, it.parentValue, label);
      state = update(state, toUnit(sc - sp), cfg.alpha);
      revealed.push({ id, candidate: sc, parent: sp });
    }
    return this.settle(cfg, row, state, revealed);
  }

  async reportSeeds(index: number, results: SeedResult[]): Promise<CandidateView> {
    const cfg = this.config();
    if (cfg.kind !== "seeds" || !cfg.seedMetric) throw new Fault(409, "wrong_kind", "This project scores labels, not seeds.");
    const row = this.row(index);
    if (row.status !== "open") throw new Fault(409, "decided", `Candidate ${index} is ${row.status} already.`);
    const pending = this.sql.exec<{ items: string }>(`SELECT items FROM pending WHERE candidate = ?`, index).toArray()[0];
    if (!pending) throw new Fault(409, "nothing_issued", "Request seeds before reporting results.");
    const expected = JSON.parse(pending.items) as number[];
    const bySeed = new Map(results.map((r) => [r.seed, r]));
    if (bySeed.size !== expected.length || expected.some((s) => !bySeed.has(s))) {
      throw new Fault(422, "batch_mismatch", "Report exactly the seeds that were issued, once each.");
    }
    let state = JSON.parse(row.state) as BettingState;
    for (const seed of expected) {
      const r = bySeed.get(seed)!;
      state = update(state, toUnit(seedDiff(cfg.seedMetric, r.candidate, r.parent)), cfg.alpha);
    }
    return this.settle(cfg, row, state, expected.map((s) => { const r = bySeed.get(s)!; return { seed: r.seed, candidate: r.candidate, parent: r.parent }; }));
  }

  async candidate(index: number): Promise<CandidateView> {
    return this.view(this.row(index), this.config().alpha);
  }

  async summary(): Promise<{
    config: Omit<VaultConfig, "project">;
    incumbent: number | null;
    candidates: CandidateView[];
    certified: number[];
    pool: { total: number; unspent: number };
    head: { seq: number; hash: string } | null;
    anchor: AnchorRecord | null;
  }> {
    const cfg = this.config();
    const rows = this.sql.exec<CandidateRow>(`SELECT * FROM candidates ORDER BY idx`).toArray();
    const candidates = rows.map((r) => this.view(r, cfg.alpha));
    const tested = candidates.filter((c) => c.index > 0 && c.status !== "open").map((c) => ({ index: c.index, e: c.eValue }));
    const certified = [...onlineEBH(tested, cfg.alpha, cfg.horizon)].sort((a, b) => a - b);
    const poolSize = this.meta<number>("pool_size") ?? 0;
    const pool = { total: poolSize, unspent: poolSize - (this.meta<number>("pool_spent") ?? 0) };
    const head = this.sql.exec<{ seq: number; hash: string }>(`SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1`).toArray()[0] ?? null;
    const { project: _p, ...config } = cfg;
    return { config, incumbent: this.meta<number | null>("incumbent"), candidates, certified, pool, head, anchor: this.meta<AnchorRecord>("anchor") };
  }

  async ledger(after: number, limit: number): Promise<string> {
    const rows = this.sql
      .exec<{ seq: number; kind: string; at: string; body: string; prev: string; hash: string }>(
        `SELECT * FROM ledger WHERE seq > ? ORDER BY seq LIMIT ?`,
        after,
        limit,
      )
      .toArray();
    return `{"entries":[${rows.map((r) => `{"seq":${r.seq},"kind":${JSON.stringify(r.kind)},"at":${JSON.stringify(r.at)},"body":${r.body},"prev":"${r.prev}","hash":"${r.hash}"}`).join(",")}]}`;
  }

  async remember(key: string): Promise<{ status: number; response: string } | null> {
    const row = this.sql.exec<{ status: number; response: string }>(`SELECT status, response FROM idempotency WHERE key = ?`, key).toArray()[0];
    return row ?? null;
  }

  async record(key: string, status: number, response: string): Promise<void> {
    this.sql.exec(
      `INSERT INTO idempotency (key, status, response, at) VALUES (?, ?, ?, ?) ON CONFLICT(key) DO NOTHING`,
      key,
      status,
      response,
      new Date().toISOString(),
    );
  }

  async anchorHead(): Promise<AnchorRecord | null> {
    const cfg = this.config();
    const head = this.sql.exec<{ seq: number; hash: string }>(`SELECT seq, hash FROM ledger ORDER BY seq DESC LIMIT 1`).toArray()[0];
    if (!head) return null;
    const last = this.meta<AnchorRecord>("anchor");
    if (last && last.seq >= head.seq - 1) return last;
    const { privateKey, publicPem } = await importAnchorKey(this.env.ANCHOR_KEY);
    const receipt = await anchor(anchorMessage(cfg.project, head.seq, head.hash), privateKey, publicPem);
    const record: AnchorRecord = { seq: head.seq, head: head.hash, ...receipt };
    this.setMeta("anchor", record);
    await this.append("ledger.anchored", { ...record });
    return record;
  }
}
