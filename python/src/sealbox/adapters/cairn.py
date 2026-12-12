from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
from collections.abc import Sequence
from pathlib import Path
from statistics import fmean
from typing import Any

from ..runner import benchmark

WORDS = {"ship": "ship", "reject": "do not ship", "hold": "not proven", "running": "still deciding"}


def git(args: Sequence[str], cwd: Path) -> str:
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout.strip()


class Checkout:
    def __init__(self, repo: Path, ref: str):
        self.repo = repo
        self.ref = ref
        self.path: Path | None = None

    def __enter__(self) -> Path:
        self.path = Path(tempfile.mkdtemp(prefix="sealbox-base-"))
        self.path.rmdir()
        git(["worktree", "add", "-q", "--detach", str(self.path), self.ref], self.repo)
        return self.path

    def __exit__(self, *exc: Any) -> None:
        if self.path is None:
            return
        try:
            git(["worktree", "remove", "--force", str(self.path)], self.repo)
        except subprocess.CalledProcessError:
            shutil.rmtree(self.path, ignore_errors=True)


def measure(command: Sequence[str], cwd: Path, seed: int, pattern: str, timeout: float) -> float:
    env = {**os.environ, "SEALBOX_SEED": str(seed), "SEED": str(seed)}
    done = subprocess.run(list(command), cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)
    if done.returncode != 0:
        raise RuntimeError(f"{command[0]} exited {done.returncode} on seed {seed}: {done.stderr[-400:].strip()}")
    found = re.findall(pattern, done.stdout, re.MULTILINE)
    if not found:
        raise RuntimeError(f"no line matched {pattern!r} on seed {seed}")
    value = found[-1]
    return float(value[0] if isinstance(value, tuple) else value)


def spec(project: str, metric: str, direction: str, scale: float, base: tuple[str, str], cand: tuple[str, str], title: str, max_seeds: int, alpha: float) -> dict:
    key = re.sub(r"[^a-z0-9_]+", "_", metric.lower()).strip("_")[:32] or "metric"
    if not key[0].isalpha():
        key = f"m_{key}"[:32]
    return {
        "project": project,
        "title": title[:160] or cand[0],
        "baseline": {"name": base[0], "ref": base[1]},
        "candidates": [{"name": cand[0], "ref": cand[1]}],
        "metrics": [{"key": key, "label": metric, "source": "runs", "direction": direction, "scale": scale}],
        "policy": {"alpha": alpha, "primary": {"metric": key}, "maxClusters": max(16, max_seeds)},
    }


def referee(
    client: Any,
    repo: Path,
    command: Sequence[str],
    pattern: str,
    project: str,
    metric: str,
    direction: str = "higher",
    scale: float = 1.0,
    max_seeds: int = 32,
    batch: int = 8,
    timeout: float = 600,
    alpha: float = 0.05,
) -> dict:
    repo = Path(repo)
    head = git(["rev-parse", "HEAD"], repo)
    try:
        parent = git(["rev-parse", "HEAD~1"], repo)
    except subprocess.CalledProcessError:
        return {"decision": "baseline", "change": None, "report": measure(command, repo, 0, pattern, timeout)}
    title = git(["log", "-1", "--format=%s"], repo)
    view = client.create_change(spec(project, metric, direction, scale, (parent[:7], parent), (head[:7], head), title, max_seeds, alpha))
    seen: dict[str, list[float]] = {"baseline": [], "c1": []}
    with Checkout(repo, parent) as base:

        def run(seed: int, arm: str) -> dict[str, float]:
            value = measure(command, base if arm == "baseline" else repo, seed, pattern, timeout)
            seen.setdefault(arm, []).append(value)
            return {view["config"]["metrics"][0]["key"]: value}

        view = benchmark(client, view, run, count=batch)
    arm = next(a for a in view["arms"] if a["arm"] != "baseline")
    cand = fmean(seen["c1"]) if seen["c1"] else float("nan")
    old = fmean(seen["baseline"]) if seen["baseline"] else float("nan")
    return {
        "decision": arm["decision"],
        "change": view["config"]["id"],
        "reasons": (arm.get("verdict") or {}).get("reasons", []),
        "candidate": cand,
        "baseline": old,
        "seeds": len(seen["c1"]),
        "report": cand if arm["decision"] == "ship" else old,
    }


def lines(result: dict, metric: str, url: str, workspace: str) -> list[str]:
    out = [f"sealbox: {WORDS.get(result['decision'], result['decision'])}"]
    if result.get("change"):
        out.append(f"sealbox_change: {url.rstrip('/')}/w/{workspace}/c/{result['change']}")
        out.append(f"sealbox_seeds: {result['seeds']}")
        out.extend(f"sealbox_reason: {r}" for r in result.get("reasons", []))
    out.append(f"{metric}: {result['report']:.6g}")
    return out
