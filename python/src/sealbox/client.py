from __future__ import annotations

import urllib.parse
from collections.abc import Iterable, Iterator
from typing import Any

from .http import SealboxError, Transport
from .types import CaseDraw, ChangeView, Choice, Gate, SeedDraw, Task

DEFAULT_URL = "https://sealbox.sampark-bhol.workers.dev"
CASE_BATCH = 500
EVENT_BATCH = 1000
PAGE = 500


def _chunks(items: list[Any], size: int) -> Iterator[list[Any]]:
    for i in range(0, len(items), size):
        yield items[i : i + size]


def _q(part: str) -> str:
    return urllib.parse.quote(part, safe="")


class Client:
    def __init__(self, base_url: str = DEFAULT_URL, key: str | None = None, workspace: str | None = None, timeout: float = 30.0, retries: int = 4, transport: Transport | None = None):
        self.http = transport or Transport(base_url, key, timeout, retries)
        self.workspace = workspace

    @property
    def base_url(self) -> str:
        return self.http.base_url

    def _w(self, path: str = "") -> str:
        if not self.workspace:
            raise ValueError("this call needs a workspace")
        return f"/v1/w/{_q(self.workspace)}{path}"

    def _get(self, path: str, **query: Any) -> Any:
        return self.http.call("GET", path, query=query or None)

    def _post(self, path: str, body: Any = None, idempotency: str | None = None) -> Any:
        return self.http.call("POST", path, {} if body is None else body, idempotency=idempotency)

    def _pages(self, path: str) -> list[dict]:
        out: list[dict] = []
        after = 0
        while True:
            page = self._get(path, after=after)["entries"]
            out.extend(page)
            if not page or len(page) < PAGE:
                return out
            after = page[-1]["seq"]

    def provision(self, admin_key: str, name: str, slug: str, owner: str, region: str = "auto") -> dict:
        body = {"name": name, "slug": slug, "owner": owner, "region": region}
        res = self.http.call("POST", "/v1/admin/workspaces", body, key=admin_key)
        self.workspace = res["workspace"]["slug"]
        self.http.key = res["key"]
        return res

    def anchor_key(self) -> str:
        return self._get("/v1/anchor-key")

    def health(self) -> dict:
        return self._get("/v1/health")

    def info(self) -> dict:
        return self._get(self._w())

    def members(self) -> list[dict]:
        return self._get(self._w("/members"))["members"]

    def audit(self) -> list[dict]:
        return self._pages(self._w("/audit"))

    def create_project(self, slug: str, name: str | None = None, description: str = "", public: bool = False, horizon: int = 200) -> dict:
        body = {"slug": slug, "name": name or slug, "description": description, "isPublic": public, "horizon": horizon}
        return self._post(self._w("/projects"), body)["project"]

    def projects(self) -> list[dict]:
        return self._get(self._w("/projects"))["projects"]

    def project(self, slug: str) -> dict:
        return self._get(self._w(f"/projects/{_q(slug)}"))

    def set_public(self, slug: str, public: bool) -> dict:
        return self.http.call("PATCH", self._w(f"/projects/{_q(slug)}"), {"isPublic": public})["project"]

    def create_suite(self, slug: str, name: str | None = None, mode: str = "sealed", instructions: str = "") -> dict:
        return self._post(self._w("/suites"), {"slug": slug, "name": name or slug, "mode": mode, "instructions": instructions})["suite"]

    def suites(self) -> list[dict]:
        return self._get(self._w("/suites"))["suites"]

    def suite(self, slug: str) -> dict:
        return self._get(self._w(f"/suites/{_q(slug)}"))

    def add_cases(self, suite: str, cases: Iterable[dict], batch: int = CASE_BATCH) -> dict:
        added, first = 0, None
        for part in _chunks(list(cases), min(batch, CASE_BATCH)):
            res = self._post(self._w(f"/suites/{_q(suite)}/cases"), {"cases": part})
            added += res["added"]
            first = res["first"] if first is None else first
        return {"added": added, "first": first}

    def seal(self, suite: str) -> dict | None:
        return self._post(self._w(f"/suites/{_q(suite)}/seal"))["sealed"]

    def spent_cases(self, suite: str, after: int = -1, limit: int = 100) -> list[dict]:
        return self._get(self._w(f"/suites/{_q(suite)}/cases"), after=after, limit=limit)["cases"]

    def suite_ledger(self, suite: str) -> list[dict]:
        return self._pages(self._w(f"/suites/{_q(suite)}/ledger"))

    def import_huggingface(self, suite: str, dataset: str, input: list[str], reference: list[str] | None = None, **opts: Any) -> dict:
        body = {"dataset": dataset, "input": input, "reference": reference or [], **opts}
        return self._post(self._w(f"/suites/{_q(suite)}/import/huggingface"), body)

    def create_change(self, spec: dict) -> ChangeView:
        return self._post(self._w("/changes"), spec)["change"]

    def changes(self, project: str | None = None, status: str | None = None) -> list[dict]:
        return self._get(self._w("/changes"), project=project, status=status)["changes"]

    def change(self, change: str) -> ChangeView:
        return self._get(self._w(f"/changes/{_q(change)}"))["change"]

    def stop(self, change: str) -> ChangeView:
        return self._post(self._w(f"/changes/{_q(change)}/stop"))["change"]

    def draw(self, change: str, clusters: int = 16) -> CaseDraw:
        return self._post(self._w(f"/changes/{_q(change)}/draws"), {"clusters": clusters})

    def answer(self, change: str, draw: str, answers: list[dict]) -> ChangeView:
        return self._post(self._w(f"/changes/{_q(change)}/answers"), {"draw": draw, "answers": answers})["change"]

    def seeds(self, change: str, count: int = 8) -> SeedDraw:
        return self._post(self._w(f"/changes/{_q(change)}/seeds"), {"count": count})

    def report_runs(self, change: str, draw: str, results: list[dict]) -> ChangeView:
        return self._post(self._w(f"/changes/{_q(change)}/runs"), {"draw": draw, "results": results})["change"]

    def track(self, change: str, events: Iterable[dict], batch: int = EVENT_BATCH) -> dict:
        accepted = paired = 0
        for part in _chunks(list(events), min(batch, EVENT_BATCH)):
            res = self._post(self._w(f"/changes/{_q(change)}/events"), {"events": part})
            accepted += res["accepted"]
            paired += res["paired"]
        return {"accepted": accepted, "paired": paired}

    def add_pairs(self, change: str, items: list[dict]) -> ChangeView:
        view: ChangeView | None = None
        for part in _chunks(items, 200):
            view = self._post(self._w(f"/changes/{_q(change)}/pairs"), {"items": part})["change"]
        if view is None:
            raise ValueError("no pairs to add")
        return view

    def tasks(self, change: str, status: str = "open") -> list[dict]:
        return self._get(self._w(f"/changes/{_q(change)}/tasks"), status=status)["tasks"]

    def next_review(self) -> tuple[dict | None, Task | None]:
        res = self._get(self._w("/reviews/next"))
        return res["change"], res["task"]

    def review(self, change: str, task: str, choice: Choice, note: str | None = None) -> ChangeView:
        body: dict[str, Any] = {"choice": choice}
        if note:
            body["note"] = note
        return self._post(self._w(f"/changes/{_q(change)}/tasks/{_q(task)}"), body)["change"]

    def ledger(self, change: str) -> list[dict]:
        return self._pages(self._w(f"/changes/{_q(change)}/ledger"))

    def attestation(self, change: str) -> dict:
        return self._get(self._w(f"/changes/{_q(change)}/attestation"))

    def cyclonedx(self, change: str) -> dict:
        return self._get(self._w(f"/changes/{_q(change)}/cyclonedx"))

    def gate(self, change: str | None = None, jira: str | None = None) -> Gate:
        if not change and not jira:
            raise ValueError("pass a change id or a jira issue key")
        return self._get(self._w("/gate"), change=change, jira=jira)

    def flags(self) -> list[dict]:
        return self._get(self._w("/flags"))["flags"]

    def create_key(self, label: str, scopes: list[str]) -> dict:
        return self._post(self._w("/keys"), {"label": label, "scopes": scopes})

    def keys(self) -> list[dict]:
        return self._get(self._w("/keys"))["keys"]

    def revoke_key(self, key_id: str) -> dict:
        return self.http.call("DELETE", self._w(f"/keys/{_q(key_id)}"))

    def subscribe(self, kind: str, label: str, **fields: Any) -> dict:
        return self._post(self._w("/subscriptions"), {"kind": kind, "label": label, **fields})

    def subscriptions(self) -> list[dict]:
        return self._get(self._w("/subscriptions"))["subscriptions"]

    def unsubscribe(self, sub_id: str) -> dict:
        return self.http.call("DELETE", self._w(f"/subscriptions/{_q(sub_id)}"))

    def deliveries(self) -> list[dict]:
        return self._get(self._w("/deliveries"))["deliveries"]

    def public_change(self, workspace: str, change: str) -> dict:
        return self._get(f"/v1/public/{_q(workspace)}/changes/{_q(change)}")

    def public_ledger(self, workspace: str, change: str) -> list[dict]:
        return self._pages(f"/v1/public/{_q(workspace)}/changes/{_q(change)}/ledger")

    def public_attestation(self, workspace: str, change: str) -> dict:
        return self._get(f"/v1/public/{_q(workspace)}/changes/{_q(change)}/attestation")


__all__ = ["Client", "SealboxError", "DEFAULT_URL"]
