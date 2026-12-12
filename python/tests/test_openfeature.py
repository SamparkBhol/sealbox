from collections import Counter

from sealbox.openfeature import Flags, SealboxProvider, Tracker, assign, bucket


class FlagClient:
    def __init__(self, flags):
        self.list = flags
        self.calls = 0
        self.tracked = []

    def flags(self):
        self.calls += 1
        return self.list

    def track(self, change, events):
        self.tracked.append((change, list(events)))
        return {"accepted": len(events), "paired": 0}


FLAG = {"key": "checkout", "change": "chg_9", "weights": {"baseline": 0.5, "c1": 0.3, "c2": 0.2}}


def test_buckets_are_stable_and_uniform():
    assert bucket("checkout", "user-1") == bucket("checkout", "user-1")
    assert bucket("checkout", "user-1") != bucket("other", "user-1")
    counts = Counter(assign("checkout", f"u{i}", FLAG["weights"]) for i in range(20000))
    assert abs(counts["baseline"] / 20000 - 0.5) < 0.02
    assert abs(counts["c1"] / 20000 - 0.3) < 0.02
    assert abs(counts["c2"] / 20000 - 0.2) < 0.02


def test_known_assignment_is_pinned():
    assert round(bucket("checkout", "user-42"), 12) == round(int.from_bytes(__import__("hashlib").sha256(b"checkout:user-42").digest()[:8], "big") / 2**64, 12)
    assert assign("checkout", "anyone", {"baseline": 0.0, "c1": 1.0}) == "c1"
    assert assign("checkout", "anyone", {}) == "baseline"


def test_provider_resolves_and_explains():
    client = FlagClient([FLAG])
    p = SealboxProvider(client)
    d = p.resolve_string_details("checkout", "baseline", {"targeting_key": "user-7"})
    assert d.variant in FLAG["weights"] and d.value == d.variant
    assert d.flag_metadata == {"change": "chg_9"}
    b = p.resolve_boolean_details("checkout", False, {"targetingKey": "user-7"})
    assert b.value == (d.variant != "baseline")
    missing = p.resolve_string_details("nope", "fallback", {"targeting_key": "user-7"})
    assert missing.value == "fallback" and str(missing.error_code).endswith("FLAG_NOT_FOUND")
    anon = p.resolve_boolean_details("checkout", True, None)
    assert anon.value is True and str(anon.error_code).endswith("TARGETING_KEY_MISSING")


def test_flags_are_cached_for_the_ttl():
    now = [0.0]
    client = FlagClient([FLAG])
    flags = Flags(client, ttl=15, clock=lambda: now[0])
    for t in (0, 5, 14.9):
        now[0] = t
        flags.get("checkout")
    assert client.calls == 1
    now[0] = 15
    flags.get("checkout")
    assert client.calls == 2


def test_tracker_flushes_in_batches():
    client = FlagClient([])
    t = Tracker(client, "chg_9", size=3)
    for i in range(7):
        t.add(f"u{i}", "c1", "converted", i % 2)
    assert [len(e) for _, e in client.tracked] == [3, 3]
    t.flush()
    assert [len(e) for _, e in client.tracked] == [3, 3, 1]
