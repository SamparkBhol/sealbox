import { signWebhook } from "../lib/crypto";
import type { CloudEvent } from "../lib/events";
import type { Delivery } from "./types";

export async function webhook(url: string, secret: string, event: CloudEvent, now = Math.floor(Date.now() / 1000)): Promise<Delivery[]> {
  const body = JSON.stringify(event);
  return [
    {
      url,
      method: "POST",
      headers: {
        "content-type": "application/cloudevents+json",
        "webhook-id": event.id,
        "webhook-timestamp": String(now),
        "webhook-signature": await signWebhook(secret, event.id, now, body),
      },
      body,
    },
  ];
}
