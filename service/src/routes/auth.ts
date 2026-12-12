import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { CreateToken, CreateWorkspace, Invite, Role } from "../domain/schema";
import { directoryStub, gateStub, workspaceStub } from "../do/stubs";
import { b64url, unb64url } from "../lib/crypto";
import { randomToken } from "../lib/hash";
import { Fault } from "../http/fault";
import { actor, body, hashSecret, resolve, SESSION_COOKIE, type AppEnv, type Ctx } from "../http/middleware";
import { define } from "../http/registry";

export const auth = new Hono<AppEnv>();

const SESSION_TTL = 30 * 86_400_000;

function rp(c: Ctx): { id: string; origin: string } {
  const url = new URL(c.req.url);
  return { id: url.hostname, origin: url.origin };
}

async function startSession(c: Ctx, user: string): Promise<void> {
  const secret = randomToken(32);
  await directoryStub(c.env).createSession(await hashSecret(c.env.TOKEN_PEPPER, secret), user, SESSION_TTL);
  setCookie(c, SESSION_COOKIE, secret, { httpOnly: true, secure: new URL(c.req.url).protocol === "https:", sameSite: "Lax", path: "/", maxAge: SESSION_TTL / 1000 });
}

export async function mintKey(c: Ctx, workspace: string, label: string, scopes: z.output<typeof CreateToken>["scopes"], by: string): Promise<{ id: string; key: string }> {
  const key = `sbx_${randomToken(24)}`;
  const { id } = await directoryStub(c.env).addToken({ hash: await hashSecret(c.env.TOKEN_PEPPER, key), workspace, scopes, label, createdBy: by });
  return { id, key };
}

define(auth, { method: "post", path: "/auth/register/options", summary: "Start creating an account with a passkey", tag: "auth", access: "public", body: z.object({ name: z.string().min(1).max(80) }) }, async (c) => {
  const { name } = await body(c, z.object({ name: z.string().min(1).max(80) }));
  const user = await directoryStub(c.env).createUser(name);
  const options = await generateRegistrationOptions({
    rpName: "Sealbox",
    rpID: rp(c).id,
    userName: name,
    userID: new TextEncoder().encode(user.id),
    attestationType: "none",
    authenticatorSelection: { residentKey: "required", userVerification: "preferred" },
  });
  const challengeId = await directoryStub(c.env).saveChallenge(options.challenge, "register", user.id);
  return c.json({ challengeId, options });
});

define(
  auth,
  { method: "post", path: "/auth/register/verify", summary: "Finish creating an account", tag: "auth", access: "public", body: z.object({ challengeId: z.string(), response: z.record(z.unknown()) }) },
  async (c) => {
    const input = await body(c, z.object({ challengeId: z.string(), response: z.record(z.unknown()) }));
    const dir = directoryStub(c.env);
    const { challenge, user } = await dir.takeChallenge(input.challengeId, "register");
    const { id, origin } = rp(c);
    const result = await verifyRegistrationResponse({ response: input.response as unknown as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: id });
    if (!result.verified || !result.registrationInfo || !user) throw new Fault(400, "passkey_rejected", "The passkey could not be verified.");
    const cred = result.registrationInfo.credential;
    await dir.addPasskey({ id: cred.id, user, publicKey: b64url(cred.publicKey), counter: cred.counter, transports: cred.transports ?? [] });
    await startSession(c, user);
    return c.json({ user: await dir.user(user) });
  },
);

define(auth, { method: "post", path: "/auth/login/options", summary: "Start signing in with a passkey", tag: "auth", access: "public" }, async (c) => {
  const options = await generateAuthenticationOptions({ rpID: rp(c).id, userVerification: "preferred" });
  const challengeId = await directoryStub(c.env).saveChallenge(options.challenge, "login", null);
  return c.json({ challengeId, options });
});

define(
  auth,
  { method: "post", path: "/auth/login/verify", summary: "Finish signing in", tag: "auth", access: "public", body: z.object({ challengeId: z.string(), response: z.record(z.unknown()) }) },
  async (c) => {
    const input = await body(c, z.object({ challengeId: z.string(), response: z.record(z.unknown()) }));
    const dir = directoryStub(c.env);
    const { challenge } = await dir.takeChallenge(input.challengeId, "login");
    const response = input.response as unknown as AuthenticationResponseJSON;
    const cred = await dir.passkey(response.id);
    if (!cred) throw new Fault(401, "passkey_unknown", "This passkey is not registered here.");
    const { id, origin } = rp(c);
    const result = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: id,
      credential: { id: cred.id, publicKey: unb64url(cred.publicKey) as Uint8Array<ArrayBuffer>, counter: cred.counter, transports: cred.transports as never },
    });
    if (!result.verified) throw new Fault(401, "passkey_rejected", "The passkey could not be verified.");
    await dir.touchPasskey(cred.id, result.authenticationInfo.newCounter);
    await startSession(c, cred.user);
    return c.json({ user: await dir.user(cred.user) });
  },
);

define(auth, { method: "post", path: "/auth/logout", summary: "Sign out", tag: "auth", access: "session" }, async (c) => {
  const secret = getCookie(c, SESSION_COOKIE);
  if (secret) {
    const hash = await hashSecret(c.env.TOKEN_PEPPER, secret);
    await directoryStub(c.env).endSession(hash);
    await gateStub(c.env, hash).forget();
  }
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  return c.json({ ok: true });
});

define(auth, { method: "get", path: "/me", summary: "The signed in person and their workspaces, or nobody", tag: "auth", access: "public" }, async (c) => {
  const p = await resolve(c).catch((err) => {
    if (err instanceof Fault && err.status === 401) return null;
    throw err;
  });
  if (!p || p.kind !== "session") return c.json({ user: null, workspaces: [], passkeys: 0 });
  const dir = directoryStub(c.env);
  return c.json({ user: await dir.user(p.user!), workspaces: await dir.memberships(p.user!), passkeys: (await dir.passkeysFor(p.user!)).length });
});

define(auth, { method: "get", path: "/key", summary: "The workspace and scopes of the access key you send", tag: "auth", access: "public" }, async (c) => {
  const header = c.req.header("authorization") ?? "";
  if (!header.startsWith("Bearer sbx_")) throw new Fault(401, "unauthorized", "Send an access key as a bearer token.");
  const dir = directoryStub(c.env);
  const token = await dir.tokenByHash(await hashSecret(c.env.TOKEN_PEPPER, header.slice(7).trim()));
  const ws = token && !token.revoked ? await dir.workspace(token.workspace) : null;
  if (!token || !ws) throw new Fault(401, "unauthorized", "This access key is not recognised or was revoked.");
  return c.json({ workspace: { slug: ws.slug, name: ws.name, region: ws.region }, label: token.label, scopes: token.scopes });
});

define(auth, { method: "post", path: "/workspaces", summary: "Create a workspace", tag: "workspaces", access: "session", body: CreateWorkspace }, async (c) => {
  const input = await body(c, CreateWorkspace);
  const p = c.get("principal")!;
  const ws = await directoryStub(c.env).createWorkspace(input, p.user!);
  await workspaceStub(c.env, ws.id).setup({ id: ws.id, slug: ws.slug, name: ws.name, region: ws.region, createdAt: ws.createdAt });
  return c.json({ workspace: ws }, 201);
});

define(
  auth,
  {
    method: "post",
    path: "/admin/workspaces",
    summary: "Provision a workspace with an owner access key (operator only)",
    tag: "operator",
    access: "admin",
    body: CreateWorkspace.extend({ owner: z.string().min(1).max(80) }),
  },
  async (c) => {
    const input = await body(c, CreateWorkspace.extend({ owner: z.string().min(1).max(80) }));
    const dir = directoryStub(c.env);
    const user = await dir.createUser(input.owner);
    const ws = await dir.createWorkspace(input, user.id);
    await workspaceStub(c.env, ws.id).setup({ id: ws.id, slug: ws.slug, name: ws.name, region: ws.region, createdAt: ws.createdAt });
    const key = await mintKey(c, ws.id, "owner", ["admin", "write", "read", "review", "cases", "runner", "events"], user.id);
    return c.json({ workspace: ws, key: key.key }, 201);
  },
);

define(auth, { method: "get", path: "/w/:ws", summary: "Workspace details and today's usage", tag: "workspaces", access: { scopes: ["read"] } }, async (c) => {
  const ws = c.get("workspace")!;
  const p = c.get("principal")!;
  return c.json({ workspace: ws, role: p.role, scopes: p.scopes, usage: await workspaceStub(c.env, ws.id).usage() });
});

define(auth, { method: "get", path: "/w/:ws/members", summary: "List members", tag: "workspaces", access: { scopes: ["read"] } }, async (c) => {
  return c.json({ members: await directoryStub(c.env).members(c.get("workspace")!.id) });
});

define(
  auth,
  { method: "patch", path: "/w/:ws/members/:user", summary: "Change or remove a member's role", tag: "workspaces", access: { scopes: ["admin"] }, body: z.object({ role: Role.nullable() }) },
  async (c) => {
    const { role } = await body(c, z.object({ role: Role.nullable() }));
    const ws = c.get("workspace")!;
    await directoryStub(c.env).setRole(ws.id, c.req.param("user")!, role);
    await workspaceStub(c.env, ws.id).audit(actor(c), role ? "member.role" : "member.removed", c.req.param("user")!, { role });
    return c.json({ members: await directoryStub(c.env).members(ws.id) });
  },
);

define(auth, { method: "post", path: "/w/:ws/invites", summary: "Create a one time invite link", tag: "workspaces", access: { scopes: ["admin"] }, body: Invite }, async (c) => {
  const { role } = await body(c, Invite);
  const ws = c.get("workspace")!;
  const code = randomToken(16);
  await directoryStub(c.env).createInvite(await hashSecret(c.env.TOKEN_PEPPER, code), ws.id, role, actor(c));
  await workspaceStub(c.env, ws.id).audit(actor(c), "invite.created", role);
  return c.json({ url: `${new URL(c.req.url).origin}/join/${code}`, expiresInDays: 7 }, 201);
});

define(auth, { method: "post", path: "/invites/:code/accept", summary: "Join a workspace from an invite", tag: "workspaces", access: "session" }, async (c) => {
  const p = c.get("principal")!;
  const ws = await directoryStub(c.env).acceptInvite(await hashSecret(c.env.TOKEN_PEPPER, c.req.param("code")!), p.user!);
  await workspaceStub(c.env, ws.id).audit(p.user!, "member.joined", p.user!, { role: ws.role });
  return c.json({ workspace: ws });
});

define(auth, { method: "post", path: "/w/:ws/keys", summary: "Create an access key", tag: "workspaces", access: { scopes: ["admin"] }, body: CreateToken }, async (c) => {
  const input = await body(c, CreateToken);
  const ws = c.get("workspace")!;
  const key = await mintKey(c, ws.id, input.label, input.scopes, actor(c));
  await workspaceStub(c.env, ws.id).audit(actor(c), "key.created", key.id, { label: input.label, scopes: input.scopes });
  return c.json({ id: key.id, key: key.key, scopes: input.scopes }, 201);
});

define(auth, { method: "get", path: "/w/:ws/keys", summary: "List access keys", tag: "workspaces", access: { scopes: ["admin"] } }, async (c) => {
  return c.json({ keys: await directoryStub(c.env).tokens(c.get("workspace")!.id) });
});

define(auth, { method: "delete", path: "/w/:ws/keys/:id", summary: "Revoke an access key", tag: "workspaces", access: { scopes: ["admin"] } }, async (c) => {
  const ws = c.get("workspace")!;
  const hash = await directoryStub(c.env).revokeToken(ws.id, c.req.param("id")!);
  if (!hash) throw new Fault(404, "key_missing", "No such key.");
  await gateStub(c.env, hash).forget();
  await workspaceStub(c.env, ws.id).audit(actor(c), "key.revoked", c.req.param("id")!);
  return c.json({ revoked: c.req.param("id") });
});

define(auth, { method: "get", path: "/w/:ws/audit", summary: "Hash chained audit log", tag: "workspaces", access: { scopes: ["admin"] }, query: { after: "sequence to start after" } }, async (c) => {
  const after = Number(c.req.query("after") ?? 0) || 0;
  return c.newResponse(`{"entries":${await workspaceStub(c.env, c.get("workspace")!.id).ledger(after, 500)}}`, 200, { "content-type": "application/json" });
});
