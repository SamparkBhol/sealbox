from __future__ import annotations

import base64
import hashlib
import json
import urllib.request
from dataclasses import dataclass, field

from .canonical import canonical
from .stats import Evidence, lond_threshold, to_unit, update

GENESIS = "0" * 64
REKOR = "https://rekor.sigstore.dev"


@dataclass
class Report:
    entries: int = 0
    chain_ok: bool = True
    broken_at: int | None = None
    decisions_checked: int = 0
    decision_mismatches: list[str] = field(default_factory=list)
    anchors_checked: int = 0
    anchor_failures: list[str] = field(default_factory=list)
    labels_drawn: int = 0
    reused_labels: list[int] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.chain_ok and not self.decision_mismatches and not self.anchor_failures and not self.reused_labels


def link_hash(prev: str, seq: int, kind: str, at: str, body: object) -> str:
    text = f"{prev}\n{canonical({'seq': seq, 'kind': kind, 'at': at, 'body': body})}"
    return hashlib.sha256(text.encode()).hexdigest()


def check_chain(entries: list[dict], report: Report) -> None:
    prev = GENESIS
    for e in entries:
        if e["prev"] != prev or link_hash(prev, e["seq"], e["kind"], e["at"], e["body"]) != e["hash"]:
            report.chain_ok = False
            report.broken_at = e["seq"]
            return
        prev = e["hash"]


def check_draws(entries: list[dict], report: Report) -> None:
    seen: set[int] = set()
    for e in entries:
        if e["kind"] != "labels.drawn":
            continue
        for i in e["body"]["items"]:
            if i in seen:
                report.reused_labels.append(i)
            seen.add(i)
    report.labels_drawn = len(seen)


def check_decisions(entries: list[dict], report: Report) -> None:
    config = next((e["body"] for e in entries if e["kind"] == "project.created"), None)
    if not config:
        return
    alpha, horizon = config["alpha"], config["horizon"]
    evidence: dict[int, Evidence] = {}
    kept: set[int] = set()
    for e in entries:
        body = e["body"]
        if e["kind"] == "evidence.updated":
            index = body["index"]
            ev = evidence.get(index, Evidence())
            for item in body["revealed"]:
                if "id" in item:
                    diff = item["candidate"] - item["parent"]
                else:
                    span = config["seedMetric"]["high"] - config["seedMetric"]["low"]
                    diff = (item["candidate"] - item["parent"]) / span
                    if config["seedMetric"]["direction"] == "minimize":
                        diff = -diff
                ev = update(ev, to_unit(diff), alpha)
            evidence[index] = ev
            prior = len([k for k in kept if k < index])
            expected_threshold = lond_threshold(alpha, index, horizon, prior)
            if abs(ev.e_value - body["eValue"]) > 1e-9 * max(1.0, ev.e_value):
                report.decision_mismatches.append(f"candidate {index}: e-value {body['eValue']} but recomputed {ev.e_value}")
            if abs(expected_threshold - body["threshold"]) > 1e-9 * max(1.0, expected_threshold):
                report.decision_mismatches.append(f"candidate {index}: threshold {body['threshold']} but recomputed {expected_threshold}")
            report.decisions_checked += 1
        elif e["kind"] == "candidate.kept":
            index = body["index"]
            ev = evidence.get(index, Evidence())
            if ev.e_value < body["threshold"] or ev.interval(alpha)[0] <= 0:
                report.decision_mismatches.append(f"candidate {index} was kept without enough evidence")
            kept.add(index)


def check_anchors(entries: list[dict], report: Report) -> None:
    config = next((e["body"] for e in entries if e["kind"] == "project.created"), {})
    project = config.get("project", "")
    by_seq = {e["seq"]: e for e in entries}
    for e in entries:
        if e["kind"] != "ledger.anchored":
            continue
        body = e["body"]
        report.anchors_checked += 1
        head = by_seq.get(body["seq"])
        message = f"sealbox:{project}:{body['seq']}:{body['head']}"
        if not head or head["hash"] != body["head"]:
            report.anchor_failures.append(f"anchor at {body['seq']} names a head that is not in the ledger")
            continue
        if hashlib.sha256(message.encode()).hexdigest() != body["digest"]:
            report.anchor_failures.append(f"anchor at {body['seq']} digest does not match the head")
            continue
        try:
            with urllib.request.urlopen(f"{REKOR}/api/v1/log/entries/{body['uuid']}", timeout=20) as res:
                rekor = json.loads(res.read())
        except Exception as err:
            report.anchor_failures.append(f"anchor at {body['seq']}: rekor lookup failed ({err})")
            continue
        entry = next(iter(rekor.values()))
        stored = json.loads(base64.b64decode(entry["body"]))
        if stored["spec"]["data"]["hash"]["value"] != body["digest"]:
            report.anchor_failures.append(f"anchor at {body['seq']}: rekor entry holds a different digest")


def verify(entries: list[dict], anchors: bool = True) -> Report:
    report = Report(entries=len(entries))
    check_chain(entries, report)
    if report.chain_ok:
        check_draws(entries, report)
        check_decisions(entries, report)
        if anchors:
            check_anchors(entries, report)
    return report
