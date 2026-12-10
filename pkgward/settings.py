"""User-adjustable policy, persisted as JSON next to the activity log."""
from __future__ import annotations

import json
from typing import Any

from .config import data_dir

DEFAULTS: dict[str, Any] = {
    "block_at": 60,          # risk score at or above which a package is blocked
    "warn_at": 30,           # risk score at or above which a package needs review
    "deep_scan_default": False,
    "watch_refresh_seconds": 60,
}
LIMITS = {"block_at": (1, 100), "warn_at": (0, 99), "watch_refresh_seconds": (15, 3600)}


def _path():
    return data_dir() / "settings.json"


def load() -> dict[str, Any]:
    s = dict(DEFAULTS)
    try:
        s.update({k: v for k, v in json.loads(_path().read_text(encoding="utf-8")).items() if k in DEFAULTS})
    except (OSError, ValueError):
        pass
    return s


def validate(update: dict[str, Any]) -> dict[str, Any]:
    clean: dict[str, Any] = {}
    for k, v in update.items():
        if k not in DEFAULTS:
            raise ValueError(f"unknown setting: {k}")
        if isinstance(DEFAULTS[k], bool):
            if not isinstance(v, bool):
                raise ValueError(f"{k} must be true or false")
        else:
            if isinstance(v, bool) or not isinstance(v, int):
                raise ValueError(f"{k} must be an integer")
            lo, hi = LIMITS[k]
            if not lo <= v <= hi:
                raise ValueError(f"{k} must be between {lo} and {hi}")
        clean[k] = v
    return clean


def save(update: dict[str, Any]) -> dict[str, Any]:
    s = load()
    s.update(validate(update))
    if s["warn_at"] >= s["block_at"]:
        raise ValueError("warn_at must be lower than block_at")
    p = _path()
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(s, indent=2), encoding="utf-8")
    return s
