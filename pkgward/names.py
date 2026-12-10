"""Package-name normalisation and dependency-file parsing."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass

PYPI = "pypi"
NPM = "npm"
ECOSYSTEMS = (PYPI, NPM)

_PEP503 = re.compile(r"[-_.]+")
_PYPI_VALID = re.compile(r"^[A-Za-z0-9]([A-Za-z0-9._-]*[A-Za-z0-9])?$")
_NPM_VALID = re.compile(r"^(@[a-z0-9][a-z0-9._~-]*/)?[a-z0-9][a-z0-9._~-]*$")


def normalize(name: str, ecosystem: str = PYPI) -> str:
    """Canonical form used for lookups and comparisons."""
    name = name.strip()
    if ecosystem == PYPI:
        return _PEP503.sub("-", name).lower()
    return name.lower()


def is_valid(name: str, ecosystem: str = PYPI) -> bool:
    if not name or len(name) > 214:
        return False
    if ecosystem == PYPI:
        return bool(_PYPI_VALID.match(name))
    return bool(_NPM_VALID.match(name.lower()))


@dataclass(frozen=True)
class Dependency:
    name: str
    ecosystem: str
    spec: str = ""
    line: int = 0


_REQ_NAME = re.compile(r"^\s*([A-Za-z0-9][A-Za-z0-9._-]*)\s*(\[[^\]]*\])?\s*(.*)$")


def parse_requirements(text: str) -> list[Dependency]:
    """Parse a requirements.txt. Skips options (-r, -e, --index-url), URLs and comments."""
    deps: list[Dependency] = []
    for i, raw in enumerate(text.splitlines(), start=1):
        line = raw.split("#", 1)[0].strip()
        if not line or line.startswith("-") or "://" in line or line.startswith((".", "/")):
            continue
        line = line.split(";", 1)[0].strip()  # drop environment markers
        m = _REQ_NAME.match(line)
        if m:
            deps.append(Dependency(m.group(1), PYPI, m.group(3).strip(), i))
    return deps


def parse_package_json(text: str) -> list[Dependency]:
    data = json.loads(text)
    if not isinstance(data, dict):
        raise ValueError("package.json must be a JSON object")
    deps: list[Dependency] = []
    for section in ("dependencies", "devDependencies", "optionalDependencies", "peerDependencies"):
        block = data.get(section) or {}
        if isinstance(block, dict):
            for name, spec in block.items():
                deps.append(Dependency(str(name), NPM, str(spec)))
    return deps


# Commands must start a line (optionally after a shell prompt) or an inline-code span, so prose such as
# "you can pip install it and then run" is not mistaken for package names.
_CMD_START = r"(?:^|`|[$!%>])[ \t]*"
_PIP_CMD = re.compile(_CMD_START + r"(?:pip3?|python3?\s+-m\s+pip|py\s+-m\s+pip|uv\s+pip|uv|poetry|pipenv)\s+(?:install|add)[ \t]+([^\n`;&|#]+)", re.I | re.M)
_NPM_CMD = re.compile(_CMD_START + r"(?:npm\s+(?:install|i|add)|yarn\s+add|pnpm\s+(?:add|install|i)|bun\s+add)[ \t]+([^\n`;&|#]+)", re.I | re.M)
_FILE_SUFFIX = re.compile(r"\.(txt|whl|gz|zip|toml|cfg|py|json|lock)$", re.I)


def _tokens(arg_str: str) -> list[str]:
    out = []
    for tok in arg_str.split():
        tok = tok.strip().strip("'\"`,")
        if not tok or tok.startswith(("-", "<", "[")) or "://" in tok or tok.startswith((".", "/")) or _FILE_SUFFIX.search(tok):
            continue
        out.append(tok)
    return out


def extract_install_commands(text: str) -> list[Dependency]:
    """Find package names inside `pip install ...` / `npm install ...` commands in free text
    (e.g. an LLM answer or a README)."""
    found: list[Dependency] = []
    seen: set[tuple[str, str]] = set()
    for regex, eco in ((_PIP_CMD, PYPI), (_NPM_CMD, NPM)):
        for m in regex.finditer(text):
            for tok in _tokens(m.group(1)):
                if eco == PYPI:
                    nm = _REQ_NAME.match(tok)
                    if not nm:
                        continue
                    name = nm.group(1)
                else:
                    # strip version: foo@1.2.3 or @scope/foo@^1
                    idx = tok.find("@", 1)
                    name = tok[:idx] if idx > 0 else tok
                if not is_valid(name, eco):
                    continue
                key = (eco, normalize(name, eco))
                if key not in seen:
                    seen.add(key)
                    found.append(Dependency(name, eco))
    return found


def parse_dependency_file(text: str, filename: str = "") -> list[Dependency]:
    fn = filename.lower()
    if fn.endswith("package.json"):
        return parse_package_json(text)
    if fn.endswith((".txt", ".in")) or "requirements" in fn:
        return parse_requirements(text)
    stripped = text.lstrip()
    if stripped.startswith("{"):
        return parse_package_json(text)
    return parse_requirements(text)
