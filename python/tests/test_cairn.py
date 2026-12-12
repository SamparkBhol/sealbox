import subprocess
import sys
from pathlib import Path

import pytest

from sealbox.adapters.cairn import Checkout, git, lines, measure, referee, spec

SCRIPT = """import os
gain = float(open("gain.txt").read())
seed = int(os.environ["SEALBOX_SEED"])
noise = ((seed * 2654435761) % 1000) / 1000 - 0.5
print("training...")
print(f"val_acc: {0.70 + gain + noise * 0.02:.5f}")
"""


def commit(repo: Path, gain: float, message: str) -> None:
    (repo / "gain.txt").write_text(str(gain))
    git(["add", "-A"], repo)
    git(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message], repo)


@pytest.fixture
def repo(tmp_path: Path) -> Path:
    git(["init", "-q"], tmp_path)
    (tmp_path / "train.py").write_text(SCRIPT)
    commit(tmp_path, 0.0, "baseline")
    commit(tmp_path, 0.03, "wider hidden layer")
    return tmp_path


class Referee:
    def __init__(self, verdict: str):
        self.verdict = verdict
        self.created = None
        self.reports = []

    def create_change(self, body):
        self.created = body
        return self.view("running")

    def view(self, status, decision="running"):
        return {
            "config": {"id": "chg_9", "metrics": self.created["metrics"]},
            "status": status,
            "arms": [{"arm": "baseline", "name": "b", "decision": "running"}, {"arm": "c1", "name": "c", "decision": decision, "verdict": {"reasons": ["shown that val_acc improves"]}}],
        }

    def seeds(self, change, count):
        return {"draw": "d1", "arms": ["baseline", "c1"], "seeds": list(range(len(self.reports) * count, (len(self.reports) + 1) * count))}

    def report_runs(self, change, draw, results):
        self.reports.append(results)
        return self.view("decided", self.verdict) if len(self.reports) >= 2 else self.view("running")


CMD = [sys.executable, "train.py"]
PATTERN = r"^val_acc: ([0-9.]+)$"


def test_measure_reads_the_last_match(repo: Path):
    assert 0.71 < measure(CMD, repo, 3, PATTERN, 30) < 0.75


def test_measure_fails_loudly(repo: Path):
    with pytest.raises(RuntimeError, match="no line matched"):
        measure(CMD, repo, 3, r"^loss: (.*)$", 30)


def test_checkout_gives_the_parent_and_cleans_up(repo: Path):
    parent = git(["rev-parse", "HEAD~1"], repo)
    with Checkout(repo, parent) as path:
        assert (path / "gain.txt").read_text() == "0.0"
    assert path.exists() is False
    assert "sealbox-base" not in git(["worktree", "list"], repo)


def test_referee_pairs_seeds_across_commits(repo: Path):
    r = Referee("ship")
    result = referee(r, repo, CMD, PATTERN, "net", "val_acc", scale=0.1, batch=4)
    assert r.created["baseline"]["ref"] == git(["rev-parse", "HEAD~1"], repo)
    assert r.created["title"] == "wider hidden layer"
    first = r.reports[0][0]["arms"]
    assert first["c1"]["val_acc"] - first["baseline"]["val_acc"] == pytest.approx(0.03, abs=1e-4)
    assert result["decision"] == "ship" and result["seeds"] == 8
    assert result["report"] == pytest.approx(result["candidate"])


def test_a_loss_reports_the_baseline_so_cairn_reverts(repo: Path):
    result = referee(Referee("reject"), repo, CMD, PATTERN, "net", "val_acc", scale=0.1, batch=4)
    assert result["report"] == pytest.approx(result["baseline"])
    out = lines(result, "val_acc", "https://sealbox.test", "lab")
    assert out[0] == "sealbox: do not ship"
    assert out[1] == "sealbox_change: https://sealbox.test/w/lab/c/chg_9"
    assert out[-1].startswith("val_acc: ")


def test_first_commit_has_nothing_to_compare(tmp_path: Path):
    git(["init", "-q"], tmp_path)
    (tmp_path / "train.py").write_text(SCRIPT)
    commit(tmp_path, 0.0, "start")
    result = referee(Referee("ship"), tmp_path, CMD, PATTERN, "net", "val_acc")
    assert result["decision"] == "baseline" and result["change"] is None


def test_spec_keys_are_valid():
    body = spec("p", "Val Acc@1", "higher", 0.1, ("a", "a" * 40), ("b", "b" * 40), "t", 8, 0.05)
    assert body["metrics"][0]["key"] == "val_acc_1"
    assert body["policy"]["maxClusters"] == 16
