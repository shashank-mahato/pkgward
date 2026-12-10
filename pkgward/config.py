"""Runtime configuration, read from environment variables (and `.env` if present)."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

try:  # python-dotenv is optional at runtime
    from dotenv import load_dotenv

    load_dotenv()
except ImportError:  # pragma: no cover
    pass

PACKAGE_DIR = Path(__file__).resolve().parent
DATA_DIR = PACKAGE_DIR / "data"
WEB_DIR = PACKAGE_DIR / "web"

# OpenAI-compatible endpoints. Model defaults are only suggestions:
# run `pkgward models` to see what a key can actually access.
LLM_PRESETS: dict[str, dict[str, object]] = {
    "groq": {
        "base_url": "https://api.groq.com/openai/v1",
        "models": ["openai/gpt-oss-120b", "qwen/qwen3.8-27b", "openai/gpt-oss-20b"],
    },
    "gemini": {
        "base_url": "https://generativelanguage.googleapis.com/v1beta/openai",
        "models": ["gemini-2.5-flash"],
    },
    "openrouter": {
        "base_url": "https://openrouter.ai/api/v1",
        "models": [],
    },
}


@dataclass
class LLMConfig:
    provider: str
    base_url: str
    api_key: str
    models: list[str] = field(default_factory=list)

    @property
    def configured(self) -> bool:
        return bool(self.api_key and self.base_url)


def llm_config() -> LLMConfig:
    provider = os.getenv("PKGWARD_LLM_PROVIDER", "groq").strip().lower() or "groq"
    preset = LLM_PRESETS.get(provider, {})
    base_url = (os.getenv("PKGWARD_LLM_BASE_URL") or str(preset.get("base_url", ""))).rstrip("/")
    models_env = os.getenv("PKGWARD_LLM_MODELS", "").strip()
    models = [m.strip() for m in models_env.split(",") if m.strip()] or list(preset.get("models", []))  # type: ignore[arg-type]
    return LLMConfig(
        provider=provider,
        base_url=base_url,
        api_key=os.getenv("PKGWARD_LLM_API_KEY", "").strip(),
        models=models,
    )


def http_timeout() -> float:
    try:
        return float(os.getenv("PKGWARD_HTTP_TIMEOUT", "10"))
    except ValueError:
        return 10.0


def corpus_path() -> Path:
    custom = os.getenv("PKGWARD_CORPUS_PATH", "").strip()
    return Path(custom) if custom else DATA_DIR / "corpus.json"


USER_AGENT = "pkgward/0.1 (+https://github.com/shashank-mahato/pkgward)"


def data_dir() -> Path:
    """Writable directory for the activity log and settings.

    Defaults to ~/.pkgward. Set PKGWARD_DATA_DIR on hosts with a read-only home (e.g. /tmp on serverless)."""
    custom = os.getenv("PKGWARD_DATA_DIR", "").strip()
    if custom:
        return Path(custom)
    if os.getenv("VERCEL"):
        return Path("/tmp/pkgward")
    return Path.home() / ".pkgward"
