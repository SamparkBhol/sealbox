import type { CloudEvent } from "../lib/events";

export interface Delivery {
  url: string;
  method: "POST" | "PUT";
  headers: Record<string, string>;
  body: string;
}

export type Build = (event: CloudEvent) => Promise<Delivery[]>;
