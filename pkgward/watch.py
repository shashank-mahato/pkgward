"""Watch registries for the moment a predicted (hallucinated) name gets registered.

Two mechanisms:
1. `check_registrations` re-queries every corpus entry and flags names that now exist,
   recording whether the registration happened *after* we first saw an LLM invent it.
2. `live_feed` reads PyPI's newest-packages RSS feed and flags new registrations that match
   the corpus or imitate a popular package.
"""
from __future__ import annotations

import asyncio
import time
import xml.etree.ElementTree as ET
from datetime import datetime
from email.utils import parsedate_to_datetime
from typing import Any, Callable

from . import activity
from . import corpus as corpus_mod
from .names import PYPI, normalize
from .registry import RegistryError, lookup, make_client
from .scoring import _PLACEHOLDER
from .similarity import find_lookalike

PYPI_NEW_FEED = "https://pypi.org/rss/packages.xml"


def _ts(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


async def check_registrations(corpus_path=None, *, concurrency: int = 6, on_progress: Callable[[str], None] | None = None) -> dict[str, Any]:
    corpus = corpus_mod.load(corpus_path)
    entries = corpus.get("entries", {})
    say = on_progress or (lambda _m: None)
    sem = asyncio.Semaphore(concurrency)
    newly: list[dict[str, Any]] = []
    errors = 0

    async with make_client() as client:
        async def one(e: dict[str, Any]) -> None:
            nonlocal errors
            async with sem:
                try:
                    info = await lookup(e["name"], e["ecosystem"], client, with_downloads=False)
                except RegistryError:
                    errors += 1
                    return
            e["checked_at"] = corpus_mod.now_iso()
            if info.exists and e.get("status") != "registered":
                e["status"] = "registered"
                e["registered_at"] = info.first_release
                first, seen = _ts(info.first_release), _ts(e.get("first_seen"))
                e["registered_after_prediction"] = bool(first and seen and first > seen)
                e["registered_by"] = info.maintainers[:3]
                newly.append(e)
                flag = "AFTER prediction" if e["registered_after_prediction"] else "before our first sighting"
                say(f"  ! {e['ecosystem']}:{e['name']} is now registered ({flag})")
            elif not info.exists and e.get("status") == "registered":
                e["status"] = "removed"  # taken down by the registry

        await asyncio.gather(*(one(e) for e in entries.values()))

    corpus_mod.save(corpus, corpus_path)
    activity.record("watch", "system", headline=f"Re-checked {len(entries)} predicted names: {len(newly)} newly registered",
                    detail={"checked": len(entries), "newly_registered": len(newly), "errors": errors})
    for e in newly:
        activity.record("alert", "system", ecosystem=e["ecosystem"], package=e["name"], verdict="block" if e.get("registered_after_prediction") else "warn",
                        headline=("Predicted name registered after we first saw it hallucinated" if e.get("registered_after_prediction") else "Predicted name is registered"),
                        detail={"registered_at": e.get("registered_at"), "first_seen": e.get("first_seen"), "registered_by": e.get("registered_by")})
    return {"checked": len(entries), "newly_registered": newly, "errors": errors}


_FEED_CACHE: dict[str, tuple[float, list[dict[str, Any]]]] = {}


async def live_feed(corpus: dict[str, Any] | None = None, *, ttl: int = 120) -> list[dict[str, Any]]:
    """Newest PyPI registrations, each annotated with corpus matches and lookalike targets."""
    hit = _FEED_CACHE.get("pypi")
    if hit and time.time() - hit[0] < ttl:
        items = hit[1]
    else:
        async with make_client() as client:
            r = await client.get(PYPI_NEW_FEED, headers={"Accept": "application/rss+xml"})
            r.raise_for_status()
        root = ET.fromstring(r.content)
        items = []
        for it in root.iter("item"):
            title = (it.findtext("title") or "").replace(" added to PyPI", "").strip()
            pub = it.findtext("pubDate")
            try:
                published = parsedate_to_datetime(pub).isoformat() if pub else None
            except (TypeError, ValueError):
                published = None
            items.append({
                "name": title,
                "url": it.findtext("link"),
                "summary": (it.findtext("description") or "")[:200],
                "published": published,
            })
        _FEED_CACHE["pypi"] = (time.time(), items)

    corpus = corpus if corpus is not None else corpus_mod.load()
    out = []
    for item in items:
        name = item["name"]
        match = corpus_mod.find(corpus, PYPI, name)
        la = await asyncio.to_thread(find_lookalike, name, PYPI)
        flags = []
        if match:
            flags.append("predicted-name")
        if la:
            flags.append(f"lookalike:{la.target}")
        if _PLACEHOLDER.search(item["summary"] or ""):
            flags.append("placeholder")
        out.append({**item, "normalized": normalize(name, PYPI), "flags": flags,
                    "corpus": match.entry if match else None,
                    "lookalike": {"target": la.target, "rank": la.rank, "technique": la.technique} if la else None})
    return out
