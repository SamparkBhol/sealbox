from __future__ import annotations

import json
import random
import sys
import time
from dataclasses import asdict, dataclass, field
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[1] / "python" / "src"))

from agent import Config, fit, propose, splits  # noqa: E402
from sealbox.stats import confidence_sequence, e_value, initial_state, lond_threshold, mean_effect, observe  # noqa: E402

ALPHA = 0.05
STEPS = 60
BATCH = 128
CAP = 4096
OUT = Path(__file__).parent / "out"


@dataclass
class Trace:
    rule: str
    replication: int
    keeps: list[dict] = field(default_factory=list)
    claimed: float = 0.0
    real: float = 0.0
    false_keeps: int = 0
    labels_spent: int = 0


def accuracy(pred: np.ndarray, truth: np.ndarray) -> float:
    return float((pred == truth).mean())


def naive(cand, inc, s, state) -> tuple[bool, float]:
    gain = accuracy(cand.val, s.y_val) - accuracy(inc.val, s.y_val)
    return gain > 0, gain


def sequential(cand, inc, s, state) -> tuple[bool, float]:
    diffs = (cand.val == s.y_val).astype(int) - (inc.val == s.y_val).astype(int)
    order = state["rng"].permutation(len(diffs))
    ev = initial_state()
    for d in diffs[order]:
        ev = observe(ev, float(d), ALPHA)
        if e_value(ev) >= 1 / ALPHA:
            return True, float(diffs.mean())
    return False, float(diffs.mean())


def sealed(cand, inc, s, state) -> tuple[bool, float]:
    index = state["index"] = state["index"] + 1
    threshold = lond_threshold(ALPHA, index, STEPS, state["keeps"])
    ev = initial_state()
    while ev.n < CAP:
        unspent = np.flatnonzero(~state["spent"])
        draw = state["rng"].choice(unspent, size=BATCH, replace=False)
        state["spent"][draw] = True
        state["labels"] += BATCH
        for i in sorted(draw):
            d = int(cand.sealed[i] == s.y_sealed[i]) - int(inc.sealed[i] == s.y_sealed[i])
            ev = observe(ev, float(d), ALPHA)
        low, high = confidence_sequence(ev, ALPHA)
        if e_value(ev) >= threshold and low > 0:
            state["keeps"] += 1
            return True, mean_effect(ev)
        if high <= 0:
            break
    return False, mean_effect(ev)


RULES = {"single run on reused validation": naive, "sequential test on reused validation": sequential, "sealbox": sealed}


def replicate(rule: str, rep: int) -> Trace:
    s = splits()
    rng = random.Random(1000 + rep)
    state = {"rng": np.random.default_rng(rep), "index": 0, "keeps": 0, "spent": np.zeros(len(s.y_sealed), dtype=bool), "labels": 0}
    incumbent = fit(Config())
    base_truth = accuracy(incumbent.truth, s.y_truth)
    trace = Trace(rule, rep)
    for step in range(STEPS):
        candidate = fit(propose(rng, incumbent.config))
        keep, measured = RULES[rule](candidate, incumbent, s, state)
        if not keep:
            continue
        val_gain = accuracy(candidate.val, s.y_val) - accuracy(incumbent.val, s.y_val)
        true_gain = accuracy(candidate.truth, s.y_truth) - accuracy(incumbent.truth, s.y_truth)
        trace.keeps.append({"step": step, "config": candidate.config.label(), "claimed": val_gain, "measured": measured, "true": true_gain})
        trace.claimed += val_gain
        trace.false_keeps += true_gain <= 0
        incumbent = candidate
    trace.real = accuracy(incumbent.truth, s.y_truth) - base_truth
    trace.labels_spent = state["labels"]
    return trace


def main(reps: int) -> None:
    OUT.mkdir(exist_ok=True)
    started = time.time()
    traces = []
    for rep in range(reps):
        for rule in RULES:
            traces.append(replicate(rule, rep))
        print(f"replication {rep + 1}/{reps} done after {time.time() - started:.0f}s", flush=True)
    summary = {}
    for rule in RULES:
        ts = [t for t in traces if t.rule == rule]
        keeps = sum(len(t.keeps) for t in ts)
        summary[rule] = {
            "replications": len(ts),
            "keeps": keeps,
            "false_keeps": sum(t.false_keeps for t in ts),
            "runs_with_a_false_keep": sum(t.false_keeps > 0 for t in ts),
            "mean_claimed_gain": float(np.mean([t.claimed for t in ts])),
            "mean_real_gain": float(np.mean([t.real for t in ts])),
            "mean_labels_spent": float(np.mean([t.labels_spent for t in ts])),
        }
    (OUT / "results.json").write_text(json.dumps({"alpha": ALPHA, "steps": STEPS, "summary": summary, "traces": [asdict(t) for t in traces]}, indent=1))
    print(json.dumps(summary, indent=1))


if __name__ == "__main__":
    main(int(sys.argv[1]) if len(sys.argv) > 1 else 10)
