import type { Answer, Change, Json, RunResult } from "./types.js";
import type { changes as changesOf } from "./resources/changes.js";

type Changes = ReturnType<typeof changesOf>;

export interface CaseLoop {
  answer: (arm: string, input: Json, caseId: number) => Promise<Answer>;
  clusters?: number;
  maxRounds?: number;
  concurrency?: number;
  onRound?: (change: Change, round: number) => void;
}

export interface SeedLoop {
  run: (arm: string, seed: number) => Promise<Record<string, number>>;
  count?: number;
  maxRounds?: number;
  onRound?: (change: Change, round: number) => void;
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

export async function evaluateCases(api: Changes, id: string, loop: CaseLoop): Promise<Change> {
  let change = await api.get(id);
  for (let round = 1; change.status === "running" && round <= (loop.maxRounds ?? 100); round++) {
    const draw = await api.draw(id, loop.clusters ?? 16);
    if (!draw.cases.length) break;
    const answers = await pool(draw.cases, loop.concurrency ?? 8, async (c) => {
      const arms: Record<string, Answer> = {};
      for (const arm of draw.arms) arms[arm] = await loop.answer(arm, c.input, c.id);
      return { case: c.id, arms };
    });
    change = await api.answer(id, draw.draw, answers);
    loop.onRound?.(change, round);
  }
  return change;
}

export async function evaluateSeeds(api: Changes, id: string, loop: SeedLoop): Promise<Change> {
  let change = await api.get(id);
  for (let round = 1; change.status === "running" && round <= (loop.maxRounds ?? 100); round++) {
    const draw = await api.seeds(id, loop.count ?? 8);
    const results: RunResult[] = [];
    for (const seed of draw.seeds) {
      const arms: Record<string, Record<string, number>> = {};
      for (const arm of draw.arms) arms[arm] = await loop.run(arm, seed);
      results.push({ seed, arms });
    }
    change = await api.runs(id, draw.draw, results);
    loop.onRound?.(change, round);
  }
  return change;
}
