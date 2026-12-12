# sealbox

Sealbox is an evaluation escrow for autonomous research agents. An agent that tunes models or code in a loop has to prove each change on labels it has never seen, and a change is kept only when the evidence clears a bar that controls false discoveries across the whole run, however long the loop goes on.

Live at https://sealbox.sampark-bhol.workers.dev

## Why

Agent loops in the style of AIDE, AlphaEvolve or autoresearch propose a change, score it on a fixed validation set and keep it if the number went up. Two things go wrong.

1. Noise. One noisy comparison per change keeps a lot of changes that do nothing. Jalaian and Dasari (NeurIPS 2026) measured single run acceptance keeping about half of changes that were neutral by construction, and fixed most of it with a sequential test.
2. Reuse. The same validation set is scored hundreds of times, so the loop slowly fits it. Dwork and colleagues showed how fast adaptive reuse breaks a holdout, and MLE bench style agents show the gap between validation and private leaderboard scores in practice.

A sequential test fixes the first problem but not the second. Sealbox fixes both by holding the labels itself, spending each one exactly once, and running the test across the whole sequence of candidates instead of one at a time.

## How a decision is made

1. **Commit.** The agent predicts the entire sealed pool and sends only the Merkle root of those predictions, plus the gain it claims. It cannot change a prediction after this point.
2. **Draw.** The service picks a batch of examples that no candidate has been scored on and marks them spent.
3. **Reveal.** The agent opens its predictions for that batch with Merkle proofs, and the predictions of the parent it is compared against. Anything that does not match a root is refused.
4. **Bet.** Each paired score difference updates a betting e process (Waudby Smith and Ramdas 2023, aGRAPA bets) and a predictable plug in empirical Bernstein confidence sequence for the true gain.
5. **Decide.** The candidate is kept when its e value clears the online e BH threshold (Xu and Ramdas 2024, Fischer and Ramdas 2024) and the confidence sequence sits above zero. It is dropped when the sequence falls to zero or its label allowance runs out. A kept candidate becomes the parent for everything after it.
6. **Anchor.** Every step is appended to a hash chained ledger, and the head is signed into the Sigstore Rekor transparency log every half hour.

The false keep rate across the run stays at or below alpha under arbitrary dependence between candidates, because e values remain valid under optional stopping and the online e BH rule is self consistent.

For code changes scored by a metric rather than labels, a project is created with kind `seeds`. A trusted runner checks out both commits in separate git worktrees, runs them on seeds issued by the service and reports paired results. The same test and ledger apply.

## Results

Covertype (spruce against lodgepole pine), a gradient boosting agent proposing one change at a time for 60 steps, three keep rules, each run with the same random seeds. Real gain is measured on 100,000 rows no rule ever touches.

| rule | keeps | false keeps | runs with a false keep | claimed gain | real gain | sealed labels per run |
|---|---|---|---|---|---|---|
| single run on reused validation | 71 | 7 | 5 of 10 | +6.51% | +5.47% | 0 |
| sequential test on reused validation | 23 | 0 | 0 of 10 | +4.16% | +3.73% | 0 |
| sealbox | 23 | 0 | 0 of 10 | +4.13% | +3.82% | 224,563 |

Ten runs per rule. Gains are per run averages over the baseline. The single run rule climbs furthest, but a tenth of what it keeps is no better on fresh data and it overstates its gain by a full point. Testing sequentially on the reused set removes the false keeps. Sealbox matches that, overstates the least, and does it without ever scoring a label twice, which is what keeps the guarantee honest when the loop runs much longer than 60 steps. The price is about 225,000 fresh labels per run.

Reproduce with

```
cd bench
python compare.py 10
```

The statistics are also checked directly. `service/test/stats.test.ts` runs simulated null candidates and confirms the crossing rate stays under alpha, the confidence sequence covers the true mean, power is above 0.9 for a real effect, and the run wide false keep rate holds.

## Using it

### Python

```
pip install "git+https://github.com/SamparkBhol/sealbox#subdirectory=python"
```

```python
from sealbox import Client, Referee

ref = Referee(Client(token=AGENT_TOKEN), "covertype")
ref.baseline("default model", predict(pool))
verdict = ref.judge("deeper trees", predict(pool), claim=0.012)
print(verdict.status, verdict.effect, verdict.interval)
```

The CLI covers the owner side.

```
sealbox project covertype --public --alpha 0.05 --horizon 100
sealbox seal covertype labels.txt
sealbox token covertype agent
sealbox judge covertype preds.txt --name "deeper trees" --parent incumbent.txt --claim 0.012
sealbox verify covertype
```

### MCP

Any MCP client can talk to a project directly with an agent token.

```json
{
  "mcpServers": {
    "sealbox": {
      "type": "http",
      "url": "https://sealbox.sampark-bhol.workers.dev/mcp/covertype",
      "headers": { "Authorization": "Bearer <agent token>" }
    }
  }
}
```

Tools are `project_status`, `commit_candidate`, `draw_batch`, `reveal_batch`, `check_claim` and `ledger_tail`.

## Architecture

```
            agent / MCP client          runner            browser
                    \                     |                  /
                     +------ Cloudflare Worker (Hono) ------+
                     | request id, access log, errors,      |
                     | token auth, rate limit, idempotency  |
                     +---------+-------------+--------------+
                               |             |
                   Gate DO (per token)   Registry DO (projects, tokens)
                               |
                     Vault DO (per project, SQLite)
                     sealed labels, candidates, betting state,
                     hash chained ledger, idempotency records
                               |
                     cron every 30 min  ->  Sigstore Rekor
```

Each project lives in its own Durable Object, which makes it the single writer for its pool and ledger, so the chain never forks. Draws walk a secret keyed permutation of the pool (a cycle walking Feistel network over SHA 256), so no label is drawn twice and a draw writes nothing per label. Tokens are stored as peppered SHA 256 hashes and scoped to owner, agent or runner. Every mutating route accepts an idempotency key, and replays return the stored response. The web notebook is served from the same Worker.

| route | scope | does |
|---|---|---|
| `POST /v1/projects` | admin | create a project, returns an owner token |
| `PATCH /v1/projects/:p` | owner | list or unlist a project |
| `POST /v1/projects/:p/tokens` | owner | mint an agent or runner token |
| `POST /v1/projects/:p/labels` | owner | seal labels in chunks, then `labels/close` |
| `POST /v1/projects/:p/candidates` | agent | commit a Merkle root and a claim |
| `POST /v1/projects/:p/candidates/:i/draw` | agent | draw fresh example ids |
| `POST /v1/projects/:p/candidates/:i/reveal` | agent | open predictions with proofs |
| `POST /v1/projects/:p/candidates/:i/seeds` | runner | issue fresh seeds |
| `POST /v1/projects/:p/candidates/:i/results` | runner | report paired seed results |
| `GET /v1/projects/:p/ledger` | owner | page through the ledger |
| `GET /v1/public/:slug` | none | summary of a public project |
| `GET /v1/public/:slug/ledger` | none | public ledger |
| `GET /v1/anchor-key` | none | the key that signs Rekor entries |

## Verifying a ledger

`sealbox verify <project>` downloads the ledger and checks it with nothing from the server taken on trust. It rehashes the chain from genesis, confirms no label was drawn twice, replays every evidence update from the revealed scores and recomputes each e value, threshold and decision, then fetches each anchor from Rekor and checks that the logged digest matches the head it claims. Rekor checked the signature against the published anchor key when it accepted the entry. The web notebook runs the chain and anchor check in the browser.

## Limits

* The sealed pool is assumed to be an iid sample of the distribution you care about. Sealbox controls false keeps relative to that pool, not to a shifted deployment.
* For seed projects the runner is trusted. A dishonest runner can report anything.
* The ledger is tamper evident, not tamper proof. The operator could rewrite history, but not without breaking either the chain or an anchor that is already public.
* Labels are spent for good, so a pool supports a finite number of decisions. A project tells you how many fresh labels remain.

## Layout

```
service/   Worker, Durable Objects, statistics, ledger, MCP
python/    client, referee loop, runner, offline verifier, CLI
web/       the notebook front end
bench/     covertype agent and the three rule comparison
```

Tests run with `npm test` in `service` and `pytest` in `python`.

## License

MIT
