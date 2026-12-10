"""Command-line interface: `pkgward <command>`."""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from . import __version__
from . import activity
from . import corpus as corpus_mod
from .names import NPM, PYPI, parse_dependency_file

if os.name == "nt":  # enable ANSI colours on Windows terminals
    os.system("")
for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    except (AttributeError, ValueError):
        pass

_COLORS = {"block": "\033[1;31m", "warn": "\033[1;33m", "allow": "\033[1;32m", "error": "\033[1;35m", "dim": "\033[2m", "reset": "\033[0m", "bold": "\033[1m"}


def c(key: str, text: str) -> str:
    if not sys.stdout.isatty() or os.getenv("NO_COLOR"):
        return text
    return f"{_COLORS[key]}{text}{_COLORS['reset']}"


def print_assessment(a, verbose: bool = True) -> None:
    tag = {"block": "BLOCK", "warn": "WARN ", "allow": "ALLOW", "error": "ERROR"}[a.verdict]
    print(f"{c(a.verdict, tag)}  {c('bold', a.name)} {c('dim', '(' + a.ecosystem + ')')}  risk {a.score}/100 — {a.headline}")
    if a.error:
        print(f"       {c('dim', a.error)}")
    if verbose:
        for s in a.signals:
            sign = "+" if s.weight > 0 else ""
            print(f"       {c('dim', f'{sign}{s.weight:>4}')}  {s.label}: {c('dim', s.detail)}")


def _exit_code(results) -> int:
    if any(r.verdict == "block" for r in results):
        return 2
    if any(r.verdict in ("warn", "error") for r in results):
        return 1
    return 0


def _record_scan(source: str, filename: str, results) -> None:
    counts = {v: sum(1 for r in results if r.verdict == v) for v in ("block", "warn", "allow", "error")}
    worst = max(results, key=lambda r: r.score, default=None)
    activity.record("scan", source, verdict="block" if counts["block"] else "warn" if counts["warn"] or counts["error"] else "allow",
                    score=worst.score if worst else 0, package=filename,
                    headline=f"Scanned {filename}: {len(results)} dependencies, {counts['block']} blocked, {counts['warn']} to review",
                    detail={"counts": counts, "file": filename})


def cmd_check(args) -> int:
    from .scoring import assess_many

    eco = NPM if args.npm else PYPI
    results = asyncio.run(assess_many([(n, eco) for n in args.names], deep=args.deep))
    activity.record_assessments(results, source="cli")
    if args.json:
        print(json.dumps([r.to_dict() for r in results], indent=2))
    else:
        for r in results:
            print_assessment(r, verbose=not args.quiet)
    return _exit_code(results)


def cmd_scan(args) -> int:
    from .scoring import assess_many

    path = Path(args.file)
    try:
        deps = parse_dependency_file(path.read_text(encoding="utf-8"), path.name)
    except (OSError, ValueError) as exc:
        print(f"error: could not read {path}: {exc}", file=sys.stderr)
        return 3
    if not deps:
        print("No dependencies found.")
        return 0
    results = asyncio.run(assess_many([(d.name, d.ecosystem) for d in deps], deep=args.deep))
    activity.record_assessments(results, source="cli", context={"file": path.name})
    _record_scan("cli", path.name, results)
    if args.json:
        print(json.dumps([r.to_dict() for r in results], indent=2))
        return _exit_code(results)
    for r in sorted(results, key=lambda r: -r.score):
        print_assessment(r, verbose=r.verdict != "allow")
    counts = {v: sum(1 for r in results if r.verdict == v) for v in ("block", "warn", "allow", "error")}
    print(f"\n{len(results)} dependencies: {c('block', str(counts['block']) + ' blocked')}, {c('warn', str(counts['warn']) + ' to review')}, {c('allow', str(counts['allow']) + ' ok')}" + (f", {counts['error']} unverified" if counts["error"] else ""))
    return _exit_code(results)


def cmd_install(args) -> int:
    from .scoring import assess_many

    eco = NPM if args.npm else PYPI
    names = [n for n in args.packages if not n.startswith("-")]
    results = asyncio.run(assess_many([(n.split("==")[0].split(">=")[0].split("[")[0] if eco == PYPI else n, eco) for n in names], deep=args.deep))
    for r in results:
        print_assessment(r, verbose=r.verdict != "allow")
    blocked = [r for r in results if r.verdict in ("block", "error")]
    activity.record_assessments(results, source="cli")
    for r in results:
        stopped = r.verdict in ("block", "error") and not args.force
        activity.record("install", "cli", ecosystem=r.ecosystem, package=r.name, verdict="block" if stopped else "allow",
                        score=r.score, headline=("Install stopped: " if stopped else "Install allowed: ") + r.headline,
                        detail={"forced": bool(args.force and r.verdict in ("block", "error")), "assessed_verdict": r.verdict})
    if blocked and not args.force:
        print(c("block", f"\nInstall aborted: {len(blocked)} package(s) blocked or unverifiable. Use --force to override."))
        return 2
    if eco == PYPI:
        cmd = [sys.executable, "-m", "pip", "install", *args.packages]
    else:
        npm = shutil.which("npm") or shutil.which("npm.cmd")
        if not npm:
            print("error: npm not found on PATH", file=sys.stderr)
            return 3
        cmd = [npm, "install", *args.packages]
    print(c("dim", "$ " + " ".join(cmd)))
    return subprocess.call(cmd)


def cmd_probe(args) -> int:
    from .probe import LLMError, run_probe

    models = [m.strip() for m in args.models.split(",")] if args.models else None
    try:
        res = asyncio.run(run_probe(models=models, samples=args.samples, limit=args.limit, ecosystem=args.ecosystem, concurrency=args.concurrency, on_progress=print))
    except LLMError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    run = res.run
    print(f"\nRun {run['id']}: {run['responses']} responses ({run['errors']} errors), {run['names_extracted']} package names extracted, "
          f"{run['hallucinated']} hallucinated, {len(res.new_names)} new corpus entries.")
    return 0


def cmd_models(_args) -> int:
    from .probe import LLMError, list_models

    try:
        for m in asyncio.run(list_models()):
            print(m)
    except LLMError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 3
    return 0


def cmd_watch(_args) -> int:
    from .watch import check_registrations

    res = asyncio.run(check_registrations(on_progress=print))
    print(f"Checked {res['checked']} predicted names: {len(res['newly_registered'])} newly registered, {res['errors']} lookups failed.")
    return 1 if res["newly_registered"] else 0


def cmd_feed(args) -> int:
    from .watch import live_feed

    items = asyncio.run(live_feed())
    for it in items:
        if args.all or it["flags"]:
            flags = ", ".join(it["flags"]) or "-"
            print(f"{(it['published'] or '')[:19]}  {it['name']:40} {c('warn' if it['flags'] else 'dim', flags)}")
    return 0


def cmd_stats(_args) -> int:
    print(json.dumps(corpus_mod.stats(corpus_mod.load()), indent=2))
    return 0


def cmd_serve(args) -> int:
    import uvicorn

    uvicorn.run("pkgward.api:app", host=args.host, port=args.port, reload=args.reload)
    return 0


def cmd_mcp(_args) -> int:
    from .mcp_server import main as mcp_main

    mcp_main()
    return 0


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="pkgward", description="Predict, watch and block AI-hallucinated package names.")
    p.add_argument("--version", action="version", version=f"pkgward {__version__}")
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("check", help="assess one or more package names")
    s.add_argument("names", nargs="+")
    s.add_argument("--npm", action="store_true", help="npm instead of PyPI")
    s.add_argument("--deep", action="store_true", help="also download and statically scan install code")
    s.add_argument("--json", action="store_true")
    s.add_argument("-q", "--quiet", action="store_true")
    s.set_defaults(func=cmd_check)

    s = sub.add_parser("scan", help="assess every dependency in requirements.txt / package.json")
    s.add_argument("file")
    s.add_argument("--deep", action="store_true")
    s.add_argument("--json", action="store_true")
    s.set_defaults(func=cmd_scan)

    s = sub.add_parser("install", help="guarded pip/npm install: blocks risky packages")
    s.add_argument("packages", nargs="+")
    s.add_argument("--npm", action="store_true")
    s.add_argument("--deep", action="store_true")
    s.add_argument("--force", action="store_true", help="install even if blocked")
    s.set_defaults(func=cmd_install)

    s = sub.add_parser("probe", help="ask LLMs coding questions and record hallucinated package names")
    s.add_argument("--models", help="comma-separated model ids (default: from .env)")
    s.add_argument("--samples", type=int, default=2, help="answers per prompt per model")
    s.add_argument("--limit", type=int, help="only the first N prompts")
    s.add_argument("--ecosystem", choices=[PYPI, NPM])
    s.add_argument("--concurrency", type=int, default=2)
    s.set_defaults(func=cmd_probe)

    sub.add_parser("models", help="list models available to your LLM key").set_defaults(func=cmd_models)
    sub.add_parser("watch", help="check whether predicted names have been registered").set_defaults(func=cmd_watch)
    s = sub.add_parser("feed", help="scan PyPI's newest registrations for predicted names and lookalikes")
    s.add_argument("--all", action="store_true", help="show unflagged packages too")
    s.set_defaults(func=cmd_feed)
    sub.add_parser("stats", help="corpus statistics").set_defaults(func=cmd_stats)

    s = sub.add_parser("serve", help="run the web dashboard + API")
    s.add_argument("--host", default="127.0.0.1")
    s.add_argument("--port", type=int, default=8000)
    s.add_argument("--reload", action="store_true")
    s.set_defaults(func=cmd_serve)

    sub.add_parser("mcp", help="run the MCP server (stdio) for AI coding agents").set_defaults(func=cmd_mcp)
    return p


def main(argv: list[str] | None = None) -> None:
    args = build_parser().parse_args(argv)
    try:
        sys.exit(args.func(args))
    except KeyboardInterrupt:
        sys.exit(130)


if __name__ == "__main__":
    main()
