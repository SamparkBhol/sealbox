import { ErrorCode, StandardResolutionReasons, type EvaluationContext, type JsonValue, type Provider, type ResolutionDetails, type TrackingEventDetails } from "@openfeature/server-sdk";
import { Outcomes, type OutcomeOptions, type OutcomeSink } from "./outcomes.js";
import { assign } from "./split.js";
import type { Flag } from "./types.js";

export interface FlagSource {
  flags(): Promise<Flag[]>;
  changes?: OutcomeSink;
}

export interface ProviderOptions {
  ttlMs?: number;
  values?: Record<string, Record<string, string>>;
  outcomes?: OutcomeOptions | false;
  now?: () => number;
}

interface Snapshot {
  at: number;
  flags: Map<string, Flag>;
}

export class SealboxProvider implements Provider {
  readonly metadata = { name: "sealbox" } as const;
  readonly runsOn = "server" as const;
  readonly outcomes: Outcomes | null;
  private snapshot: Snapshot | null = null;
  private tracking: Promise<void> = Promise.resolve();
  private loading: Promise<Snapshot> | null = null;
  private readonly ttl: number;
  private readonly now: () => number;

  constructor(
    private readonly source: FlagSource,
    private readonly options: ProviderOptions = {},
  ) {
    this.ttl = options.ttlMs ?? 15_000;
    this.now = options.now ?? Date.now;
    const sink = source.changes;
    this.outcomes = sink && options.outcomes !== false ? new Outcomes({ events: (c, e, k) => sink.events(c, e, k) }, options.outcomes || {}) : null;
  }

  async initialize(): Promise<void> {
    await this.refresh();
  }

  async onClose(): Promise<void> {
    await this.tracking;
    await this.outcomes?.close();
  }

  private refresh(): Promise<Snapshot> {
    this.loading ??= this.source
      .flags()
      .then((list) => (this.snapshot = { at: this.now(), flags: new Map(list.map((f) => [f.key, f])) }))
      .finally(() => (this.loading = null));
    return this.loading;
  }

  private async flag(key: string): Promise<Flag | undefined> {
    const s = this.snapshot;
    if (!s) return (await this.refresh()).flags.get(key);
    if (this.now() - s.at > this.ttl) {
      try {
        return (await this.refresh()).flags.get(key);
      } catch {
        return s.flags.get(key);
      }
    }
    return s.flags.get(key);
  }

  async arm(flagKey: string, unit: string): Promise<{ arm: string; flag: Flag } | null> {
    const flag = await this.flag(flagKey);
    return flag ? { arm: await assign(flag, unit), flag } : null;
  }

  private async resolve<T>(flagKey: string, defaultValue: T, context: EvaluationContext, map: (arm: string) => T | undefined): Promise<ResolutionDetails<T>> {
    const unit = context.targetingKey;
    if (!unit) return { value: defaultValue, reason: StandardResolutionReasons.ERROR, errorCode: ErrorCode.TARGETING_KEY_MISSING, errorMessage: "A targetingKey is needed to split traffic." };
    let hit: Awaited<ReturnType<SealboxProvider["arm"]>>;
    try {
      hit = await this.arm(flagKey, unit);
    } catch (err) {
      return { value: defaultValue, reason: StandardResolutionReasons.ERROR, errorCode: ErrorCode.GENERAL, errorMessage: err instanceof Error ? err.message : String(err) };
    }
    if (!hit) return { value: defaultValue, reason: StandardResolutionReasons.DEFAULT, errorCode: ErrorCode.FLAG_NOT_FOUND, errorMessage: `No traffic split for ${flagKey}.` };
    const value = map(hit.arm);
    if (value === undefined) return { value: defaultValue, reason: StandardResolutionReasons.ERROR, errorCode: ErrorCode.TYPE_MISMATCH, errorMessage: `No ${typeof defaultValue} value for arm ${hit.arm}.` };
    return { value, variant: hit.arm, reason: StandardResolutionReasons.SPLIT, flagMetadata: { change: hit.flag.change } };
  }

  resolveStringEvaluation(flagKey: string, defaultValue: string, context: EvaluationContext): Promise<ResolutionDetails<string>> {
    return this.resolve(flagKey, defaultValue, context, (arm) => this.options.values?.[flagKey]?.[arm] ?? arm);
  }

  resolveBooleanEvaluation(flagKey: string, defaultValue: boolean, context: EvaluationContext): Promise<ResolutionDetails<boolean>> {
    return this.resolve(flagKey, defaultValue, context, (arm) => arm !== "baseline");
  }

  resolveNumberEvaluation(flagKey: string, defaultValue: number, context: EvaluationContext): Promise<ResolutionDetails<number>> {
    return this.resolve(flagKey, defaultValue, context, (arm) => {
      const raw = this.options.values?.[flagKey]?.[arm];
      const n = raw === undefined ? NaN : Number(raw);
      return Number.isFinite(n) ? n : undefined;
    });
  }

  resolveObjectEvaluation<T extends JsonValue>(flagKey: string, defaultValue: T, context: EvaluationContext): Promise<ResolutionDetails<T>> {
    return this.resolve(flagKey, defaultValue, context, (arm) => {
      const raw = this.options.values?.[flagKey]?.[arm];
      if (raw === undefined) return undefined;
      try {
        return JSON.parse(raw) as T;
      } catch {
        return undefined;
      }
    });
  }

  track(trackingEventName: string, context: EvaluationContext, details: TrackingEventDetails): void {
    const unit = context.targetingKey;
    const flagKey = typeof details.flag === "string" ? details.flag : undefined;
    if (!this.outcomes || !unit || !flagKey || typeof details.value !== "number") return;
    const f = this.snapshot?.flags.get(flagKey);
    if (!f) return;
    const value = details.value;
    const sink = this.outcomes;
    const served = typeof details.arm === "string" ? Promise.resolve(details.arm) : assign(f, unit);
    this.tracking = this.tracking.then(() => served).then((arm) => sink.record(f.change, { unit, arm, metric: trackingEventName, value }));
  }

  async settled(): Promise<void> {
    await this.tracking;
    await this.outcomes?.flush();
  }
}
