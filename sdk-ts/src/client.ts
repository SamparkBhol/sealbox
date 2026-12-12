import { request, type Query, type Transport } from "./http.js";
import type { Caller } from "./resources/caller.js";
import { changes } from "./resources/changes.js";
import { projects } from "./resources/projects.js";
import { reviews } from "./resources/reviews.js";
import { suites } from "./resources/suites.js";
import { workspace } from "./resources/workspace.js";
import { evaluateCases, evaluateSeeds, type CaseLoop, type SeedLoop } from "./run.js";

export interface Options extends Transport {
  workspace: string;
}

export class Sealbox {
  readonly projects;
  readonly suites;
  readonly changes;
  readonly reviews;
  readonly workspace;
  private readonly caller: Caller;

  constructor(options: Options) {
    const t: Transport = { userAgent: "sealbox-ts/0.4.0", ...options };
    this.caller = {
      ws: options.workspace,
      get: async <T>(path: string, query?: Query) => (await request<T>(t, "GET", path, { query })).data,
      send: async <T>(method: "POST" | "PATCH" | "DELETE", path: string, body?: unknown, idempotencyKey?: string) => (await request<T>(t, method, path, { body, idempotencyKey })).data,
      raw: <T>(method: string, path: string, init: { body?: unknown; query?: Query; accept?: number[] }) => request<T>(t, method, path, init),
    };
    this.projects = projects(this.caller);
    this.suites = suites(this.caller);
    this.changes = changes(this.caller);
    this.reviews = reviews(this.caller);
    this.workspace = workspace(this.caller);
  }

  gate(by: { change: string } | { jira: string }) {
    return this.workspace.gate(by);
  }

  flags() {
    return this.workspace.flags();
  }

  evaluate(change: string, loop: CaseLoop) {
    return evaluateCases(this.changes, change, loop);
  }

  benchmark(change: string, loop: SeedLoop) {
    return evaluateSeeds(this.changes, change, loop);
  }
}
