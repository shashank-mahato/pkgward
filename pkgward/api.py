"""HTTP API + web application (FastAPI). Run with `pkgward serve`."""
from __future__ import annotations

import csv
import io
import logging
import os
from typing import Any, Literal

from fastapi import FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__, activity
from . import corpus as corpus_mod
from . import settings as settings_mod
from .config import WEB_DIR, llm_config
from .names import is_valid, parse_dependency_file
from .scoring import assess, assess_many

logging.getLogger("httpx").setLevel(logging.WARNING)

MAX_SCAN_BYTES = 100_000
MAX_SCAN_DEPS = 150

app = FastAPI(
    title="Pkgward API",
    version=__version__,
    description="Predict, watch and block AI-hallucinated package names.",
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["*"])

Ecosystem = Literal["pypi", "npm"]


def _guard_write() -> None:
    """Public demo deployments are read-only for policy and log management."""
    if os.getenv("PKGWARD_PUBLIC") == "1":
        raise HTTPException(403, detail="This is a public demo: settings and the activity log are read-only. Run Pkgward locally to change them.")


def _source(client: str | None) -> str:
    return "web" if (client or "").lower() == "web" else "api"


class ScanRequest(BaseModel):
    content: str = Field(..., max_length=MAX_SCAN_BYTES)
    filename: str = Field("requirements.txt", max_length=200)
    deep: bool = False


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "version": __version__}


@app.get("/api/status")
async def status() -> dict[str, Any]:
    cfg = llm_config()
    return {
        "version": __version__,
        "llm": {"configured": cfg.configured, "provider": cfg.provider, "models": cfg.models},  # never the key
        "corpus": corpus_mod.stats(corpus_mod.load()),
        "storage": "ephemeral" if os.getenv("VERCEL") else "persistent",
        "read_only": os.getenv("PKGWARD_PUBLIC") == "1",
        "registries": ["pypi", "npm"],
    }


@app.get("/api/check")
async def check(
    name: str = Query(..., min_length=1, max_length=214),
    ecosystem: Ecosystem = "pypi",
    deep: bool = False,
    x_pkgward_client: str | None = Header(None),
) -> dict[str, Any]:
    if not is_valid(name.strip(), ecosystem):
        raise HTTPException(422, detail="That is not a valid package name for this registry.")
    result = await assess(name, ecosystem, deep=deep)
    activity.record_assessments([result], source=_source(x_pkgward_client), context={"deep": deep})
    return result.to_dict()


@app.post("/api/scan")
async def scan(req: ScanRequest, x_pkgward_client: str | None = Header(None)) -> dict[str, Any]:
    try:
        deps = parse_dependency_file(req.content, req.filename)
    except ValueError as exc:
        raise HTTPException(422, detail=f"Could not parse file: {exc}") from exc
    if not deps:
        raise HTTPException(422, detail="No dependencies found. Paste a requirements.txt or package.json.")
    if len(deps) > MAX_SCAN_DEPS:
        raise HTTPException(413, detail=f"Too many dependencies ({len(deps)}); the limit is {MAX_SCAN_DEPS}.")
    results = await assess_many([(d.name, d.ecosystem) for d in deps], deep=req.deep)
    src = _source(x_pkgward_client)
    activity.record_assessments(results, source=src, context={"file": req.filename})
    counts = {v: sum(1 for r in results if r.verdict == v) for v in ("block", "warn", "allow", "error")}
    worst = max((r.score for r in results), default=0)
    activity.record("scan", src, package=req.filename, score=worst,
                    verdict="block" if counts["block"] else "warn" if counts["warn"] or counts["error"] else "allow",
                    headline=f"Scanned {req.filename}: {len(results)} dependencies, {counts['block']} blocked, {counts['warn']} to review",
                    detail={"counts": counts, "file": req.filename})
    items = sorted((r.to_dict() for r in results), key=lambda r: -r["score"])
    return {"total": len(items), "counts": counts, "results": items}


@app.get("/api/corpus")
async def corpus(limit: int = Query(500, ge=1, le=5000)) -> dict[str, Any]:
    data = corpus_mod.load()
    entries = sorted(
        data.get("entries", {}).values(),
        key=lambda e: (not e.get("registered_after_prediction"), e.get("status") != "registered", -e.get("times_suggested", 0)),
    )
    return {"stats": corpus_mod.stats(data), "runs": data.get("runs", [])[-10:], "entries": entries[:limit]}


@app.get("/api/feed")
async def feed() -> JSONResponse:
    from .watch import live_feed

    try:
        items = await live_feed()
    except Exception as exc:  # network / XML errors are reported, never faked
        return JSONResponse({"items": [], "error": f"PyPI feed unavailable: {exc.__class__.__name__}"}, status_code=502)
    return JSONResponse({"items": items, "source": "https://pypi.org/rss/packages.xml"})


# ------------------------------------------------------------------ activity
def _split(v: str | None) -> list[str] | None:
    return [x for x in (v or "").split(",") if x] or None


@app.get("/api/dashboard")
async def dashboard(days: int = Query(14, ge=7, le=90)) -> dict[str, Any]:
    recent = activity.query(kinds=["inspect", "scan", "install", "alert", "probe", "watch"], limit=8)
    latest = activity.query(kinds=["inspect"], limit=8)
    return {"summary": activity.summary(days), "recent_events": recent["items"], "latest_inspections": latest["items"],
            "corpus": corpus_mod.stats(corpus_mod.load())}


@app.get("/api/activity")
async def activity_list(
    kind: str | None = None,
    verdict: str | None = None,
    source: str | None = None,
    q: str | None = Query(None, max_length=214),
    days: int | None = Query(None, ge=1, le=365),
    limit: int = Query(50, ge=1, le=500),
    offset: int = Query(0, ge=0),
) -> dict[str, Any]:
    return activity.query(kinds=_split(kind), verdicts=_split(verdict), source=source, q=q, since_days=days, limit=limit, offset=offset)


@app.get("/api/activity/export")
async def activity_export(fmt: Literal["csv", "json"] = "csv", kind: str | None = None, verdict: str | None = None,
                          source: str | None = None, q: str | None = None, days: int | None = None) -> Response:
    data = activity.query(kinds=_split(kind), verdicts=_split(verdict), source=source, q=q, since_days=days, limit=100_000)["items"]
    if fmt == "json":
        return JSONResponse(data, headers={"Content-Disposition": "attachment; filename=pkgward-audit.json"})
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["id", "timestamp", "kind", "source", "ecosystem", "package", "verdict", "score", "headline"])
    for e in data:
        w.writerow([e["id"], e["ts"], e["kind"], e["source"], e["ecosystem"] or "", e["package"] or "", e["verdict"] or "", e["score"] if e["score"] is not None else "", e["headline"] or ""])
    return Response(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": "attachment; filename=pkgward-audit.csv"})


@app.get("/api/notifications")
async def notifications(limit: int = Query(20, ge=1, le=100)) -> dict[str, Any]:
    """Alerts only: predicted names that got registered, and blocked installs."""
    alerts = activity.query(kinds=["alert"], limit=limit)["items"]
    stopped = activity.query(kinds=["install"], verdicts=["block"], limit=limit)["items"]
    items = sorted(alerts + stopped, key=lambda e: e["id"], reverse=True)[:limit]
    return {"items": items}


# ------------------------------------------------------------------ settings
@app.get("/api/settings")
async def get_settings() -> dict[str, Any]:
    return {"settings": settings_mod.load(), "defaults": settings_mod.DEFAULTS}


@app.put("/api/settings")
async def put_settings(request: Request) -> dict[str, Any]:
    _guard_write()
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("expected a JSON object")
        before = settings_mod.load()
        after = settings_mod.save(body)
    except ValueError as exc:
        raise HTTPException(422, detail=str(exc)) from exc
    changed = {k: [before[k], after[k]] for k in after if before.get(k) != after[k]}
    if changed:
        activity.record("settings", "web", headline="Policy updated: " + ", ".join(f"{k} {a}→{b}" for k, (a, b) in changed.items()), detail={"changed": changed})
    return {"settings": after}


@app.delete("/api/activity")
async def clear_activity() -> dict[str, Any]:
    _guard_write()
    n = activity.clear()
    activity.record("settings", "web", headline=f"Activity log cleared ({n} events removed)")
    return {"removed": n}


# ------------------------------------------------------------------ web app
@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
