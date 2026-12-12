from __future__ import annotations

import json
import zipfile
from pathlib import Path
from typing import Any

from .book import Sample, as_score


def _text(value: Any) -> Any:
    if isinstance(value, list) and all(isinstance(m, dict) and "content" in m for m in value):
        return [{"role": m.get("role", "user"), "content": m["content"]} for m in value]
    return value


def _output(sample: dict) -> Any:
    out = sample.get("output") or {}
    if isinstance(out, dict):
        if out.get("completion") is not None:
            return out["completion"]
        choices = out.get("choices") or []
        if choices:
            content = choices[0].get("message", {}).get("content")
            if isinstance(content, list):
                return "".join(part.get("text", "") for part in content if isinstance(part, dict))
            return content
    return out


def _sample(raw: dict, variant: str) -> Sample:
    scores = {}
    for name, score in (raw.get("scores") or {}).items():
        value = as_score(score.get("value") if isinstance(score, dict) else score)
        if value is not None:
            scores[name] = value
    meta = {}
    usage = (raw.get("output") or {}).get("usage") if isinstance(raw.get("output"), dict) else None
    if isinstance(usage, dict) and "total_tokens" in usage:
        meta["tokens"] = usage["total_tokens"]
    if isinstance(raw.get("total_time"), (int, float)):
        meta["latencyMs"] = raw["total_time"] * 1000
    sid = f"{raw.get('id')}" if raw.get("epoch", 1) in (None, 1) else f"{raw.get('id')}#{raw.get('epoch')}"
    return Sample(sid, _text(raw.get("input")), raw.get("target"), _output(raw), scores, meta, variant)


def _metrics(results: dict | None) -> dict[str, float]:
    out: dict[str, float] = {}
    for scorer in (results or {}).get("scores", []):
        for name, metric in (scorer.get("metrics") or {}).items():
            value = metric.get("value") if isinstance(metric, dict) else metric
            if isinstance(value, (int, float)):
                out[f"{scorer.get('name', 'score')}.{name}"] = float(value)
    return out


def _load(path: Path) -> tuple[dict, list[dict]]:
    if path.suffix == ".eval":
        with zipfile.ZipFile(path) as z:
            names = z.namelist()
            header_name = "header.json" if "header.json" in names else "_journal/start.json"
            header = json.loads(z.read(header_name))
            samples = [json.loads(z.read(n)) for n in sorted(names) if n.startswith("samples/") and n.endswith(".json")]
            return header, samples
    log = json.loads(path.read_text(encoding="utf-8"))
    return log, log.get("samples") or []


def read_inspect(path: str | Path, variant: str | None = None) -> tuple[list[Sample], dict[str, float]]:
    header, samples = _load(Path(path))
    name = variant or (header.get("eval") or {}).get("model") or Path(path).stem
    return [_sample(s, name) for s in samples], _metrics(header.get("results"))
