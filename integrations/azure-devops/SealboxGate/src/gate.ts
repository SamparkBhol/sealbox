import type { Gate, Settings } from "./types";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function readGate(s: Settings): Promise<Gate> {
  const url = new URL(`${s.url}/v1/w/${encodeURIComponent(s.workspace)}/gate`);
  for (const [k, v] of Object.entries(s.target)) url.searchParams.set(k, v);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { authorization: `Bearer ${s.key}`, accept: "application/json", "user-agent": "sealbox-azure-pipelines/0.4.0" } });
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(Math.min(1000 * 2 ** attempt, 10_000));
      continue;
    }
    const body = (await res.json().catch(() => ({}))) as Gate & { error?: { message?: string } };
    if (!res.ok) throw new Error(`Sealbox answered ${res.status}: ${body.error?.message ?? "no details"}`);
    return body;
  }
}

export async function awaitGate(s: Settings, read: (s: Settings) => Promise<Gate> = readGate): Promise<Gate> {
  const until = Date.now() + s.waitMs;
  let gate = await read(s);
  while (!gate.done && Date.now() + s.pollMs <= until) {
    await sleep(s.pollMs);
    gate = await read(s);
  }
  return gate;
}
