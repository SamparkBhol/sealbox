import json
import zipfile
from xml.etree import ElementTree as ET

import pytest

from conftest import FIXTURES
from sealbox.adapters import AnswerBook, cases_from, junit, markdown, read_inspect, read_lm_eval_results, read_lm_eval_samples, read_promptfoo

GATE = {
    "change": "chg_1",
    "verdict": "ship",
    "ship": True,
    "done": True,
    "url": "https://example.test/w/acme/c/chg_1",
    "arms": [
        {"arm": "c1", "name": "prompt v13", "decision": "ship", "reasons": ["shown that correct improves"]},
        {"arm": "c2", "name": "prompt v14 | fast", "decision": "reject", "reasons": ["ruled out that latency does not get worse by more than 5.0 points"]},
        {"arm": "c3", "name": "prompt v15", "decision": "running", "reasons": []},
    ],
}


def test_inspect_json_log():
    samples, metrics = read_inspect(FIXTURES / "inspect_log.json")
    assert metrics == {"match.accuracy": 0.6667, "match.stderr": 0.3333}
    assert [s.output for s in samples] == ["no", "yes", "yes"]
    assert [s.scores["match"] for s in samples] == [1.0, 1.0, 0.0]
    assert samples[0].variant == "anthropic/claude-sonnet-5-5"
    assert samples[0].meta == {"tokens": 21, "latencyMs": 800.0}
    assert samples[1].input == [{"role": "user", "content": "Is shipping free over 50?"}]


def test_inspect_eval_archive(tmp_path):
    log = json.loads((FIXTURES / "inspect_log.json").read_text())
    path = tmp_path / "run.eval"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("header.json", json.dumps({k: v for k, v in log.items() if k != "samples"}))
        for s in log["samples"]:
            z.writestr(f"samples/{s['id']}_epoch_{s['epoch']}.json", json.dumps(s))
        z.writestr("summaries.json", "[]")
    samples, metrics = read_inspect(path, variant="v2")
    assert len(samples) == 3 and metrics["match.accuracy"] == 0.6667
    assert {s.variant for s in samples} == {"v2"}


def test_lm_eval_samples_and_results():
    samples = read_lm_eval_samples(FIXTURES / "lm_eval_samples.jsonl", "base", input_key="question")
    assert [(s.input, s.target, s.output, s.scores) for s in samples] == [("2+2", "4", "4", {"exact_match": 1.0}), ("3+5", "8", "9", {"exact_match": 0.0})]
    metrics = read_lm_eval_results(FIXTURES / "lm_eval_results.json")
    assert metrics == {
        "gsm8k.exact_match.strict-match": 0.42,
        "gsm8k.exact_match.flexible-extract": 0.47,
        "hellaswag.acc": 0.61,
        "hellaswag.acc_norm": 0.79,
    }


def test_promptfoo_output_becomes_cases_and_answers():
    samples = read_promptfoo(FIXTURES / "promptfoo_output.json")
    assert {s.variant for s in samples} == {"baseline short", "candidate short"}
    cases = cases_from(samples, cluster=lambda s: s.id, source="promptfoo")
    assert cases == [
        {"input": {"question": "Where is my refund?"}, "tags": [], "reference": "5 days", "cluster": "0", "source": "promptfoo"},
        {"input": {"question": "Can I cancel?"}, "tags": [], "reference": "yes", "cluster": "1", "source": "promptfoo"},
    ]
    book = AnswerBook(samples)
    answer = book.answer_fn({"baseline": "baseline short", "c1": "candidate short"})
    got = answer({"question": "Can I cancel?"}, "c1")
    assert got["output"] == "Yes, any time." and got["meta"]["latencyMs"] == 380
    with pytest.raises(KeyError):
        answer({"question": "unknown"}, "baseline")


def test_junit_marks_rejected_arms_as_failures():
    root = ET.fromstring(junit(GATE))
    suite = root.find("testsuite")
    assert (suite.get("tests"), suite.get("failures"), suite.get("skipped")) == ("3", "1", "1")
    cases = suite.findall("testcase")
    assert cases[1].find("failure").get("message").startswith("reject: ruled out")
    assert cases[2].find("skipped") is not None
    assert cases[0].find("failure") is None


def test_markdown_summary_escapes_cells():
    view = {"arms": [{"arm": "c1", "name": "prompt v13", "verdict": {"threshold": 4000, "rules": [{"key": "correct", "n": 412, "effect": 0.081, "eValue": 5321.0, "interval": {"low": 0.031, "high": 0.13}}]}}]}
    text = markdown(GATE, view)
    assert text.startswith("### Ship\n")
    assert "prompt v14 \\| fast" in text
    assert "| prompt v13 | correct | 412 | +8.1 pts (+3.1 to +13.0) | 5.32e+03 of 4e+03 |" in text
