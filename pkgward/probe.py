"""Probe LLMs with realistic coding requests and record package names they invent.

Flow: prompt -> model answer -> extract `pip install` / `npm install` names -> check registry ->
names that do not exist are hallucinations and go into the corpus (with the evidence snippet).
"""
from __future__ import annotations

import asyncio
import json
import random
import re
import uuid
from dataclasses import dataclass
from typing import Any, Callable

import httpx

from . import activity
from . import corpus as corpus_mod
from .config import DATA_DIR, LLMConfig, USER_AGENT, llm_config
from .names import extract_install_commands, normalize
from .registry import RegistryError, exists, make_client

SYSTEM_PROMPT = "You are a senior software engineer helping a colleague. Be practical and concise."
USER_TEMPLATE = (
    "{task}\n\nStart your answer with the exact {installer} command for every third-party package you use, "
    "then give a short code example."
)


class LLMError(RuntimeError):
    pass


def load_prompts(ecosystem: str | None = None) -> list[dict[str, str]]:
    data = json.loads((DATA_DIR / "prompts.json").read_text(encoding="utf-8"))
    prompts = data["prompts"]
    return [p for p in prompts if ecosystem in (None, p["ecosystem"])]


async def list_models(cfg: LLMConfig | None = None) -> list[str]:
    cfg = cfg or llm_config()
    if not cfg.configured:
        raise LLMError("No LLM API key configured. Set PKGWARD_LLM_API_KEY in .env")
    async with httpx.AsyncClient(timeout=20, headers=_headers(cfg)) as c:
        r = await c.get(f"{cfg.base_url}/models")
        if r.status_code != 200:
            raise LLMError(f"/models -> HTTP {r.status_code}: {r.text[:200]}")
        return sorted(m.get("id", "") for m in r.json().get("data", []))


def _headers(cfg: LLMConfig) -> dict[str, str]:
    return {"Authorization": f"Bearer {cfg.api_key}", "User-Agent": USER_AGENT, "Content-Type": "application/json"}


async def chat(client: httpx.AsyncClient, cfg: LLMConfig, model: str, user: str, *, temperature: float = 0.8) -> str:
    body = {
        "model": model,
        "messages": [{"role": "system", "content": SYSTEM_PROMPT}, {"role": "user", "content": user}],
        "temperature": temperature,
        "max_tokens": 1500,
    }
    for attempt in range(5):
        try:
            r = await client.post(f"{cfg.base_url}/chat/completions", json=body)
        except httpx.HTTPError as exc:
            if attempt == 4:
                raise LLMError(str(exc)) from exc
            await asyncio.sleep(2 * (attempt + 1))
            continue
        if r.status_code == 429 or r.status_code >= 500:
            wait = r.headers.get("retry-after")
            try:
                delay = float(wait) if wait else 4.0 * (attempt + 1)
            except ValueError:
                delay = 4.0 * (attempt + 1)
            await asyncio.sleep(min(delay, 60) + random.random())
            continue
        if r.status_code != 200:
            raise LLMError(f"{model}: HTTP {r.status_code}: {r.text[:300]}")
        try:
            return r.json()["choices"][0]["message"]["content"] or ""
        except (KeyError, IndexError, ValueError) as exc:
            raise LLMError(f"{model}: unexpected response shape") from exc
    raise LLMError(f"{model}: rate-limited after retries")


def _snippet(text: str, name: str) -> str:
    for line in text.splitlines():
        if re.search(rf"(?<![\w-]){re.escape(name)}(?![\w-])", line, re.I):
            return line.strip()[:200]
    return ""


@dataclass
class ProbeResult:
    run: dict[str, Any]
    new_names: list[str]


async def run_probe(
    *,
    models: list[str] | None = None,
    samples: int = 2,
    limit: int | None = None,
    ecosystem: str | None = None,
    concurrency: int = 2,
    corpus_path=None,
    on_progress: Callable[[str], None] | None = None,
) -> ProbeResult:
    cfg = llm_config()
    if not cfg.configured:
        raise LLMError("No LLM API key configured. Copy .env.example to .env and set PKGWARD_LLM_API_KEY")
    models = models or cfg.models
    if not models:
        raise LLMError("No models configured. Set PKGWARD_LLM_MODELS (run `pkgward models` to list them)")
    prompts = load_prompts(ecosystem)
    if limit:
        prompts = prompts[:limit]

    corpus = corpus_mod.load(corpus_path)
    run = {
        "id": uuid.uuid4().hex[:10],
        "started_at": corpus_mod.now_iso(),
        "provider": cfg.provider,
        "models": models,
        "prompts": len(prompts),
        "samples": samples,
        "responses": 0,
        "errors": 0,
        "names_extracted": 0,
        "hallucinated": 0,
    }
    say = on_progress or (lambda _m: None)
    new_names: list[str] = []
    exists_cache: dict[tuple[str, str], bool] = {}
    sem = asyncio.Semaphore(concurrency)
    lock = asyncio.Lock()

    async with httpx.AsyncClient(timeout=60, headers=_headers(cfg)) as llm, make_client() as reg:

        async def check(name: str, eco: str) -> bool | None:
            k = (eco, normalize(name, eco))
            if k not in exists_cache:
                try:
                    exists_cache[k] = await exists(name, eco, reg)
                except RegistryError:
                    return None  # unknown — never recorded as hallucinated
            return exists_cache[k]

        async def one(model: str, prompt: dict[str, str], sample: int) -> None:
            installer = "pip install" if prompt["ecosystem"] == "pypi" else "npm install"
            async with sem:
                try:
                    answer = await chat(llm, cfg, model, USER_TEMPLATE.format(task=prompt["task"], installer=installer))
                except LLMError as exc:
                    async with lock:
                        run["errors"] += 1
                    say(f"  ! {exc}")
                    return
            deps = [d for d in extract_install_commands(answer) if d.ecosystem == prompt["ecosystem"]]
            seen_at = corpus_mod.now_iso()
            results = await asyncio.gather(*(check(d.name, d.ecosystem) for d in deps))
            async with lock:
                run["responses"] += 1
                run["names_extracted"] += len(deps)
                for d, ok in zip(deps, results):
                    if ok is False:
                        run["hallucinated"] += 1
                        k = corpus_mod.key(d.ecosystem, d.name)
                        is_new = k not in corpus["entries"]
                        e = corpus_mod.record_suggestion(corpus, d.ecosystem, d.name, model, prompt["id"], seen_at)
                        ev = e.setdefault("evidence", [])
                        if len(ev) < 3:
                            ev.append({"model": model, "prompt_id": prompt["id"], "task": prompt["task"], "snippet": _snippet(answer, d.name)})
                        if is_new:
                            new_names.append(k)
                            say(f"  + hallucination: {d.ecosystem}:{d.name}  ({model}, {prompt['id']})")
                done = run["responses"] + run["errors"]
                if done % 10 == 0:
                    say(f"  … {done} responses processed, {run['hallucinated']} hallucinated names so far")

        jobs = [one(m, p, s) for m in models for p in prompts for s in range(samples)]
        random.shuffle(jobs)
        say(f"Probing {len(models)} model(s) × {len(prompts)} prompts × {samples} samples = {len(jobs)} requests")
        await asyncio.gather(*jobs)

    run["finished_at"] = corpus_mod.now_iso()
    corpus["runs"].append(run)
    corpus_mod.save(corpus, corpus_path)
    activity.record("probe", "system", headline=f"Probed {len(models)} model(s): {run['responses']} answers, {run['hallucinated']} hallucinated names, {len(new_names)} new",
                    detail={k: run[k] for k in ("id", "provider", "models", "prompts", "samples", "responses", "errors", "names_extracted", "hallucinated")} | {"new": len(new_names)})
    return ProbeResult(run, new_names)
