from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).parents[1] / "python" / "src"))

from agent import Config, fit, propose, splits  # noqa: E402
from sealbox import Client, Referee  # noqa: E402


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("slug")
    p.add_argument("--url", default=os.environ.get("SEALBOX_URL", "https://sealbox.sampark-bhol.workers.dev"))
    p.add_argument("--pool", type=int, default=30000)
    p.add_argument("--steps", type=int, default=40)
    p.add_argument("--horizon", type=int, default=10)
    p.add_argument("--seed", type=int, default=7)
    p.add_argument("--save", type=Path, required=True)
    args = p.parse_args()

    s = splits()
    labels = [str(int(v)) for v in s.y_sealed[: args.pool]]
    owner = Client(base_url=args.url)
    created = owner.create_project(
        os.environ["SEALBOX_ADMIN_KEY"],
        slug=args.slug,
        name="Covertype, spruce against lodgepole",
        kind="labels",
        isPublic=True,
        alpha=0.05,
        horizon=args.horizon,
        batch=128,
        cap=4096,
        labelMetric={"type": "accuracy"},
    )
    owner.token = created["ownerToken"]
    owner.seal(args.slug, labels, hashlib.sha256("\n".join(labels).encode()).hexdigest())
    agent = Client(base_url=args.url, token=owner.mint_token(args.slug, "agent", "live demo")["token"])
    args.save.write_text(json.dumps({"owner": owner.token, "agent": agent.token}))

    def preds(cfg: Config) -> list[int]:
        return [int(v) for v in fit(cfg).sealed[: args.pool]]

    def val(cfg: Config) -> float:
        return float((fit(cfg).val == s.y_val).mean())

    def truth(cfg: Config) -> float:
        return float((fit(cfg).truth == s.y_truth).mean())

    ref = Referee(agent, args.slug)
    incumbent = Config()
    ref.baseline(incumbent.label(), preds(incumbent))
    rng = random.Random(args.seed)
    committed = 0
    for step in range(args.steps):
        cand = propose(rng, incumbent)
        claim = val(cand) - val(incumbent)
        if claim <= 0:
            continue
        if committed == args.horizon or ref.client.summary(args.slug)["pool"]["unspent"] < 4096:
            break
        committed += 1
        verdict = ref.judge(cand.label(), preds(cand), claim=round(claim, 4))
        real = truth(cand) - truth(incumbent)
        print(f"{step:>2} {verdict.status:<7} claim {claim:+.4f} measured {verdict.effect:+.4f} real {real:+.4f} labels {verdict.samples}", flush=True)
        if verdict.kept:
            incumbent = cand
    print(json.dumps(owner.anchor(args.slug)))


if __name__ == "__main__":
    main()
