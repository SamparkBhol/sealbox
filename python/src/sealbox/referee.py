from __future__ import annotations

from dataclasses import dataclass, field
from typing import Callable, Sequence

from .client import Client
from .merkle import Tree


@dataclass
class Submission:
    index: int
    status: str
    effect: float
    interval: tuple[float, float]
    e_value: float
    threshold: float | None
    samples: int
    claim: float | None

    @property
    def kept(self) -> bool:
        return self.status == "kept"

    @classmethod
    def from_view(cls, view: dict) -> "Submission":
        return cls(
            index=view["index"],
            status=view["status"],
            effect=view["effect"],
            interval=(view["interval"]["low"], view["interval"]["high"]),
            e_value=view["eValue"],
            threshold=view["threshold"],
            samples=view["samples"],
            claim=view["claim"],
        )


@dataclass
class Referee:
    client: Client
    project: str
    trees: dict[int, Tree] = field(default_factory=dict)
    values: dict[int, list[str]] = field(default_factory=dict)
    on_round: Callable[[dict], None] | None = None

    def _remember(self, index: int, predictions: Sequence[object]) -> Tree:
        values = [str(p) for p in predictions]
        tree = Tree.build(values)
        self.trees[index] = tree
        self.values[index] = values
        return tree

    def baseline(self, name: str, predictions: Sequence[object]) -> Submission:
        tree = Tree.build([str(p) for p in predictions])
        view = self.client.commit(self.project, name, tree.root, baseline=True)
        self._remember(view["index"], predictions)
        return Submission.from_view(view)

    def adopt(self, index: int, predictions: Sequence[object]) -> None:
        self._remember(index, predictions)

    def judge(self, name: str, predictions: Sequence[object], claim: float | None = None) -> Submission:
        tree = Tree.build([str(p) for p in predictions])
        view = self.client.commit(self.project, name, tree.root, claim=claim)
        index = view["index"]
        self._remember(index, predictions)
        parent = view["parent"]
        if parent not in self.trees:
            raise RuntimeError(f"predictions for parent candidate {parent} are not loaded; call adopt() first")
        while view["status"] == "open":
            ids = self.client.draw(self.project, index)["ids"]
            items = [
                {
                    "id": i,
                    "value": self.values[index][i],
                    "proof": self.trees[index].proof(i),
                    "parentValue": self.values[parent][i],
                    "parentProof": self.trees[parent].proof(i),
                }
                for i in ids
            ]
            view = self.client.reveal(self.project, index, items)
            if self.on_round:
                self.on_round(view)
        return Submission.from_view(view)
