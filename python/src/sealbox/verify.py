from __future__ import annotations

import hashlib
import math
from dataclasses import dataclass, field

from . import attest
from .canonical import canonical
from .stats import Policy, State, advance, blend_range, decide, lond_threshold, start

GENESIS = "0" * 64
EVIDENCE = {"evidence.cases": "evidence", "evidence.runs": "evidence", "evidence.traffic": "pairs"}


@dataclass
class Report:
    entries: int = 0
    chain_ok: bool = True
    broken_at: int | None = None
    arms_checked: int = 0
    mismatches: list[str] = field(default_factory=list)
    reused: list[int] = field(default_factory=list)
    drawn: int = 0
    signature: str = "not checked"
    anchor: str = "none"
    notes: list[str] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        return self.chain_ok and not self.mismatches and not self.reused and self.signature != "invalid" and self.anchor not in {"mismatch", "missing"}


def link_hash(prev: str, seq: int, kind: str, at: str, body: object) -> str:
    text = f"{prev}\n{canonical({'seq': seq, 'kind': kind, 'at': at, 'body': body})}"
    return hashlib.sha256(text.encode()).hexdigest()


def check_chain(entries: list[dict], report: Report, start_hash: str = GENESIS) -> None:
    prev = start_hash
    for e in entries:
        if e["prev"] != prev or link_hash(prev, e["seq"], e["kind"], e["at"], e["body"]) != e["hash"]:
            report.chain_ok = False
            report.broken_at = e["seq"]
            return
        prev = e["hash"]


def check_draws(entries: list[dict], report: Report) -> None:
    seen: set[int] = set()
    for e in entries:
        if e["kind"] != "cases.drawn":
            continue
        body = e["body"]
        items = body["clusters"] if "clusters" in body else body.get("cases", [])
        for i in items:
            if i in seen:
                report.reused.append(i)
            seen.add(i)
    report.drawn = len(seen)


def _close(a: float, b: float) -> bool:
    if math.isinf(a) or math.isinf(b):
        return a == b
    return abs(a - b) <= 1e-9 * max(1.0, abs(a), abs(b))


class Replay:
    def __init__(self, created: dict):
        config = created["config"]
        self.policy = Policy.from_spec(config["policy"])
        metrics = {m["key"]: m for m in config["metrics"]}
        ranges = {r.key: blend_range(metrics[r.metric].get("expertRate", 1)) if metrics[r.metric]["source"] == "reviews" else (-1.0, 1.0) for r in self.policy.rules}
        self.reviewed = {r.key for r in self.policy.rules if metrics[r.metric]["source"] == "reviews"}
        arms = [f"c{i + 1}" for i in range(len(created["candidates"]))]
        self.threshold = len(arms) * lond_threshold(self.policy.alpha, config["index"], config["horizon"], config["priorShips"])
        self.states: dict[str, dict[str, State]] = {a: start(self.policy, ranges) for a in arms}
        self.running = set(arms)
        self.pending: dict[str, tuple[str, int]] = {}
        self.opaque: set[str] = set()

    def feed(self, seq: int, groups: list[dict], report: Report) -> None:
        self._overdue(seq, report)
        for g in groups:
            arm = g["arm"]
            if arm not in self.running:
                report.mismatches.append(f"seq {seq}: evidence for {arm}, which was already decided")
                continue
            for o in g["observations"]:
                self.states[arm] = advance(self.states[arm], o["rule"], o["value"], self.policy.alpha)
        for arm in self.running - self.opaque:
            verdict = decide(self.states[arm], self.policy, self.threshold)
            if verdict.decision != "running":
                self.pending[arm] = (verdict.decision, seq)

    def _overdue(self, seq: int, report: Report) -> None:
        for arm, (decision, at) in self.pending.items():
            report.mismatches.append(f"seq {at}: {arm} met {decision} but the ledger kept it running past seq {seq}")
        self.pending.clear()

    def decided(self, seq: int, body: dict, report: Report) -> None:
        arm = body["arm"]
        logged = body["verdict"]
        self.pending.pop(arm, None)
        self.running.discard(arm)
        if arm in self.opaque:
            return
        report.arms_checked += 1
        mine = decide(self.states[arm], self.policy, self.threshold)
        if mine.decision != logged["decision"]:
            report.mismatches.append(f"seq {seq}: {arm} logged {logged['decision']} but replays to {mine.decision}")
        if not _close(mine.threshold, logged["threshold"]):
            report.mismatches.append(f"seq {seq}: {arm} threshold {logged['threshold']} but replays to {mine.threshold}")
        for rule in logged.get("rules", []):
            view = next((v for v in mine.rules if v.key == rule["key"]), None)
            if view and not _close(view.e_value, rule["eValue"]):
                report.mismatches.append(f"seq {seq}: {arm} {rule['key']} e-value {rule['eValue']} but replays to {view.e_value}")

    def stopped(self) -> None:
        self.pending.clear()
        self.running.clear()


def replay(entries: list[dict], report: Report) -> None:
    created = next((e["body"] for e in entries if e["kind"] == "change.created"), None)
    if not created:
        report.notes.append("no change.created entry, so no verdict was replayed")
        return
    r = Replay(created)
    for e in entries:
        kind, body = e["kind"], e["body"]
        if kind in EVIDENCE:
            r.feed(e["seq"], body[EVIDENCE[kind]], report)
        elif kind == "review.recorded" and body["arm"] in r.running:
            if any(k.split("@")[0] == body["metric"] for k in r.reviewed):
                r.opaque.add(body["arm"])
                r.pending.pop(body["arm"], None)
        elif kind == "arm.decided":
            r.decided(e["seq"], body, report)
        elif kind == "change.stopped":
            r.stopped()
    r._overdue(entries[-1]["seq"] if entries else 0, report)
    if r.opaque:
        report.notes.append(f"{', '.join(sorted(r.opaque))} took human reviews; review scores are not in the ledger, so those verdicts were not replayed")


def check_attestation(att: dict, entries: list[dict] | None, report: Report, trusted_key: str | None = None, rekor: bool = False) -> None:
    envelope = att["envelope"]
    stmt = attest.statement(envelope)
    if att.get("statement") is not None and stmt != att["statement"]:
        report.mismatches.append("the signed payload differs from the statement next to it")
    if stmt.get("predicateType") != attest.PREDICATE:
        report.mismatches.append(f"unexpected predicate type {stmt.get('predicateType')}")
    key = trusted_key or att.get("publicKey")
    if not trusted_key:
        report.notes.append("signature checked against the key inside the attestation; pass a trusted key to pin it")
    report.signature = attest.check_signature(envelope, key) if key else "not checked"
    head = stmt.get("predicate", {}).get("ledger")
    for subject in stmt.get("subject", []):
        if head and subject.get("digest", {}).get("sha256") != head["hash"]:
            report.mismatches.append(f"subject {subject.get('name')} does not point at the ledger head")
    if entries is not None and head:
        entry = next((e for e in entries if e["seq"] == head["seq"]), None)
        if not entry or entry["hash"] != head["hash"]:
            report.mismatches.append(f"the attestation names ledger head {head['seq']} which is not in this ledger")
        last = {e["body"]["arm"]: e["body"]["verdict"]["decision"] for e in entries if e["kind"] == "arm.decided" and e["seq"] <= head["seq"]}
        for arm in stmt["predicate"].get("arms", []):
            if arm["arm"] in last and last[arm["arm"]] != arm["decision"]:
                report.mismatches.append(f"the attestation says {arm['arm']} {arm['decision']} but the ledger says {last[arm['arm']]}")
    receipt = att.get("rekor")
    if not receipt:
        return
    digest = attest.anchor_digest(envelope)
    report.anchor = "matches" if digest == receipt.get("digest") else "mismatch"
    if rekor and report.anchor == "matches":
        try:
            report.anchor = "logged" if attest.rekor_digest(receipt["uuid"]) == digest else "mismatch"
        except Exception as err:
            report.notes.append(f"rekor lookup failed: {err}")


def verify(entries: list[dict], attestation: dict | None = None, trusted_key: str | None = None, rekor: bool = False) -> Report:
    report = Report(entries=len(entries))
    check_chain(entries, report)
    if report.chain_ok:
        check_draws(entries, report)
        replay(entries, report)
    if attestation:
        check_attestation(attestation, entries, report, trusted_key, rekor)
    return report
