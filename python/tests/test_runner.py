import pytest

from sealbox.canonical import canonical
from sealbox.merkle import verify
from sealbox.runner import as_answer, benchmark, commit, decide, review


def view(status="running", metrics=None, arms=("baseline", "c1")):
    names = {"baseline": "v1", "c1": "v2", "c2": "v3"}
    return {
        "config": {"id": "chg_1", "metrics": metrics or [{"key": "ok", "source": "cases"}]},
        "status": status,
        "arms": [{"arm": a, "name": names[a]} for a in arms],
    }


class FakeClient:
    def __init__(self, rounds=2, arms=("baseline", "c1"), metrics=None):
        self.rounds = rounds
        self.arms = list(arms)
        self.metrics = metrics
        self.answers = []
        self.runs = []
        self.reviews = []
        self.queue = [({"id": "chg_1"}, {"id": f"t{i}", "left": "a", "right": "b"}) for i in range(3)]

    def change(self, cid):
        return view(metrics=self.metrics, arms=self.arms)

    def draw(self, cid, clusters):
        n = len(self.answers)
        return {"draw": f"d{n}", "arms": self.arms, "cases": [{"id": n * 2 + i, "cluster": "k", "input": {"q": n * 2 + i}} for i in range(2)]}

    def answer(self, cid, draw, answers):
        self.answers.append((draw, answers))
        return view("decided" if len(self.answers) >= self.rounds else "running", self.metrics, self.arms)

    def seeds(self, cid, count):
        return {"draw": f"s{len(self.runs)}", "arms": self.arms, "seeds": list(range(count))}

    def report_runs(self, cid, draw, results):
        self.runs.append((draw, results))
        return view("decided" if len(self.runs) >= self.rounds else "running", self.metrics, self.arms)

    def next_review(self):
        return self.queue.pop(0) if self.queue else (None, None)

    def review(self, cid, task, choice):
        self.reviews.append((task, choice))


def test_decide_answers_every_arm_until_decided():
    c = FakeClient()
    seen = []
    out = decide(c, "chg_1", lambda item, arm: f"{arm}:{item['q']}", batch=2, on_round=lambda v, r: seen.append(r))
    assert out["status"] == "decided" and seen == [1, 2]
    draw, answers = c.answers[0]
    assert draw == "d0"
    assert answers[0] == {"case": 0, "arms": {"baseline": {"output": "baseline:0"}, "c1": {"output": "c1:0"}}}


def test_decide_dispatches_by_version_name_and_keeps_meta():
    c = FakeClient(rounds=1)
    decide(c, "chg_1", {"v1": lambda item: "old", "v2": lambda item: ("new", {"latencyMs": 12})}, workers=4)
    arms = c.answers[0][1][1]["arms"]
    assert arms == {"baseline": {"output": "old"}, "c1": {"output": "new", "meta": {"latencyMs": 12}}}


def test_decide_attaches_merkle_proofs_for_committed_arms():
    c = FakeClient(rounds=1)
    outputs = [f"c1:{i}" for i in range(8)]
    tree = commit(outputs)
    decide(c, "chg_1", lambda item, arm: f"{arm}:{item['q']}", commitments={"v2": tree})
    for a in c.answers[0][1]:
        proof = a["proofs"]["c1"]
        assert verify(tree.root, a["case"], canonical(a["arms"]["c1"]["output"]), proof)
        assert "baseline" not in a["proofs"]


def test_decide_needs_a_judge_for_blended_reviews():
    metrics = [{"key": "pref", "source": "reviews", "expertRate": 0.2}]
    with pytest.raises(ValueError):
        decide(FakeClient(metrics=metrics), "chg_1", lambda i, a: a)
    c = FakeClient(rounds=1, metrics=metrics)
    decide(c, "chg_1", lambda i, a: a, judge=lambda item, cand, base, metric: "candidate" if cand == "c1" else "tie")
    assert c.answers[0][1][0]["judge"] == {"pref": {"c1": "candidate"}}


def test_decide_stops_at_max_rounds():
    c = FakeClient(rounds=10)
    assert decide(c, "chg_1", lambda i, a: 1, max_rounds=3)["status"] == "running"
    assert len(c.answers) == 3


def test_benchmark_reports_every_seed_for_every_arm():
    c = FakeClient(rounds=1, arms=("baseline", "c1", "c2"))
    benchmark(c, "chg_1", lambda seed, arm: {"acc": seed / 10 + (arm != "baseline")}, count=3)
    draw, results = c.runs[0]
    assert draw == "s0"
    assert results[2] == {"seed": 2, "arms": {"baseline": {"acc": 0.2}, "c1": {"acc": 1.2}, "c2": {"acc": 1.2}}}


def test_review_walks_the_queue():
    c = FakeClient()
    assert review(c, lambda change, task: "left", limit=2) == 2
    assert review(c, lambda change, task: "tie") == 1
    assert c.reviews == [("t0", "left"), ("t1", "left"), ("t2", "tie")]


def test_as_answer_shapes():
    assert as_answer("x") == {"output": "x"}
    assert as_answer({"output": 1, "meta": {"cost": 2}}) == {"output": 1, "meta": {"cost": 2}}
    assert as_answer({"output": 1, "other": 2}) == {"output": {"output": 1, "other": 2}}
    assert as_answer(("y", {"cost": 1})) == {"output": "y", "meta": {"cost": 1}}
