from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from .canonical import canonical
from .client import Client
from .merkle import Tree
from .types import ChangeView

AnswerFn = Callable[[Any, str], Any]
RunFn = Callable[[int, str], Mapping[str, float]]
JudgeFn = Callable[[Any, Any, Any, str], str]
Progress = Callable[[ChangeView, int], None]


def answer(output: Any, **meta: Any) -> dict:
    return {"output": output, "meta": meta} if meta else {"output": output}


def as_answer(value: Any) -> dict:
    if isinstance(value, dict) and "output" in value and set(value) <= {"output", "meta"}:
        return value
    if isinstance(value, tuple) and len(value) == 2 and isinstance(value[1], Mapping):
        return answer(value[0], **value[1])
    return {"output": value}


def commit(outputs: Sequence[Any]) -> Tree:
    return Tree.build([canonical(o) for o in outputs])


def _names(view: ChangeView) -> dict[str, str]:
    return {a["arm"]: a["name"] for a in view["arms"]}


def _dispatch(fn: Any, view: ChangeView, call: Callable[[Callable, Any, str], Any]) -> Callable[[Any, str], Any]:
    if callable(fn):
        return fn
    names = _names(view)

    def pick(item: Any, arm: str) -> Any:
        target = fn.get(arm) or fn.get(names.get(arm, ""))
        if target is None:
            raise KeyError(f"nothing answers for {arm} ({names.get(arm, 'unknown')})")
        return call(target, item, arm)

    return pick


def _by_arm(mapping: Mapping[str, Any] | None, view: ChangeView) -> dict[str, Any]:
    if not mapping:
        return {}
    names = _names(view)
    return {arm: mapping.get(arm, mapping.get(name)) for arm, name in names.items() if mapping.get(arm, mapping.get(name)) is not None}


def _open(view: ChangeView | str, client: Client) -> ChangeView:
    return client.change(view) if isinstance(view, str) else view


def _blended_reviews(view: ChangeView) -> list[str]:
    return [m["key"] for m in view["config"]["metrics"] if m["source"] == "reviews" and m.get("expertRate", 1) < 1]


def decide(
    client: Client,
    change: ChangeView | str,
    answer_fn: AnswerFn | Mapping[str, Callable[[Any], Any]],
    batch: int = 64,
    max_rounds: int | None = None,
    judge: JudgeFn | None = None,
    commitments: Mapping[str, Tree] | None = None,
    workers: int = 1,
    on_round: Progress | None = None,
) -> ChangeView:
    view = _open(change, client)
    cid = view["config"]["id"]
    fn = _dispatch(answer_fn, view, lambda f, item, arm: f(item))
    trees = _by_arm(commitments, view)
    blended = _blended_reviews(view)
    if blended and judge is None:
        raise ValueError(f"metrics {', '.join(blended)} mix a judge with experts, so pass judge=")
    rounds = 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        while view["status"] == "running" and (max_rounds is None or rounds < max_rounds):
            drawn = client.draw(cid, batch)
            arms = drawn["arms"]
            jobs = [(case, arm) for case in drawn["cases"] for arm in arms]
            outs = list(pool.map(lambda job: as_answer(fn(job[0]["input"], job[1])), jobs))
            answers = []
            for i, case in enumerate(drawn["cases"]):
                given = dict(zip(arms, outs[i * len(arms) : (i + 1) * len(arms)]))
                item: dict[str, Any] = {"case": case["id"], "arms": given}
                if trees:
                    item["proofs"] = {arm: tree.proof(case["id"]) for arm, tree in trees.items() if arm in given}
                if blended:
                    others = [a for a in arms if a != "baseline"]
                    item["judge"] = {k: {a: judge(case["input"], given[a]["output"], given["baseline"]["output"], k) for a in others} for k in blended}
                answers.append(item)
            view = client.answer(cid, drawn["draw"], answers)
            rounds += 1
            if on_round:
                on_round(view, rounds)
    return view


def benchmark(
    client: Client,
    change: ChangeView | str,
    run_fn: RunFn | Mapping[str, Callable[[int], Mapping[str, float]]],
    count: int = 16,
    max_rounds: int | None = None,
    workers: int = 1,
    on_round: Progress | None = None,
) -> ChangeView:
    view = _open(change, client)
    cid = view["config"]["id"]
    fn = _dispatch(run_fn, view, lambda f, seed, arm: f(seed))
    rounds = 0
    with ThreadPoolExecutor(max_workers=max(1, workers)) as pool:
        while view["status"] == "running" and (max_rounds is None or rounds < max_rounds):
            issued = client.seeds(cid, count)
            arms = issued["arms"]
            jobs = [(seed, arm) for seed in issued["seeds"] for arm in arms]
            outs = list(pool.map(lambda job: {k: float(v) for k, v in fn(job[0], job[1]).items()}, jobs))
            results = [{"seed": seed, "arms": dict(zip(arms, outs[i * len(arms) : (i + 1) * len(arms)]))} for i, seed in enumerate(issued["seeds"])]
            view = client.report_runs(cid, issued["draw"], results)
            rounds += 1
            if on_round:
                on_round(view, rounds)
    return view


def review(client: Client, choose: Callable[[dict, dict], str], limit: int | None = None) -> int:
    done = 0
    while limit is None or done < limit:
        change, task = client.next_review()
        if not task or not change:
            return done
        client.review(change["id"], task["id"], choose(change, task))
        done += 1
    return done
