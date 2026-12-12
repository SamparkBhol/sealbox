from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

from .client import DEFAULT_URL, Client, SealboxError
from .referee import Referee
from .runner import Job, evaluate
from .verify import verify


def _client(args: argparse.Namespace, public: bool = False) -> Client:
    token = None if public else (args.token or os.environ.get("SEALBOX_TOKEN"))
    return Client(token=token, base_url=args.url)


def _lines(path: str) -> list[str]:
    return [line.rstrip("\n\r") for line in Path(path).read_text().splitlines()]


def cmd_project(args: argparse.Namespace) -> dict:
    spec: dict = {"slug": args.slug, "name": args.name or args.slug, "kind": args.kind, "isPublic": args.public, "alpha": args.alpha, "horizon": args.horizon, "batch": args.batch, "cap": args.cap}
    if args.kind == "labels":
        spec["labelMetric"] = {"type": "accuracy"} if args.scale is None else {"type": "absolute_error", "scale": args.scale}
    else:
        spec["seedMetric"] = {"direction": args.direction, "low": args.low, "high": args.high}
    admin = args.admin_key or os.environ["SEALBOX_ADMIN_KEY"]
    return Client(base_url=args.url).create_project(admin, **spec)


def cmd_token(args: argparse.Namespace) -> dict:
    return _client(args).mint_token(args.project, args.scope, args.label)


def cmd_seal(args: argparse.Namespace) -> dict:
    labels = _lines(args.labels)
    digest = hashlib.sha256("\n".join(labels).encode()).hexdigest()
    return {"digest": digest, **_client(args).seal(args.project, labels, digest)}


def cmd_judge(args: argparse.Namespace) -> dict:
    client = _client(args)
    referee = Referee(client, args.project)
    preds = _lines(args.predictions)
    if args.baseline:
        return referee.baseline(args.name, preds).__dict__
    summary = client.summary(args.project)
    parent = summary["incumbent"]
    referee.adopt(parent, _lines(args.parent))
    return referee.judge(args.name, preds, claim=args.claim).__dict__


def cmd_run(args: argparse.Namespace) -> dict:
    job = Job.parse(args.command, args.metric, args.timeout)
    return evaluate(_client(args), args.project, args.index, Path(args.repo), args.candidate, args.parent, job)


def cmd_status(args: argparse.Namespace) -> dict:
    return _client(args).summary(args.project)


def cmd_verify(args: argparse.Namespace) -> dict:
    client = _client(args, public=args.public)
    entries = client.ledger(args.project, public=args.public)
    report = verify(entries, anchors=not args.skip_anchors)
    return {**report.__dict__, "ok": report.ok}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sealbox", description="Commit, judge and verify agent candidates against a sealed evaluation.")
    parser.add_argument("--url", default=os.environ.get("SEALBOX_URL", DEFAULT_URL))
    parser.add_argument("--token")
    sub = parser.add_subparsers(dest="command", required=True)

    p = sub.add_parser("project", help="create a project (admin key)")
    p.add_argument("slug")
    p.add_argument("--name")
    p.add_argument("--kind", choices=["labels", "seeds"], default="labels")
    p.add_argument("--public", action="store_true")
    p.add_argument("--alpha", type=float, default=0.05)
    p.add_argument("--horizon", type=int, default=100)
    p.add_argument("--batch", type=int, default=64)
    p.add_argument("--cap", type=int, default=2048)
    p.add_argument("--scale", type=float)
    p.add_argument("--direction", choices=["maximize", "minimize"], default="maximize")
    p.add_argument("--low", type=float, default=0.0)
    p.add_argument("--high", type=float, default=1.0)
    p.add_argument("--admin-key")
    p.set_defaults(fn=cmd_project)

    p = sub.add_parser("token", help="mint an agent or runner token (owner)")
    p.add_argument("project")
    p.add_argument("scope", choices=["agent", "runner"])
    p.add_argument("--label", default="cli")
    p.set_defaults(fn=cmd_token)

    p = sub.add_parser("seal", help="upload sealed labels, one per line (owner)")
    p.add_argument("project")
    p.add_argument("labels")
    p.set_defaults(fn=cmd_seal)

    p = sub.add_parser("judge", help="commit predictions and let the sealed pool decide (agent)")
    p.add_argument("project")
    p.add_argument("predictions")
    p.add_argument("--name", required=True)
    p.add_argument("--parent", help="predictions file of the current incumbent")
    p.add_argument("--claim", type=float)
    p.add_argument("--baseline", action="store_true")
    p.set_defaults(fn=cmd_judge)

    p = sub.add_parser("run", help="evaluate a committed code candidate on fresh seeds (runner)")
    p.add_argument("project")
    p.add_argument("index", type=int)
    p.add_argument("--repo", default=".")
    p.add_argument("--candidate", required=True)
    p.add_argument("--parent", required=True)
    p.add_argument("--command", required=True)
    p.add_argument("--metric", required=True)
    p.add_argument("--timeout", type=float, default=1800.0)
    p.set_defaults(fn=cmd_run)

    p = sub.add_parser("status", help="project summary")
    p.add_argument("project")
    p.set_defaults(fn=cmd_status)

    p = sub.add_parser("verify", help="recheck the ledger chain, every decision and the Rekor anchors")
    p.add_argument("project")
    p.add_argument("--public", action="store_true")
    p.add_argument("--skip-anchors", action="store_true")
    p.set_defaults(fn=cmd_verify)

    args = parser.parse_args(argv)
    try:
        result = args.fn(args)
    except SealboxError as err:
        print(json.dumps({"error": err.code, "message": str(err), "requestId": err.request_id}), file=sys.stderr)
        return 1
    print(json.dumps(result, indent=2, default=str))
    if args.command == "verify" and not result["ok"]:
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
