from __future__ import annotations

import hashlib
from dataclasses import dataclass

LEAF = b"\x00"
NODE = b"\x01"


def leaf_hash(index: int, value: str) -> bytes:
    return hashlib.sha256(LEAF + f"{index}:{value}".encode()).digest()


def node_hash(left: bytes, right: bytes) -> bytes:
    return hashlib.sha256(NODE + left + right).digest()


@dataclass(frozen=True)
class Tree:
    levels: list[list[bytes]]

    @classmethod
    def build(cls, values: list[str]) -> "Tree":
        if not values:
            raise ValueError("cannot commit to an empty prediction set")
        level = [leaf_hash(i, v) for i, v in enumerate(values)]
        levels = [level]
        while len(level) > 1:
            nxt = []
            for i in range(0, len(level), 2):
                nxt.append(node_hash(level[i], level[i + 1]) if i + 1 < len(level) else level[i])
            levels.append(nxt)
            level = nxt
        return cls(levels)

    @property
    def root(self) -> str:
        return self.levels[-1][0].hex()

    def proof(self, index: int) -> list[dict[str, str]]:
        steps = []
        pos = index
        for level in self.levels[:-1]:
            sibling = pos ^ 1
            if sibling < len(level):
                steps.append({"side": "r" if pos % 2 == 0 else "l", "hash": level[sibling].hex()})
            pos >>= 1
        return steps


def verify(root: str, index: int, value: str, proof: list[dict[str, str]]) -> bool:
    current = leaf_hash(index, value)
    for step in proof:
        sibling = bytes.fromhex(step["hash"])
        current = node_hash(sibling, current) if step["side"] == "l" else node_hash(current, sibling)
    return current.hex() == root
