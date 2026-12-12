import type { Gate, Settings } from "./types";

export type Outcome = { result: "Succeeded" | "SucceededWithIssues" | "Failed"; message: string };

const SAY: Record<Gate["verdict"], string> = {
  ship: "Sealbox shows the change is better. Ship it.",
  reject: "Sealbox shows the change is worse. Do not ship.",
  hold: "Sealbox ran out of evidence before proving the change better.",
  running: "Sealbox has not decided yet.",
};

export function decide(gate: Gate, failOn: Settings["failOn"]): Outcome {
  const message = SAY[gate.verdict] ?? `Unknown verdict ${gate.verdict}.`;
  if (gate.verdict === "ship") return { result: "Succeeded", message };
  if (gate.verdict === "reject" || failOn === "notShip") return { result: "Failed", message };
  return { result: "SucceededWithIssues", message };
}
