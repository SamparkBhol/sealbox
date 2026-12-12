# sealbox

Sealbox decides whether a change should ship. A new prompt, a model, a training recipe, a feature behind a flag or a new reply template all raise the same question. Is this better than what runs today, and how soon can we know?

You give it the evidence your team already has. It keeps checking as the evidence arrives and answers ship, do not ship or not proven as soon as the evidence is strong enough. It never answers on a lucky streak, and anyone can check a verdict without trusting the server.

Live at https://sealbox.sampark-bhol.workers.dev, with a narrated two minute walkthrough on the home page.

[![Watch a support team take one change from a Jira issue to a signed verdict](web/public/media/walkthrough.jpg)](https://sealbox.sampark-bhol.workers.dev/#watch)

## Four kinds of evidence

**Test cases.** A suite of cases with reference answers is sealed. Each case is shown to the code under test once and scored on the server against a reference nobody on the team can read back, so nobody tunes to the test by accident.

**Benchmark runs.** Both versions run on the same seeds, issued by the service. Seed luck cancels out in the paired difference, and a two point gain stops being a coin toss.

**Live traffic.** Users are split by a feature flag that Sealbox owns, through OpenFeature. The rollout only widens while every guardrail holds.

**Reviews.** People pick between two unlabelled outputs in a blind queue, one key press each. An AI judge can take most of the pairs while a random sample of human picks corrects its bias.

## How a decision is made

1. A change names what runs today, up to five things to try, the main goal and the guardrails that must not break. A rule can be split by a field such as language, so a gain in English cannot hide a loss in Hindi.
2. Every piece of evidence is written to the change ledger the moment it lands, chained by hash to the entry before it.
3. Each rule keeps a betting e process (Waudby Smith and Ramdas 2023, aGRAPA bets) and a confidence sequence for the effect. Both stay valid at every look, so checking after each batch costs nothing.
4. A candidate ships when every rule clears the bar. It is rejected as soon as any rule clearly fails, and the change ends as not proven when its limits run out.
5. The bar comes from online e LOND over every change in a project, so the chance of shipping something that is no better stays under alpha however many changes the project decides. With several candidates the bar rises with their count.
6. The final verdict is signed as an in toto statement and recorded in the Sigstore Rekor log. It then reaches Jira, Teams, webhooks and the pipeline gate, and the feature flag moves.

Before a change starts, a planner estimates how many fresh cases it will need and warns when a guardrail is too tight for the limits to settle it.

## Why a bar matters

An agent proposed 60 changes to a forest cover classifier, ten times over, and each rule below decided which changes to keep. The real gain was then measured on 100,000 rows that no rule ever touched.

| rule | kept | kept but no better | runs with one | claimed gain | real gain |
|---|---|---|---|---|---|
| single run on a reused test set | 71 | 7 | 5 of 10 | +6.51% | +5.47% |
| sequential test on a reused test set | 23 | 0 | 0 of 10 | +4.16% | +3.73% |
| sealbox | 23 | 0 | 0 of 10 | +4.13% | +3.82% |

The single run climbs furthest, but a tenth of what it keeps is no better and it overstates its gain by a full point. A sequential test on the reused set removes the false keeps. Sealbox matches that while scoring each label only once, which is what keeps the guarantee honest when a loop runs far longer than 60 steps. The price is about 225,000 fresh labels per run.

```
cd bench
python compare.py 10
```

`service/test/stats.test.ts` checks the statistics directly. It runs simulated null candidates and confirms the crossing rate stays under alpha, the confidence sequence covers the true mean, and power is high for a real effect.

## Using it

### In the browser

Sign in with a passkey, create a workspace and a project, and propose a change. The form covers all four kinds of evidence and shows the same request as an API call. Reviewers work through the queue at `/w/<workspace>/review`, and anyone can check a verdict at `/verify`.

### Python

```
pip install "sealbox @ git+https://github.com/SamparkBhol/sealbox#subdirectory=python"
```

```python
from sealbox import Client, decide

client = Client("https://sealbox.sampark-bhol.workers.dev", key="sbx_...", workspace="acme")

change = client.create_change({
    "project": "support-bot",
    "title": "Answer the refund question first",
    "suite": "tickets",
    "baseline": {"name": "prompt v13"},
    "candidates": [{"name": "prompt v14"}],
    "metrics": [
        {"key": "correct", "label": "Correct", "source": "cases", "scorer": {"kind": "exact", "field": "intent"}},
        {"key": "fast", "label": "Latency", "source": "cases", "scorer": {"kind": "latency", "budgetMs": 2000}},
    ],
    "policy": {"primary": {"metric": "correct"}, "guardrails": [{"metric": "fast", "margin": 0.1}]},
})

view = decide(client, change, {"prompt v13": old_bot, "prompt v14": new_bot})
print(view["status"], [a["decision"] for a in view["arms"]])
```

`benchmark` does the same for seeded runs, and `sealbox.adapters` turns logs from Inspect, LM Evaluation Harness, promptfoo and JUnit into evidence.

### Command line and CI

```
export SEALBOX_URL=https://sealbox.sampark-bhol.workers.dev SEALBOX_WORKSPACE=acme SEALBOX_KEY=sbx_...
sealbox change create change.yaml
sealbox run chg_... bots:answer
sealbox gate --change chg_...
sealbox verify chg_...
```

`gate` exits 0 only when the change ships, so any pipeline can use it as a step. `verify` replays the ledger offline, recomputes every verdict and checks the signature.

### Cairn

```
sealbox cairn --project research --metric val_bpb --grep "val_bpb: ([0-9.]+)" --direction lower -- python train.py
```

Set this as the run command of a [Cairn](https://github.com/SamparkBhol/Cairn) loop. Sealbox runs the last commit and the new one on the same fresh seeds and reports the new number only when it wins, so Cairn reverts everything else.

### TypeScript and OpenFeature

```ts
import { OpenFeature } from "@openfeature/server-sdk";
import { Sealbox } from "@sealbox/sdk";
import { SealboxProvider } from "@sealbox/sdk/openfeature";

const sb = new Sealbox({ url: "https://sealbox.sampark-bhol.workers.dev", key: process.env.SEALBOX_KEY, workspace: "acme" });
await OpenFeature.setProviderAndWait(new SealboxProvider(sb));
```

Flag values come from the running change, and outcomes flow back to it in batches. Python and TypeScript bucket users the same way, so a user sees the same version from either side.

### Agents

The MCP server at `/mcp` lets an agent read changes, answer drawn cases, take review pairs and ask whether its own work should ship. The whole API is described at `/v1/openapi.json`.

## Where it plugs in

| place | what it does | where |
|---|---|---|
| Jira | the verdict lands on the issue and can move it | `integrations/jira` |
| Microsoft Teams | a card in the channel when something is decided | `integrations/teams` |
| Azure DevOps | a pipeline task that fails on do not ship | `integrations/azure-devops` |
| Salesforce | the verdict on any record, and reviews inside a Flow | `integrations/salesforce` |
| Google Sheets | rows become cases and verdicts come back into cells | `integrations/google-sheets` |
| Argo Rollouts and Flagger | promotion waits for the gate | `integrations/kubernetes` |
| OpenTelemetry | real conversations become test cases | `/v1/w/<workspace>/suites/<suite>/otlp/v1/traces` |
| Webhooks | signed CloudEvents for every decision | workspace settings |

## Run your own copy

Everything fits in the Cloudflare free plan. State lives in Durable Objects with SQLite storage, so there is no database to pay for.

```
cd web && npm install && npm run build
cd ../service && npm install
npx wrangler secret put MASTER_KEY
npx wrangler secret put TOKEN_PEPPER
npx wrangler secret put ADMIN_KEY
npx wrangler secret put ANCHOR_KEY
npx wrangler deploy
```

`MASTER_KEY` is 32 random bytes in hex and wraps the key of every suite and workspace. `TOKEN_PEPPER` is any long random string used to hash keys and sessions. `ADMIN_KEY` lets you create workspaces from the command line. `ANCHOR_KEY` is a P256 private key as a JWK and signs verdicts. Set `PUBLIC_URL` in `service/wrangler.jsonc` to your own address.

## Layout

```
service       the API, Durable Objects, statistics and ledger
web           the app and this site
python        client, runner, command line, adapters and offline verifier
sdk-ts        TypeScript client and OpenFeature provider
integrations  Jira, Teams, Azure DevOps, Salesforce, Google Sheets, Kubernetes
bench         the comparison above
```

Each part has its own tests. `npm test` in `service`, `sdk-ts` and `integrations`, and `pytest` in `python`.

## Licence

MIT
