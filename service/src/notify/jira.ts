import type { CloudEvent } from "../lib/events";
import type { Delivery } from "./types";
import { story } from "./words";

export interface JiraTarget {
  site: string;
  email: string;
  apiToken: string;
  transition: { ship?: string; reject?: string };
}

function adf(text: string, link: string): Record<string, unknown> {
  return {
    type: "doc",
    version: 1,
    content: [
      { type: "paragraph", content: [{ type: "text", text, marks: [{ type: "strong" }] }] },
      { type: "paragraph", content: [{ type: "text", text: "Evidence and ledger", marks: [{ type: "link", attrs: { href: link } }] }] },
    ],
  };
}

export function jira(target: JiraTarget, event: CloudEvent, base: string): Delivery[] {
  const data = event.data as { links?: { jira?: string }; arms?: { decision: string }[]; change?: string };
  const key = data.links?.jira;
  if (!key) return [];
  const s = story(event, base);
  const site = target.site.replace(/\/+$/, "");
  const headers = {
    authorization: `Basic ${btoa(`${target.email}:${target.apiToken}`)}`,
    "content-type": "application/json",
    accept: "application/json",
  };
  const out: Delivery[] = [
    { url: `${site}/rest/api/3/issue/${key}/comment`, method: "POST", headers, body: JSON.stringify({ body: adf(`${s.title}. ${s.line}`, s.link) }) },
  ];
  if (event.type.endsWith("decided")) {
    const decisions = (data.arms ?? []).map((a) => a.decision);
    const verdict = decisions.includes("ship") ? "ship" : decisions.includes("reject") ? "reject" : "hold";
    out.push({
      url: `${site}/rest/api/3/issue/${key}/properties/sealbox`,
      method: "PUT",
      headers,
      body: JSON.stringify({ verdict, change: data.change, at: event.time, link: s.link }),
    });
    const transition = verdict === "ship" ? target.transition.ship : verdict === "reject" ? target.transition.reject : undefined;
    if (transition) out.push({ url: `${site}/rest/api/3/issue/${key}/transitions`, method: "POST", headers, body: JSON.stringify({ transition: { id: transition } }) });
  }
  return out;
}
