import type { Gate } from "./do/gate";
import type { Registry } from "./do/registry";
import type { Vault } from "./do/vault";

export interface Env {
  VAULT: DurableObjectNamespace<Vault>;
  GATE: DurableObjectNamespace<Gate>;
  REGISTRY: DurableObjectNamespace<Registry>;
  ASSETS: Fetcher;
  ADMIN_KEY: string;
  TOKEN_PEPPER: string;
  ANCHOR_KEY: string;
}

export type Scope = "owner" | "agent" | "runner";

export interface Principal {
  tokenId: string;
  scope: Scope;
  project: string;
}
