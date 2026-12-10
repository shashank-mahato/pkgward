# Pkgward

**A slopsquatting firewall for AI coding agents.**

AI coding assistants regularly recommend packages that do not exist. Attackers register those hallucinated names on PyPI and npm and put malware inside, so the next developer or agent that follows the same advice installs it. This is called *slopsquatting*.

Pkgward defends against it in three stages:

| Stage | What it does |
|---|---|
| **Predict** | Asks LLMs realistic coding questions and records every package name they recommend that does not exist. This builds a hallucination database, with each model's answer kept as evidence. |
| **Watch** | Monitors PyPI's live feed of new registrations. It flags names from the hallucination database, look-alikes of popular packages and placeholder name-squats. |
| **Guard** | Scores any package 0–100 from transparent, evidence-backed signals before it is installed. Available as a web app, REST API, CLI and MCP tool for AI agents. |

**Live demo:** https://pkgward.vercel.app (read-only public instance)

---

## What a verdict is based on

Every score is the sum of named signals, and each signal is shown with its evidence. Nothing is a black box.

| Signal | Weight | Source |
|---|---|---|
| Package does not exist | 100 | Registry lookup |
| Predicted by LLMs, registered afterwards | +60 | Hallucination database |
| Name hallucinated by LLMs | +25 | Hallucination database |
| Looks like a top-1,000 / top-5,000 package | +45 / +35 (affix +15, dropped scope +30) | Edit distance, separator swaps, homoglyphs, prefix/suffix wrapping, dropped npm scope |
| First published < 7 / < 30 / < 180 days ago | +25 / +15 / +5 | Registry release history |
| Placeholder / reserved-name description | +20 | Registry metadata |
| Latest release by a new publisher | +15 | Release history (npm) |
| Single release only | +8 | Registry metadata |
| Fewer than 100 / 1,000 recent downloads | +15 / +8 | pypistats.org, api.npmjs.org |
| No source repository linked | +8 | Registry metadata |
| Dangerous install-time code | up to +50 | Static analysis of `setup.py`, `.pth` files, npm lifecycle scripts |
| Established (> 2 years and > 100k downloads) / top-5,000 package | −20 / −40 | Registry metadata, downloads |

Default policy: **review at 30, block at 60**. You can change both on the Settings page or through `PUT /api/settings`.

**Install analysis is static.** Pkgward downloads the source archive into memory (up to 8 MB) and parses it. Nothing is installed or executed. It detects network access, process spawning, dynamic `exec`/`eval`, decode-and-execute loaders, credential-path access, large encoded blobs, `.pth` start-up hooks, custom setuptools commands, and npm `preinstall`/`install`/`postinstall` scripts that download or pipe to a shell.

---

## Quick start

Requires Python 3.12+.

```bash
git clone https://github.com/shashank-mahato/pkgward.git
cd pkgward
python -m venv .venv
# Windows: .venv\Scripts\activate    macOS/Linux: source .venv/bin/activate
pip install -e ".[mcp]"

pkgward serve          # web app + API on http://127.0.0.1:8000
```

### Configuration

Copy `.env.example` to `.env`. Only the LLM probe needs a key. Checking, scanning, watching and the web app all work without one.

```ini
PKGWARD_LLM_PROVIDER=groq          # groq | gemini | openrouter | custom
PKGWARD_LLM_API_KEY=               # your key; .env is git-ignored
PKGWARD_LLM_MODELS=                # optional, comma-separated; defaults per provider
PKGWARD_LLM_BASE_URL=              # only for provider=custom (any OpenAI-compatible API)
PKGWARD_DATA_DIR=                  # activity log + settings (default ~/.pkgward)
PKGWARD_PUBLIC=                    # set to 1 to make settings and the log read-only
```

The API key is read only by the server process. It is never sent to the browser or returned by any endpoint.

---

## Command line

```bash
pkgward check reqeusts                 # BLOCK: does not exist, did you mean 'requests'?
pkgward check lodahs --npm --deep      # npm, with install-code analysis
pkgward scan requirements.txt          # every dependency in a file (also package.json)
pkgward install flask reqeusts         # guarded pip install: refuses blocked packages
pkgward install left-pad --npm         # guarded npm install

pkgward probe                          # ask LLMs coding questions, record hallucinated names
pkgward watch                          # check whether predicted names have been registered
pkgward feed                           # flag suspicious new PyPI registrations right now
pkgward stats                          # hallucination database statistics
pkgward serve | pkgward mcp            # web app / MCP server
```

Exit codes: `0` allowed, `1` review or unverified, `2` blocked. That makes `pkgward scan` usable as a CI gate:

```yaml
- run: pip install git+https://github.com/shashank-mahato/pkgward
- run: pkgward scan requirements.txt
```

## AI agents (MCP)

`pkgward mcp` runs an MCP server over stdio with two tools, `check_package` and `scan_dependencies`. The server tells the agent to check every package it did not get from the user before installing it.

```json
{ "mcpServers": { "pkgward": { "command": "pkgward", "args": ["mcp"] } } }
```

For Claude Code: `claude mcp add pkgward -- pkgward mcp`

## REST API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/check?name=&ecosystem=pypi\|npm&deep=` | Assess one package |
| POST | `/api/scan` `{content, filename, deep}` | Assess a requirements.txt / package.json (≤ 100 KB, ≤ 150 deps) |
| GET | `/api/feed` | Newest PyPI registrations with flags |
| GET | `/api/corpus` | Hallucination database and probe runs |
| GET | `/api/dashboard`, `/api/activity`, `/api/activity/export?fmt=csv\|json` | Recorded activity |
| GET / PUT | `/api/settings` | Risk policy |
| GET | `/api/status`, `/api/health` | Server status |

Interactive reference at `/docs` on any running instance.

## Web app

| Page | What it shows |
|---|---|
| Dashboard | Inspections by verdict over time, risk distribution, latest decisions, sources |
| Package Inspector | Full investigation of one package, or a whole dependency file |
| Threat Intelligence | The hallucination database and the live PyPI registry watch |
| Firewall Activity | Timeline of every inspection, guarded install and alert |
| Install Analysis | Static analysis of install-time code |
| Audit Logs | Filterable event log with CSV/JSON export |
| Integrations | MCP, CLI, CI and API setup |
| Settings | Thresholds, defaults, LLM status, storage, clearing the log |

Shortcuts: `Ctrl/⌘ K` command palette, `/` inspect a package, `g` then a letter to jump to a page, `?` for the full list.

All data shown comes from real registry lookups and real recorded events. Empty states say so when there is nothing yet.

---

## Deploying

### Vercel (used for the live demo)

`pyproject.toml` already declares the entrypoint:

```toml
[tool.vercel]
entrypoint = "pkgward.api:app"
```

1. Import the GitHub repository in Vercel. The framework is detected as FastAPI.
2. Add the environment variable `PKGWARD_PUBLIC=1` for a public, read-only instance.
3. Deploy. Every push to `main` redeploys.

Serverless storage is temporary, so on Vercel the activity log resets whenever an instance is recycled. The hallucination database (`pkgward/data/corpus.json`) ships with the code. To update it, run `pkgward probe` locally and commit the file. The LLM key therefore never needs to be on the server.

### Any other host

```bash
pip install .
uvicorn pkgward.api:app --host 0.0.0.0 --port 8000
```

Set `PKGWARD_DATA_DIR` to a persistent volume to keep the activity log.

---

## Project layout

```
pkgward/
  api.py           FastAPI app: REST API + web app
  cli.py           command line
  mcp_server.py    MCP tools for AI agents
  registry.py      PyPI / npm metadata, downloads, release history
  similarity.py    look-alike detection against the top 15,000 PyPI / 10,000 npm packages
  static_scan.py   install-time code analysis (no execution)
  scoring.py       signals → score → verdict
  probe.py         LLM probing for hallucinated names
  corpus.py        hallucination database
  watch.py         registration watch + PyPI new-package feed
  activity.py      SQLite activity / audit log
  settings.py      risk policy
  data/            prompts, popular-package lists, hallucination database
  web/             framework-free web app (HTML, CSS, ES modules)
```

## Limitations

- Download counts come from third-party stats services. When those are unavailable, the signal is reported as unknown rather than guessed.
- PyPI does not expose who uploaded each release, so publisher-change detection is npm-only.
- Wheel-only PyPI releases do not run `setup.py`, so for those only `.pth` files are analysed.
- The PyPI feed covers the ~40 most recent registrations per request. Run `pkgward feed` or keep the watch page open for continuous coverage.
- A low score is not a guarantee of safety. Pkgward reduces risk; it does not replace review.

## Author

Built by Shashank Mahato for BUILDFEST 2026.
