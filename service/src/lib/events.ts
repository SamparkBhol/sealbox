import type { Json } from "./hash";

export interface CloudEvent {
  specversion: "1.0";
  id: string;
  source: string;
  type: string;
  subject?: string;
  time: string;
  datacontenttype: "application/json";
  data: Json;
}

export function cloudEvent(source: string, type: string, data: Json, subject?: string): CloudEvent {
  return {
    specversion: "1.0",
    id: `evt_${crypto.randomUUID().replace(/-/g, "")}`,
    source,
    type: `dev.sealbox.${type}`,
    ...(subject ? { subject } : {}),
    time: new Date().toISOString(),
    datacontenttype: "application/json",
    data,
  };
}
