from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from .book import Sample, as_score

SKIP = {"doc_id", "doc", "target", "arguments", "resps", "filtered_resps", "doc_hash", "prompt_hash", "target_hash", "filter", "metrics"}


def _first(value: Any) -> Any:
    while isinstance(value, list) and value:
        value = value[0]
    return value


def read_lm_eval_samples(path: str | Path, variant: str = "", input_key: str | None = None) -> list[Sample]:
    out = []
    for line in Path(path).read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        row = json.loads(line)
        doc = row.get("doc") or {}
        item = doc.get(input_key) if input_key else doc
        scores = {k: v for k, v in ((k, as_score(v)) for k, v in row.items() if k not in SKIP) if v is not None}
        out.append(Sample(str(row.get("doc_id")), item, row.get("target"), _first(row.get("filtered_resps") or row.get("resps")), scores, {}, variant))
    return out


def read_lm_eval_results(path: str | Path) -> dict[str, float]:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    out: dict[str, float] = {}
    for task, metrics in (data.get("results") or {}).items():
        for key, value in metrics.items():
            name, _, flt = key.partition(",")
            if name == "alias" or name.endswith("_stderr") or not isinstance(value, (int, float)):
                continue
            out[f"{task}.{name}" if flt in ("", "none") else f"{task}.{name}.{flt}"] = float(value)
    return out
