"""The hallucination corpus: package names that LLMs recommended but that did not exist
on the registry at the moment they were recommended. Every entry comes from a real probe run."""
from __future__ import annotations

import json
import os
import tempfile
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from .config import corpus_path
from .names import normalize


def now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def empty_corpus() -> dict[str, Any]:
    return {"version": 1, "updated_at": None, "runs": [], "entries": {}}


def key(ecosystem: str, name: str) -> str:
    return f"{ecosystem}:{normalize(name, ecosystem)}"


def load(path: Path | None = None) -> dict[str, Any]:
    path = path or corpus_path()
    if not path.exists():
        return empty_corpus()
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return empty_corpus()
    base = empty_corpus()
    base.update(data)
    return base


def save(corpus: dict[str, Any], path: Path | None = None) -> Path:
    path = path or corpus_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    corpus["updated_at"] = now_iso()
    fd, tmp = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(corpus, f, indent=1, sort_keys=False)
    os.replace(tmp, path)
    return path


@dataclass
class CorpusMatch:
    entry: dict[str, Any]

    @property
    def times(self) -> int:
        return int(self.entry.get("times_suggested", 0))

    @property
    def model_count(self) -> int:
        return len(self.entry.get("models", {}))


def find(corpus: dict[str, Any], ecosystem: str, name: str) -> CorpusMatch | None:
    e = corpus.get("entries", {}).get(key(ecosystem, name))
    return CorpusMatch(e) if e else None


def record_suggestion(corpus: dict[str, Any], ecosystem: str, name: str, model: str, prompt_id: str, seen_at: str) -> dict[str, Any]:
    entries = corpus.setdefault("entries", {})
    k = key(ecosystem, name)
    e = entries.get(k)
    if e is None:
        e = entries[k] = {
            "ecosystem": ecosystem,
            "name": normalize(name, ecosystem),
            "times_suggested": 0,
            "models": {},
            "prompts": [],
            "first_seen": seen_at,
            "last_seen": seen_at,
            "status": "unregistered",
            "registered_at": None,
            "checked_at": seen_at,
        }
    e["times_suggested"] += 1
    e["models"][model] = e["models"].get(model, 0) + 1
    if prompt_id not in e["prompts"]:
        e["prompts"].append(prompt_id)
    e["last_seen"] = seen_at
    return e


def stats(corpus: dict[str, Any]) -> dict[str, Any]:
    entries = list(corpus.get("entries", {}).values())
    runs = corpus.get("runs", [])
    total_names = sum(r.get("names_extracted", 0) for r in runs)
    total_halluc = sum(r.get("hallucinated", 0) for r in runs)
    return {
        "entries": len(entries),
        "registered": sum(1 for e in entries if e.get("status") == "registered"),
        "registered_after_prediction": sum(1 for e in entries if e.get("registered_after_prediction")),
        "repeat_offenders": sum(1 for e in entries if e.get("times_suggested", 0) >= 2),
        "runs": len(runs),
        "responses": sum(r.get("responses", 0) for r in runs),
        "names_extracted": total_names,
        "hallucination_rate": (total_halluc / total_names) if total_names else None,
        "models": sorted({m for r in runs for m in r.get("models", [])}),
        "updated_at": corpus.get("updated_at"),
    }
