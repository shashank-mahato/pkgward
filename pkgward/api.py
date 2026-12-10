"""HTTP API + web dashboard (FastAPI). Run with `pkgward serve`."""
from __future__ import annotations

import logging
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import __version__
from . import corpus as corpus_mod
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
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["GET", "POST"], allow_headers=["*"])

Ecosystem = Literal["pypi", "npm"]


class ScanRequest(BaseModel):
    content: str = Field(..., max_length=MAX_SCAN_BYTES)
    filename: str = Field("requirements.txt", max_length=200)
    deep: bool = False


@app.get("/api/health")
async def health() -> dict[str, Any]:
    return {"ok": True, "version": __version__, "llm_configured": llm_config().configured, "corpus": corpus_mod.stats(corpus_mod.load())}


@app.get("/api/check")
async def check(
    name: str = Query(..., min_length=1, max_length=214),
    ecosystem: Ecosystem = "pypi",
    deep: bool = False,
) -> dict[str, Any]:
    if not is_valid(name.strip(), ecosystem):
        raise HTTPException(422, detail="That is not a valid package name for this registry.")
    result = await assess(name, ecosystem, deep=deep)
    return result.to_dict()


@app.post("/api/scan")
async def scan(req: ScanRequest) -> dict[str, Any]:
    try:
        deps = parse_dependency_file(req.content, req.filename)
    except ValueError as exc:
        raise HTTPException(422, detail=f"Could not parse file: {exc}") from exc
    if not deps:
        raise HTTPException(422, detail="No dependencies found. Paste a requirements.txt or package.json.")
    if len(deps) > MAX_SCAN_DEPS:
        raise HTTPException(413, detail=f"Too many dependencies ({len(deps)}); the limit is {MAX_SCAN_DEPS}.")
    results = await assess_many([(d.name, d.ecosystem) for d in deps], deep=req.deep)
    items = sorted((r.to_dict() for r in results), key=lambda r: -r["score"])
    return {
        "total": len(items),
        "counts": {v: sum(1 for r in items if r["verdict"] == v) for v in ("block", "warn", "allow", "error")},
        "results": items,
    }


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


@app.get("/", include_in_schema=False)
async def index() -> FileResponse:
    return FileResponse(WEB_DIR / "index.html")


app.mount("/static", StaticFiles(directory=WEB_DIR), name="static")
