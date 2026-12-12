import type { CloudEvent } from "../lib/events";
import type { Delivery } from "./types";
import { story } from "./words";

export function teamsCard(event: CloudEvent, base: string): Record<string, unknown> {
  const s = story(event, base);
  return {
    type: "AdaptiveCard",
    $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
    version: "1.5",
    body: [
      { type: "TextBlock", text: s.title, weight: "Bolder", size: "Medium", wrap: true, color: s.tone === "default" ? "Default" : s.tone === "good" ? "Good" : s.tone === "warning" ? "Attention" : "Warning" },
      { type: "TextBlock", text: s.line, wrap: true },
      ...(s.facts.length ? [{ type: "FactSet", facts: s.facts.map(([title, value]) => ({ title, value })) }] : []),
    ],
    actions: [{ type: "Action.OpenUrl", title: "Open in Sealbox", url: s.link }],
  };
}

export function teams(url: string, event: CloudEvent, base: string): Delivery[] {
  return [
    {
      url,
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ type: "message", attachments: [{ contentType: "application/vnd.microsoft.card.adaptive", contentUrl: null, content: teamsCard(event, base) }] }),
    },
  ];
}
