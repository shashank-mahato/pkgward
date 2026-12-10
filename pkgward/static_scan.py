"""Static analysis of install-time code. Nothing is ever executed or extracted to disk.

PyPI: download the sdist into memory and inspect `setup.py` (runs on `pip install` from source)
plus any `.pth` files (run on every interpreter start).
npm:  inspect lifecycle scripts (preinstall/install/postinstall) from registry metadata.
"""
from __future__ import annotations

import ast
import io
import re
import tarfile
import zipfile
from dataclasses import asdict, dataclass, field

import httpx

from .registry import PackageInfo

MAX_ARCHIVE_BYTES = 8 * 1024 * 1024
MAX_FILE_BYTES = 512 * 1024


@dataclass
class Finding:
    severity: str  # high | medium | low
    rule: str
    detail: str
    file: str = ""
    line: int = 0


@dataclass
class StaticReport:
    scanned: bool
    target: str = ""
    findings: list[Finding] = field(default_factory=list)
    note: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


_NET_MODULES = {"socket", "urllib", "urllib.request", "urllib2", "http.client", "requests", "httpx", "aiohttp", "ftplib", "smtplib"}
_PROC_CALLS = {"system", "popen", "Popen", "call", "check_call", "check_output", "run", "spawnl", "execv", "execve"}
_DECODE_CALLS = {"b64decode", "b32decode", "b16decode", "a85decode", "decompress", "loads", "fromhex", "unhexlify"}
_SENSITIVE = re.compile(r"(\.ssh|id_rsa|\.aws|credentials|\.npmrc|\.pypirc|\.git-credentials|discord|wallet|keychain|/etc/passwd|AWS_SECRET|GITHUB_TOKEN|NPM_TOKEN)", re.I)
_URL = re.compile(r"https?://[^\s'\"]+")


def analyze_python_source(src: str, filename: str = "setup.py") -> list[Finding]:
    findings: list[Finding] = []
    try:
        tree = ast.parse(src)
    except SyntaxError:
        findings.append(Finding("medium", "unparseable", "File does not parse as Python (possible obfuscation)", filename))
        return findings

    imported: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for a in node.names:
                imported.add(a.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imported.add(node.module)
            for a in node.names:
                imported.add(f"{node.module}.{a.name}")

    net = sorted(m for m in imported if m in _NET_MODULES or m.split(".")[0] in {"socket", "requests", "httpx", "aiohttp"})
    if net:
        findings.append(Finding("high", "network-import", f"Imports network modules at install time: {', '.join(net)}", filename))

    has_exec = has_decode = False
    for node in ast.walk(tree):
        if isinstance(node, ast.Call):
            fn = node.func
            fname = fn.id if isinstance(fn, ast.Name) else fn.attr if isinstance(fn, ast.Attribute) else ""
            line = getattr(node, "lineno", 0)
            if fname in {"exec", "eval", "compile"}:
                has_exec = True
                findings.append(Finding("high", "dynamic-exec", f"Calls {fname}() — executes dynamically built code", filename, line))
            elif fname == "__import__":
                findings.append(Finding("medium", "dynamic-import", "Uses __import__() to load modules dynamically", filename, line))
            elif fname in _PROC_CALLS and isinstance(fn, ast.Attribute):
                findings.append(Finding("high", "process-spawn", f"Spawns a process via .{fname}()", filename, line))
            elif fname in _DECODE_CALLS:
                has_decode = True
                findings.append(Finding("medium", "decode-payload", f"Decodes data with {fname}() (common in obfuscated payloads)", filename, line))
            elif fname == "urlopen":
                findings.append(Finding("high", "network-call", "Calls urlopen() during install", filename, line))
        elif isinstance(node, ast.keyword) and node.arg == "cmdclass":
            findings.append(Finding("medium", "custom-install-command", "Overrides setuptools commands (cmdclass) — custom code runs during install", filename, getattr(node.value, "lineno", 0)))
        elif isinstance(node, ast.Constant) and isinstance(node.value, str):
            v = node.value
            if len(v) > 2000 and re.fullmatch(r"[A-Za-z0-9+/=\s]+", v[:4000] or ""):
                findings.append(Finding("high", "embedded-blob", f"Embeds a {len(v):,}-char encoded string", filename, getattr(node, "lineno", 0)))
            if _SENSITIVE.search(v):
                findings.append(Finding("high", "sensitive-path", f"References credential/secret location: {_SENSITIVE.search(v).group(0)}", filename, getattr(node, "lineno", 0)))
            for url in _URL.findall(v)[:3]:
                if not re.search(r"(github\.com|gitlab\.com|pypi\.org|python\.org|readthedocs|opensource\.org)", url):
                    findings.append(Finding("low", "external-url", f"Contains URL {url[:80]}", filename, getattr(node, "lineno", 0)))
    if has_exec and has_decode:
        findings.insert(0, Finding("high", "decode-and-exec", "Decodes data and executes it — classic malware loader pattern", filename))
    return _dedupe(findings)


def _dedupe(findings: list[Finding]) -> list[Finding]:
    seen, out = set(), []
    for f in findings:
        k = (f.rule, f.detail, f.file)
        if k not in seen:
            seen.add(k)
            out.append(f)
    return out


_SCRIPT_RULES = [
    (re.compile(r"\b(curl|wget|Invoke-WebRequest|iwr)\b", re.I), "high", "download-in-script", "Downloads content during install"),
    (re.compile(r"\bnode\s+-e\b|\beval\b", re.I), "high", "inline-eval", "Executes inline code during install"),
    (re.compile(r"base64|atob\(|Buffer\.from\([^)]*base64", re.I), "medium", "encoded-payload", "Decodes encoded data during install"),
    (re.compile(r"\|\s*(sh|bash|powershell|pwsh)\b", re.I), "high", "pipe-to-shell", "Pipes downloaded content into a shell"),
    (re.compile(r"(\.ssh|\.npmrc|\.aws|env\b|printenv|process\.env)", re.I), "medium", "env-access", "Touches environment variables or credential files"),
]


def analyze_npm_scripts(scripts: dict[str, str]) -> list[Finding]:
    findings: list[Finding] = []
    for hook, cmd in scripts.items():
        if hook == "prepare":
            continue  # runs for git installs / publishing, not normal registry installs
        findings.append(Finding("medium", "install-hook", f"Runs `{hook}` script on install: {cmd[:120]}", "package.json"))
        for rx, sev, rule, detail in _SCRIPT_RULES:
            if rx.search(cmd):
                findings.append(Finding(sev, rule, f"{detail} ({hook})", "package.json"))
    return findings


async def _download(client: httpx.AsyncClient, url: str) -> bytes:
    async with client.stream("GET", url) as r:
        r.raise_for_status()
        size = int(r.headers.get("content-length") or 0)
        if size > MAX_ARCHIVE_BYTES:
            raise ValueError(f"archive too large to scan ({size:,} bytes)")
        buf = bytearray()
        async for chunk in r.aiter_bytes():
            buf.extend(chunk)
            if len(buf) > MAX_ARCHIVE_BYTES:
                raise ValueError("archive too large to scan")
        return bytes(buf)


def _iter_archive(blob: bytes, url: str):
    """Yield (path, bytes) for small text members of interest, without extracting to disk."""
    wanted = re.compile(r"(^|/)(setup\.py|[^/]+\.pth)$")
    if url.endswith((".tar.gz", ".tgz", ".tar.bz2", ".tar")):
        with tarfile.open(fileobj=io.BytesIO(blob), mode="r:*") as tf:
            for m in tf.getmembers():
                if m.isfile() and m.size <= MAX_FILE_BYTES and wanted.search(m.name) and m.name.count("/") <= 2:
                    f = tf.extractfile(m)
                    if f:
                        yield m.name, f.read()
    elif url.endswith((".zip", ".whl")):
        with zipfile.ZipFile(io.BytesIO(blob)) as zf:
            for zi in zf.infolist():
                if zi.file_size <= MAX_FILE_BYTES and wanted.search(zi.filename) and zi.filename.count("/") <= 2:
                    yield zi.filename, zf.read(zi)


async def scan(info: PackageInfo, client: httpx.AsyncClient) -> StaticReport:
    if not info.exists:
        return StaticReport(False, note="package does not exist")
    if info.ecosystem == "npm":
        return StaticReport(True, target=f"{info.name}@{info.latest_version} lifecycle scripts", findings=analyze_npm_scripts(info.install_scripts),
                            note="" if info.install_scripts else "no install-time lifecycle scripts")
    if not info.sdist_url:
        return StaticReport(False, note="no source distribution published for the latest version (wheel-only installs do not run setup.py)")
    try:
        blob = await _download(client, info.sdist_url)
    except (httpx.HTTPError, ValueError) as exc:
        return StaticReport(False, note=f"could not download sdist: {exc}")
    findings: list[Finding] = []
    files = 0
    try:
        for path, data in _iter_archive(blob, info.sdist_url):
            files += 1
            if path.endswith(".pth"):
                text = data.decode("utf-8", "replace")
                sev = "high" if re.search(r"^\s*import\s", text, re.M) else "low"
                findings.append(Finding(sev, "pth-file", "Ships a .pth file" + (" containing import statements — code runs on every Python start" if sev == "high" else ""), path))
            else:
                findings.extend(analyze_python_source(data.decode("utf-8", "replace"), path))
    except (tarfile.TarError, zipfile.BadZipFile, EOFError) as exc:
        return StaticReport(False, note=f"could not read archive: {exc}")
    return StaticReport(True, target=info.sdist_url.rsplit("/", 1)[-1], findings=findings,
                        note="" if files else "no setup.py or .pth file found (pyproject-only build)")
