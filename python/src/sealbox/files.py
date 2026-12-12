from __future__ import annotations

import csv
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any


def load_spec(path: str | Path) -> dict:
    p = Path(path)
    text = p.read_text(encoding="utf-8")
    if p.suffix in (".yaml", ".yml"):
        try:
            import yaml
        except ImportError as err:
            raise SystemExit("reading yaml needs pyyaml: pip install 'sealbox[yaml]'") from err
        return yaml.safe_load(text)
    return json.loads(text)


def _rows(path: Path) -> Iterator[dict]:
    if path.suffix == ".csv":
        with path.open(newline="", encoding="utf-8") as f:
            yield from csv.DictReader(f)
        return
    with path.open(encoding="utf-8") as f:
        for line in f:
            if line.strip():
                yield json.loads(line)


def _field(row: dict, name: str | None) -> Any:
    if not name:
        return None
    value: Any = row
    for part in name.split("."):
        value = value.get(part) if isinstance(value, dict) else None
    return value


def read_cases(path: str | Path, input_field: str | None = None, reference_field: str | None = None, cluster_field: str | None = None, tags_field: str | None = None) -> list[dict]:
    out = []
    for row in _rows(Path(path)):
        if input_field is None and "input" in row:
            case = {k: row[k] for k in ("input", "reference", "cluster", "tags", "source") if row.get(k) not in (None, "")}
        else:
            case = {"input": _field(row, input_field) if input_field else row}
            ref = _field(row, reference_field)
            if ref not in (None, ""):
                case["reference"] = ref
            cluster = _field(row, cluster_field)
            if cluster not in (None, ""):
                case["cluster"] = str(cluster)
            tags = _field(row, tags_field)
            if tags:
                case["tags"] = tags.split("|") if isinstance(tags, str) else list(tags)
        if isinstance(case.get("tags"), str):
            case["tags"] = [t for t in case["tags"].split("|") if t]
        out.append(case)
    return out
