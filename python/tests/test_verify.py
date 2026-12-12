import base64
import copy
import json

import pytest

from conftest import fixture
from sealbox import attest
from sealbox.verify import Report, check_draws, verify

CASES = fixture("ledger_cases.json")
RUNS = fixture("ledger_runs.json")
DSSE = fixture("stats.json")["dsse"]


def test_a_real_ledger_replays_to_the_logged_verdict():
    report = verify(CASES["entries"], CASES["attestation"], CASES["anchorKey"])
    assert report.ok and report.chain_ok
    assert report.arms_checked == 1 and report.mismatches == []
    assert report.signature == "valid"
    assert report.drawn > 0 and report.reused == []


def test_a_multi_arm_benchmark_replays():
    report = verify(RUNS["entries"], RUNS["attestation"])
    assert report.ok and report.arms_checked == 2
    decisions = sorted(e["body"]["verdict"]["decision"] for e in RUNS["entries"] if e["kind"] == "arm.decided")
    assert decisions == ["reject", "ship"]


def test_editing_any_entry_breaks_the_chain():
    entries = copy.deepcopy(CASES["entries"])
    evidence = next(e for e in entries if e["kind"] == "evidence.cases")
    evidence["body"]["evidence"][0]["observations"][0]["value"] = 1
    report = verify(entries)
    assert not report.ok and report.broken_at == evidence["seq"]


def test_a_forged_decision_is_caught_even_with_a_valid_chain():
    from sealbox.verify import GENESIS, link_hash

    entries = copy.deepcopy(CASES["entries"])
    decided = next(e for e in entries if e["kind"] == "arm.decided")
    decided["body"]["verdict"]["decision"] = "reject"
    prev = GENESIS
    for e in entries:
        e["prev"] = prev
        e["hash"] = link_hash(prev, e["seq"], e["kind"], e["at"], e["body"])
        prev = e["hash"]
    report = verify(entries)
    assert report.chain_ok and not report.ok
    assert any("replays to ship" in m for m in report.mismatches)


def test_a_verdict_that_was_never_logged_is_flagged():
    entries = [e for e in CASES["entries"] if e["kind"] != "arm.decided"]
    report = Report()
    from sealbox.verify import replay

    replay(entries, report)
    assert any("kept it running" in m for m in report.mismatches)


def test_reused_cases_are_flagged():
    entries = [{"kind": "cases.drawn", "body": {"cases": [1, 2]}}, {"kind": "cases.drawn", "body": {"cases": [2, 3]}}]
    report = Report()
    check_draws(entries, report)
    assert report.reused == [2] and report.drawn == 3


def test_dsse_signature_made_by_the_service_verifies():
    assert attest.check_signature(DSSE["envelope"], DSSE["publicKey"]) == "valid"
    assert attest.payload(DSSE["envelope"]).decode() == DSSE["stringified"]
    tampered = dict(DSSE["envelope"], payload=base64.b64encode(DSSE["stringified"].replace("true", "false").encode()).decode())
    assert attest.check_signature(tampered, DSSE["publicKey"]) == "invalid"


def test_dsse_pae_matches_the_spec():
    assert attest.pae("application/vnd.in-toto+json", b"{}") == b"DSSEv1 28 application/vnd.in-toto+json 2 {}"


def test_attestation_must_agree_with_the_ledger():
    att = copy.deepcopy(CASES["attestation"])
    stmt = attest.statement(att["envelope"])
    stmt["predicate"]["arms"][0]["decision"] = "reject"
    att["statement"] = stmt
    report = verify(CASES["entries"], att, CASES["anchorKey"])
    assert any("differs from the statement" in m for m in report.mismatches)


def test_anchor_receipt_digest_is_checked():
    att = copy.deepcopy(CASES["attestation"])
    att["rekor"] = {"uuid": "x", "logIndex": 1, "integratedTime": 1, "digest": attest.anchor_digest(att["envelope"])}
    assert verify(CASES["entries"], att).anchor == "matches"
    att["rekor"]["digest"] = "0" * 64
    report = verify(CASES["entries"], att)
    assert report.anchor == "mismatch" and not report.ok


def test_a_foreign_key_fails_the_signature():
    report = verify(CASES["entries"], CASES["attestation"], DSSE["publicKey"])
    assert report.signature == "invalid" and not report.ok
