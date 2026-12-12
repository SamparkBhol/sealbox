from __future__ import annotations

import math
from dataclasses import dataclass, field, replace
from decimal import ROUND_HALF_UP, Decimal

BET_CAP = 0.5
CS_CAP = 0.5


@dataclass(frozen=True)
class State:
    lo: float = -1.0
    hi: float = 1.0
    m: float = 0.5
    n: int = 0
    sum: float = 0.0
    sum_sq_dev: float = 0.0
    mean: float = 0.5
    variance: float = 0.25
    log_capital: float = 0.0
    sum_lambda_cs: float = 0.0
    sum_lambda_x: float = 0.0
    sum_penalty: float = 0.0


def initial_state(null_mean: float = 0.0, lo: float = -1.0, hi: float = 1.0) -> State:
    if not hi > lo:
        raise ValueError("empty range")
    m = (null_mean - lo) / (hi - lo)
    if not 0 < m < 1:
        raise ValueError("null mean must lie inside the range")
    return State(lo=lo, hi=hi, m=m)


def to_unit(value: float, state: State) -> float:
    clipped = max(state.lo, min(state.hi, value))
    return (clipped - state.lo) / (state.hi - state.lo)


def from_unit(u: float, state: State) -> float:
    return state.lo + u * (state.hi - state.lo)


def bet_size(state: State) -> float:
    gap = state.mean - state.m
    raw = gap / (state.variance + gap * gap)
    return max(0.0, min(BET_CAP / state.m, raw))


def cs_lambda(state: State, alpha: float) -> float:
    t = state.n + 1
    return min(math.sqrt(2 * math.log(2 / alpha) / (state.variance * t * math.log(1 + t))), CS_CAP)


def _psi(lam: float) -> float:
    return (-math.log(1 - lam) - lam) / 4


def observe(state: State, value: float, alpha: float) -> State:
    x = to_unit(value, state)
    lam = bet_size(state)
    lam_cs = cs_lambda(state, alpha)
    v = 4 * (x - state.mean) ** 2
    n = state.n + 1
    total = state.sum + x
    mean = (0.5 + total) / (n + 1)
    sum_sq_dev = state.sum_sq_dev + (x - mean) ** 2
    return replace(
        state,
        n=n,
        sum=total,
        sum_sq_dev=sum_sq_dev,
        mean=mean,
        variance=(0.25 + sum_sq_dev) / (n + 1),
        log_capital=state.log_capital + math.log1p(lam * (x - state.m)),
        sum_lambda_cs=state.sum_lambda_cs + lam_cs,
        sum_lambda_x=state.sum_lambda_x + lam_cs * x,
        sum_penalty=state.sum_penalty + v * _psi(lam_cs),
    )


def e_value(state: State) -> float:
    return math.exp(state.log_capital)


def confidence_sequence(state: State, alpha: float) -> tuple[float, float]:
    if state.sum_lambda_cs == 0:
        return (state.lo, state.hi)
    centre = state.sum_lambda_x / state.sum_lambda_cs
    width = (math.log(2 / alpha) + state.sum_penalty) / state.sum_lambda_cs
    return (from_unit(max(0.0, centre - width), state), from_unit(min(1.0, centre + width), state))


def mean_effect(state: State) -> float:
    return 0.0 if state.n == 0 else from_unit(state.sum / state.n, state)


def blend_range(rate: float | None) -> tuple[float, float]:
    if rate is None or rate >= 1:
        return (-1.0, 1.0)
    b = 1 + 2 / rate
    return (-b, b)


def gamma(index: int, horizon: int) -> float:
    return 1 / horizon if 1 <= index <= horizon else 0.0


def lond_threshold(alpha: float, index: int, horizon: int, prior: int) -> float:
    g = gamma(index, horizon)
    return math.inf if g == 0 else 1 / (alpha * g * (prior + 1))


def online_ebh(tested: list[tuple[int, float]], alpha: float, horizon: int) -> set[int]:
    def passes(i: int, e: float, k: int) -> bool:
        g = gamma(i, horizon)
        return g > 0 and e >= 1 / (k * alpha * g)

    for k in range(len(tested), 0, -1):
        if sum(1 for i, e in tested if passes(i, e, k)) >= k:
            return {i for i, e in tested if passes(i, e, k)}
    return set()


@dataclass(frozen=True)
class Rule:
    key: str
    metric: str
    test: str = "superiority"
    margin: float = 0.0
    slice: str | None = None

    @property
    def null(self) -> float:
        return 0.0 if self.test == "superiority" else -self.margin


@dataclass(frozen=True)
class Policy:
    alpha: float
    primary: Rule
    guardrails: tuple[Rule, ...] = ()
    max_clusters: int = 4000

    @property
    def rules(self) -> tuple[Rule, ...]:
        return (self.primary, *self.guardrails)

    @classmethod
    def from_spec(cls, spec: dict) -> "Policy":
        def rule(r: dict, test: str) -> Rule:
            key = f"{r['metric']}@{r['slice']}" if r.get("slice") else r["metric"]
            return Rule(key, r["metric"], r.get("test", test), float(r.get("margin", 0)), r.get("slice"))

        return cls(
            alpha=float(spec.get("alpha", 0.05)),
            primary=rule(spec["primary"], "superiority"),
            guardrails=tuple(rule(g, "noninferiority") for g in spec.get("guardrails", [])),
            max_clusters=int(spec.get("maxClusters", 4000)),
        )


@dataclass(frozen=True)
class RuleView:
    key: str
    metric: str
    test: str
    margin: float
    slice: str | None
    n: int
    effect: float
    e_value: float
    interval: tuple[float, float]
    passed: bool
    failed: bool


@dataclass(frozen=True)
class Verdict:
    decision: str
    reasons: list[str] = field(default_factory=list)
    rules: list[RuleView] = field(default_factory=list)
    threshold: float = math.inf


def start(policy: Policy, ranges: dict[str, tuple[float, float]] | None = None) -> dict[str, State]:
    ranges = ranges or {}
    return {r.key: initial_state(r.null, *ranges.get(r.key, (-1.0, 1.0))) for r in policy.rules}


def advance(states: dict[str, State], rule: str, value: float, alpha: float) -> dict[str, State]:
    return {**states, rule: observe(states[rule], value, alpha)}


def _view(rule: Rule, state: State, alpha: float, threshold: float) -> RuleView:
    e = e_value(state)
    low, high = confidence_sequence(state, alpha)
    return RuleView(rule.key, rule.metric, rule.test, rule.margin, rule.slice, state.n, mean_effect(state), e, (low, high), e >= threshold and low > rule.null, high <= rule.null)


def js_fixed(value: float, digits: int = 1) -> str:
    q = Decimal(1).scaleb(-digits)
    return str(Decimal(value).quantize(q, rounding=ROUND_HALF_UP))


def label(v: RuleView) -> str:
    scope = f"{v.metric} on {v.slice}" if v.slice else v.metric
    if v.test == "superiority":
        return f"{scope} improves"
    return f"{scope} does not get worse by more than {js_fixed(v.margin * 100).removesuffix('.0')} points"


def decide(states: dict[str, State], policy: Policy, threshold: float, clusters: int | None = None) -> Verdict:
    views = [_view(r, states[r.key], policy.alpha, threshold) for r in policy.rules]
    clusters = states[policy.primary.key].n if clusters is None else clusters
    broken = [v for v in views if v.failed]
    if broken:
        return Verdict("reject", [f"ruled out that {label(v)}" for v in broken], views, threshold)
    if all(v.passed for v in views):
        return Verdict("ship", [f"shown that {label(v)}" for v in views], views, threshold)
    if clusters >= policy.max_clusters:
        return Verdict("hold", [f"not yet shown that {label(v)}" for v in views if not v.passed], views, threshold)
    return Verdict("running", [], views, threshold)
