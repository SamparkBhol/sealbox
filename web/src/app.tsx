import { useEffect, useState } from "react";
import { Link, Router, match } from "./router";
import { Wave } from "./parts/sketch";
import { Home } from "./pages/home";
import { ProjectPage } from "./pages/project";
import { CandidatePage } from "./pages/candidate";
import { VerifyPage } from "./pages/verify";
import { Connect } from "./pages/connect";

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

function route(path: string) {
  let p;
  if (path === "/") return <Home />;
  if (path === "/connect") return <Connect />;
  if ((p = match("/p/:slug", path))) return <ProjectPage slug={p.slug} />;
  if ((p = match("/p/:slug/c/:index", path))) return <CandidatePage slug={p.slug} index={Number(p.index)} />;
  if ((p = match("/verify/:slug", path))) return <VerifyPage slug={p.slug} />;
  return (
    <section>
      <h2>Nothing written on this page</h2>
      <p>
        The address does not match a notebook. <Link href="/">Go back to the front page</Link>.
      </p>
    </section>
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
            <Link href="/#notebooks">Notebooks</Link>
            <Link href="/connect">Connect an agent</Link>
            <a href="https://github.com/SamparkBhol/sealbox">Source</a>
            <button className="theme-toggle" onClick={toggle} aria-label={`Switch to ${theme === "dark" ? "light" : "dark"} paper`}>
              {theme === "dark" ? "day" : "night"}
            </button>
          </nav>
          <Wave />
          <main>{route(path)}</main>
          <footer>
            <p>Every decision on this site is recomputable from the public ledger and anchored in the Sigstore transparency log.</p>
          </footer>
        </div>
      )}
    </Router>
  );
}
