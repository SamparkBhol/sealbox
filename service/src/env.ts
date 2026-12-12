import type { Change } from "./do/change";
import type { Directory } from "./do/directory";
import type { Gate } from "./do/gate";
import type { Suite } from "./do/suite";
import type { Workspace } from "./do/workspace";

export interface Env {
  DIRECTORY: DurableObjectNamespace<Directory>;
  WORKSPACE: DurableObjectNamespace<Workspace>;
  SUITE: DurableObjectNamespace<Suite>;
  CHANGE: DurableObjectNamespace<Change>;
  GATE: DurableObjectNamespace<Gate>;
  ASSETS: Fetcher;
  MASTER_KEY: string;
  TOKEN_PEPPER: string;
  ANCHOR_KEY: string;
  ADMIN_KEY: string;
  PUBLIC_URL: string;
  ANCHOR?: string;
}
