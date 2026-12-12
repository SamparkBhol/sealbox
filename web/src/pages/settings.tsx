import { useState } from "react";
import { ago, del, get, ledger, patch, post } from "../api";
import { useLoad } from "../parts/load";
import { Field, Problem, Show, Snippet, useAction } from "../parts/ui";

const ROLES = ["owner", "admin", "engineer", "expert", "viewer"] as const;
const ROLE_TEXT: Record<string, string> = {
  owner: "everything, including who owns the workspace",
  admin: "everything except removing the last owner",
  engineer: "proposes changes, runs evidence, reviews",
  expert: "reviews and adds cases",
  viewer: "reads verdicts",
};
const SCOPES = ["read", "write", "runner", "events", "cases", "review", "admin"] as const;

interface Member {
  user: string;
  name: string;
  role: string;
  joinedAt: string;
}
interface Key {
  id: string;
  label: string;
  scopes: string[];
  createdAt: string;
  revoked: boolean;
}
interface Sub {
  id: string;
  kind: string;
  label: string;
  events: string[];
  failures: number;
  disabled: boolean;
  createdAt: string;
}
interface Delivery {
  id: number;
  subscription: string;
  type: string;
  status: string;
  attempts: number;
  lastError: string | null;
}

function Members({ ws }: { ws: string }) {
  const [tick, setTick] = useState(0);
  const load = useLoad(() => get<{ members: Member[] }>(`/w/${ws}/members`), [ws, tick]);
  const [role, setRole] = useState("expert");
  const [link, setLink] = useState<string | null>(null);
  const invite = useAction(async () => setLink((await post<{ url: string }>(`/w/${ws}/invites`, { role })).url));
  const change = useAction(async (user: string, next: string | null) => {
    await patch(`/w/${ws}/members/${user}`, { role: next });
    setTick((n) => n + 1);
  });
  return (
    <section>
      <h2>People</h2>
      <Show load={load}>
        {({ members }) => (
          <table className="rules">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Role</th>
                <th scope="col">Joined</th>
                <th scope="col">
                  <span className="sr">Remove</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {members.map((m) => (
                <tr key={m.user}>
                  <th scope="row">{m.name}</th>
                  <td>
                    <select aria-label={`Role of ${m.name}`} value={m.role} onChange={(e) => void change.run(m.user, e.target.value)}>
                      {ROLES.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </td>
                  <td>{ago(m.joinedAt)}</td>
                  <td>
                    <button className="link" onClick={() => void change.run(m.user, null)}>
                      remove
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Show>
      <Problem error={change.error} />
      <div className="inline-form">
        <Field label="Invite someone as" hint={ROLE_TEXT[role]}>
          <select value={role} onChange={(e) => setRole(e.target.value)}>
            {ROLES.filter((r) => r !== "owner").map((r) => (
              <option key={r}>{r}</option>
            ))}
          </select>
        </Field>
        <button className="btn" disabled={invite.busy} onClick={() => void invite.run()}>
          Make an invite link
        </button>
      </div>
      {link && <Snippet label="invite link" code={link} />}
      {link && <p className="muted small">Works once, for seven days. They sign in with a passkey, no password.</p>}
      <Problem error={invite.error} />
    </section>
  );
}

function Keys({ ws }: { ws: string }) {
  const [tick, setTick] = useState(0);
  const load = useLoad(() => get<{ keys: Key[] }>(`/w/${ws}/keys`), [ws, tick]);
  const [label, setLabel] = useState("");
  const [scopes, setScopes] = useState<string[]>(["read", "runner"]);
  const [fresh, setFresh] = useState<string | null>(null);
  const create = useAction(async () => {
    setFresh((await post<{ key: string }>(`/w/${ws}/keys`, { label, scopes })).key);
    setLabel("");
    setTick((n) => n + 1);
  });
  const revoke = useAction(async (id: string) => {
    await del(`/w/${ws}/keys/${id}`);
    setTick((n) => n + 1);
  });
  return (
    <section>
      <h2>Access keys</h2>
      <p>For pipelines, runners and agents. Give each one only what it needs.</p>
      <Show load={load}>
        {({ keys }) => (
          <ul className="ledger">
            {keys.map((k) => (
              <li key={k.id}>
                <span className="idx">{k.revoked ? "x" : ""}</span>
                <span className={k.revoked ? "muted" : ""}>
                  {k.label} <span className="muted small">{k.scopes.join(", ")}</span>
                </span>
                {!k.revoked && (
                  <button className="link" onClick={() => void revoke.run(k.id)}>
                    revoke
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Show>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          void create.run();
        }}
      >
        <Field label="Label">
          <input value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} placeholder="nightly eval runner" />
        </Field>
        <fieldset className="scopes">
          <legend>Can</legend>
          {SCOPES.map((s) => (
            <label key={s} className="check">
              <input type="checkbox" checked={scopes.includes(s)} onChange={(e) => setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s))} />
              {s}
            </label>
          ))}
        </fieldset>
        <button className="btn" disabled={create.busy || !scopes.length}>
          Create key
        </button>
      </form>
      {fresh && (
        <>
          <Snippet label="new key" code={fresh} />
          <p className="muted small">Shown once. Only a hash is stored.</p>
        </>
      )}
      <Problem error={create.error ?? revoke.error} />
    </section>
  );
}

function Integrations({ ws }: { ws: string }) {
  const [tick, setTick] = useState(0);
  const subs = useLoad(() => get<{ subscriptions: Sub[] }>(`/w/${ws}/subscriptions`), [ws, tick]);
  const deliveries = useLoad(() => get<{ deliveries: Delivery[] }>(`/w/${ws}/deliveries`), [ws, tick]);
  const [kind, setKind] = useState<"teams" | "webhook" | "jira">("teams");
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [site, setSite] = useState("");
  const [email, setEmail] = useState("");
  const [token, setToken] = useState("");
  const [ship, setShip] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const add = useAction(async () => {
    const body =
      kind === "jira"
        ? { kind, label, site, email, apiToken: token, transition: { ...(ship ? { ship } : {}) } }
        : { kind, label, url };
    const r = await post<{ secret?: string }>(`/w/${ws}/subscriptions`, body);
    setSecret(r.secret ?? null);
    setLabel("");
    setUrl("");
    setToken("");
    setTick((n) => n + 1);
  });
  const remove = useAction(async (id: string) => {
    await del(`/w/${ws}/subscriptions/${id}`);
    setTick((n) => n + 1);
  });
  return (
    <section>
      <h2>Where verdicts go</h2>
      <Show load={subs}>
        {({ subscriptions }) =>
          subscriptions.length ? (
            <ul className="ledger">
              {subscriptions.map((s) => (
                <li key={s.id}>
                  <span className="idx">{s.kind}</span>
                  <span>
                    {s.label} {s.disabled ? <span className="bad small">paused after repeated failures</span> : s.failures ? <span className="muted small">{s.failures} failures</span> : null}
                  </span>
                  <button className="link" onClick={() => void remove.run(s.id)}>
                    remove
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">Nothing connected yet.</p>
          )
        }
      </Show>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void add.run();
        }}
      >
        <div className="grid2">
          <Field label="Send to">
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="teams">a Microsoft Teams channel</option>
              <option value="jira">Jira issues linked to changes</option>
              <option value="webhook">any https endpoint</option>
            </select>
          </Field>
          <Field label="Label">
            <input value={label} onChange={(e) => setLabel(e.target.value)} required maxLength={80} placeholder="support leads channel" />
          </Field>
          {kind !== "jira" ? (
            <Field label={kind === "teams" ? "Workflows webhook URL" : "Endpoint"} hint={kind === "teams" ? "In Teams, add the workflow Post to a channel when a webhook request is received" : "Signed with Standard Webhooks"}>
              <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required pattern="https://.*" />
            </Field>
          ) : (
            <>
              <Field label="Jira site">
                <input type="url" value={site} onChange={(e) => setSite(e.target.value)} required placeholder="https://yourteam.atlassian.net" />
              </Field>
              <Field label="Account email">
                <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
              </Field>
              <Field label="API token" hint="Stored encrypted. Create one in your Atlassian account security page.">
                <input type="password" value={token} onChange={(e) => setToken(e.target.value)} required minLength={10} />
              </Field>
              <Field label="Move the issue on ship to transition id" hint="Optional">
                <input value={ship} onChange={(e) => setShip(e.target.value)} />
              </Field>
            </>
          )}
        </div>
        <button className="btn" disabled={add.busy}>
          Connect
        </button>
      </form>
      {secret && (
        <>
          <Snippet label="signing secret" code={secret} />
          <p className="muted small">Verify each delivery with this secret. Shown once.</p>
        </>
      )}
      <Problem error={add.error ?? remove.error} />
      <h3>Recent deliveries</h3>
      <Show load={deliveries}>
        {({ deliveries: list }) =>
          list.length ? (
            <ul className="ledger">
              {list.slice(0, 15).map((d) => (
                <li key={d.id}>
                  <span className="idx">{d.id}</span>
                  <span>
                    {d.type.replace("dev.sealbox.", "").replace(/\./g, " ")} {d.lastError && <span className="bad small">{d.lastError}</span>}
                  </span>
                  <span className={d.status === "delivered" ? "ok small" : "muted small"}>
                    {d.status}
                    {d.attempts > 1 ? `, ${d.attempts} tries` : ""}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="empty">No deliveries yet.</p>
          )
        }
      </Show>
    </section>
  );
}

function Audit({ ws }: { ws: string }) {
  const load = useLoad(() => ledger(`/w/${ws}/audit`), [ws]);
  return (
    <section>
      <details className="ledger-box">
        <summary>Audit log, chained by hash</summary>
        <Show load={load}>
          {(entries) => (
            <ol className="ledger">
              {entries
                .slice()
                .reverse()
                .slice(0, 100)
                .map((e) => (
                  <li key={e.seq}>
                    <span className="idx">{e.seq}</span>
                    <span>
                      {e.kind.replace(/\./g, " ")} <span className="muted small">{String((e.body as { actor?: string }).actor ?? "")}</span>
                    </span>
                    <span className="muted small">{ago(e.at)}</span>
                  </li>
                ))}
            </ol>
          )}
        </Show>
      </details>
    </section>
  );
}

export function SettingsPage({ ws }: { ws: string }) {
  return (
    <>
      <h1>Settings</h1>
      <Members ws={ws} />
      <Keys ws={ws} />
      <Integrations ws={ws} />
      <Audit ws={ws} />
    </>
  );
}
