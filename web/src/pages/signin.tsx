import { useState } from "react";
import { post, type Workspace } from "../api";
import { Field, Problem, useAction } from "../parts/ui";
import { Link, navigate } from "../router";
import { registerPasskey, signInWithPasskey, useSession } from "../session";

export function SignInPage() {
  const { session, refresh, adoptKey } = useSession();
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const next = new URLSearchParams(window.location.search).get("next");
  const done = async () => {
    await refresh();
    navigate(next ?? "/start");
  };
  const login = useAction(async () => {
    await signInWithPasskey();
    await done();
  });
  const create = useAction(async () => {
    await registerPasskey(name);
    await done();
  });
  const withKey = useAction(async () => {
    await adoptKey(key);
    navigate(next ?? "/start");
  });
  if (session.kind === "user" || session.kind === "key") {
    return (
      <section>
        <h1>You are signed in</h1>
        <Link className="btn primary" href="/start">
          Go to your workspaces
        </Link>
      </section>
    );
  }
  return (
    <section className="split">
      <div>
        <h1>Sign in</h1>
        <p className="lede">Sealbox uses passkeys. Your fingerprint, face or device PIN is the password, and nothing secret is stored on our side.</p>
        <div className="actions">
          <button className="btn primary" disabled={login.busy} onClick={() => void login.run()}>
            Sign in with a passkey
          </button>
        </div>
        <Problem error={login.error} />
        <h2>New here</h2>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            void create.run();
          }}
        >
          <Field label="Your name" hint="Shown to teammates next to your reviews">
            <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} autoComplete="name" />
          </Field>
          <button className="btn" disabled={create.busy}>
            Create an account
          </button>
        </form>
        <Problem error={create.error} />
      </div>
      <aside className="sticky">
        <h3>Have an access key?</h3>
        <p>Paste it to look around a workspace. It stays in this tab only.</p>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void withKey.run();
          }}
        >
          <Field label="Access key">
            <input type="password" value={key} onChange={(e) => setKey(e.target.value)} required pattern="sbx_[0-9a-f]{48}" autoComplete="off" />
          </Field>
          <button className="btn" disabled={withKey.busy}>
            Use this key
          </button>
        </form>
        <Problem error={withKey.error} />
      </aside>
    </section>
  );
}

export function StartPage() {
  const { session, refresh } = useSession();
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [region, setRegion] = useState<"auto" | "eu">("auto");
  const create = useAction(async () => {
    const s = slug || name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    await post<{ workspace: Workspace }>("/workspaces", { name, slug: s, region });
    await refresh();
    navigate(`/w/${s}`);
  });
  if (session.kind === "loading") return <p className="empty">Turning the page</p>;
  if (session.kind === "none")
    return (
      <section>
        <h1>Sign in first</h1>
        <Link className="btn primary" href="/signin">
          Sign in
        </Link>
      </section>
    );
  return (
    <section className="split">
      <div>
        <h1>Your workspaces</h1>
        {session.workspaces.length ? (
          <ul className="ledger">
            {session.workspaces.map((w) => (
              <li key={w.slug}>
                <span className="idx">{w.region === "eu" ? "EU" : ""}</span>
                <Link href={`/w/${w.slug}`}>{w.name}</Link>
                <span className="muted small">{w.role ?? ""}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="empty">None yet. Make one, or open an invite link from a teammate.</p>
        )}
      </div>
      {session.kind === "user" && (
        <form
          className="sticky"
          onSubmit={(e) => {
            e.preventDefault();
            void create.run();
          }}
        >
          <h3>New workspace</h3>
          <Field label="Team or company">
            <input value={name} onChange={(e) => setName(e.target.value)} required minLength={2} maxLength={80} />
          </Field>
          <Field label="Short name" hint="Used in links and API paths">
            <input value={slug} onChange={(e) => setSlug(e.target.value)} pattern="[a-z0-9][a-z0-9-]{1,39}" />
          </Field>
          <Field label="Where data lives" hint="EU keeps every record inside the European Union">
            <select value={region} onChange={(e) => setRegion(e.target.value as "auto" | "eu")}>
              <option value="auto">closest to you</option>
              <option value="eu">European Union only</option>
            </select>
          </Field>
          <button className="btn primary" disabled={create.busy}>
            Create workspace
          </button>
          <Problem error={create.error} />
        </form>
      )}
    </section>
  );
}

export function JoinPage({ code }: { code: string }) {
  const { session, refresh } = useSession();
  const join = useAction(async () => {
    const r = await post<{ workspace: Workspace }>(`/invites/${code}/accept`);
    await refresh();
    navigate(`/w/${r.workspace.slug}`);
  });
  if (session.kind === "loading") return <p className="empty">Turning the page</p>;
  return (
    <section>
      <h1>You were invited to a workspace</h1>
      {session.kind === "user" ? (
        <>
          <p className="lede">Joining as {session.user.name}.</p>
          <button className="btn primary" disabled={join.busy} onClick={() => void join.run()}>
            Join
          </button>
        </>
      ) : (
        <>
          <p className="lede">Sign in or create an account first. It takes one tap with a passkey.</p>
          <Link className="btn primary" href={`/signin?next=/join/${code}`}>
            Continue
          </Link>
        </>
      )}
      <Problem error={join.error} />
    </section>
  );
}
