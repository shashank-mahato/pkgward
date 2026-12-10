"""Typosquat / lookalike detection against the most popular packages of each ecosystem."""
from __future__ import annotations

import json
from dataclasses import dataclass
from functools import lru_cache

from .config import DATA_DIR
from .names import NPM, PYPI, normalize

_HOMOGLYPHS = (("rn", "m"), ("vv", "w"), ("0", "o"), ("1", "l"), ("5", "s"))
_AFFIXES = ("python-", "py-", "py", "-python", "-py", "python3-", "-dev", "-lib", "-sdk", "-api", "-tool", "-tools", "-official", "-js", "js-", "node-", "-node")


@dataclass(frozen=True)
class Lookalike:
    target: str
    rank: int  # 1 = most popular
    target_downloads: int | None
    technique: str  # edit-distance | separator | homoglyph | affix | scope-drop
    distance: int


@lru_cache(maxsize=2)
def _top(ecosystem: str) -> tuple[list[str], dict[str, int], dict[str, int | None]]:
    if ecosystem == PYPI:
        raw = json.loads((DATA_DIR / "top_pypi.json").read_text(encoding="utf-8"))
        names = [normalize(n, PYPI) for n, _ in raw["packages"]]
        downloads = {normalize(n, PYPI): d for n, d in raw["packages"]}
    else:
        raw = json.loads((DATA_DIR / "top_npm.json").read_text(encoding="utf-8"))
        names = [normalize(n, NPM) for n in raw["packages"]]
        downloads = {}
    rank = {}
    for i, n in enumerate(names, start=1):
        rank.setdefault(n, i)
    return names, rank, downloads


def popularity_rank(name: str, ecosystem: str) -> int | None:
    """1-based rank among the bundled top packages, or None if not in the list."""
    _, rank, _ = _top(ecosystem)
    return rank.get(normalize(name, ecosystem))


def damerau_levenshtein(a: str, b: str, max_dist: int = 3) -> int:
    """Optimal-string-alignment distance with early exit above max_dist."""
    if abs(len(a) - len(b)) > max_dist:
        return max_dist + 1
    prev2: list[int] = []
    prev = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        cur = [i] + [0] * len(b)
        row_min = cur[0]
        for j in range(1, len(b) + 1):
            cost = 0 if a[i - 1] == b[j - 1] else 1
            cur[j] = min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost)
            if i > 1 and j > 1 and a[i - 1] == b[j - 2] and a[i - 2] == b[j - 1]:
                cur[j] = min(cur[j], prev2[j - 2] + 1)
            row_min = min(row_min, cur[j])
        if row_min > max_dist:
            return max_dist + 1
        prev2, prev = prev, cur
    return prev[-1]


def _strip_sep(s: str) -> str:
    return s.replace("-", "").replace("_", "").replace(".", "")


def find_lookalike(name: str, ecosystem: str, *, top_n: int = 5000) -> Lookalike | None:
    """Return the most popular package this name imitates, if any.

    A package never imitates itself, and names that are themselves popular are not flagged.
    """
    cand = normalize(name, ecosystem)
    names, rank, downloads = _top(ecosystem)
    own_rank = rank.get(cand)
    if own_rank is not None and own_rank <= top_n:
        return None
    base = cand.split("/", 1)[1] if cand.startswith("@") and "/" in cand else cand
    best: Lookalike | None = None

    def consider(target: str, technique: str, dist: int) -> None:
        nonlocal best
        r = rank[target]
        if own_rank is not None and own_rank < r:
            return  # candidate is more popular than the "target"
        if best is None or (dist, r) < (best.distance, best.rank):
            best = Lookalike(target, r, downloads.get(target), technique, dist)

    stripped = _strip_sep(base)
    deglyphed = base
    for a, b in _HOMOGLYPHS:
        deglyphed = deglyphed.replace(a, b)

    for target in names[:top_n]:
        if target == cand:
            continue
        if target.startswith("@"):
            # scoped targets: only flag an unscoped copy of the exact name (e.g. "@babel/core" -> "core")
            if not cand.startswith("@") and "/" in target and base == target.split("/", 1)[1] and len(base) >= 5:
                consider(target, "scope-drop", 1)
            continue
        t_base = target
        if stripped == _strip_sep(t_base) and base != t_base:
            consider(target, "separator", 1)
            continue
        if deglyphed != base and deglyphed == t_base:
            consider(target, "homoglyph", 1)
            continue
        if len(t_base) >= 4:
            max_d = 1 if len(t_base) <= 6 else 2
            d = damerau_levenshtein(base, t_base, max_d)
            if 0 < d <= max_d:
                consider(target, "edit-distance", d)
                continue
        if len(t_base) >= 4:
            for affix in _AFFIXES:
                if base == t_base + affix or base == affix + t_base:
                    consider(target, "affix", 2)
                    break
    return best
