from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .book import Sample


def _variant(row: dict) -> str:
    provider = row.get("provider") or {}
    prompt = row.get("prompt") or {}
    name = provider.get("label") or provider.get("id") or "provider"
    label = prompt.get("label")
    return f"{name} {label}" if label and label != prompt.get("raw") else name


def _sample(row: dict) -> Sample:
    response = row.get("response") or {}
    grading = row.get("gradingResult") or {}
    scores: dict[str, float] = {"pass": 1.0 if row.get("success") else 0.0}
    if isinstance(row.get("score"), (int, float)):
        scores["score"] = float(row["score"])
    for name, value in (row.get("namedScores") or {}).items():
        if isinstance(value, (int, float)):
            scores[name] = float(value)
    meta: dict[str, Any] = {}
    if isinstance(row.get("latencyMs"), (int, float)):
        meta["latencyMs"] = row["latencyMs"]
    if isinstance(row.get("cost"), (int, float)):
        meta["cost"] = row["cost"]
    if grading.get("reason"):
        meta["reason"] = grading["reason"]
    test = row.get("testCase") or {}
    item = row.get("vars") if row.get("vars") is not None else test.get("vars")
    target = next((a.get("value") for a in test.get("assert") or [] if a.get("type") in ("equals", "contains", "icontains")), None)
    return Sample(str(row.get("testIdx", row.get("id", ""))), item, target, response.get("output"), scores, meta, _variant(row))


def read_promptfoo(path: str | Path) -> list[Sample]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    results = data.get("results", data)
    rows = results.get("results", []) if isinstance(results, dict) else results
    return [_sample(r) for r in rows]
