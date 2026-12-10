// Install Analysis: static inspection of code that runs when a package is installed. Nothing is executed.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, fmtDate, ago } from "../util.js";
import { pageHead, empty, notice, skeletonRows, verdictPill, riskMeter } from "../components.js";

const RULES = [
  ["Network access", "Imports socket / urllib / requests / httpx, or calls urlopen() in setup.py", "high"],
  ["Process spawning", "os.system, subprocess.Popen/run/call and similar", "high"],
  ["Dynamic execution", "exec(), eval(), compile() on built strings", "high"],
  ["Decode-and-execute", "base64 / zlib / marshal decoding combined with exec — classic loader", "high"],
  ["Credential access", "References to ~/.ssh, ~/.aws, .npmrc, .pypirc, tokens, wallets", "high"],
  ["Embedded blobs", "Encoded strings longer than 2,000 characters", "high"],
  [".pth files", "Files executed on every Python start-up when they contain imports", "high"],
  ["Custom install commands", "setuptools cmdclass overrides that run code during install", "medium"],
  ["npm lifecycle scripts", "preinstall / install / postinstall hooks, downloads, pipes to shell, inline eval", "medium"],
];

export async function render(view, params, { setCrumbs }) {
  const [eco, ...rest] = params;
  const name = rest.join("/");
  if (eco && name) setCrumbs([{ label: "Install Analysis", href: "#/analysis" }, { label: `${eco}/${name}`, mono: true }]);
  view.innerHTML = pageHead("Install Analysis", "Static analysis of the code a package runs at install time. Pkgward downloads the archive into memory and parses it. Nothing is installed or executed.") +
    `<form class="searchbox" id="an-form" autocomplete="off">
      <div class="seg" role="group" aria-label="Registry"><button type="button" data-eco="pypi" aria-pressed="${eco !== "npm"}">PyPI</button><button type="button" data-eco="npm" aria-pressed="${eco === "npm"}">npm</button></div>
      <input id="an-name" value="${esc(name || "")}" placeholder="Package to analyse, e.g. requests" aria-label="Package name" spellcheck="false" maxlength="214" required>
      <button class="btn primary" type="submit">${icon("analysis")}Analyse</button>
    </form>
    <div class="grid main-side" style="margin-top:18px">
      <div id="an-out">${eco && name ? "" : `<section class="panel"><header class="panel-head"><h3>Recently analysed</h3></header><div class="panel-body flush" id="an-recent">${skeletonRows(4)}</div></section>`}</div>
      <section class="panel" style="align-self:start"><header class="panel-head"><h3>What is checked</h3></header><div class="panel-body flush">
        ${RULES.map(([t, d, s]) => `<div class="finding" style="padding:9px 16px;grid-template-columns:60px 1fr"><span class="pill ${s === "high" ? "block" : "warn"}">${s}</span><span><span style="color:var(--text)">${t}</span><br><span class="faint">${d}</span></span></div>`).join("")}
        <div class="hint" style="padding:10px 16px">Limits: archives up to 8 MB; wheel-only PyPI releases do not run setup.py, so only .pth files matter there.</div>
      </div></section>
    </div>`;
  let ecoSel = eco === "npm" ? "npm" : "pypi";
  $$("[data-eco]", view).forEach((b) => b.addEventListener("click", () => { ecoSel = b.dataset.eco; $$("[data-eco]", view).forEach((x) => x.setAttribute("aria-pressed", String(x === b))); }));
  $("#an-form").addEventListener("submit", (e) => { e.preventDefault(); const n = $("#an-name").value.trim(); if (n) location.hash = `#/analysis/${ecoSel}/${encodeURIComponent(n)}`; });
  if (eco && name) return analyse(eco, name);
  try {
    const r = await api.activity({ kind: "inspect", limit: 100 });
    const deep = r.items.filter((e) => e.detail?.deep).slice(0, 10);
    $("#an-recent").innerHTML = deep.length ? `<div class="table-wrap"><table class="tbl"><tbody>${deep.map((e) => `<tr class="link" data-href="#/analysis/${esc(e.ecosystem)}/${encodeURIComponent(e.package)}"><td class="pkg">${esc(e.package)}</td><td><span class="tag">${esc(e.ecosystem)}</span></td><td>${verdictPill(e.verdict)}</td><td class="num time">${ago(e.ts)}</td></tr>`).join("")}</tbody></table></div>`
      : empty({ title: "Nothing analysed yet", text: "Enter a package above to inspect its install-time code." });
    $$("#an-recent tr[data-href]").forEach((tr) => tr.addEventListener("click", () => (location.hash = tr.dataset.href)));
  } catch (e) { $("#an-recent").innerHTML = `<div class="panel-body">${notice(esc(e.message), "danger")}</div>`; }
}

async function analyse(eco, name) {
  const out = $("#an-out");
  out.innerHTML = `<div class="notice"><span class="spin"></span><div>Downloading ${eco === "npm" ? "package metadata" : "the source distribution"} for <span class="mono">${esc(name)}</span> and parsing install-time code…</div></div>`;
  try {
    const a = await api.check(name, eco, true);
    const s = a.static, p = a.package || {};
    let body;
    if (!p.exists) body = empty({ title: "Package does not exist", text: `There is no <span class="mono">${esc(name)}</span> on ${esc(eco)} to analyse. ${a.lookalike ? `Did you mean <a href="#/analysis/${esc(eco)}/${encodeURIComponent(a.lookalike.target)}" class="mono" style="border-bottom:1px solid var(--border)">${esc(a.lookalike.target)}</a>?` : ""}` });
    else if (!s || !s.scanned) body = `<div class="panel-body">${notice(esc(s?.note || "Not scanned."), "warn")}</div>`;
    else {
      const high = s.findings.filter((f) => f.severity === "high").length;
      const med = s.findings.filter((f) => f.severity === "medium").length;
      body = `<div class="panel-body">
        <div class="vc-meta" style="margin-top:0"><span>Artifact <b class="mono">${esc(s.target)}</b></span><span>High <b style="color:${high ? "var(--danger)" : "inherit"}">${high}</b></span><span>Medium <b style="color:${med ? "var(--warn)" : "inherit"}">${med}</b></span><span>Low <b>${s.findings.length - high - med}</b></span></div>
        ${s.note ? `<div class="hint" style="margin-top:8px">${esc(s.note)}</div>` : ""}
        <div style="margin-top:12px">${s.findings.length ? s.findings.map((f) => `<div class="finding"><span class="pill ${f.severity === "high" ? "block" : f.severity === "medium" ? "warn" : "neutral"}">${esc(f.severity)}</span><span><span style="color:var(--text)">${esc(f.detail)}</span><br><span class="faint mono" style="font-size:11.5px">${esc(f.rule)}</span></span><span class="loc">${esc(f.file)}${f.line ? `:${esc(f.line)}` : ""}</span></div>`).join("")
          : `<div class="notice">${icon("allow")}<div>No suspicious install-time behaviour found.</div></div>`}</div>
        ${Object.keys(p.install_scripts || {}).length ? `<div style="margin-top:14px"><div class="faint" style="font-size:12px;margin-bottom:6px">Lifecycle scripts (npm)</div><pre class="code-block">${esc(Object.entries(p.install_scripts).map(([k, v]) => `${k}: ${v}`).join("\n"))}</pre></div>` : ""}
      </div>`;
    }
    out.innerHTML = `<section class="panel"><header class="panel-head"><h3 class="mono">${esc(a.name)}</h3><span class="tag">${esc(eco)}</span>${p.latest_version ? `<span class="tag">v${esc(p.latest_version)}</span>` : ""}
        <div class="right">${verdictPill(a.verdict)}${riskMeter(a.score, a.verdict)}</div></header>${body}
      <footer class="panel-head" style="border-top:1px solid var(--border-soft);border-bottom:0"><span class="sub">Overall verdict combines this with registry, similarity and hallucination signals.</span>
        <div class="right"><a class="btn sm" href="#/inspect/${esc(eco)}/${encodeURIComponent(a.name)}">Full investigation ${icon("arrow")}</a></div></footer></section>`;
  } catch (e) {
    out.innerHTML = notice(esc(e.message), "danger");
  }
}
