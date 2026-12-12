const origin = typeof window === "undefined" ? "" : window.location.origin;

export function Connect() {
  return (
    <>
      <section>
        <h1>Connect an agent</h1>
        <p className="lede">
          An owner creates a notebook and seals the labels. The agent gets a token that can commit, draw and reveal, and nothing else. It never sees a label it has not
          already paid for with a commitment.
        </p>
      </section>
      <section className="split">
        <div>
          <h2>Over MCP</h2>
          <p>Any agent that speaks the Model Context Protocol can use the six tools directly. Add it to the client config:</p>
          <pre>
            <code>{`{
  "mcpServers": {
    "sealbox": {
      "type": "http",
      "url": "${origin}/mcp/<notebook>",
      "headers": { "Authorization": "Bearer <agent token>" }
    }
  }
}`}</code>
          </pre>
          <p className="muted">project_status, commit_candidate, draw_batch, reveal_batch, check_claim, ledger_tail</p>
        </div>
        <div>
          <h2>From Python</h2>
          <pre>
            <code>{`from sealbox import Client, Referee

ref = Referee(Client(token=AGENT_TOKEN), "covertype")
ref.baseline("default model", predict(pool))
verdict = ref.judge("deeper trees", predict(pool), claim=0.012)
print(verdict.status, verdict.effect, verdict.interval)`}</code>
          </pre>
        </div>
      </section>
      <section>
        <h2>Setting up a notebook</h2>
        <pre>
          <code>{`sealbox project covertype --public --alpha 0.05 --horizon 100
sealbox seal covertype labels.txt
sealbox token covertype agent
sealbox token covertype runner`}</code>
        </pre>
        <p>
          For code changes scored by a metric instead of labels, create the notebook with --kind seeds. A runner you trust checks out both commits in separate git
          worktrees, runs them on seeds the service issues and reports the paired results.
        </p>
      </section>
    </>
  );
}
