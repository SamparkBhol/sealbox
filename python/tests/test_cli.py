import json

from sealbox.cli import main

W = "/v1/w/acme"
GATE = {"change": "chg_1", "verdict": "ship", "ship": True, "done": True, "url": "u", "arms": [{"arm": "c1", "name": "v2", "decision": "ship", "reasons": ["shown that correct improves"]}]}


def run(server, *argv):
    return main(["--url", server.url, "--key", "sbx_k", "--workspace", "acme", *argv])


def test_gate_exits_zero_on_ship_and_writes_junit(server, tmp_path, capsys):
    server.on("GET", f"{W}/gate", (200, GATE))
    report = tmp_path / "gate.xml"
    assert run(server, "gate", "--change", "chg_1", "--junit", str(report)) == 0
    assert "### Ship" in capsys.readouterr().out
    assert "<testsuites" in report.read_text()


def test_gate_exits_one_when_not_shipping(server):
    server.on("GET", f"{W}/gate", (200, {**GATE, "verdict": "running", "ship": False, "arms": [{**GATE["arms"][0], "decision": "running", "reasons": []}]}))
    assert run(server, "gate", "--jira", "SUP-1") == 1
    assert server.calls[0]["query"] == "jira=SUP-1"


def test_api_errors_exit_three(server, capsys):
    server.on("GET", f"{W}/gate", (404, {"error": {"code": "change_missing", "message": "No change matches."}}))
    assert run(server, "gate", "--change", "nope") == 3
    assert json.loads(capsys.readouterr().err)["error"] == "change_missing"


def test_login_prints_environment_lines_and_writes_nothing(server, capsys, tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    server.on("GET", W, (200, {"workspace": {"name": "Acme"}, "role": "owner", "scopes": ["read"]}))
    assert run(server, "login", "--shell", "sh") == 0
    out = capsys.readouterr().out
    assert "export SEALBOX_KEY='sbx_k'" in out and "export SEALBOX_WORKSPACE='acme'" in out
    assert list(tmp_path.iterdir()) == []


def test_add_cases_from_csv(server, tmp_path):
    path = tmp_path / "cases.csv"
    path.write_text("question,answer,customer,tags\nWhere is it?,soon,c1,lang:en|vip\nRefund?,yes,c2,\n", encoding="utf-8")
    server.on("POST", f"{W}/suites/qa/cases", (201, {"added": 2, "first": 0}))
    server.on("POST", f"{W}/suites/qa/seal", (200, {"sealed": {"epoch": 1, "clusters": 2}}))
    assert run(server, "suites", "add-cases", "qa", str(path), "--input-field", "question", "--reference-field", "answer", "--cluster-field", "customer", "--tags-field", "tags", "--seal") == 0
    assert server.calls[0]["body"]["cases"] == [
        {"input": "Where is it?", "reference": "soon", "cluster": "c1", "tags": ["lang:en", "vip"]},
        {"input": "Refund?", "reference": "yes", "cluster": "c2"},
    ]


def test_verify_offline_files(tmp_path, capsys):
    from conftest import fixture

    data = fixture("ledger_cases.json")
    (tmp_path / "ledger.json").write_text(json.dumps({"entries": data["entries"]}))
    (tmp_path / "att.json").write_text(json.dumps(data["attestation"]))
    (tmp_path / "key.pem").write_text(data["anchorKey"])
    code = main(["verify", "--ledger", str(tmp_path / "ledger.json"), "--attestation", str(tmp_path / "att.json"), "--trusted-key", str(tmp_path / "key.pem")])
    out = json.loads(capsys.readouterr().out)
    assert code == 0 and out["ok"] and out["signature"] == "valid"
