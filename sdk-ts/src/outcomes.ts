import { newKey } from "./http.js";
import type { TrafficEvent } from "./types.js";

export interface OutcomeSink {
  events(change: string, events: TrafficEvent[], idempotencyKey?: string): Promise<{ accepted: number; paired: number }>;
}

export interface OutcomeOptions {
  maxBatch?: number;
  flushMs?: number;
  maxBuffered?: number;
  onError?: (err: unknown, change: string, dropped: number) => void;
}

const LIMIT = 1000;

export class Outcomes {
  private readonly buffers = new Map<string, TrafficEvent[]>();
  private readonly timer: ReturnType<typeof setInterval> | null;
  private readonly maxBatch: number;
  private readonly maxBuffered: number;
  private sending: Promise<void> = Promise.resolve();

  constructor(
    private readonly sink: OutcomeSink,
    private readonly options: OutcomeOptions = {},
  ) {
    this.maxBatch = Math.min(options.maxBatch ?? 500, LIMIT);
    this.maxBuffered = options.maxBuffered ?? 20_000;
    const every = options.flushMs ?? 5000;
    this.timer = every > 0 ? setInterval(() => void this.flush(), every) : null;
    (this.timer as { unref?: () => void } | null)?.unref?.();
  }

  record(change: string, event: TrafficEvent): void {
    const buf = this.buffers.get(change) ?? [];
    if (buf.length >= this.maxBuffered) buf.shift();
    buf.push(event);
    this.buffers.set(change, buf);
    if (buf.length >= this.maxBatch) void this.flush();
  }

  pending(): number {
    let n = 0;
    for (const b of this.buffers.values()) n += b.length;
    return n;
  }

  flush(): Promise<void> {
    this.sending = this.sending.then(() => this.drain());
    return this.sending;
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    await this.flush();
  }

  private async drain(): Promise<void> {
    for (const [change, buf] of this.buffers) {
      while (buf.length) {
        const batch = buf.splice(0, this.maxBatch);
        try {
          await this.sink.events(change, batch, newKey());
        } catch (err) {
          if (this.options.onError) this.options.onError(err, change, batch.length);
          else buf.unshift(...batch);
          if (!this.options.onError) return;
        }
      }
      this.buffers.delete(change);
    }
  }
}
