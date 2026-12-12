import type { Gate } from "./types";

const cell = (text: string) => text.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

export function summary(gate: Gate): string {
  const lines = [
    `### Sealbox verdict: ${gate.verdict}`,
    "",
    `Change [${gate.change}](${gate.url})${gate.done ? " is decided." : " is still collecting evidence."}`,
    "",
    "| Arm | Version | Decision | Why |",
    "| --- | --- | --- | --- |",
    ...gate.arms.map((a) => `| ${cell(a.arm)} | ${cell(a.name)} | ${cell(a.decision)} | ${cell(a.reasons.join("; ") || "not enough evidence yet")} |`),
    "",
  ];
  return lines.join("\n");
}
