from __future__ import annotations

import hashlib
import threading
import time
from dataclasses import dataclass, field
from typing import Any

from .client import Client

BASELINE = "baseline"


def bucket(flag: str, key: str) -> float:
    digest = hashlib.sha256(f"{flag}:{key}".encode()).digest()
    return int.from_bytes(digest[:8], "big") / 2**64


def assign(flag: str, key: str, weights: dict[str, float]) -> str:
    total = sum(max(0.0, w) for w in weights.values())
    if total <= 0:
        return BASELINE
    point = bucket(flag, key) * total
    edge = 0.0
    arms = sorted(weights)
    for arm in arms:
        edge += max(0.0, weights[arm])
        if point < edge:
            return arm
    return arms[-1]


@dataclass
class Resolution:
    value: Any
    variant: str | None = None
    reason: str = "SPLIT"
    error_code: str | None = None
    error_message: str | None = None
    flag_metadata: dict[str, Any] = field(default_factory=dict)


class Flags:
    def __init__(self, client: Client, ttl: float = 15.0, clock=time.monotonic):
        self.client = client
        self.ttl = ttl
        self.clock = clock
        self._lock = threading.Lock()
        self._at = -float("inf")
        self._flags: dict[str, dict] = {}

    def get(self, key: str) -> dict | None:
        with self._lock:
            if self.clock() - self._at >= self.ttl:
                try:
                    self._flags = {f["key"]: f for f in self.client.flags()}
                    self._at = self.clock()
                except Exception:
                    if not self._flags:
                        raise
        return self._flags.get(key)


def _targeting_key(context: Any) -> str | None:
    if context is None:
        return None
    if isinstance(context, dict):
        return context.get("targeting_key") or context.get("targetingKey")
    return getattr(context, "targeting_key", None)


class _Core:
    def __init__(self, client: Client, ttl: float = 15.0):
        self.flags = Flags(client, ttl)

    def get_metadata(self) -> Any:
        try:
            from openfeature.provider import Metadata

            return Metadata(name="sealbox")
        except ImportError:
            return {"name": "sealbox"}

    def get_provider_hooks(self) -> list:
        return []

    def _resolve(self, flag_key: str, default: Any, context: Any, convert) -> Any:
        try:
            flag = self.flags.get(flag_key)
        except Exception as err:
            return self._details(default, None, "ERROR", "GENERAL", str(err))
        if flag is None:
            return self._details(default, None, "ERROR", "FLAG_NOT_FOUND", f"no flag {flag_key}")
        key = _targeting_key(context)
        if not key:
            return self._details(default, None, "ERROR", "TARGETING_KEY_MISSING", "pass a targeting key so the split is sticky")
        arm = assign(flag_key, key, flag["weights"])
        try:
            value = convert(arm, default)
        except (TypeError, ValueError) as err:
            return self._details(default, arm, "ERROR", "TYPE_MISMATCH", str(err))
        return self._details(value, arm, "SPLIT", None, None, {"change": flag.get("change", "")})

    def _details(self, value: Any, variant: str | None, reason: str, code: str | None, message: str | None, meta: dict | None = None) -> Any:
        try:
            from openfeature.exception import ErrorCode
            from openfeature.flag_evaluation import FlagResolutionDetails, Reason

            return FlagResolutionDetails(
                value=value,
                variant=variant,
                reason=Reason[reason] if reason in Reason.__members__ else reason,
                error_code=ErrorCode[code] if code else None,
                error_message=message,
                flag_metadata=meta or {},
            )
        except ImportError:
            return Resolution(value, variant, reason, code, message, meta or {})

    def resolve_boolean_details(self, flag_key: str, default_value: bool, evaluation_context: Any = None) -> Any:
        return self._resolve(flag_key, default_value, evaluation_context, lambda arm, d: arm != BASELINE)

    def resolve_string_details(self, flag_key: str, default_value: str, evaluation_context: Any = None) -> Any:
        return self._resolve(flag_key, default_value, evaluation_context, lambda arm, d: arm)

    def resolve_integer_details(self, flag_key: str, default_value: int, evaluation_context: Any = None) -> Any:
        return self._resolve(flag_key, default_value, evaluation_context, lambda arm, d: 0 if arm == BASELINE else int(arm.lstrip("c")))

    def resolve_float_details(self, flag_key: str, default_value: float, evaluation_context: Any = None) -> Any:
        return self._resolve(flag_key, default_value, evaluation_context, lambda arm, d: 0.0 if arm == BASELINE else float(arm.lstrip("c")))

    def resolve_object_details(self, flag_key: str, default_value: Any, evaluation_context: Any = None) -> Any:
        return self._resolve(flag_key, default_value, evaluation_context, lambda arm, d: {"arm": arm})


try:
    from openfeature.provider import AbstractProvider

    class SealboxProvider(_Core, AbstractProvider):
        def __init__(self, client: Client, ttl: float = 15.0):
            AbstractProvider.__init__(self)
            _Core.__init__(self, client, ttl)

except ImportError:

    class SealboxProvider(_Core):
        pass


class Tracker:
    def __init__(self, client: Client, change: str, size: int = 500):
        self.client = client
        self.change = change
        self.size = size
        self.buffer: list[dict] = []
        self._lock = threading.Lock()

    def add(self, unit: str, arm: str, metric: str, value: float) -> None:
        with self._lock:
            self.buffer.append({"unit": unit, "arm": arm, "metric": metric, "value": float(value)})
            full = len(self.buffer) >= self.size
        if full:
            self.flush()

    def flush(self) -> dict:
        with self._lock:
            batch, self.buffer = self.buffer, []
        return self.client.track(self.change, batch) if batch else {"accepted": 0, "paired": 0}
