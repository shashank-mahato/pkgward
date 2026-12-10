"""Persistent activity log (SQLite). Every inspection, scan, guarded install, probe run, registry
watch and settings change is recorded here. The dashboard, firewall-activity and audit-log
screens read only from this table: nothing is synthesised."""
from __future__ import annotations

import json
import os
import sqlite3
import threading
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Iterable

from .config import data_dir

_LOCK = threading.Lock()
_SCHEMA = """
CREATE TABLE IF NOT EXISTS events (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  ts        TEXT NOT NULL,
  kind      TEXT NOT NULL,      -- inspect | scan | install | probe | watch | settings | alert
  source    TEXT NOT NULL,      -- web | api | cli | agent | system
  ecosystem TEXT,
  package   TEXT,
  verdict   TEXT,               -- block | warn | allow | error
  score     INTEGER,
  headline  TEXT,
  detail    TEXT                -- JSON
);
CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);
CREATE INDEX IF NOT EXISTS idx_events_kind ON events(kind);
CREATE INDEX IF NOT EXISTS idx_events_pkg ON events(ecosystem, package);
"""

KINDS = ("inspect", "scan", "install", "probe", "watch", "settings", "alert")
SOURCES = ("web", "api", "cli", "agent", "system")


def db_path() -> Path:
    return data_dir() / "activity.db"


def _connect() -> sqlite3.Connection:
    path = db_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(path, timeout=10)
    con.row_factory = sqlite3.Row
    con.executescript(_SCHEMA)
    return con


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def record(kind: str, source: str, *, ecosystem: str | None = None, package: str | None = None,
           verdict: str | None = None, score: int | None = None, headline: str | None = None,
           detail: dict[str, Any] | None = None) -> None:
    """Best-effort write. Logging must never break the security check itself."""
    if os.getenv("PKGWARD_DISABLE_ACTIVITY") == "1":
        return
    try:
        with _LOCK, _connect() as con:
            con.execute(
                "INSERT INTO events (ts, kind, source, ecosystem, package, verdict, score, headline, detail) VALUES (?,?,?,?,?,?,?,?,?)",
                (now(), kind, source if source in SOURCES else "api", ecosystem, package, verdict, score, headline,
                 json.dumps(detail, default=str) if detail else None),
            )
    except sqlite3.Error:
        pass


def record_assessments(results: Iterable[Any], *, source: str, kind: str = "inspect", context: dict[str, Any] | None = None) -> None:
    for a in results:
        top = [s.label for s in a.signals if s.weight > 0][:3]
        record(kind, source, ecosystem=a.ecosystem, package=a.name, verdict=a.verdict, score=a.score,
               headline=a.headline, detail={**(context or {}), "signals": top, **({"error": a.error} if a.error else {})})


def _row(r: sqlite3.Row) -> dict[str, Any]:
    d = dict(r)
    d["detail"] = json.loads(d["detail"]) if d.get("detail") else {}
    return d


def query(*, kinds: list[str] | None = None, verdicts: list[str] | None = None, source: str | None = None,
          q: str | None = None, since_days: int | None = None, limit: int = 100, offset: int = 0) -> dict[str, Any]:
    where, args = [], []
    if kinds:
        where.append(f"kind IN ({','.join('?' * len(kinds))})")
        args += kinds
    if verdicts:
        where.append(f"verdict IN ({','.join('?' * len(verdicts))})")
        args += verdicts
    if source:
        where.append("source = ?")
        args.append(source)
    if q:
        where.append("(package LIKE ? OR headline LIKE ?)")
        args += [f"%{q}%", f"%{q}%"]
    if since_days:
        where.append("ts >= ?")
        args.append((datetime.now(timezone.utc) - timedelta(days=since_days)).isoformat(timespec="seconds"))
    clause = ("WHERE " + " AND ".join(where)) if where else ""
    with _connect() as con:
        total = con.execute(f"SELECT COUNT(*) FROM events {clause}", args).fetchone()[0]
        rows = con.execute(f"SELECT * FROM events {clause} ORDER BY id DESC LIMIT ? OFFSET ?", [*args, limit, offset]).fetchall()
    return {"total": total, "items": [_row(r) for r in rows]}


def summary(days: int = 14) -> dict[str, Any]:
    """Aggregates for the dashboard, computed from recorded events only."""
    since = (datetime.now(timezone.utc) - timedelta(days=days - 1)).date().isoformat()
    with _connect() as con:
        insp = con.execute(
            "SELECT verdict, COUNT(*) n, COUNT(DISTINCT ecosystem||':'||lower(package)) u FROM events "
            "WHERE kind IN ('inspect') GROUP BY verdict").fetchall()
        by_verdict = {r["verdict"]: r["n"] for r in insp}
        unique = con.execute("SELECT COUNT(DISTINCT ecosystem||':'||lower(package)) FROM events WHERE kind='inspect'").fetchone()[0]
        installs = con.execute("SELECT verdict, COUNT(*) n FROM events WHERE kind='install' GROUP BY verdict").fetchall()
        inst = {r["verdict"]: r["n"] for r in installs}
        buckets = con.execute(
            "SELECT CASE WHEN score>=80 THEN '80-100' WHEN score>=60 THEN '60-79' WHEN score>=40 THEN '40-59' "
            "WHEN score>=20 THEN '20-39' ELSE '0-19' END b, COUNT(*) n FROM events WHERE kind='inspect' AND verdict!='error' GROUP BY b").fetchall()
        daily = con.execute(
            "SELECT substr(ts,1,10) d, verdict, COUNT(*) n FROM events WHERE kind='inspect' AND substr(ts,1,10) >= ? GROUP BY d, verdict",
            (since,)).fetchall()
        sources = con.execute("SELECT source, COUNT(*) n FROM events WHERE kind='inspect' GROUP BY source").fetchall()
        top_blocked = con.execute(
            "SELECT ecosystem, package, COUNT(*) n, MAX(score) s, MAX(ts) last FROM events WHERE kind='inspect' AND verdict='block' "
            "GROUP BY ecosystem, lower(package) ORDER BY n DESC, last DESC LIMIT 6").fetchall()
    series: dict[str, dict[str, int]] = {}
    start = datetime.fromisoformat(since)
    for i in range(days):
        series[(start + timedelta(days=i)).date().isoformat()] = {"block": 0, "warn": 0, "allow": 0, "error": 0}
    for r in daily:
        if r["d"] in series and r["verdict"] in series[r["d"]]:
            series[r["d"]][r["verdict"]] += r["n"]
    order = ["0-19", "20-39", "40-59", "60-79", "80-100"]
    bmap = {r["b"]: r["n"] for r in buckets}
    return {
        "inspections": sum(by_verdict.values()),
        "unique_packages": unique,
        "by_verdict": {v: by_verdict.get(v, 0) for v in ("allow", "warn", "block", "error")},
        "installs": {"allowed": inst.get("allow", 0) + inst.get("warn", 0), "stopped": inst.get("block", 0) + inst.get("error", 0)},
        "risk_distribution": [{"bucket": b, "count": bmap.get(b, 0)} for b in order],
        "daily": [{"date": d, **v} for d, v in series.items()],
        "sources": {r["source"]: r["n"] for r in sources},
        "top_blocked": [dict(r) for r in top_blocked],
    }


def clear() -> int:
    with _LOCK, _connect() as con:
        n = con.execute("SELECT COUNT(*) FROM events").fetchone()[0]
        con.execute("DELETE FROM events")
    return n
