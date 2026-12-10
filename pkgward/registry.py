"""Registry lookups for PyPI and npm (public, unauthenticated APIs).

Every function returns real data or `None`/raises — nothing is estimated or invented.
"""
from __future__ import annotations

import asyncio
import time
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any

import httpx

from .config import USER_AGENT, http_timeout
from .names import NPM, PYPI, normalize


class RegistryError(RuntimeError):
    """The registry could not be reached or returned an unexpected response."""


@dataclass
class PackageInfo:
    ecosystem: str
    name: str
    exists: bool
    summary: str = ""
    latest_version: str = ""
    first_release: str | None = None  # ISO-8601
    latest_release: str | None = None
    release_count: int = 0
    maintainers: list[str] = field(default_factory=list)
    repository_url: str | None = None
    homepage: str | None = None
    downloads: int | None = None  # last month (PyPI) / last week (npm); None = unknown
    downloads_period: str = ""
    install_scripts: dict[str, str] = field(default_factory=dict)  # npm lifecycle scripts
    sdist_url: str | None = None
    releases: list[dict[str, Any]] = field(default_factory=list)  # newest first: version, date, publisher (npm only)
    fetched_at: float = field(default_factory=time.time)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d.pop("fetched_at", None)
        return d

    @property
    def age_days(self) -> float | None:
        if not self.first_release:
            return None
        try:
            ts = datetime.fromisoformat(self.first_release.replace("Z", "+00:00"))
        except ValueError:
            return None
        return (datetime.now(timezone.utc) - ts).total_seconds() / 86400


# ---------------------------------------------------------------- cache
_CACHE: dict[tuple[str, str], tuple[float, PackageInfo]] = {}
_CACHE_TTL = 15 * 60


def _cache_get(key: tuple[str, str]) -> PackageInfo | None:
    hit = _CACHE.get(key)
    if hit and time.time() - hit[0] < _CACHE_TTL:
        return hit[1]
    return None


def _cache_put(key: tuple[str, str], info: PackageInfo) -> None:
    if len(_CACHE) > 5000:
        _CACHE.clear()
    _CACHE[key] = (time.time(), info)


def make_client() -> httpx.AsyncClient:
    return httpx.AsyncClient(
        timeout=http_timeout(),
        headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        follow_redirects=True,
    )


async def _get_json(client: httpx.AsyncClient, url: str, *, retries: int = 2) -> dict | None:
    """GET JSON. Returns None on 404, raises RegistryError on other failures."""
    last_exc: Exception | None = None
    for attempt in range(retries + 1):
        try:
            r = await client.get(url)
        except httpx.HTTPError as exc:
            last_exc = exc
        else:
            if r.status_code == 404:
                return None
            if r.status_code == 429 or r.status_code >= 500:
                last_exc = RegistryError(f"{url} -> HTTP {r.status_code}")
            elif r.status_code != 200:
                raise RegistryError(f"{url} -> HTTP {r.status_code}")
            else:
                try:
                    return r.json()
                except ValueError as exc:
                    raise RegistryError(f"{url} returned invalid JSON") from exc
        await asyncio.sleep(0.6 * (attempt + 1))
    raise RegistryError(str(last_exc))


# ---------------------------------------------------------------- PyPI
def _pick_repo(urls: dict[str, str] | None, homepage: str | None) -> str | None:
    candidates = list((urls or {}).values()) + ([homepage] if homepage else [])
    for u in candidates:
        if u and any(h in u for h in ("github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "sr.ht")):
            return u
    return None


async def pypi_info(name: str, client: httpx.AsyncClient | None = None, *, with_downloads: bool = True) -> PackageInfo:
    key = (PYPI, normalize(name, PYPI))
    hit = _cache_get(key)
    if hit is not None and not (with_downloads and hit.exists and not hit.downloads_period):
        return hit
    own = client is None
    client = client or make_client()
    try:
        data = await _get_json(client, f"https://pypi.org/pypi/{key[1]}/json")
        if data is None:
            info = PackageInfo(PYPI, name, exists=False)
            _cache_put(key, info)
            return info
        meta = data.get("info", {}) or {}
        uploads: list[str] = []
        live_releases = 0
        timeline: list[dict[str, Any]] = []
        for ver, files in (data.get("releases") or {}).items():
            if files:
                live_releases += 1
                times = [f.get("upload_time_iso_8601") or f.get("upload_time") or "" for f in files]
                uploads.extend(times)
                first_t = min((t for t in times if t), default="")
                if first_t:
                    timeline.append({"version": ver, "date": first_t, "yanked": all(f.get("yanked") for f in files)})
        timeline.sort(key=lambda r: r["date"], reverse=True)
        uploads = sorted(u for u in uploads if u)
        if not uploads:  # `releases` may be absent in future API versions
            uploads = sorted(f.get("upload_time_iso_8601", "") for f in data.get("urls", []) if f.get("upload_time_iso_8601"))
        sdist = next((f.get("url") for f in data.get("urls", []) if f.get("packagetype") == "sdist"), None)
        maintainers = [r.get("user") for r in ((data.get("ownership") or {}).get("roles") or []) if r.get("user")]
        if not maintainers:
            maintainers = [m for m in (meta.get("author"), meta.get("maintainer")) if m]
        project_urls = meta.get("project_urls") or {}
        homepage = meta.get("home_page") or project_urls.get("Homepage") or project_urls.get("homepage")
        info = PackageInfo(
            ecosystem=PYPI,
            name=meta.get("name") or name,
            exists=True,
            summary=(meta.get("summary") or "")[:300],
            latest_version=meta.get("version") or "",
            first_release=uploads[0] if uploads else None,
            latest_release=uploads[-1] if uploads else None,
            release_count=live_releases or (1 if uploads else 0),
            maintainers=maintainers,
            repository_url=_pick_repo(project_urls, homepage),
            homepage=homepage,
            sdist_url=sdist,
            releases=timeline[:20],
        )
        if with_downloads:
            try:
                stats = await _get_json(client, f"https://pypistats.org/api/packages/{key[1]}/recent", retries=0)
                if stats and isinstance(stats.get("data"), dict):
                    info.downloads = stats["data"].get("last_month")
                    info.downloads_period = "last month"
            except RegistryError:
                pass  # downloads stay unknown; never guessed
        _cache_put(key, info)
        return info
    finally:
        if own:
            await client.aclose()


# ---------------------------------------------------------------- npm
_LIFECYCLE = ("preinstall", "install", "postinstall", "prepare")


async def npm_info(name: str, client: httpx.AsyncClient | None = None, *, with_downloads: bool = True) -> PackageInfo:
    key = (NPM, normalize(name, NPM))
    hit = _cache_get(key)
    if hit is not None and not (with_downloads and hit.exists and not hit.downloads_period):
        return hit
    own = client is None
    client = client or make_client()
    try:
        encoded = key[1].replace("/", "%2F")
        data = await _get_json(client, f"https://registry.npmjs.org/{encoded}")
        if data is None or "versions" not in data and "time" not in data:
            info = PackageInfo(NPM, name, exists=False)
            _cache_put(key, info)
            return info
        times = data.get("time") or {}
        latest = (data.get("dist-tags") or {}).get("latest", "")
        versions = data.get("versions") or {}
        latest_meta = versions.get(latest, {}) if latest else {}
        scripts = {k: str(v)[:500] for k, v in (latest_meta.get("scripts") or {}).items() if k in _LIFECYCLE}
        repo = data.get("repository") or latest_meta.get("repository")
        repo_url = repo.get("url") if isinstance(repo, dict) else (repo if isinstance(repo, str) else None)
        release_times = sorted(v for k, v in times.items() if k not in ("created", "modified"))
        timeline = []
        for ver, meta_v in versions.items():
            pub = meta_v.get("_npmUser") if isinstance(meta_v, dict) else None
            timeline.append({"version": ver, "date": times.get(ver, ""), "publisher": pub.get("name") if isinstance(pub, dict) else None})
        timeline = sorted((t for t in timeline if t["date"]), key=lambda r: r["date"], reverse=True)[:20]
        info = PackageInfo(
            ecosystem=NPM,
            name=data.get("name") or name,
            exists=True,
            summary=(data.get("description") or "")[:300],
            latest_version=latest,
            first_release=times.get("created") or (release_times[0] if release_times else None),
            latest_release=times.get(latest) or (release_times[-1] if release_times else None),
            release_count=len(versions),
            maintainers=[m.get("name", "") for m in data.get("maintainers") or [] if isinstance(m, dict)],
            repository_url=repo_url,
            homepage=data.get("homepage"),
            install_scripts=scripts,
            releases=timeline,
        )
        if with_downloads:
            try:
                dl = await _get_json(client, f"https://api.npmjs.org/downloads/point/last-week/{encoded}", retries=0)
                if dl and "downloads" in dl:
                    info.downloads = int(dl["downloads"])
                    info.downloads_period = "last week"
            except RegistryError:
                pass
        _cache_put(key, info)
        return info
    finally:
        if own:
            await client.aclose()


async def lookup(name: str, ecosystem: str, client: httpx.AsyncClient | None = None, **kw: Any) -> PackageInfo:
    if ecosystem == PYPI:
        return await pypi_info(name, client, **kw)
    if ecosystem == NPM:
        return await npm_info(name, client, **kw)
    raise ValueError(f"unsupported ecosystem: {ecosystem}")


async def exists(name: str, ecosystem: str, client: httpx.AsyncClient | None = None) -> bool:
    return (await lookup(name, ecosystem, client, with_downloads=False)).exists
