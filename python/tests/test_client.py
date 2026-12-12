import pytest

from sealbox import Client, SealboxError
from sealbox.http import Transport

W = "/v1/w/acme"


def client(server, retries=3):
    return Client(transport=Transport(server.url, "sbx_test", timeout=5, retries=retries, backoff=0.01), workspace="acme")


def test_retries_server_errors_with_the_same_idempotency_key(server):
    server.on("POST", f"{W}/projects", (503, {"error": {"code": "busy", "message": "later"}}), (429, {}), (201, {"project": {"slug": "bot"}}))
    assert client(server).create_project("bot")["slug"] == "bot"
    keys = {c["headers"]["idempotency-key"] for c in server.calls}
    assert len(server.calls) == 3 and len(keys) == 1
    assert server.calls[0]["headers"]["authorization"] == "Bearer sbx_test"
    assert server.calls[0]["body"] == {"slug": "bot", "name": "bot", "description": "", "isPublic": False, "horizon": 200}


def test_errors_carry_status_code_and_text(server):
    server.on("GET", f"{W}/changes/chg_1", (404, {"error": {"code": "change_missing", "message": "No such change.", "requestId": "r1", "details": {"x": 1}}}))
    with pytest.raises(SealboxError) as err:
        client(server).change("chg_1")
    assert (err.value.status, err.value.code, err.value.text, err.value.request_id, err.value.details) == (404, "change_missing", "No such change.", "r1", {"x": 1})
    assert len(server.calls) == 1


def test_gives_up_after_the_last_retry(server):
    server.on("GET", f"{W}/flags", (502, {"error": {"code": "bad_gateway", "message": "down"}}))
    with pytest.raises(SealboxError) as err:
        client(server, retries=2).flags()
    assert err.value.status == 502 and len(server.calls) == 3


def test_cases_go_up_in_batches_of_500(server):
    server.on("POST", f"{W}/suites/qa/cases", (201, {"added": 500, "first": 0}), (201, {"added": 500, "first": 500}), (201, {"added": 200, "first": 1000}))
    res = client(server).add_cases("qa", ({"input": i} for i in range(1200)))
    assert res == {"added": 1200, "first": 0}
    assert [len(c["body"]["cases"]) for c in server.calls] == [500, 500, 200]


def test_events_go_up_in_batches_of_1000(server):
    server.on("POST", f"{W}/changes/chg_1/events", (202, {"accepted": 1000, "paired": 400}), (202, {"accepted": 5, "paired": 1}))
    res = client(server).track("chg_1", [{"unit": str(i), "arm": "c1", "metric": "m", "value": 1} for i in range(1005)])
    assert res == {"accepted": 1005, "paired": 401}


def test_ledger_pages_until_a_short_page(server):
    page = [{"seq": i} for i in range(1, 501)]
    server.on("GET", f"{W}/changes/chg_1/ledger", (200, {"entries": page}), (200, {"entries": [{"seq": 501}]}))
    assert len(client(server).ledger("chg_1")) == 501
    assert [c["query"] for c in server.calls] == ["after=0", "after=500"]


def test_gate_needs_a_target_and_passes_query(server):
    server.on("GET", f"{W}/gate", (200, {"change": "chg_1", "verdict": "ship", "ship": True, "done": True, "arms": [], "url": "u"}))
    with pytest.raises(ValueError):
        client(server).gate()
    assert client(server).gate(jira="SUP-42")["ship"] is True
    assert server.calls[-1]["query"] == "jira=SUP-42"


def test_provision_switches_to_the_owner_key(server):
    server.on("POST", "/v1/admin/workspaces", (201, {"workspace": {"slug": "new-co"}, "key": "sbx_owner"}))
    server.on("GET", "/v1/w/new-co/projects", (200, {"projects": []}))
    c = Client(server.url)
    c.provision("operator", "New Co", "new-co", "Ana")
    assert server.calls[0]["headers"]["authorization"] == "Bearer operator"
    assert c.projects() == []
    assert server.calls[1]["headers"]["authorization"] == "Bearer sbx_owner"


def test_workspace_is_required():
    with pytest.raises(ValueError):
        Client("http://127.0.0.1:1").projects()
