"""MCP server so AI coding agents (Claude Code, Cursor, …) check packages before installing them.

Register it with an agent, e.g. for Claude Code:
    claude mcp add pkgward -- pkgward mcp
"""
from __future__ import annotations

import logging
from typing import Any

try:  # mcp >= 2
    from mcp.server.mcpserver import MCPServer as _Server
except ImportError:  # mcp 1.x
    try:
        from mcp.server.fastmcp import FastMCP as _Server  # type: ignore[no-redef]
    except ImportError as exc:  # pragma: no cover
        raise SystemExit("The MCP server needs the optional dependency: pip install 'pkgward[mcp]'") from exc

from . import activity
from .names import parse_dependency_file
from .scoring import assess, assess_many

logging.getLogger("httpx").setLevel(logging.WARNING)

mcp = _Server(
    "pkgward",
    instructions=(
        "Before installing ANY third-party package (pip, npm, uv, poetry, yarn, pnpm) or adding it to a dependency file, "
        "call check_package. If the verdict is 'block', do not install it: tell the user, and suggest the 'did you mean' "
        "package if one is given. If 'warn', show the user the reasons and ask before installing."
    ),
)


def _summary(a) -> dict[str, Any]:
    return {
        "package": a.name,
        "ecosystem": a.ecosystem,
        "verdict": a.verdict,
        "risk_score": a.score,
        "headline": a.headline,
        "did_you_mean": (a.lookalike or {}).get("target"),
        "reasons": [f"{s.label}: {s.detail}" for s in a.signals if s.weight > 0],
        "trust_signals": [f"{s.label}: {s.detail}" for s in a.signals if s.weight < 0],
        "error": a.error,
    }


@mcp.tool()
async def check_package(name: str, ecosystem: str = "pypi", deep: bool = False) -> dict[str, Any]:
    """Check whether a package is safe to install. ecosystem is 'pypi' or 'npm'.
    deep=True also downloads and statically scans the package's install-time code (slower)."""
    a = await assess(name, ecosystem, deep=deep)
    activity.record_assessments([a], source="agent")
    return _summary(a)


@mcp.tool()
async def scan_dependencies(content: str, filename: str = "requirements.txt") -> dict[str, Any]:
    """Check every dependency in the text of a requirements.txt or package.json file."""
    deps = parse_dependency_file(content, filename)
    results = await assess_many([(d.name, d.ecosystem) for d in deps])
    activity.record_assessments(results, source="agent", context={"file": filename})
    return {
        "total": len(results),
        "blocked": [_summary(r) for r in results if r.verdict == "block"],
        "review": [_summary(r) for r in results if r.verdict in ("warn", "error")],
        "ok": [r.name for r in results if r.verdict == "allow"],
    }


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
