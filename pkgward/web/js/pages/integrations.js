// Integrations: connect Pkgward to AI agents, the terminal, CI and your own tooling.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, esc, fmtInt } from "../util.js";
import { pageHead, codeBlock } from "../components.js";

const MCP_JSON = `{
  "mcpServers": {
    "pkgward": {
      "command": "pkgward",
      "args": ["mcp"]
    }
  }
}`;

const CI_YAML = `# .github/workflows/pkgward.yml
name: dependency firewall
on: [pull_request]
jobs:
  pkgward:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-python@v5
        with: { python-version: "3.12" }
      - run: pip install git+https://github.com/shashank-mahato/pkgward
      - run: pkgward scan requirements.txt   # exits 2 if anything is blocked`;

export async function render(view) {
  const origin = location.origin;
  view.innerHTML = pageHead("Integrations", "Put Pkgward in front of every install, whether a person or an AI agent is typing the command.") +
    `<div class="metrics" id="int-metrics"></div>
    <div class="grid cols-2">
      ${card("agent", "AI coding agents (MCP)", "Claude Code, Cursor, Windsurf and any MCP client get two tools: <span class='mono'>check_package</span> and <span class='mono'>scan_dependencies</span>. The agent is instructed to check every package it did not get from the user before installing it.",
        `<ol class="steps"><li><div><div style="margin-bottom:6px">Install the CLI</div>${codeBlock("pip install \"pkgward[mcp] @ git+https://github.com/shashank-mahato/pkgward\"")}</div></li>
         <li><div><div style="margin-bottom:6px">Add the server to your client's MCP config</div>${codeBlock(MCP_JSON)}</div></li>
         <li><div><div style="margin-bottom:6px">Or, in Claude Code</div>${codeBlock("claude mcp add pkgward -- pkgward mcp")}</div></li></ol>`)}
      ${card("terminal", "Command line", "A guarded drop-in for <span class='mono'>pip install</span> and <span class='mono'>npm install</span>: it checks first and refuses blocked packages.",
        `${codeBlock("pkgward install reqeusts          # stopped: does not exist, did you mean requests?")}
         ${codeBlock("pkgward check lodahs --npm --deep")}
         ${codeBlock("pkgward scan requirements.txt")}
         <div class="hint">Exit codes: 0 allowed · 1 review / unverified · 2 blocked.</div>`)}
      ${card("shield", "Continuous integration", "Fail a pull request that introduces a hallucinated, look-alike or malicious dependency.", codeBlock(CI_YAML))}
      ${card("globe", "REST API", `JSON over HTTP. This server: <span class="mono">${esc(origin)}</span>`,
        `${codeBlock(`curl "${origin}/api/check?name=reqeusts&ecosystem=pypi"`)}
         ${codeBlock(`curl -X POST "${origin}/api/scan" -H "Content-Type: application/json" \\\n  -d '{"content":"flask\\nnumpyy","filename":"requirements.txt"}'`)}
         <div class="hint">Interactive reference: <a href="/docs" target="_blank" rel="noopener" class="mono" style="border-bottom:1px solid var(--border)">/docs</a></div>`)}
    </div>`;
  try {
    const r = await api.activity({ limit: 1000, days: 30 });
    const by = (s) => r.items.filter((e) => e.source === s && (e.kind === "inspect" || e.kind === "scan" || e.kind === "install"));
    const m = (label, ic, n, sub) => `<div class="metric"><div class="m-label">${icon(ic)}${label}</div><div class="m-value">${fmtInt(n)}</div><div class="m-sub">${sub}</div></div>`;
    $("#int-metrics").innerHTML = m("Agent checks", "agent", by("agent").length, "via MCP, last 30 days") + m("CLI checks", "terminal", by("cli").length, "including guarded installs")
      + m("API calls", "globe", by("api").length, "direct HTTP clients") + m("Web inspections", "inspect", by("web").length, "from this dashboard");
  } catch { $("#int-metrics").remove(); }
}

function card(ic, title, text, body) {
  return `<section class="panel"><header class="panel-head"><h3>${icon(ic)}${title}</h3></header>
    <div class="panel-body"><p class="muted" style="margin:0 0 12px">${text}</p>${body}</div></section>`;
}
