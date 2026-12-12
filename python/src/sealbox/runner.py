from __future__ import annotations

import os
import re
import shlex
import shutil
import signal
import subprocess
import tempfile
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Iterator

from .client import Client


class RunFailed(Exception):
    pass


@dataclass(frozen=True)
class Job:
    command: list[str]
    metric: re.Pattern[str]
    timeout: float = 1800.0

    @classmethod
    def parse(cls, command: str, metric: str, timeout: float = 1800.0) -> "Job":
        pattern = re.compile(metric, re.MULTILINE)
        if pattern.groups < 1:
            raise ValueError("the metric pattern needs one capture group around the number")
        return cls(shlex.split(command), pattern, timeout)


def _git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True, text=True).stdout.strip()


@contextmanager
def worktree(repo: Path, ref: str) -> Iterator[Path]:
    sha = _git(repo, "rev-parse", "--verify", f"{ref}^{{commit}}")
    path = Path(tempfile.mkdtemp(prefix=f"sealbox-{sha[:8]}-"))
    shutil.rmtree(path)
    _git(repo, "worktree", "add", "--detach", str(path), sha)
    try:
        yield path
    finally:
        try:
            _git(repo, "worktree", "remove", "--force", str(path))
        except subprocess.CalledProcessError:
            shutil.rmtree(path, ignore_errors=True)
            _git(repo, "worktree", "prune")


def run_once(job: Job, cwd: Path, seed: int) -> float:
    env = {**os.environ, "SEALBOX_SEED": str(seed), "PYTHONHASHSEED": str(seed)}
    kwargs: dict = {"cwd": cwd, "env": env, "stdout": subprocess.PIPE, "stderr": subprocess.STDOUT, "text": True}
    if os.name == "posix":
        kwargs["start_new_session"] = True
    else:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    proc = subprocess.Popen(job.command, **kwargs)
    try:
        out, _ = proc.communicate(timeout=job.timeout)
    except subprocess.TimeoutExpired:
        if os.name == "posix":
            os.killpg(proc.pid, signal.SIGKILL)
        else:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], capture_output=True)
        proc.wait()
        raise RunFailed(f"seed {seed} timed out after {job.timeout:.0f}s")
    if proc.returncode != 0:
        raise RunFailed(f"seed {seed} exited with {proc.returncode}: {out[-400:]}")
    matches = job.metric.findall(out)
    if not matches:
        raise RunFailed(f"seed {seed} printed no metric matching {job.metric.pattern!r}")
    last = matches[-1]
    return float(last[0] if isinstance(last, tuple) else last)


def evaluate(client: Client, project: str, index: int, repo: Path, candidate_ref: str, parent_ref: str, job: Job) -> dict:
    view = client.candidate(project, index)
    with worktree(repo, candidate_ref) as cand_dir, worktree(repo, parent_ref) as parent_dir:
        while view["status"] == "open":
            seeds = client.seeds(project, index)["seeds"]
            results = [{"seed": s, "candidate": run_once(job, cand_dir, s), "parent": run_once(job, parent_dir, s)} for s in seeds]
            view = client.results(project, index, results)
    return view
