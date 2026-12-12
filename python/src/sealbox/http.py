from __future__ import annotations

import json
import random
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from dataclasses import dataclass
from typing import Any

RETRYABLE = {429, 500, 502, 503, 504}
USER_AGENT = "sealbox-python/0.2"


class SealboxError(Exception):
    def __init__(self, status: int, code: str, text: str, request_id: str | None = None, details: Any = None):
        super().__init__(f"{status} {code}: {text}")
        self.status = status
        self.code = code
        self.text = text
        self.request_id = request_id
        self.details = details


def _problem(status: int, raw: bytes) -> SealboxError:
    try:
        payload = json.loads(raw) if raw else {}
    except ValueError:
        payload = {}
    err = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(err, dict):
        return SealboxError(status, "http_error", raw.decode(errors="replace")[:200] or f"HTTP {status}")
    return SealboxError(status, err.get("code", "http_error"), err.get("message", ""), err.get("requestId"), err.get("details"))


@dataclass
class Transport:
    base_url: str
    key: str | None = None
    timeout: float = 30.0
    retries: int = 4
    backoff: float = 0.5

    def url(self, path: str, query: dict[str, Any] | None = None) -> str:
        url = self.base_url.rstrip("/") + path
        if query:
            clean = {k: v for k, v in query.items() if v is not None}
            if clean:
                url += "?" + urllib.parse.urlencode(clean)
        return url

    def _wait(self, attempt: int, retry_after: str | None) -> None:
        try:
            hinted = float(retry_after) if retry_after else 0.0
        except ValueError:
            hinted = 0.0
        time.sleep(min(hinted or self.backoff * 2**attempt + random.random() * self.backoff / 2, 30.0))

    def send(self, method: str, path: str, body: Any = None, query: dict[str, Any] | None = None, key: str | None = None, idempotency: str | None = None) -> tuple[int, Any]:
        data = None if body is None else json.dumps(body).encode()
        headers = {"accept": "application/json", "user-agent": USER_AGENT}
        if data is not None:
            headers["content-type"] = "application/json"
        token = key or self.key
        if token:
            headers["authorization"] = f"Bearer {token}"
        if method == "POST":
            headers["idempotency-key"] = idempotency or uuid.uuid4().hex
        url = self.url(path, query)
        for attempt in range(self.retries + 1):
            req = urllib.request.Request(url, data=data, method=method, headers=headers)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout) as res:
                    raw = res.read()
                    if "json" not in (res.headers.get("content-type") or "json"):
                        return res.status, raw.decode()
                    return res.status, json.loads(raw) if raw else None
            except urllib.error.HTTPError as err:
                raw = err.read()
                if err.code in RETRYABLE and attempt < self.retries:
                    self._wait(attempt, err.headers.get("retry-after"))
                    continue
                raise _problem(err.code, raw) from None
            except (urllib.error.URLError, TimeoutError, ConnectionError):
                if attempt < self.retries:
                    self._wait(attempt, None)
                    continue
                raise
        raise RuntimeError("unreachable")

    def call(self, method: str, path: str, body: Any = None, query: dict[str, Any] | None = None, **kw: Any) -> Any:
        return self.send(method, path, body, query, **kw)[1]
