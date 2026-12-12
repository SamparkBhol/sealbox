from __future__ import annotations

import base64
import hashlib
import json
import urllib.request
from typing import Any

REKOR = "https://rekor.sigstore.dev"
PREDICATE = "https://sealbox.dev/verdict/v1"


def pae(payload_type: str, body: bytes) -> bytes:
    return f"DSSEv1 {len(payload_type)} {payload_type} {len(body)} ".encode() + body


def payload(envelope: dict) -> bytes:
    return base64.b64decode(envelope["payload"])


def statement(envelope: dict) -> dict:
    return json.loads(payload(envelope))


def check_signature(envelope: dict, public_pem: str) -> str:
    try:
        from cryptography.exceptions import InvalidSignature
        from cryptography.hazmat.primitives import hashes, serialization
        from cryptography.hazmat.primitives.asymmetric import ec
    except ImportError:
        return "not checked"
    key = serialization.load_pem_public_key(public_pem.encode())
    if not isinstance(key, ec.EllipticCurvePublicKey):
        return "invalid"
    message = pae(envelope["payloadType"], payload(envelope))
    for sig in envelope.get("signatures", []):
        try:
            key.verify(base64.b64decode(sig["sig"]), message, ec.ECDSA(hashes.SHA256()))
            return "valid"
        except (InvalidSignature, ValueError):
            continue
    return "invalid"


def anchor_digest(envelope: dict) -> str:
    return hashlib.sha256(b"sealbox-verdict:" + payload(envelope)).hexdigest()


def rekor_digest(uuid: str, timeout: float = 20.0) -> str:
    with urllib.request.urlopen(f"{REKOR}/api/v1/log/entries/{uuid}", timeout=timeout) as res:
        found: dict[str, Any] = json.loads(res.read())
    entry = next(iter(found.values()))
    body = json.loads(base64.b64decode(entry["body"]))
    return body["spec"]["data"]["hash"]["value"]
