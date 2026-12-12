import type { CloudEvent } from "../lib/events";

export interface Story {
  title: string;
  line: string;
  facts: [string, string][];
  tone: "good" | "attention" | "warning" | "default";
  link: string;
}

type Data = {
  change?: string;
  project?: string;
  title?: string;
  tasks?: number;
  stopped?: boolean;
  arms?: { arm: string; decision: string; reasons: string[] }[];
  url?: string;
};

export function story(event: CloudEvent, base: string): Story {
  const d = event.data as Data;
  const link = d.url ?? `${base}/w/${event.source.split("/").pop()}/c/${d.change}`;
  const name = d.title ?? "A change";
  if (event.type.endsWith("review.requested")) {
    return { title: `${d.tasks} reviews waiting`, line: `${name} needs blind side by side reviews. Each one moves the decision.`, facts: [["Project", d.project ?? ""]], tone: "attention", link };
  }
  if (event.type.endsWith("decided")) {
    if (d.stopped) return { title: `Stopped: ${name}`, line: "The change was stopped before a decision.", facts: [], tone: "default", link };
    const arms = d.arms ?? [];
    const shipped = arms.filter((a) => a.decision === "ship");
    const tone = shipped.length ? "good" : arms.some((a) => a.decision === "reject") ? "warning" : "default";
    const head = shipped.length ? "Ship" : arms.some((a) => a.decision === "reject") ? "Do not ship" : "Not proven yet";
    return {
      title: `${head}: ${name}`,
      line: arms.flatMap((a) => a.reasons).slice(0, 3).join(". ") || "Decision recorded.",
      facts: arms.map((a) => [a.arm, a.decision] as [string, string]),
      tone,
      link,
    };
  }
  return { title: name, line: event.type.replace("dev.sealbox.", ""), facts: [], tone: "default", link };
}
