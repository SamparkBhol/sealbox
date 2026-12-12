import type { Env } from "../env";
import type { Change } from "./change";
import type { Directory } from "./directory";
import type { Gate } from "./gate";
import type { Suite } from "./suite";
import type { Workspace } from "./workspace";

type Remote<T> = {
  [K in keyof T as T[K] extends (...args: never[]) => unknown ? K : never]: T[K] extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;
};

function remote<T>(stub: unknown): Remote<T> {
  return stub as Remote<T>;
}

function ns(n: DurableObjectNamespace, region: string | undefined): DurableObjectNamespace {
  return region === "eu" ? n.jurisdiction("eu") : n;
}

export function region(workspace: string): "eu" | undefined {
  return workspace.startsWith("wsp_eu") ? "eu" : undefined;
}

export function directoryStub(env: Env): Remote<Directory> {
  const n = env.DIRECTORY as unknown as DurableObjectNamespace;
  return remote<Directory>(n.get(n.idFromName("root")));
}

export function workspaceStub(env: Env, workspace: string): Remote<Workspace> {
  const n = ns(env.WORKSPACE as unknown as DurableObjectNamespace, region(workspace));
  return remote<Workspace>(n.get(n.idFromName(workspace)));
}

export function suiteStub(env: Env, workspace: string, suite: string): Remote<Suite> {
  const n = ns(env.SUITE as unknown as DurableObjectNamespace, region(workspace));
  return remote<Suite>(n.get(n.idFromName(`${workspace}:${suite}`)));
}

export function changeStub(env: Env, workspace: string, change: string): Remote<Change> {
  const n = ns(env.CHANGE as unknown as DurableObjectNamespace, region(workspace));
  return remote<Change>(n.get(n.idFromName(`${workspace}:${change}`)));
}

export function gateStub(env: Env, key: string): Remote<Gate> {
  const n = env.GATE as unknown as DurableObjectNamespace;
  return remote<Gate>(n.get(n.idFromName(key)));
}
