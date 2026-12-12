import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createContext, runInContext } from "node:vm";

export interface Request {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: any;
}

export type Route = (req: Request) => { status: number; body?: unknown };

const SRC = new URL("../src/", import.meta.url);

function store(initial: Record<string, string> = {}) {
  const data = { ...initial };
  return {
    data,
    getProperty: (k: string) => (k in data ? data[k] : null),
    setProperty: (k: string, v: string) => ((data[k] = v), undefined),
    setProperties: (o: Record<string, string>) => (Object.assign(data, o), undefined),
  };
}

export function sheets(route: Route, opts: { doc?: Record<string, string>; user?: Record<string, string>; selection?: unknown[][] } = {}) {
  const requests: Request[] = [];
  const ui = { alerts: [] as string[], sidebars: [] as string[], menu: [] as string[], promptAnswer: { button: "OK", text: "" } };
  const doc = store(opts.doc);
  const user = store(opts.user);
  const cache = new Map<string, string>();
  let uuid = 0;
  const menu = {
    addItem: (label: string, fn: string) => (ui.menu.push(`${label}:${fn}`), menu),
    addSeparator: () => menu,
    addToUi: () => undefined,
  };
  const globals = {
    UrlFetchApp: {
      fetch(url: string, o: { method?: string; headers?: Record<string, string>; payload?: string; muteHttpExceptions?: boolean }) {
        const req: Request = { url, method: (o.method ?? "get").toUpperCase(), headers: o.headers ?? {}, body: o.payload ? JSON.parse(o.payload) : undefined };
        requests.push(req);
        if (!o.muteHttpExceptions) throw new Error("tests expect muteHttpExceptions");
        const res = route(req);
        return { getResponseCode: () => res.status, getContentText: () => (res.body === undefined ? "" : JSON.stringify(res.body)) };
      },
    },
    PropertiesService: { getDocumentProperties: () => doc, getUserProperties: () => user },
    CacheService: { getDocumentCache: () => ({ get: (k: string) => cache.get(k) ?? null, put: (k: string, v: string) => void cache.set(k, v) }) },
    Utilities: { getUuid: () => `00000000-0000-4000-8000-${String(++uuid).padStart(12, "0")}`, sleep: () => undefined },
    HtmlService: { createHtmlOutputFromFile: (name: string) => ({ name, setTitle(t: string) { return { name, title: t }; } }) },
    SpreadsheetApp: {
      getActiveRange: () => (opts.selection ? { getValues: () => opts.selection } : null),
      getUi: () => ({
        createAddonMenu: () => menu,
        showSidebar: (h: { name: string }) => void ui.sidebars.push(h.name),
        alert: (m: string) => void ui.alerts.push(m),
        prompt: () => ({ getSelectedButton: () => ui.promptAnswer.button, getResponseText: () => ui.promptAnswer.text }),
        ButtonSet: { OK_CANCEL: "OK_CANCEL" },
        Button: { OK: "OK", CANCEL: "CANCEL" },
      }),
    },
  };
  const ctx = createContext({ ...globals, Date, JSON, Math, encodeURIComponent, Array, String, Error });
  for (const f of readdirSync(SRC).filter((n) => n.endsWith(".gs")).sort()) runInContext(readFileSync(new URL(f, SRC), "utf8"), ctx, { filename: f });
  return { ctx: ctx as Record<string, any>, requests, ui, doc: doc.data, user: user.data, cache };
}

export function liveRoute(): Route {
  const script = `
    const req = JSON.parse(process.argv[1]);
    fetch(req.url, { method: req.method, headers: req.headers, body: req.body === undefined ? undefined : JSON.stringify(req.body) })
      .then(async (r) => process.stdout.write(JSON.stringify({ status: r.status, text: await r.text() })));
  `;
  return (req) => {
    const out = JSON.parse(execFileSync(process.execPath, ["-e", script, JSON.stringify({ ...req, headers: { ...req.headers, "content-type": "application/json" } })], { encoding: "utf8" }));
    return { status: out.status, body: out.text ? JSON.parse(out.text) : undefined };
  };
}

export function serverFunctions(): Set<string> {
  const names = new Set<string>();
  for (const f of readdirSync(SRC).filter((n) => n.endsWith(".gs"))) for (const m of readFileSync(new URL(f, SRC), "utf8").matchAll(/^function ([A-Za-z_$][\w$]*)\(/gm)) names.add(m[1]);
  return names;
}

export function html(name: string): string {
  return readFileSync(new URL(name, SRC), "utf8");
}
