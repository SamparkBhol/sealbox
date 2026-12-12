import * as os from "os";
import * as path from "path";
import { TaskMockRunner } from "azure-pipelines-task-lib/mock-run";

const fixture = JSON.parse(process.env.SEALBOX_FIXTURE ?? "{}");
const tmr = new TaskMockRunner(path.join(__dirname, "..", "src", "index.js"));
for (const [k, v] of Object.entries(fixture.inputs ?? {})) tmr.setInput(k, String(v));
for (const [k, v] of Object.entries(fixture.env ?? {})) process.env[k] = String(v);
process.env.AGENT_TEMPDIRECTORY = os.tmpdir();
if (fixture.gate || fixture.error) {
  tmr.registerMock("./gate", {
    awaitGate: async () => {
      if (fixture.error) throw new Error(fixture.error);
      return fixture.gate;
    },
  });
}
tmr.run();
