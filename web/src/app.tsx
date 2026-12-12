import { useEffect, useState } from "react";
import { Link, Router, match, navigate, usePath } from "./router";
import { Wave } from "./parts/sketch";
import { useSession } from "./session";
import { Home } from "./pages/home";
import { ChangePage, PublicChangePage } from "./pages/change";
import { NewChangePage } from "./pages/newchange";
import { ReviewPage } from "./pages/review";
import { SettingsPage } from "./pages/settings";
import { JoinPage, SignInPage, StartPage } from "./pages/signin";
import { SuitePage, SuitesPage } from "./pages/suites";
import { VerifyPage } from "./pages/verify";
import { ProjectPage, WorkspacePage } from "./pages/workspace";

type Theme = "light" | "dark";

function useTheme(): [Theme, () => void] {
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem("theme");
    if (saved === "light" || saved === "dark") return saved;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("theme", theme);
  }, [theme]);
  return [theme, () => setTheme(theme === "dark" ? "light" : "dark")];
}

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to), [to]);
  return null;
}

function Gate({ ws, children }: { ws: string; children: React.ReactNode }) {
  const { session } = useSession();
  if (session.kind === "loading") return <p className="empty">Turning the page</p>;
  if (session.kind === "none") return <Redirect to={`/signin?next=${encodeURIComponent(window.location.pathname)}`} />;
  return (
    <>
      <nav className="tabs index" aria-label="Workspace">
        <Link href={`/w/${ws}`}>Overview</Link>
        <Link href={`/w/${ws}/new`}>Propose</Link>
        <Link href={`/w/${ws}/review`}>Review</Link>
        <Link href={`/w/${ws}/suites`}>Test cases</Link>
        <Link href={`/w/${ws}/settings`}>Settings</Link>
      </nav>
      {children}
    </>
  );
}

function route(path: string) {
  let p;
  if (path === "/") return <Home />;
  if (path === "/signin") return <SignInPage />;
  if (path === "/start") return <StartPage />;
  if (path === "/verify") return <VerifyPage />;
  if ((p = match("/join/:code", path))) return <JoinPage code={p.code} />;
  if ((p = match("/n/:ws/c/:change", path))) return <PublicChangePage ws={p.ws} change={p.change} />;
  if ((p = match("/n/:ws/:project", path))) return <ProjectPage ws={p.ws} project={p.project} publicView />;
  if ((p = match("/w/:ws", path))) return <Gate ws={p.ws}><WorkspacePage ws={p.ws} /></Gate>;
  if ((p = match("/w/:ws/new", path))) return <Gate ws={p.ws}><NewChangePage ws={p.ws} /></Gate>;
  if ((p = match("/w/:ws/review", path))) return <Gate ws={p.ws}><ReviewPage ws={p.ws} /></Gate>;
  if ((p = match("/w/:ws/suites", path))) return <Gate ws={p.ws}><SuitesPage ws={p.ws} /></Gate>;
  if ((p = match("/w/:ws/settings", path))) return <Gate ws={p.ws}><SettingsPage ws={p.ws} /></Gate>;
  if ((p = match("/w/:ws/s/:suite", path))) return <Gate ws={p.ws}><SuitePage ws={p.ws} suite={p.suite} /></Gate>;
  if ((p = match("/w/:ws/p/:project", path))) return <Gate ws={p.ws}><ProjectPage ws={p.ws} project={p.project} /></Gate>;
  if ((p = match("/w/:ws/c/:change", path))) return <Gate ws={p.ws}><ChangePage ws={p.ws} change={p.change} /></Gate>;
  return (
    <section>
      <h2>Nothing written on this page</h2>
      <p>
        The address does not match anything. <Link href="/">Go back to the front page</Link>.
      </p>
    </section>
  );
}

function Account() {
  const { session, signOut } = useSession();
  const path = usePath();
  if (session.kind === "loading") return null;
  if (session.kind === "none") return path === "/signin" ? null : <Link href="/signin">Sign in</Link>;
  const current = path.startsWith("/w/") ? path.split("/")[2] : null;
  const ws = session.workspaces.find((w) => w.slug === current);
  return (
    <>
      <Link href={ws ? `/w/${ws.slug}` : "/start"}>{ws ? ws.name : "Workspaces"}</Link>
      <button
        className="theme-toggle"
        onClick={() => {
          void signOut().then(() => navigate("/"));
        }}
      >
        sign out
      </button>
    </>
  );
}

export function App() {
  const [theme, toggle] = useTheme();
  return (
    <Router>
      {(path) => (
        <div className="page">
          <nav className="topbar">
            <Link className="brand" href="/">
              sealbox
            </Link>
            <Link href="/verify">Check a verdict</Link>
            <a href="/v1/openapi.json">API</a>
            <a href="https://github.com/SamparkBhol/sealbox">Source</a>
            <Account />
            <button className="theme-toggle" onClick={toggle} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} paper`}>
              {theme === "dark" ? "day" : "night"}
            </button>
          </nav>
          <Wave />
          <main>{route(path)}</main>
          <footer>
            <p>Every verdict here can be recomputed from its ledger, and final verdicts are recorded in the Sigstore transparency log.</p>
          </footer>
        </div>
      )}
    </Router>
  );
}
