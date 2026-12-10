"""Turns registry facts, lookalike analysis, corpus matches and static findings into a verdict.

The model is a transparent additive score (0-100). Every point comes from a named signal
with evidence, so a user can see exactly why a package was blocked.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import asdict, dataclass, field
from datetime import datetime
from typing import Any

import httpx

from . import corpus as corpus_mod
from .names import ECOSYSTEMS, is_valid, normalize
from .registry import PackageInfo, RegistryError, lookup, make_client
from .similarity import Lookalike, find_lookalike, popularity_rank
from .static_scan import StaticReport, scan

_PLACEHOLDER = re.compile(r"\b(placeholder|no functionality|reserved (?:name|for)|name reservation|coming soon|security holding package|dummy package)\b", re.I)


@dataclass
class Signal:
    id: str
    label: str
    detail: str
    weight: int  # positive = riskier, negative = more trustworthy

    @property
    def severity(self) -> str:
        if self.weight >= 40:
            return "critical"
        if self.weight >= 15:
            return "high"
        if self.weight > 0:
            return "medium"
        return "trust"


@dataclass
class Assessment:
    name: str
    ecosystem: str
    verdict: str  # block | warn | allow | error
    score: int
    headline: str
    signals: list[Signal] = field(default_factory=list)
    package: dict[str, Any] | None = None
    lookalike: dict[str, Any] | None = None
    corpus: dict[str, Any] | None = None
    static: dict[str, Any] | None = None
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["signals"] = [{**asdict(s), "severity": s.severity} for s in self.signals]
        return d


def _parse_ts(s: str | None) -> datetime | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None


def _fmt_int(n: int | None) -> str:
    return "unknown" if n is None else f"{n:,}"


def _lookalike_signal(la: Lookalike, ecosystem: str) -> Signal:
    techniques = {
        "edit-distance": f"{la.distance} character edit(s) away from",
        "separator": "differs only by separators from",
        "homoglyph": "uses look-alike characters to imitate",
        "affix": "wraps the name of",
        "scope-drop": "drops the npm scope of",
    }
    weight = {"affix": 15, "scope-drop": 30}.get(la.technique, 45 if la.rank <= 1000 else 35)
    pop = f" (#{la.rank} most popular on {ecosystem}" + (f", {la.target_downloads:,} downloads/month)" if la.target_downloads else ")")
    return Signal("lookalike", f"Looks like '{la.target}'", f"Name {techniques[la.technique]} '{la.target}'{pop}.", weight)


def score_signals(
    info: PackageInfo,
    *,
    lookalike: Lookalike | None,
    match: corpus_mod.CorpusMatch | None,
    static: StaticReport | None,
) -> list[Signal]:
    sig: list[Signal] = []
    if match:
        e = match.entry
        sig_detail = (
            f"Suggested {match.times}× by {match.model_count} model(s) in our probes "
            f"(first seen {e.get('first_seen', '')[:10]}) while it did not exist on {info.ecosystem}."
        )
        if info.exists:
            first = _parse_ts(info.first_release)
            seen = _parse_ts(e.get("first_seen"))
            if (first and seen and first > seen) or e.get("registered_after_prediction"):
                sig.append(Signal("predicted-trap", "Registered after LLMs hallucinated it", sig_detail + " Someone registered it afterwards — the slopsquatting pattern.", 60))
            else:
                sig.append(Signal("hallucinated-name", "LLMs hallucinate this name", sig_detail, 25))
        else:
            sig.append(Signal("hallucinated-name", "Known hallucinated name", sig_detail + " Anyone can register it.", 0))
    if not info.exists:
        return sig

    if lookalike:
        sig.append(_lookalike_signal(lookalike, info.ecosystem))

    age = info.age_days
    if age is not None:
        if age < 7:
            sig.append(Signal("very-new", "Published days ago", f"First release {age:.1f} days ago.", 25))
        elif age < 30:
            sig.append(Signal("new", "Published this month", f"First release {age:.0f} days ago.", 15))
        elif age < 180:
            sig.append(Signal("young", "Less than 6 months old", f"First release {age:.0f} days ago.", 5))
        elif age > 730 and (info.downloads or 0) > 100_000:
            sig.append(Signal("established", "Established package", f"{age / 365:.1f} years old with {_fmt_int(info.downloads)} downloads ({info.downloads_period}).", -20))

    if _PLACEHOLDER.search(info.summary or ""):
        sig.append(Signal("placeholder", "Placeholder / name-reservation package", f"Description reads: \"{info.summary[:120]}\" — typical of squatted names.", 20))

    pubs = [r.get("publisher") for r in info.releases if r.get("publisher")]
    if len(pubs) >= 3 and pubs[0] not in pubs[1:]:
        sig.append(Signal("new-publisher", "Latest release by a new publisher", f"Version {info.releases[0]['version']} was published by '{pubs[0]}', who published none of the previous {len(pubs) - 1} releases shown (possible account takeover or hand-over).", 15))

    if info.release_count == 1:
        sig.append(Signal("single-release", "Only one release", "A single version has ever been published.", 8))

    if info.downloads is not None:
        if info.downloads < 100:
            sig.append(Signal("no-adoption", "Almost no downloads", f"{info.downloads:,} downloads ({info.downloads_period}).", 15))
        elif info.downloads < 1000:
            sig.append(Signal("low-adoption", "Few downloads", f"{info.downloads:,} downloads ({info.downloads_period}).", 8))

    if not info.repository_url:
        sig.append(Signal("no-repo", "No source repository linked", "Metadata does not link to GitHub/GitLab/etc., so the code cannot be reviewed upstream.", 8))

    rank = popularity_rank(info.name, info.ecosystem)
    if rank is not None and rank <= 5000:
        sig.append(Signal("popular", f"Top-{5000 if rank > 1000 else 1000} package", f"Ranked #{rank} by downloads on {info.ecosystem}.", -40))

    if static and static.scanned:
        highs = [f for f in static.findings if f.severity == "high"]
        meds = [f for f in static.findings if f.severity == "medium"]
        if highs:
            sig.append(Signal("install-code-high", "Dangerous install-time code", "; ".join(f.detail for f in highs[:4]), min(50, 25 * len(highs))))
        if meds:
            sig.append(Signal("install-code-medium", "Suspicious install-time code", "; ".join(f.detail for f in meds[:4]), min(24, 8 * len(meds))))
    return sig


def _verdict(score: int) -> str:
    from .settings import load as load_settings

    pol = load_settings()
    return "block" if score >= pol["block_at"] else "warn" if score >= pol["warn_at"] else "allow"


async def assess(
    name: str,
    ecosystem: str = "pypi",
    *,
    deep: bool = False,
    corpus: dict[str, Any] | None = None,
    client: httpx.AsyncClient | None = None,
) -> Assessment:
    ecosystem = ecosystem.lower()
    name = name.strip()
    if ecosystem not in ECOSYSTEMS:
        return Assessment(name, ecosystem, "error", 0, "Unsupported ecosystem", error=f"use one of {ECOSYSTEMS}")
    if not is_valid(name, ecosystem):
        return Assessment(name, ecosystem, "error", 0, "Invalid package name", error="name contains characters the registry does not allow")

    corpus = corpus if corpus is not None else corpus_mod.load()
    own = client is None
    client = client or make_client()
    try:
        try:
            info = await lookup(name, ecosystem, client)
        except RegistryError as exc:
            return Assessment(name, ecosystem, "error", 0, "Registry unreachable — could not verify", error=str(exc))

        lookalike = await asyncio.to_thread(find_lookalike, name, ecosystem)
        match = corpus_mod.find(corpus, ecosystem, name)
        static: StaticReport | None = None
        if info.exists and (deep or ecosystem == "npm"):
            static = await scan(info, client)

        signals = score_signals(info, lookalike=lookalike, match=match, static=static)

        if not info.exists:
            score = 100
            headline = f"'{name}' does not exist on {ecosystem}"
            if lookalike:
                headline += f" — did you mean '{lookalike.target}'?"
            signals.insert(0, Signal("nonexistent", "Package does not exist", f"No project named '{normalize(name, ecosystem)}' on {ecosystem}. If an AI suggested it, it is hallucinated — and anyone could register it tomorrow.", 100))
        else:
            score = max(0, min(100, sum(s.weight for s in signals)))
            top = max((s for s in signals if s.weight > 0), key=lambda s: s.weight, default=None)
            headline = {"block": "High risk", "warn": "Review before installing", "allow": "No major risk signals"}[_verdict(score)]
            if top and _verdict(score) != "allow":
                headline += f": {top.label.lower()}"

        return Assessment(
            name=name,
            ecosystem=ecosystem,
            verdict=_verdict(score),
            score=score,
            headline=headline,
            signals=sorted(signals, key=lambda s: -s.weight),
            package=info.to_dict(),
            lookalike=asdict(lookalike) if lookalike else None,
            corpus=match.entry if match else None,
            static=static.to_dict() if static else None,
        )
    finally:
        if own:
            await client.aclose()


async def assess_many(deps: list[tuple[str, str]], *, deep: bool = False, concurrency: int = 8) -> list[Assessment]:
    corpus = corpus_mod.load()
    sem = asyncio.Semaphore(concurrency)
    async with make_client() as client:
        async def one(n: str, e: str) -> Assessment:
            async with sem:
                return await assess(n, e, deep=deep, corpus=corpus, client=client)

        return await asyncio.gather(*(one(n, e) for n, e in deps))
