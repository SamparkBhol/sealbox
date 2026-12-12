from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any

from ..canonical import canonical

LETTERS = {"C": 1.0, "I": 0.0, "P": 0.5, "N": 0.0}


def as_score(value: Any) -> float | None:
    if isinstance(value, bool):
        return 1.0 if value else 0.0
    if isinstance(value, (int, float)):
        return float(value)
    if isinstance(value, str):
        if value in LETTERS:
            return LETTERS[value]
        try:
            return float(value)
        except ValueError:
            return None
    return None


@dataclass
class Sample:
    id: str
    input: Any
    target: Any = None
    output: Any = None
    scores: dict[str, float] = field(default_factory=dict)
    meta: dict[str, Any] = field(default_factory=dict)
    variant: str = ""


def cases_from(samples: Iterable[Sample], cluster: Callable[[Sample], str] | None = None, tags: Callable[[Sample], list[str]] | None = None, source: str | None = None) -> list[dict]:
    seen: set[str] = set()
    out = []
    for s in samples:
        key = canonical(s.input)
        if key in seen:
            continue
        seen.add(key)
        case: dict[str, Any] = {"input": s.input, "tags": tags(s) if tags else []}
        if s.target is not None:
            case["reference"] = s.target
        if cluster:
            case["cluster"] = cluster(s)
        if source:
            case["source"] = source
        out.append(case)
    return out


class AnswerBook:
    def __init__(self, samples: Iterable[Sample] = ()):
        self.entries: dict[str, dict[str, Sample]] = {}
        self.add(samples)

    def add(self, samples: Iterable[Sample]) -> "AnswerBook":
        for s in samples:
            self.entries.setdefault(canonical(s.input), {})[s.variant] = s
        return self

    @property
    def variants(self) -> list[str]:
        return sorted({v for row in self.entries.values() for v in row})

    def lookup(self, item: Any, variant: str) -> Sample:
        row = self.entries.get(canonical(item))
        if row is None or variant not in row:
            raise KeyError(f"no {variant} answer for {canonical(item)[:80]}")
        return row[variant]

    def answer_fn(self, arms: Mapping[str, str]) -> Callable[[Any, str], dict]:
        def answer(item: Any, arm: str) -> dict:
            s = self.lookup(item, arms[arm])
            return {"output": s.output, "meta": s.meta} if s.meta else {"output": s.output}

        return answer
