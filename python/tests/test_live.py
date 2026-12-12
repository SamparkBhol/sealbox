import os
import random

import pytest

from sealbox import Client, benchmark, decide, verify

pytestmark = pytest.mark.live

URL = os.environ.get("SEALBOX_URL")
ADMIN = os.environ.get("SEALBOX_ADMIN_KEY")


@pytest.fixture
def client():
    if not URL or not ADMIN:
        pytest.skip("set SEALBOX_URL and SEALBOX_ADMIN_KEY")
    c = Client(URL)
    c.provision(ADMIN, "Live check", f"live-{random.randrange(10**8)}", "pytest")
    c.create_project("bot", horizon=10)
    return c


def test_cases_decide_gate_and_verify(client):
    rng = random.Random(1)
    client.create_suite("qa")
    client.add_cases("qa", [{"input": {"q": i}, "reference": {"a": i % 4}, "cluster": f"k{i // 2}"} for i in range(400)])
    client.seal("qa")
    view = client.create_change({
        "project": "bot", "title": "live", "suite": "qa", "baseline": {"name": "old"}, "candidates": [{"name": "new"}],
        "metrics": [{"key": "ok", "label": "ok", "source": "cases", "scorer": {"kind": "exact", "field": "a"}}],
        "policy": {"primary": {"metric": "ok"}},
    })
    view = decide(client, view, lambda item, arm: {"a": item["q"] % 4 if rng.random() < (0.9 if arm == "c1" else 0.5) else -1}, batch=32)
    assert view["status"] == "decided"
    gate = client.gate(change=view["config"]["id"])
    assert gate["ship"]
    report = verify(client.ledger(gate["change"]), client.attestation(gate["change"]), client.anchor_key())
    assert report.ok and report.arms_checked == 1 and report.signature == "valid"


def test_runs_reject_a_regression(client):
    view = client.create_change({
        "project": "bot", "title": "live runs", "baseline": {"name": "a"}, "candidates": [{"name": "b"}],
        "metrics": [{"key": "acc", "label": "acc", "source": "runs", "direction": "higher", "scale": 0.1}],
        "policy": {"primary": {"metric": "acc"}},
    })
    rng = random.Random(2)
    view = benchmark(client, view, lambda seed, arm: {"acc": 0.8 - (0.03 if arm == "c1" else 0) + rng.uniform(-0.01, 0.01)}, count=16)
    assert view["arms"][1]["decision"] == "reject"
    assert verify(client.ledger(view["config"]["id"])).ok
