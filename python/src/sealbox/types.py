from __future__ import annotations

from typing import Any, Literal, TypedDict

Decision = Literal["running", "ship", "reject", "hold", "baseline"]
Choice = Literal["left", "right", "tie"]


class Interval(TypedDict):
    low: float
    high: float


class RuleView(TypedDict, total=False):
    key: str
    metric: str
    test: str
    margin: float
    slice: str
    n: int
    effect: float
    eValue: float
    interval: Interval
    passed: bool
    failed: bool


class Verdict(TypedDict):
    decision: Decision
    reasons: list[str]
    rules: list[RuleView]
    threshold: float


class ArmView(TypedDict):
    arm: str
    name: str
    ref: str | None
    decision: Decision
    verdict: Verdict | None
    decidedAt: str | None
    weight: float


class ChangeView(TypedDict):
    config: dict[str, Any]
    status: Literal["running", "decided"]
    arms: list[ArmView]
    threshold: float
    openTasks: int
    head: dict[str, Any] | None
    anchor: dict[str, Any] | None


class DrawnCase(TypedDict):
    id: int
    cluster: str
    input: Any


class CaseDraw(TypedDict):
    draw: str
    arms: list[str]
    cases: list[DrawnCase]


class SeedDraw(TypedDict):
    draw: str
    arms: list[str]
    seeds: list[int]


class GateArm(TypedDict):
    arm: str
    name: str
    decision: Decision
    reasons: list[str]


class Gate(TypedDict):
    change: str
    verdict: Literal["ship", "reject", "running", "hold"]
    ship: bool
    done: bool
    arms: list[GateArm]
    url: str


class Task(TypedDict):
    id: str
    question: str
    context: Any
    left: Any
    right: Any
