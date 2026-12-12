from __future__ import annotations

import math
from dataclasses import dataclass, replace

NULL_MEAN = 0.5
BET_CAP = 0.5
CS_CAP = 0.5


@dataclass(frozen=True)
class Evidence:
    n: int = 0
    total: float = 0.0
    sum_sq_dev: float = 0.0
    mean: float = 0.5
    variance: float = 0.25
    log_capital: float = 0.0
    sum_lambda_cs: float = 0.0
    sum_lambda_x: float = 0.0
    sum_penalty: float = 0.0

    @property
    def e_value(self) -> float:
        return math.exp(self.log_capital)

    @property
    def effect(self) -> float:
        return 0.0 if self.n == 0 else 2 * (self.total / self.n) - 1

    def interval(self, alpha: float) -> tuple[float, float]:
        if self.sum_lambda_cs == 0:
            return (-1.0, 1.0)
        centre = self.sum_lambda_x / self.sum_lambda_cs
        width = (math.log(2 / alpha) + self.sum_penalty) / self.sum_lambda_cs
        low = max(0.0, centre - width)
        high = min(1.0, centre + width)
        return (2 * low - 1, 2 * high - 1)


def to_unit(diff: float) -> float:
    return (max(-1.0, min(1.0, diff)) + 1) / 2


def bet_size(ev: Evidence) -> float:
    gap = ev.mean - NULL_MEAN
    raw = gap / (ev.variance + gap * gap)
    return max(0.0, min(BET_CAP / NULL_MEAN, raw))


def cs_lambda(ev: Evidence, alpha: float) -> float:
    t = ev.n + 1
    return min(math.sqrt(2 * math.log(2 / alpha) / (ev.variance * t * math.log(1 + t))), CS_CAP)


def _psi_e(lam: float) -> float:
    return (-math.log(1 - lam) - lam) / 4


def update(ev: Evidence, x: float, alpha: float) -> Evidence:
    lam = bet_size(ev)
    lam_cs = cs_lambda(ev, alpha)
    v = 4 * (x - ev.mean) ** 2
    n = ev.n + 1
    total = ev.total + x
    mean = (0.5 + total) / (n + 1)
    sum_sq_dev = ev.sum_sq_dev + (x - mean) ** 2
    return replace(
        ev,
        n=n,
        total=total,
        sum_sq_dev=sum_sq_dev,
        mean=mean,
        variance=(0.25 + sum_sq_dev) / (n + 1),
        log_capital=ev.log_capital + math.log1p(lam * (x - NULL_MEAN)),
        sum_lambda_cs=ev.sum_lambda_cs + lam_cs,
        sum_lambda_x=ev.sum_lambda_x + lam_cs * x,
        sum_penalty=ev.sum_penalty + v * _psi_e(lam_cs),
    )


def gamma(index: int, horizon: int) -> float:
    return 1 / horizon if 1 <= index <= horizon else 0.0


def lond_threshold(alpha: float, index: int, horizon: int, prior_keeps: int) -> float:
    g = gamma(index, horizon)
    return math.inf if g == 0 else 1 / (alpha * g * (prior_keeps + 1))


def online_ebh(tested: list[tuple[int, float]], alpha: float, horizon: int) -> set[int]:
    best = 0
    for k in range(len(tested), 0, -1):
        count = sum(1 for i, e in tested if gamma(i, horizon) > 0 and e >= 1 / (k * alpha * gamma(i, horizon)))
        if count >= k:
            best = k
            break
    if best == 0:
        return set()
    return {i for i, e in tested if gamma(i, horizon) > 0 and e >= 1 / (best * alpha * gamma(i, horizon))}
