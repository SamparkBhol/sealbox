import * as fs from "fs";
import * as path from "path";
import * as tl from "azure-pipelines-task-lib/task";
import { decide } from "./decide";
import { awaitGate } from "./gate";
import { settings } from "./inputs";
import { summary } from "./summary";

async function run(): Promise<void> {
  tl.setResourcePath(path.join(__dirname, "..", "..", "task.json"));
  try {
    const s = settings();
    const gate = await awaitGate(s);
    tl.setVariable("SEALBOX_VERDICT", gate.verdict, false, true);
    tl.setVariable("SEALBOX_SHIP", String(gate.ship), false, true);
    tl.setVariable("SEALBOX_CHANGE", gate.change, false, true);
    tl.setVariable("SEALBOX_URL", gate.url, false, true);
    const file = path.join(tl.getVariable("Agent.TempDirectory") ?? process.cwd(), `sealbox-${gate.change}.md`);
    fs.writeFileSync(file, summary(gate));
    tl.uploadSummary(file);
    for (const arm of gate.arms) console.log(`${arm.arm} (${arm.name}): ${arm.decision}${arm.reasons.length ? ` because ${arm.reasons.join("; ")}` : ""}`);
    const outcome = decide(gate, s.failOn);
    tl.setResult(tl.TaskResult[outcome.result], outcome.message);
  } catch (err) {
    tl.setResult(tl.TaskResult.Failed, err instanceof Error ? err.message : String(err));
  }
}

void run();
