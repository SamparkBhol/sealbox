import math

import pytest

from conftest import fixture
from sealbox.canonical import canonical, js_number, stringify
from sealbox.merkle import Tree, verify
from sealbox.stats import Policy, Rule, State, advance, confidence_sequence, decide, e_value, initial_state, lond_threshold, mean_effect, observe, online_ebh, start
from sealbox.verify import link_hash

FX = fixture("stats.json")


@pytest.mark.parametrize("case", FX["betting"], ids=lambda c: f"{c['lo']}..{c['hi']} null {c['nullMean']} a {c['alpha']}")
def test_betting_matches_the_service(case):
    st = initial_state(case["nullMean"], case["lo"], case["hi"])
    marks = {t["n"]: t for t in case["trace"]}
    for i, v in enumerate(case["values"], 1):
        st = observe(st, v, case["alpha"])
        if i in marks:
            t = marks[i]
            assert e_value(st) == pytest.approx(t["eValue"], rel=1e-11)
            low, high = confidence_sequence(st, case["alpha"])
            assert low == pytest.approx(t["interval"]["low"], rel=1e-11, abs=1e-12)
            assert high == pytest.approx(t["interval"]["high"], rel=1e-11, abs=1e-12)
            assert mean_effect(st) == pytest.approx(t["effect"], rel=1e-11, abs=1e-12)
    assert st.n == case["state"]["n"]
    assert st.log_capital == pytest.approx(case["state"]["logCapital"], rel=1e-11, abs=1e-12)


def _policy(raw):
    rule = lambda r: Rule(r["key"], r["metric"], r["test"], r["margin"], r.get("slice"))
    return Policy(raw["alpha"], rule(raw["primary"]), tuple(rule(g) for g in raw["guardrails"]), raw["maxClusters"])


@pytest.mark.parametrize("case", FX["policies"], ids=lambda c: c["verdicts"][-1]["verdict"]["decision"])
def test_policy_verdicts_match_the_service(case):
    policy = _policy(case["policy"])
    states = start(policy, {k: (v["lo"], v["hi"]) for k, v in case["ranges"].items()})
    marks = {v["after"]: v["verdict"] for v in case["verdicts"]}
    for i, o in enumerate(case["observations"], 1):
        states = advance(states, o["rule"], o["value"], policy.alpha)
        if i in marks:
            want = marks[i]
            got = decide(states, policy, case["threshold"])
            assert got.decision == want["decision"]
            assert got.reasons == want["reasons"]
            for mine, theirs in zip(got.rules, want["rules"]):
                assert mine.key == theirs["key"]
                assert mine.n == theirs["n"]
                assert mine.e_value == pytest.approx(theirs["eValue"], rel=1e-10)
                assert (mine.passed, mine.failed) == (theirs["passed"], theirs["failed"])


def test_every_verdict_kind_is_covered():
    kinds = {v["verdict"]["decision"] for p in FX["policies"] for v in p["verdicts"]}
    assert kinds == {"running", "ship", "reject", "hold"}


@pytest.mark.parametrize("case", FX["lond"])
def test_lond_threshold(case):
    got = lond_threshold(case["alpha"], case["index"], case["horizon"], case["prior"])
    want = case["threshold"] if case["threshold"] is not None else math.inf
    assert got == pytest.approx(want) if math.isfinite(want) else math.isinf(got)


def test_numbers_and_objects_serialise_like_javascript():
    for number, expected in zip(FX["numbers"], FX["json"]):
        assert js_number(number) == expected
    for obj, canon, plain in zip(FX["objects"], FX["canonical"], FX["stringify"]):
        assert canonical(obj) == canon
        assert stringify(obj) == plain


def test_ledger_link_hash_matches():
    body = {"draw": "drw_1", "evidence": [{"arm": "c1", "observations": [{"rule": "correct", "value": 0.5}, {"rule": "fast", "value": -0.03333333333333333}]}], "tasks": 0}
    assert link_hash("0" * 64, 7, "evidence.cases", "2026-12-12T00:00:00.000Z", body) == FX["link"]


def test_merkle_root_and_proofs_match():
    values = FX["merkle"]["values"]
    tree = Tree.build(values)
    assert tree.root == FX["merkle"]["root"]
    for i, v in enumerate(values):
        assert verify(tree.root, i, v, tree.proof(i))
    assert not verify(tree.root, 2, "9", tree.proof(2))


def test_initial_state_rejects_a_null_outside_the_range():
    with pytest.raises(ValueError):
        initial_state(2.0)
    assert initial_state(-0.05).m == pytest.approx(0.475)
    assert isinstance(initial_state(), State)


def test_online_ebh_keeps_at_least_what_lond_keeps():
    import random

    rng = random.Random(5)
    for _ in range(50):
        tested = [(i, rng.uniform(400, 4000) if rng.random() < 0.3 else rng.uniform(0, 3)) for i in range(1, 31)]
        lond = set()
        for i, e in tested:
            if e >= lond_threshold(0.1, i, 30, len([k for k in lond if k < i])):
                lond.add(i)
        assert lond <= online_ebh(tested, 0.1, 30)
