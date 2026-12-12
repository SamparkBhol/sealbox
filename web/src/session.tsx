import { startAuthentication, startRegistration } from "@simplewebauthn/browser";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, credentials, get, post, type Workspace } from "./api";

export type Session =
  | { kind: "loading" }
  | { kind: "none" }
  | { kind: "user"; user: { id: string; name: string }; workspaces: Workspace[] }
  | { kind: "key"; label: string; scopes: string[]; workspaces: Workspace[] };

interface SessionApi {
  session: Session;
  refresh: () => Promise<void>;
  adoptKey: (key: string) => Promise<void>;
  signOut: () => Promise<void>;
}

const Ctx = createContext<SessionApi | null>(null);

async function load(): Promise<Session> {
  if (credentials.key()) {
    try {
      const k = await get<{ workspace: Workspace; label: string; scopes: string[] }>("/key");
      return { kind: "key", label: k.label, scopes: k.scopes, workspaces: [k.workspace] };
    } catch {
      credentials.setKey(null);
    }
  }
  try {
    const me = await get<{ user: { id: string; name: string } | null; workspaces: Workspace[] }>("/me");
    return me.user ? { kind: "user", user: me.user, workspaces: me.workspaces } : { kind: "none" };
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return { kind: "none" };
    throw err;
  }
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session>({ kind: "loading" });
  const refresh = useCallback(async () => setSession(await load().catch(() => ({ kind: "none" }) as Session)), []);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const adoptKey = useCallback(
    async (key: string) => {
      credentials.setKey(key.trim());
      const next = await load();
      if (next.kind !== "key") throw new Error("That access key was not accepted.");
      setSession(next);
    },
    [],
  );
  const signOut = useCallback(async () => {
    if (credentials.key()) credentials.setKey(null);
    else await post("/auth/logout").catch(() => undefined);
    setSession({ kind: "none" });
  }, []);
  return <Ctx.Provider value={{ session, refresh, adoptKey, signOut }}>{children}</Ctx.Provider>;
}

export function useSession(): SessionApi {
  const v = useContext(Ctx);
  if (!v) throw new Error("SessionProvider missing");
  return v;
}

export async function registerPasskey(name: string): Promise<void> {
  const { challengeId, options } = await post<{ challengeId: string; options: never }>("/auth/register/options", { name });
  const response = await startRegistration({ optionsJSON: options });
  await post("/auth/register/verify", { challengeId, response });
}

export async function signInWithPasskey(): Promise<void> {
  const { challengeId, options } = await post<{ challengeId: string; options: never }>("/auth/login/options");
  const response = await startAuthentication({ optionsJSON: options });
  await post("/auth/login/verify", { challengeId, response });
}
