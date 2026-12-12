import json
import math
import random
from pathlib import Path

import pytest

from sealbox.canonical import js_number
from sealbox.merkle import Tree, verify
from sealbox.stats import Evidence, lond_threshold, online_ebh, to_unit, update
from sealbox.verify import link_hash

FIXTURES = json.loads((Path(__file__).parent / "fixtures.json").read_text())


def run(diffs, alpha=0.05):
    ev = Evidence()
    for d in diffs:
        ev = update(ev, to_unit(d), alpha)
    return ev


@pytest.mark.parametrize("case", FIXTURES["evidence"])
def test_matches_the_service_implementation(case):
    ev = run(case["diffs"])
    assert ev.e_value == pytest.approx(case["eValue"], rel=1e-12)
    low, high = ev.interval(0.05)
    assert low == pytest.approx(case["low"], rel=1e-12, abs=1e-12)
    assert high == pytest.approx(case["high"], rel=1e-12, abs=1e-12)


def test_numbers_serialise_like_javascript():
    for number, expected in zip(FIXTURES["numbers"], FIXTURES["json"]):
        assert js_number(number) == expected


def test_ledger_link_hash_matches():
    body = {"index": 3, "eValue": 2.5e21, "interval": {"low": -0.1, "high": 0.25}, "revealed": [{"id": 4, "candidate": 1, "parent": 0}]}
    assert link_hash("0" * 64, 7, "evidence.updated", "2026-12-12T00:00:00.000Z", body) == FIXTURES["link"]


def test_merkle_root_and_proofs_match():
    values = [str(i % 3) for i in range(13)]
    tree = Tree.build(values)
    assert tree.root == FIXTURES["root"]
    for i, v in enumerate(values):
        assert verify(tree.root, i, v, tree.proof(i))
    assert not verify(tree.root, 2, "9", tree.proof(2))


def test_null_candidates_rarely_cross():
    rng = random.Random(11)
    alpha, runs, crossed = 0.05, 1500, 0
    for _ in range(runs):
        ev = Evidence()
        for _ in range(300):
            u = rng.random()
            ev = update(ev, to_unit(1 if u < 0.05 else -1 if u < 0.10 else 0), alpha)
            if ev.e_value >= 1 / alpha:
                crossed += 1
                break
    assert crossed / runs <= alpha


def test_run_wide_rule_controls_false_keeps():
    rng = random.Random(3)
    alpha, horizon, runs, bad_runs = 0.1, 30, 200, 0
    for _ in range(runs):
        keeps = 0
        for index in range(1, horizon + 1):
            ev = Evidence()
            for _ in range(200):
                u = rng.random()
                ev = update(ev, to_unit(1 if u < 0.05 else -1 if u < 0.10 else 0), alpha)
                if ev.e_value >= lond_threshold(alpha, index, horizon, keeps):
                    keeps += 1
                    break
        bad_runs += keeps > 0
    assert bad_runs / runs <= alpha


def test_online_ebh_is_a_superset_of_lond():
    rng = random.Random(5)
    for _ in range(100):
        tested = [(i, rng.uniform(400, 4000) if rng.random() < 0.3 else rng.uniform(0, 3)) for i in range(1, 31)]
        lond = set()
        for i, e in tested:
            if e >= lond_threshold(0.1, i, 30, len([k for k in lond if k < i])):
                lond.add(i)
        assert lond <= online_ebh(tested, 0.1, 30)


def test_threshold_is_infinite_past_the_horizon():
    assert math.isinf(lond_threshold(0.05, 101, 100, 0))


def test_reused_labels_are_reported():
    from sealbox.verify import Report, check_draws

    report = Report()
    check_draws([{"kind": "labels.drawn", "body": {"items": [1, 2, 3]}}, {"kind": "labels.drawn", "body": {"items": [4, 2]}}], report)
    assert report.labels_drawn == 4
    assert report.reused_labels == [2]
    assert not report.ok
