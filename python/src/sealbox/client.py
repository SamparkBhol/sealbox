from __future__ import annotations

import json
import random
import time
import urllib.error
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any

DEFAULT_URL = "https://sealbox.sampark-bhol.workers.dev"
RETRYABLE = {429, 500, 502, 503, 504}


class SealboxError(Exception):
    def __init__(self, status: int, code: str, message: str, request_id: str | None = None, details: Any = None):
        super().__init__(f"{status} {code}: {message}")
        self.status = status
        self.code = code
        self.request_id = request_id
        self.details = details


@dataclass
class Client:
    token: str | None = None
    base_url: str = DEFAULT_URL
    timeout: float = 30.0
    retries: int = 4

    def request(self, method: str, path: str, body: Any = None, idempotent: bool = False) -> Any:
        data = None if body is None else json.dumps(body).encode()
        headers = {"accept": "application/json", "user-agent": "sealbox-python/0.1"}
        if data is not None:
            headers["content-type"] = "application/json"
        if self.token:
            headers["authorization"] = f"Bearer {self.token}"
        if idempotent:
            headers["idempotency-key"] = uuid.uuid4().hex
        url = self.base_url.rstrip("/") + path
        for attempt in range(self.retries + 1):
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    raw = res.read()
                    return json.loads(raw) if raw else None
            except urllib.error.HTTPError as err:
                raw = err.read()
                payload = json.loads(raw) if raw.startswith(b"{") else {}
                problem = payload.get("error", {})
                if err.code in RETRYABLE and attempt < self.retries:
                    wait = float(err.headers.get("retry-after") or 0) or (0.5 * 2**attempt + random.random() / 4)
                    time.sleep(min(wait, 20))
                    continue
                raise SealboxError(err.code, problem.get("code", "http_error"), problem.get("message", raw.decode(errors="replace")[:200]), problem.get("requestId"), problem.get("details")) from None
            except (urllib.error.URLError, TimeoutError):
                if attempt < self.retries:
                    time.sleep(0.5 * 2**attempt)
                    continue
                raise
        raise RuntimeError("unreachable")

    def create_project(self, admin_key: str, **spec: Any) -> dict:
        saved, self.token = self.token, admin_key
        try:
            return self.request("POST", "/v1/projects", spec)
        finally:
            self.token = saved

    def set_visibility(self, project: str, public: bool) -> dict:
        return self.request("PATCH", f"/v1/projects/{project}", {"isPublic": public})

    def mint_token(self, project: str, scope: str, label: str) -> dict:
        return self.request("POST", f"/v1/projects/{project}/tokens", {"scope": scope, "label": label})

    def seal(self, project: str, labels: list[str], digest: str, chunk: int = 1000) -> dict:
        result: dict = {}
        for start in range(0, len(labels), chunk):
            rows = [{"id": start + i, "label": label} for i, label in enumerate(labels[start : start + chunk])]
            result = self.request("POST", f"/v1/projects/{project}/labels", {"digest": digest, "labels": rows}, idempotent=True)
        self.request("POST", f"/v1/projects/{project}/labels/close", {})
        return result

    def commit(self, project: str, name: str, commitment: str, claim: float | None = None, baseline: bool = False) -> dict:
        body = {"name": name, "commitment": commitment, "claim": claim, "baseline": baseline}
        return self.request("POST", f"/v1/projects/{project}/candidates", body, idempotent=True)

    def draw(self, project: str, index: int) -> dict:
        return self.request("POST", f"/v1/projects/{project}/candidates/{index}/draw", {}, idempotent=True)

    def reveal(self, project: str, index: int, items: list[dict]) -> dict:
        return self.request("POST", f"/v1/projects/{project}/candidates/{index}/reveal", {"items": items}, idempotent=True)

    def seeds(self, project: str, index: int) -> dict:
        return self.request("POST", f"/v1/projects/{project}/candidates/{index}/seeds", {}, idempotent=True)

    def results(self, project: str, index: int, results: list[dict]) -> dict:
        return self.request("POST", f"/v1/projects/{project}/candidates/{index}/results", {"results": results}, idempotent=True)

    def candidate(self, project: str, index: int) -> dict:
        return self.request("GET", f"/v1/projects/{project}/candidates/{index}")

    def summary(self, project: str) -> dict:
        return self.request("GET", f"/v1/projects/{project}")

    def anchor(self, project: str) -> dict:
        return self.request("POST", f"/v1/projects/{project}/anchor", {})

    def ledger(self, project: str, public: bool = False) -> list[dict]:
        entries: list[dict] = []
        after = 0
        base = f"/v1/public/{project}/ledger" if public else f"/v1/projects/{project}/ledger"
        while True:
            page = self.request("GET", f"{base}?after={after}&limit=500")["entries"]
            entries.extend(page)
            if len(page) < 500:
                return entries
            after = page[-1]["seq"]
