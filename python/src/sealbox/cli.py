from __future__ import annotations

import argparse
import importlib
import json
import os
import sys
from pathlib import Path
from typing import Any

from .adapters import junit, markdown
from .adapters.cairn import lines, referee
from .client import DEFAULT_URL, Client
from .files import load_spec, read_cases
from .http import SealboxError
from .runner import benchmark, decide
from .verify import verify


def _client(args: argparse.Namespace, need_workspace: bool = True) -> Client:
    if need_workspace and not args.workspace:
        raise SystemExit("set SEALBOX_WORKSPACE or pass --workspace")
    return Client(args.url, args.key, args.workspace)


def _out(value: Any) -> None:
    print(json.dumps(value, indent=2, default=str))


def _callable(target: str) -> Any:
    module, _, name = target.partition(":")
    if not name:
        raise SystemExit("point at a function as module:function")
    sys.path.insert(0, os.getcwd())
    obj: Any = importlib.import_module(module)
    for part in name.split("."):
        obj = getattr(obj, part)
    return obj


def cmd_login(args: argparse.Namespace) -> int:
    info = _client(args).info()
    role = info.get("role") or "key"
    print(f"# {info['workspace']['name']} as {role}, scopes {', '.join(info.get('scopes', []))}", file=sys.stderr)
    if args.shell == "powershell":
        print(f"$env:SEALBOX_URL = '{args.url}'\n$env:SEALBOX_WORKSPACE = '{args.workspace}'\n$env:SEALBOX_KEY = '{args.key}'")
    else:
        print(f"export SEALBOX_URL='{args.url}'\nexport SEALBOX_WORKSPACE='{args.workspace}'\nexport SEALBOX_KEY='{args.key}'")
    return 0


def cmd_projects(args: argparse.Namespace) -> int:
    c = _client(args)
    if args.action == "create":
        _out(c.create_project(args.slug, args.name, public=args.public, horizon=args.horizon))
    elif args.action == "show":
        _out(c.project(args.slug))
    else:
        for p in c.projects():
            print(f"{p['slug']:<28} {p['name']}")
    return 0


def cmd_suites(args: argparse.Namespace) -> int:
    c = _client(args)
    if args.action == "create":
        _out(c.create_suite(args.slug, args.name, mode=args.mode))
    elif args.action == "add-cases":
        cases = read_cases(args.file, args.input_field, args.reference_field, args.cluster_field, args.tags_field)
        res = c.add_cases(args.slug, cases)
        if args.seal:
            res["sealed"] = c.seal(args.slug)
        _out(res)
    elif args.action == "seal":
        _out(c.seal(args.slug))
    elif args.action == "show":
        _out(c.suite(args.slug))
    else:
        for s in c.suites():
            print(f"{s['config']['slug']:<28} {s['config']['mode']:<7} {s['unspentClusters']} of {s['clusters']} clusters unused")
    return 0


def cmd_change(args: argparse.Namespace) -> int:
    c = _client(args)
    if args.action == "create":
        view = c.create_change(load_spec(args.target))
        print(view["config"]["id"])
    elif args.action == "stop":
        _out(c.stop(args.target))
    else:
        _out(c.change(args.target))
    return 0


def _progress(view: dict, rounds: int) -> None:
    bits = []
    for a in view["arms"]:
        if a["arm"] == "baseline" or not a.get("verdict"):
            continue
        rule = a["verdict"]["rules"][0]
        bits.append(f"{a['name']}: {a['decision']} n={rule['n']} e={rule['eValue']:.3g}")
    print(f"round {rounds}  " + "  ".join(bits), file=sys.stderr)


def cmd_run(args: argparse.Namespace) -> int:
    c = _client(args)
    fn = _callable(args.function)
    view = c.change(args.change)
    kind = args.kind or ("runs" if all(m["source"] == "runs" for m in view["config"]["metrics"] if m["source"] in ("runs", "cases")) else "cases")
    quiet = None if args.quiet else _progress
    try:
        if kind == "runs":
            view = benchmark(c, view, fn, count=args.batch, max_rounds=args.max_rounds, workers=args.workers, on_round=quiet)
        else:
            judge = _callable(args.judge) if args.judge else None
            view = decide(c, view, fn, batch=args.batch, max_rounds=args.max_rounds, judge=judge, workers=args.workers, on_round=quiet)
    except SealboxError as err:
        if err.code != "pool_exhausted":
            raise
        print(f"{view['config']['suite']} has no unused cases left. Add fresh cases, seal them and run again.", file=sys.stderr)
        return 1
    print(view["status"])
    return 0


def cmd_gate(args: argparse.Namespace) -> int:
    c = _client(args)
    gate = c.gate(change=args.change, jira=args.jira)
    text = markdown(gate, c.change(gate["change"]) if args.details else None)
    print(text, end="")
    if args.markdown:
        Path(args.markdown).write_text(text, encoding="utf-8")
    if args.junit:
        Path(args.junit).write_text(junit(gate), encoding="utf-8")
    return 0 if gate["ship"] else 1


def cmd_verify(args: argparse.Namespace) -> int:
    if args.ledger:
        entries = json.loads(Path(args.ledger).read_text(encoding="utf-8"))
        entries = entries.get("entries", entries) if isinstance(entries, dict) else entries
        att = json.loads(Path(args.attestation).read_text(encoding="utf-8")) if args.attestation else None
    elif args.public:
        c = _client(args, need_workspace=False)
        entries, att = c.public_ledger(args.public, args.change), c.public_attestation(args.public, args.change)
    else:
        c = _client(args)
        entries, att = c.ledger(args.change), c.attestation(args.change)
    trusted = Path(args.trusted_key).read_text(encoding="utf-8") if args.trusted_key else None
    report = verify(entries, att, trusted, rekor=args.rekor)
    _out({**report.__dict__, "ok": report.ok})
    return 0 if report.ok else 2


def cmd_flags(args: argparse.Namespace) -> int:
    for f in _client(args).flags():
        split = "  ".join(f"{arm} {w:.0%}" for arm, w in sorted(f["weights"].items()))
        print(f"{f['key']:<28} {split}")
    return 0


def cmd_cairn(args: argparse.Namespace) -> int:
    command = [c for c in args.cmd if c != "--"]
    if not command:
        raise SystemExit("put the experiment command after --")
    result = referee(
        _client(args),
        Path.cwd(),
        command,
        args.grep,
        args.project,
        args.metric,
        direction=args.direction,
        scale=args.scale,
        max_seeds=args.max_seeds,
        batch=args.batch,
        timeout=args.timeout,
        alpha=args.alpha,
    )
    print("\n".join(lines(result, args.metric, args.url, args.workspace)))
    return 0


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="sealbox", description="Decide whether a change is better, from your terminal or CI.")
    p.add_argument("--url", default=os.environ.get("SEALBOX_URL", DEFAULT_URL))
    p.add_argument("--key", default=os.environ.get("SEALBOX_KEY"))
    p.add_argument("--workspace", "-w", default=os.environ.get("SEALBOX_WORKSPACE"))
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("login", help="check a key and print the environment lines that use it")
    s.add_argument("--shell", choices=["sh", "powershell"], default="powershell" if os.name == "nt" else "sh")
    s.set_defaults(fn=cmd_login)

    s = sub.add_parser("projects", help="list, show or create projects")
    s.add_argument("action", nargs="?", choices=["list", "show", "create"], default="list")
    s.add_argument("slug", nargs="?")
    s.add_argument("--name")
    s.add_argument("--public", action="store_true")
    s.add_argument("--horizon", type=int, default=200)
    s.set_defaults(fn=cmd_projects)

    s = sub.add_parser("suites", help="list, show, create, fill and seal suites")
    s.add_argument("action", nargs="?", choices=["list", "show", "create", "add-cases", "seal"], default="list")
    s.add_argument("slug", nargs="?")
    s.add_argument("file", nargs="?")
    s.add_argument("--name")
    s.add_argument("--mode", choices=["sealed", "open"], default="sealed")
    s.add_argument("--input-field")
    s.add_argument("--reference-field")
    s.add_argument("--cluster-field")
    s.add_argument("--tags-field")
    s.add_argument("--seal", action="store_true")
    s.set_defaults(fn=cmd_suites)

    s = sub.add_parser("change", help="create a change from a json or yaml file, show or stop one")
    s.add_argument("action", choices=["create", "show", "stop"])
    s.add_argument("target", help="spec file for create, change id otherwise")
    s.set_defaults(fn=cmd_change)

    s = sub.add_parser("run", help="answer cases or run seeds with your function until the change is decided")
    s.add_argument("change")
    s.add_argument("function", help="module:function taking (input, arm) for cases or (seed, arm) for runs")
    s.add_argument("--kind", choices=["cases", "runs"])
    s.add_argument("--judge", help="module:function taking (input, candidate, baseline, metric)")
    s.add_argument("--batch", type=int, default=32)
    s.add_argument("--max-rounds", type=int)
    s.add_argument("--workers", type=int, default=1)
    s.add_argument("--quiet", action="store_true")
    s.set_defaults(fn=cmd_run)

    s = sub.add_parser("gate", help="exit 0 when the change ships, 1 otherwise")
    g = s.add_mutually_exclusive_group(required=True)
    g.add_argument("--change")
    g.add_argument("--jira")
    s.add_argument("--junit")
    s.add_argument("--markdown")
    s.add_argument("--details", action="store_true")
    s.set_defaults(fn=cmd_gate)

    s = sub.add_parser("verify", help="replay a change ledger and check its signed verdict")
    s.add_argument("change", nargs="?")
    s.add_argument("--public", metavar="WORKSPACE")
    s.add_argument("--ledger")
    s.add_argument("--attestation")
    s.add_argument("--trusted-key")
    s.add_argument("--rekor", action="store_true")
    s.set_defaults(fn=cmd_verify)

    s = sub.add_parser("cairn", help="referee one Cairn experiment on paired seeds; use it as Cairn's run_command")
    s.add_argument("--project", required=True)
    s.add_argument("--metric", required=True, help="name printed for Cairn's grep_pattern")
    s.add_argument("--grep", required=True, help="regex with one group that finds the number in your script's output")
    s.add_argument("--direction", choices=["higher", "lower"], default="higher")
    s.add_argument("--scale", type=float, default=1.0, help="a meaningful swing of the metric")
    s.add_argument("--max-seeds", type=int, default=32)
    s.add_argument("--batch", type=int, default=8)
    s.add_argument("--timeout", type=float, default=600)
    s.add_argument("--alpha", type=float, default=0.05)
    s.add_argument("cmd", nargs=argparse.REMAINDER)
    s.set_defaults(fn=cmd_cairn)

    s = sub.add_parser("flags", help="current traffic split of every flag")
    s.set_defaults(fn=cmd_flags)
    return p


def main(argv: list[str] | None = None) -> int:
    args = parser().parse_args(argv)
    try:
        return args.fn(args)
    except SealboxError as err:
        print(json.dumps({"error": err.code, "message": err.text, "status": err.status, "requestId": err.request_id}), file=sys.stderr)
        return 3


if __name__ == "__main__":
    sys.exit(main())
