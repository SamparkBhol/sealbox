import type { Context } from "hono";
import type { Env, Principal } from "../env";
import type { ProjectRecord } from "../do/registry";

export type AppEnv = {
  Bindings: Env;
  Variables: {
    requestId: string;
    principal?: Principal;
    project?: ProjectRecord;
  };
};

export type Ctx = Context<AppEnv>;

export function registry(env: Env) {
  return env.REGISTRY.get(env.REGISTRY.idFromName("root"));
}

export function vault(env: Env, projectId: string) {
  return env.VAULT.get(env.VAULT.idFromName(projectId));
}

export function gate(env: Env, name: string) {
  return env.GATE.get(env.GATE.idFromName(name));
}
