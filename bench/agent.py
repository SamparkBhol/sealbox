from __future__ import annotations

import random
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

import numpy as np
from sklearn.datasets import fetch_covtype
from sklearn.ensemble import HistGradientBoostingClassifier

DATA = Path(__file__).parent / "data"

GROUPS = {
    "terrain": list(range(0, 10)),
    "wilderness": list(range(10, 14)),
    "soil": list(range(14, 54)),
}

SPACE = {
    "learning_rate": [0.03, 0.05, 0.1, 0.2],
    "max_leaf_nodes": [15, 31, 63],
    "min_samples_leaf": [10, 20, 50, 100],
    "l2_regularization": [0.0, 0.1, 1.0],
    "max_iter": [40, 80, 120],
    "drop": ["", "wilderness", "soil"],
    "seed": list(range(50)),
}


@dataclass(frozen=True)
class Config:
    learning_rate: float = 0.1
    max_leaf_nodes: int = 15
    min_samples_leaf: int = 50
    l2_regularization: float = 0.0
    max_iter: int = 40
    drop: str = "soil"
    seed: int = 0

    def label(self) -> str:
        parts = [f"lr {self.learning_rate}", f"leaves {self.max_leaf_nodes}", f"min leaf {self.min_samples_leaf}", f"l2 {self.l2_regularization}", f"iters {self.max_iter}"]
        if self.drop:
            parts.append(f"without {self.drop}")
        parts.append(f"seed {self.seed}")
        return ", ".join(parts)


@dataclass(frozen=True)
class Splits:
    x_train: np.ndarray
    y_train: np.ndarray
    x_val: np.ndarray
    y_val: np.ndarray
    x_sealed: np.ndarray
    y_sealed: np.ndarray
    x_truth: np.ndarray
    y_truth: np.ndarray


@lru_cache(maxsize=1)
def splits(train: int = 8000, val: int = 2000, sealed: int = 250000, truth: int = 100000) -> Splits:
    data = fetch_covtype(data_home=str(DATA))
    keep = np.isin(data.target, [1, 2])
    rng = np.random.default_rng(20261212)
    x_all, y_all = data.data[keep].astype(np.float32), (data.target[keep] == 2).astype(np.int8)
    order = rng.permutation(len(y_all))
    x, y = x_all[order], y_all[order]
    a, b, c = train, train + val, train + val + sealed
    return Splits(x[:a], y[:a], x[a:b], y[a:b], x[b:c], y[b:c], x[c : c + truth], y[c : c + truth])


def columns(cfg: Config) -> list[int]:
    dropped = set(GROUPS.get(cfg.drop, []))
    return [i for i in range(54) if i not in dropped]


@dataclass(frozen=True)
class Outcome:
    config: Config
    val: np.ndarray
    sealed: np.ndarray
    truth: np.ndarray


@lru_cache(maxsize=4096)
def fit(cfg: Config) -> Outcome:
    s = splits()
    cols = columns(cfg)
    model = HistGradientBoostingClassifier(
        learning_rate=cfg.learning_rate,
        max_leaf_nodes=cfg.max_leaf_nodes,
        min_samples_leaf=cfg.min_samples_leaf,
        l2_regularization=cfg.l2_regularization,
        max_iter=cfg.max_iter,
        early_stopping=False,
        random_state=cfg.seed,
    )
    model.fit(s.x_train[:, cols], s.y_train)
    return Outcome(
        cfg,
        model.predict(s.x_val[:, cols]),
        model.predict(s.x_sealed[:, cols]),
        model.predict(s.x_truth[:, cols]),
    )


def propose(rng: random.Random, incumbent: Config) -> Config:
    if rng.random() < 0.35:
        return replace(incumbent, seed=rng.choice(SPACE["seed"]))
    key = rng.choice([k for k in SPACE if k != "seed"])
    options = [v for v in SPACE[key] if v != getattr(incumbent, key)]
    return replace(incumbent, **{key: rng.choice(options)})
