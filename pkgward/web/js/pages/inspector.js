// Package Inspector: the investigation view for a single package, plus dependency-file scanning.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, fmtInt, fmtCompact, fmtDate, ago, ageText, safeUrl, registryUrl } from "../util.js";
import { pageHead, verdictPill, riskMeter, empty, notice, skeletonRows, dialog, VERDICT_LABEL, VERDICT_COLOR, SOURCE_LABEL } from "../components.js";

let policy = { warn_at: 30, block_at: 60 };

export async function render(view, params, { setCrumbs }) {
  const [eco, ...rest] = params;
  try { policy = (await api.settings()).settings; } catch { /* defaults */ }
  if (eco === "file") return renderFile(view, setCrumbs);
  const name = rest.join("/");
  view.innerHTML = pageHead("Package Inspector", "Investigate a package before you install it. Every verdict is backed by live registry data and the evidence below.") +
    `<div class="tabs-line" role="tablist"><button role="tab" aria-selected="true">Package</button><button role="tab" aria-selected="false" data-go="#/inspect/file">Dependency file</button></div>
    ${searchBox(eco || "pypi", name || "")}
    <div id="insp-out"></div>`;
  bindSearch(view);
  if (eco && name) {
    setCrumbs([{ label: "Package Inspector", href: "#/inspect" }, { label: `${eco}/${name}`, mono: true }]);
    await investigate(eco, name, false);
  } else {
    $("#insp-out").innerHTML = recentPanel();
    loadRecent();
    $("#insp-name").focus();
  }
}

function searchBox(eco, name) {
  return `<form class="searchbox" id="insp-form" autocomplete="off">
      <div class="seg" role="group" aria-label="Registry">
        <button type="button" data-eco="pypi" aria-pressed="${eco !== "npm"}">PyPI</button>
        <button type="button" data-eco="npm" aria-pressed="${eco === "npm"}">npm</button>
      </div>
      <input id="insp-name" value="${esc(name)}" placeholder="Package name, e.g. reqeusts" aria-label="Package name" spellcheck="false" maxlength="214" required>
      <label class="switch" title="Download the package and statically analyse its install-time code"><input type="checkbox" id="insp-deep"><span class="track"></span>Install analysis</label>
      <button class="btn primary" type="submit">${icon("inspect")}Inspect</button>
    </form>
    <div class="examples">Examples
      <button class="chip mono" data-ex="pypi/reqeusts">reqeusts</button>
      <button class="chip mono" data-ex="pypi/scikitlearn">scikitlearn</button>
      <button class="chip mono" data-ex="npm/lodahs">npm · lodahs</button>
      <button class="chip mono" data-ex="pypi/requests">requests</button>
      <span class="faint" style="margin-left:6px">Press <kbd>/</kbd> to focus</span>
    </div>`;
}

function bindSearch(view) {
  let eco = $("[data-eco][aria-pressed=true]", view)?.dataset.eco || "pypi";
  $$("[data-eco]", view).forEach((b) => b.addEventListener("click", () => {
    eco = b.dataset.eco;
    $$("[data-eco]", view).forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  }));
  $("#insp-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const name = $("#insp-name").value.trim();
    if (!name) return;
    const target = `#/inspect/${eco}/${encodeURIComponent(name)}`;
    if (location.hash === target) investigate(eco, name, $("#insp-deep").checked);
    else { sessionStorage.setItem("pkgward.deep", $("#insp-deep").checked ? "1" : ""); location.hash = target; }
  });
  $$("[data-ex]", view).forEach((b) => b.addEventListener("click", () => (location.hash = `#/inspect/${b.dataset.ex}`)));
  $$("[data-go]", view).forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.go)));
  if (sessionStorage.getItem("pkgward.deep")) { $("#insp-deep").checked = true; sessionStorage.removeItem("pkgward.deep"); }
  else if (policy.deep_scan_default) $("#insp-deep").checked = true;
}

function recentPanel() {
  return `<section class="panel" style="margin-top:20px"><header class="panel-head"><h3>Recent investigations</h3></header><div class="panel-body flush" id="insp-recent">${skeletonRows(4)}</div></section>`;
}
async function loadRecent() {
  try {
    const r = await api.activity({ kind: "inspect", limit: 8 });
    $("#insp-recent").innerHTML = r.items.length ? `<div class="table-wrap"><table class="tbl"><tbody>${r.items.map((e) => `
      <tr class="link" data-href="#/inspect/${esc(e.ecosystem)}/${encodeURIComponent(e.package)}"><td class="pkg">${esc(e.package)}</td><td><span class="tag">${esc(e.ecosystem)}</span></td>
      <td>${verdictPill(e.verdict)}</td><td class="num">${riskMeter(e.score, e.verdict)}</td><td class="num time">${ago(e.ts)}</td></tr>`).join("")}</tbody></table></div>`
      : empty({ title: "No investigations yet", text: "Search for a package above, or try one of the examples." });
    $$("#insp-recent tr[data-href]").forEach((tr) => tr.addEventListener("click", () => (location.hash = tr.dataset.href)));
  } catch (e) { $("#insp-recent").innerHTML = `<div class="panel-body">${notice(esc(e.message), "danger")}</div>`; }
}

async function investigate(eco, name, deep) {
  const out = $("#insp-out");
  if (!deep && $("#insp-deep")?.checked) deep = true;
  out.innerHTML = `<div class="verdict-card"><div><div class="skel" style="width:40%;height:20px"></div><div class="skel" style="width:70%;margin-top:14px"></div><div class="skel" style="width:55%;margin-top:10px"></div></div>
    <div class="gauge"><div class="skel" style="height:30px;width:60%"></div><div class="skel" style="margin-top:14px"></div></div></div>
    <div class="notice"><span class="spin"></span><div>Querying ${eco === "npm" ? "npm" : "PyPI"}${deep ? ", downloading and statically analysing install code" : ""}, comparing against 15,000 popular packages and the hallucination database…</div></div>`;
  try {
    const a = await api.check(name, eco, deep);
    out.innerHTML = renderInvestigation(a, { standalone: true });
    bindInvestigation(out, a);
    loadHistory(a);
  } catch (e) {
    out.innerHTML = `<div style="margin-top:18px">${notice(esc(e.message), "danger")}</div>`;
  }
}

/* -------------------- investigation (shared with scan drawer) -------------------- */
export function renderInvestigation(a, { standalone = false } = {}) {
  const p = a.package || {};
  const exists = !!p.exists;
  const pos = (a.signals || []).filter((s) => s.weight > 0);
  const maxW = Math.max(100, ...pos.map((s) => s.weight));
  const v = a.verdict;
  const verdictText = { block: "Do not install", warn: "Review before installing", allow: "No major risk signals", error: "Could not verify" }[v];

  const head = `<div class="verdict-card ${esc(v)}">
    <div>
      <div class="vc-name"><h2>${esc(a.name)}</h2><span class="tag">${esc(a.ecosystem)}</span>${p.latest_version ? `<span class="tag">v${esc(p.latest_version)}</span>` : ""}
        ${exists ? `<a class="btn sm ghost" href="${esc(registryUrl(a.ecosystem, p.name || a.name))}" target="_blank" rel="noopener">${icon("external")}Registry</a>` : ""}</div>
      <div class="vc-verdict ${esc(v)}">${icon(v)}${esc(verdictText)}</div>
      <div class="vc-headline">${esc(a.headline)}${a.error ? ` — ${esc(a.error)}` : ""}</div>
      ${exists ? `<div class="vc-meta"><span>Age <b>${ageText(p.first_release)}</b></span><span>Downloads <b>${p.downloads == null ? "unknown" : fmtCompact(p.downloads)}</b>${p.downloads_period ? ` / ${esc(p.downloads_period.replace("last ", ""))}` : ""}</span>
        <span>Releases <b>${fmtInt(p.release_count)}</b></span><span>Maintainers <b>${fmtInt((p.maintainers || []).length)}</b></span></div>`
        : `<div class="vc-meta"><span>Not published on ${esc(a.ecosystem)}. Anyone can register this name.</span></div>`}
    </div>
    ${gauge(a.score, v)}
  </div>`;

  const evidence = `<section class="panel"><header class="panel-head"><h3>Evidence</h3><span class="sub">${pos.length} risk · ${(a.signals || []).length - pos.length} trust signals</span></header>
    <div class="panel-body flush">${(a.signals || []).length ? `<ul class="evidence">${a.signals.map((s, i) => `
      <li class="ev" data-open="${i === 0 && s.weight > 0}">
        <button aria-expanded="${i === 0 && s.weight > 0}"><span class="ev-w ${esc(s.severity)}">${s.weight > 0 ? "+" : ""}${esc(s.weight)}</span>
          <span><span class="ev-label">${esc(s.label)}</span><div class="ev-bar"><span style="width:${Math.min(100, (Math.abs(s.weight) / maxW) * 100)}%;background:${s.weight > 0 ? (s.weight >= 40 ? "var(--danger)" : s.weight >= 15 ? "var(--danger)" : "var(--warn)") : "var(--ok)"}"></span></div></span>
          <span class="ev-chev">${icon("chevron")}</span></button>
        <div class="ev-detail"><div><p>${esc(s.detail)}</p></div></div></li>`).join("")}</ul>`
      : `<div class="empty"><h4>No signals</h4></div>`}</div></section>`;

  const repo = safeUrl(p.repository_url);
  const facts = `<section class="panel"><header class="panel-head"><h3>Registry facts</h3><span class="sub">live from ${esc(a.ecosystem === "npm" ? "registry.npmjs.org" : "pypi.org")}</span></header>
    <div class="panel-body flush">${exists ? `<dl class="facts">
      <dt>Summary</dt><dd>${esc(p.summary) || `<span class="faint">none</span>`}</dd>
      <dt>First release</dt><dd>${fmtDate(p.first_release)} <span class="faint">· ${ageText(p.first_release)} ago</span></dd>
      <dt>Latest release</dt><dd>${fmtDate(p.latest_release)}</dd>
      <dt>Downloads</dt><dd>${p.downloads == null ? `<span class="faint">unknown (stats service unavailable)</span>` : `${fmtInt(p.downloads)} <span class="faint">${esc(p.downloads_period)}</span>`}</dd>
      <dt>Maintainers</dt><dd class="mono">${esc((p.maintainers || []).slice(0, 6).join(", ")) || `<span class="faint">none listed</span>`}</dd>
      <dt>Source</dt><dd>${repo ? `<a href="${esc(repo)}" target="_blank" rel="noopener">${esc(repo.replace(/^https?:\/\//, ""))}</a>` : `<span class="faint">no repository linked</span>`}</dd>
    </dl>` : `<div class="empty"><h4>No registry record</h4><div>There is no metadata to inspect for a name that does not exist.</div></div>`}</div></section>`;

  return `${head}<div class="grid main-side">${evidence}${facts}</div>
    ${similaritySection(a)}${hallucinationSection(a)}${installSection(a)}${historySection(a)}
    ${standalone ? `<details class="section" id="sec-history-insp"><summary>${icon("history")}<h3>Previous inspections</h3><span class="sub">from this workspace's activity log</span><span class="right"><span class="chev">${icon("chevron")}</span></span></summary><div class="sec-body" id="insp-history">${skeletonRows(2)}</div></details>` : ""}`;
}

function gauge(score, v) {
  const w = policy.warn_at, b = policy.block_at;
  return `<div class="gauge" aria-label="Risk score ${score} of 100">
    <div class="gauge-top"><span class="faint" style="font-size:12px">Risk score</span><span class="gauge-num">${esc(score)}<small>/100</small></span></div>
    <div class="gauge-scale" style="--warn-at:${w}%;--block-at:${b}%">
      <span class="gauge-fill" style="width:${Math.max(1.5, score)}%;background:${VERDICT_COLOR[v]}"></span>
      <span class="gauge-tick" style="left:${w}%"></span><span class="gauge-tick" style="left:${b}%"></span>
    </div>
    <div class="gauge-labels"><span style="left:0;transform:none">0</span><span style="left:${w}%">review ${w}</span><span style="left:${b}%">block ${b}</span></div>
  </div>`;
}

function diffMarks(a, b) {
  // highlight characters of `a` that differ from `b` (simple LCS alignment)
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  let i = 0, j = 0, outA = "", outB = "";
  while (i < m && j < n) {
    if (a[i] === b[j]) { outA += esc(a[i]); outB += esc(b[j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { outA += `<mark>${esc(a[i])}</mark>`; i++; }
    else { outB += `<mark class="add">${esc(b[j])}</mark>`; j++; }
  }
  while (i < m) outA += `<mark>${esc(a[i++])}</mark>`;
  while (j < n) outB += `<mark class="add">${esc(b[j++])}</mark>`;
  return [outA, outB];
}

function similaritySection(a) {
  const la = a.lookalike;
  const TECH = { "edit-distance": "Character edits", separator: "Separator swap", homoglyph: "Look-alike characters", affix: "Prefix / suffix wrap", "scope-drop": "Dropped npm scope" };
  const [ma, mb] = la ? diffMarks(a.name.toLowerCase(), la.target) : ["", ""];
  return `<details class="section" ${la ? "open" : ""}><summary>${icon("eye")}<h3>Name similarity</h3>
    <span class="sub">${la ? `imitates a top-${la.rank <= 1000 ? "1,000" : "5,000"} package` : "no popular look-alike found"}</span>
    <span class="right">${la ? `<span class="pill warn">${esc(TECH[la.technique] || la.technique)}</span>` : `<span class="pill allow">${icon("allow")}Clear</span>`}<span class="chev">${icon("chevron")}</span></span></summary>
    <div class="sec-body">${la ? `<div class="name-diff"><span class="lab">This package</span><span>${ma}</span><span class="lab">Popular package</span><span><a href="#/inspect/${esc(a.ecosystem)}/${encodeURIComponent(la.target)}">${mb}</a></span></div>
      <div class="vc-meta"><span>Technique <b>${esc(TECH[la.technique] || la.technique)}</b></span><span>Distance <b>${esc(la.distance)}</b></span><span>Target rank <b>#${fmtInt(la.rank)}</b></span>${la.target_downloads ? `<span>Target downloads <b>${fmtCompact(la.target_downloads)}/mo</b></span>` : ""}</div>`
      : `<div class="muted">Compared against the 5,000 most-downloaded ${esc(a.ecosystem)} packages using edit distance, separator, homoglyph, affix and scope checks. No match.</div>`}</div></details>`;
}

function hallucinationSection(a) {
  const c = a.corpus;
  return `<details class="section" ${c ? "open" : ""}><summary>${icon("radar")}<h3>AI hallucination database</h3>
    <span class="sub">${c ? `suggested ${c.times_suggested}× by ${Object.keys(c.models || {}).length} model(s)` : "not seen in our LLM probes"}</span>
    <span class="right">${c ? `<span class="pill ${c.status === "registered" ? "block" : "warn"}">${c.status === "registered" ? "Registered since" : "Unclaimed"}</span>` : `<span class="pill neutral">No match</span>`}<span class="chev">${icon("chevron")}</span></span></summary>
    <div class="sec-body">${c ? `<div class="vc-meta" style="margin-top:0"><span>First seen <b>${fmtDate(c.first_seen)}</b></span><span>Prompts <b>${(c.prompts || []).length}</b></span>
        <span>Models <b class="mono">${esc(Object.entries(c.models || {}).map(([m, n]) => `${m} (${n})`).join(", "))}</b></span>${c.registered_at ? `<span>Registered <b>${fmtDate(c.registered_at)}</b></span>` : ""}</div>
      ${(c.evidence || []).map((e) => `<div class="quote"><div class="q-meta">${esc(e.model)} · asked: “${esc(e.task)}”</div><code>${esc(e.snippet || "(name appeared in the install command)")}</code></div>`).join("")}`
      : `<div class="muted">This name has not been recommended by any model in the probe runs recorded so far. See <a href="#/intel" style="border-bottom:1px solid var(--border)">Threat Intelligence</a> for the full database.</div>`}</div></details>`;
}

function installSection(a) {
  const s = a.static;
  const p = a.package || {};
  let status, body;
  if (!p.exists) { status = `<span class="pill neutral">n/a</span>`; body = `<div class="muted">Nothing to analyse — the package does not exist.</div>`; }
  else if (!s) {
    status = `<span class="pill neutral">Not run</span>`;
    body = `<div class="muted" style="margin-bottom:10px">Install analysis downloads the ${a.ecosystem === "npm" ? "package metadata" : "source distribution"} and statically inspects code that runs during installation. Nothing is executed.</div>
      <button class="btn" data-deep>${icon("analysis")}Run install analysis</button>`;
  } else if (!s.scanned) { status = `<span class="pill neutral">Not scanned</span>`; body = `<div class="muted">${esc(s.note)}</div>`; }
  else {
    const highs = s.findings.filter((f) => f.severity === "high").length;
    status = highs ? `<span class="pill block">${highs} high</span>` : s.findings.length ? `<span class="pill warn">${s.findings.length} findings</span>` : `<span class="pill allow">${icon("allow")}Clean</span>`;
    body = `<div class="faint" style="font-size:12px;margin-bottom:6px">Analysed <span class="mono">${esc(s.target)}</span>${s.note ? ` · ${esc(s.note)}` : ""}</div>
      ${s.findings.length ? s.findings.map((f) => `<div class="finding"><span class="pill ${f.severity === "high" ? "block" : f.severity === "medium" ? "warn" : "neutral"}">${esc(f.severity)}</span><span>${esc(f.detail)}</span><span class="loc">${esc(f.file)}${f.line ? `:${esc(f.line)}` : ""}</span></div>`).join("")
        : `<div class="muted">No network access, process spawning, dynamic execution, encoded payloads or credential access found in install-time code.</div>`}
      ${Object.keys(p.install_scripts || {}).length ? `<div style="margin-top:12px"><div class="faint" style="font-size:12px;margin-bottom:6px">Lifecycle scripts</div><pre class="code-block">${esc(Object.entries(p.install_scripts).map(([k, v]) => `${k}: ${v}`).join("\n"))}</pre></div>` : ""}`;
  }
  return `<details class="section" ${s?.findings?.length ? "open" : ""}><summary>${icon("analysis")}<h3>Installation behaviour</h3><span class="sub">static analysis of install-time code</span>
    <span class="right">${status}<span class="chev">${icon("chevron")}</span></span></summary><div class="sec-body">${body}</div></details>`;
}

function historySection(a) {
  const rel = (a.package || {}).releases || [];
  if (!rel.length) return "";
  const hasPub = rel.some((r) => r.publisher);
  return `<details class="section"><summary>${icon("history")}<h3>Release & maintainer history</h3><span class="sub">${rel.length} most recent releases${hasPub ? " with publishers" : ""}</span>
    <span class="right">${a.signals.some((s) => s.id === "new-publisher") ? `<span class="pill warn">Publisher changed</span>` : ""}<span class="chev">${icon("chevron")}</span></span></summary>
    <div class="sec-body"><ul class="releases">${rel.map((r, i) => {
      const changed = hasPub && r.publisher && rel.slice(i + 1).length && !rel.slice(i + 1).some((x) => x.publisher === r.publisher);
      return `<li class="${changed ? "changed" : ""}"><span class="node"></span><span class="ver">${esc(r.version)}</span><span class="muted">${fmtDate(r.date)}${r.yanked ? ` · <span class="faint">yanked</span>` : ""}</span><span class="mono faint">${esc(r.publisher || "")}</span></li>`;
    }).join("")}</ul>${!hasPub ? `<div class="hint" style="margin-top:8px">PyPI does not expose per-release uploaders publicly; current maintainers are listed under Registry facts.</div>` : ""}</div></details>`;
}

export function bindInvestigation(root, a) {
  $$(".ev button", root).forEach((b) => b.addEventListener("click", () => {
    const li = b.closest(".ev");
    const open = li.dataset.open !== "true";
    li.dataset.open = String(open);
    b.setAttribute("aria-expanded", String(open));
  }));
  $$("[data-deep]", root).forEach((b) => b.addEventListener("click", () => {
    if ($("#insp-out")?.contains(b)) investigate(a.ecosystem, a.name, true);
    else location.hash = `#/analysis/${a.ecosystem}/${encodeURIComponent(a.name)}`;
  }));
}

async function loadHistory(a) {
  const el = $("#insp-history");
  if (!el) return;
  try {
    const r = await api.activity({ kind: "inspect,install", q: a.name, limit: 20 });
    const rows = r.items.filter((e) => e.package?.toLowerCase() === a.name.toLowerCase() && e.ecosystem === a.ecosystem);
    el.innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><tbody>${rows.map((e) => `<tr><td class="time">${fmtDate(e.ts, true)}</td><td>${e.kind === "install" ? "Guarded install" : "Inspection"}</td><td>${verdictPill(e.verdict)}</td><td class="num">${riskMeter(e.score, e.verdict)}</td><td class="muted">${esc(SOURCE_LABEL[e.source] || e.source)}</td></tr>`).join("")}</tbody></table></div>`
      : `<div class="muted">No earlier inspections.</div>`;
  } catch { el.innerHTML = `<div class="muted">History unavailable.</div>`; }
}

/* -------------------- dependency file -------------------- */
function renderFile(view, setCrumbs) {
  setCrumbs([{ label: "Package Inspector", href: "#/inspect" }, { label: "Dependency file" }]);
  view.innerHTML = pageHead("Package Inspector", "Scan a whole dependency file. Every entry is checked against the live registry; nothing is installed or executed.") +
    `<div class="tabs-line" role="tablist"><button role="tab" aria-selected="false" data-go="#/inspect">Package</button><button role="tab" aria-selected="true">Dependency file</button></div>
    <section class="panel" id="drop">
      <header class="panel-head"><h3 id="scan-fn" class="mono">requirements.txt</h3><span class="sub">or package.json · drop a file anywhere on this panel</span>
        <div class="right"><label class="btn sm">${icon("file")}Upload<input type="file" id="scan-file" accept=".txt,.json,.in" hidden></label></div></header>
      <div class="panel-body" style="padding:0"><textarea class="input" id="scan-content" rows="9" spellcheck="false" style="width:100%;border:0;border-radius:0;background:transparent" placeholder="flask==3.0&#10;reqeusts&#10;numpyy&#10;pandas>=2"></textarea></div>
      <footer class="panel-head" style="border-top:1px solid var(--border-soft);border-bottom:0">
        <label class="switch"><input type="checkbox" id="scan-deep"><span class="track"></span>Install analysis (slower)</label>
        <div class="right"><button class="btn primary" id="scan-go">${icon("scan")}Scan dependencies</button></div></footer>
    </section>
    <div id="scan-out" style="margin-top:14px"></div>`;
  $$("[data-go]", view).forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.go)));
  let filename = "requirements.txt";
  const setName = (n) => { filename = n; $("#scan-fn").textContent = n; };
  const readFile = (f) => {
    if (!f) return;
    if (f.size > 100000) { $("#scan-out").innerHTML = notice("File is larger than 100 KB.", "danger"); return; }
    const r = new FileReader();
    r.onload = () => { $("#scan-content").value = r.result; setName(f.name); };
    r.readAsText(f);
  };
  $("#scan-file").addEventListener("change", (e) => readFile(e.target.files[0]));
  const drop = $("#drop");
  ["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = "var(--accent)"; }));
  ["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.style.borderColor = ""; }));
  drop.addEventListener("drop", (e) => readFile(e.dataTransfer.files[0]));
  $("#scan-content").addEventListener("input", () => { if (!$("#scan-file").files.length) setName($("#scan-content").value.trim().startsWith("{") ? "package.json" : "requirements.txt"); });
  $("#scan-go").addEventListener("click", async () => {
    const content = $("#scan-content").value;
    const out = $("#scan-out");
    if (!content.trim()) { out.innerHTML = notice("Paste or upload a dependency file first.", "warn"); return; }
    const btn = $("#scan-go");
    btn.disabled = true;
    out.innerHTML = `<div class="notice"><span class="spin"></span><div>Checking every dependency against the live registry…</div></div>`;
    try {
      const r = await api.scan(content, filename, $("#scan-deep").checked);
      out.innerHTML = `<section class="panel"><header class="panel-head"><h3>${fmtInt(r.total)} dependencies</h3>
          <span class="right">${verdictPill("block", `${r.counts.block} blocked`)}${verdictPill("warn", `${r.counts.warn} review`)}${verdictPill("allow", `${r.counts.allow} allowed`)}${r.counts.error ? verdictPill("error", `${r.counts.error} unverified`) : ""}</span></header>
        <div class="panel-body flush"><div class="table-wrap"><table class="tbl"><thead><tr><th>Package</th><th>Verdict</th><th class="num">Risk</th><th class="hide-sm">Reason</th><th></th></tr></thead><tbody>
        ${r.results.map((a, i) => `<tr class="link" data-i="${i}"><td class="pkg">${esc(a.name)}</td><td>${verdictPill(a.verdict)}</td><td class="num">${riskMeter(a.score, a.verdict)}</td><td class="hide-sm muted">${esc(a.headline)}</td><td class="num faint">${icon("chevron")}</td></tr>`).join("")}
        </tbody></table></div></div></section>`;
      $$("#scan-out tr[data-i]").forEach((tr) => tr.addEventListener("click", () => {
        const a = r.results[Number(tr.dataset.i)];
        const d = dialog({ title: `${a.ecosystem} / ${a.name}`, wide: true, body: renderInvestigation(a),
          foot: `<a class="btn" href="#/inspect/${esc(a.ecosystem)}/${encodeURIComponent(a.name)}" data-close>Open in Inspector ${icon("arrow")}</a>` });
        bindInvestigation(d.box, a);
      }));
    } catch (e) {
      out.innerHTML = notice(esc(e.message), "danger");
    } finally { btn.disabled = false; }
  });
}
