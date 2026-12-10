"use strict";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function fmtInt(n) { return n == null ? "unknown" : Number(n).toLocaleString("en-IN"); }
function fmtDate(s) {
  if (!s) return "—";
  const d = new Date(s);
  return isNaN(d) ? esc(s) : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}
function ago(s) {
  if (!s) return "—";
  const sec = (Date.now() - new Date(s).getTime()) / 1000;
  if (!isFinite(sec)) return "—";
  if (sec < 60) return `${Math.max(0, Math.round(sec))}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  return `${Math.round(sec / 86400)} days ago`;
}
function safeUrl(u) {
  try { const x = new URL(u); return ["http:", "https:"].includes(x.protocol) ? x.href : null; } catch { return null; }
}
const VERDICT = { block: "BLOCK", warn: "REVIEW", allow: "ALLOW", error: "UNVERIFIED" };
const BAR = { block: "var(--block)", warn: "var(--warn)", allow: "var(--allow)", error: "var(--error)" };

async function api(path, opts) {
  const r = await fetch(path, opts);
  let body = null;
  try { body = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) {
    const msg = body?.detail ? (Array.isArray(body.detail) ? body.detail.map((d) => d.msg).join("; ") : body.detail) : body?.error || `Request failed (HTTP ${r.status})`;
    throw new Error(msg);
  }
  return body;
}

/* ---------------- tabs ---------------- */
const loaders = {};
function showTab(name) {
  if (!$(`#tab-${name}`)) name = "check";
  $$(".tab").forEach((t) => (t.hidden = t.id !== `tab-${name}`));
  $$(".tabs a").forEach((a) => a.setAttribute("aria-selected", String(a.dataset.tab === name)));
  loaders[name]?.();
}
window.addEventListener("hashchange", () => showTab(location.hash.slice(1)));

/* ---------------- check ---------------- */
function renderAssessment(a) {
  const pkg = a.package || {};
  const signals = (a.signals || []).map((s) => `
    <li>
      <span class="w ${esc(s.severity)}">${s.weight > 0 ? "+" : ""}${esc(s.weight)}</span>
      <div><div class="sig-label">${esc(s.label)}</div><div class="sig-detail">${esc(s.detail)}</div></div>
    </li>`).join("");

  const repo = safeUrl(pkg.repository_url);
  const regUrl = a.ecosystem === "npm" ? `https://www.npmjs.com/package/${encodeURIComponent(a.name)}` : `https://pypi.org/project/${encodeURIComponent(a.name)}/`;
  const facts = pkg.exists ? `
    <dl class="facts">
      <dt>Registry</dt><dd><a href="${esc(regUrl)}" target="_blank" rel="noopener">${esc(pkg.name)} ${esc(pkg.latest_version)} ↗</a></dd>
      <dt>Summary</dt><dd>${esc(pkg.summary) || "—"}</dd>
      <dt>First release</dt><dd>${fmtDate(pkg.first_release)}</dd>
      <dt>Releases</dt><dd>${fmtInt(pkg.release_count)}</dd>
      <dt>Downloads</dt><dd>${pkg.downloads == null ? "unknown" : `${fmtInt(pkg.downloads)} <span class="muted">(${esc(pkg.downloads_period)})</span>`}</dd>
      <dt>Maintainers</dt><dd>${esc((pkg.maintainers || []).slice(0, 5).join(", ")) || "—"}</dd>
      <dt>Source repo</dt><dd>${repo ? `<a href="${esc(repo)}" target="_blank" rel="noopener">${esc(repo.replace(/^https?:\/\//, ""))}</a>` : "none linked"}</dd>
    </dl>` : `<p class="muted">Not on ${esc(a.ecosystem)}. No metadata exists to inspect.</p>`;

  let staticHtml = "";
  if (a.static) {
    const f = a.static.findings || [];
    staticHtml = `<div class="evidence"><strong>Install-code scan</strong> <span class="muted">${esc(a.static.target || "")}</span>
      ${a.static.scanned ? (f.length ? `<ul class="findings">${f.map((x) => `<li><span class="pill ${x.severity === "high" ? "block" : x.severity === "medium" ? "warn" : "neutral"}">${esc(x.severity)}</span> ${esc(x.detail)}${x.line ? ` <span class="muted">(${esc(x.file)}:${esc(x.line)})</span>` : ""}</li>`).join("")}</ul>` : `<div class="muted">No suspicious install-time code found. ${esc(a.static.note || "")}</div>`)
      : `<div class="muted">Not scanned: ${esc(a.static.note)}</div>`}</div>`;
  }

  let corpusHtml = "";
  if (a.corpus) {
    const ev = (a.corpus.evidence || [])[0];
    corpusHtml = `<div class="evidence"><strong>Seen in our LLM probes</strong>: suggested ${esc(a.corpus.times_suggested)}× by ${esc(Object.keys(a.corpus.models || {}).length)} model(s), first on ${fmtDate(a.corpus.first_seen)}.
      ${ev ? `<div style="margin-top:6px"><span class="muted">${esc(ev.model)} answering “${esc(ev.task)}”:</span><br><code>${esc(ev.snippet)}</code></div>` : ""}</div>`;
  }

  const la = a.lookalike ? `<div class="evidence">Did you mean <a href="#" data-try="${esc(a.ecosystem)}:${esc(a.lookalike.target)}"><code>${esc(a.lookalike.target)}</code></a>? <span class="muted">(#${esc(a.lookalike.rank)} on ${esc(a.ecosystem)})</span></div>` : "";

  return `
    <article class="result ${esc(a.verdict)}">
      <div class="result-head">
        <span class="verdict ${esc(a.verdict)}">${VERDICT[a.verdict] || esc(a.verdict)}</span>
        <div>
          <div class="result-title">${esc(a.name)} <span class="muted" style="font-size:.85rem">${esc(a.ecosystem)}</span></div>
          <div class="result-headline">${esc(a.headline)}</div>
          ${a.error ? `<div class="muted">${esc(a.error)}</div>` : ""}
        </div>
        <div class="gauge">
          <div class="gauge-num">${esc(a.score)}<span class="muted" style="font-size:1rem">/100</span></div>
          <div class="gauge-bar"><span style="width:${Math.max(2, a.score)}%;background:${BAR[a.verdict]}"></span></div>
          <div class="gauge-label">risk score</div>
        </div>
      </div>
      <div class="result-body">
        <div><p class="section-label">Why</p>${signals ? `<ul class="signals">${signals}</ul>` : `<p class="muted">No risk or trust signals.</p>`}${la}${corpusHtml}</div>
        <div><p class="section-label">Facts from the registry</p>${facts}${staticHtml}</div>
      </div>
    </article>`;
}

async function runCheck(name, eco, deep) {
  const out = $("#check-result");
  const btn = $("#check-form button[type=submit]");
  btn.disabled = true;
  out.innerHTML = `<div class="notice"><span class="spinner"></span>Checking ${esc(name)} on ${esc(eco)}${deep ? " and scanning its install code" : ""}…</div>`;
  try {
    const a = await api(`/api/check?name=${encodeURIComponent(name)}&ecosystem=${eco}&deep=${deep}`);
    out.innerHTML = renderAssessment(a);
  } catch (e) {
    out.innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
}

function tryExample(spec) {
  const [eco, name] = spec.split(":");
  $("#check-eco").value = eco;
  $("#check-name").value = name;
  if (location.hash !== "#check") location.hash = "#check";
  runCheck(name, eco, $("#check-deep").checked);
}

$("#check-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const name = $("#check-name").value.trim();
  if (name) runCheck(name, $("#check-eco").value, $("#check-deep").checked);
});
document.addEventListener("click", (e) => {
  const t = e.target.closest("[data-try]");
  if (t) { e.preventDefault(); tryExample(t.dataset.try); }
});

/* ---------------- scan ---------------- */
let scanFilename = "requirements.txt";
function setScanFile(file) {
  if (!file) return;
  if (file.size > 100000) { $("#scan-result").innerHTML = `<div class="notice err">File is larger than 100 KB.</div>`; return; }
  const reader = new FileReader();
  reader.onload = () => { $("#scan-content").value = reader.result; scanFilename = file.name; $("#scan-filename").textContent = file.name; };
  reader.readAsText(file);
}
$("#scan-file").addEventListener("change", (e) => setScanFile(e.target.files[0]));
const drop = $("#drop");
["dragenter", "dragover"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add("dragging"); }));
["dragleave", "drop"].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove("dragging"); }));
drop.addEventListener("drop", (e) => setScanFile(e.dataTransfer.files[0]));
$("#scan-content").addEventListener("input", () => {
  const v = $("#scan-content").value.trim();
  if (!$("#scan-file").files.length) { scanFilename = v.startsWith("{") ? "package.json" : "requirements.txt"; $("#scan-filename").textContent = scanFilename; }
});

$("#scan-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const content = $("#scan-content").value;
  const out = $("#scan-result");
  if (!content.trim()) { out.innerHTML = `<div class="notice err">Paste or upload a dependency file first.</div>`; return; }
  const btn = $("#scan-form button[type=submit]");
  btn.disabled = true;
  out.innerHTML = `<div class="notice"><span class="spinner"></span>Checking every dependency against the live registry…</div>`;
  try {
    const r = await api("/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, filename: scanFilename, deep: $("#scan-deep").checked }) });
    const rows = r.results.map((a, i) => `
      <tr class="clickable" data-i="${i}">
        <td><span class="pill ${esc(a.verdict)}">${VERDICT[a.verdict]}</span></td>
        <td class="name">${esc(a.name)}</td>
        <td>${esc(a.score)}</td>
        <td>${esc(a.headline)}</td>
      </tr>`).join("");
    out.innerHTML = `
      <div class="summary-bar">
        <span class="pill block">${r.counts.block} blocked</span>
        <span class="pill warn">${r.counts.warn} to review</span>
        <span class="pill allow">${r.counts.allow} ok</span>
        ${r.counts.error ? `<span class="pill error">${r.counts.error} unverified</span>` : ""}
        <span class="muted">${r.total} dependencies · click a row for details</span>
      </div>
      <div class="tbl-wrap"><table><thead><tr><th>Verdict</th><th>Package</th><th>Risk</th><th>Why</th></tr></thead><tbody>${rows}</tbody></table></div>
      <div id="scan-detail"></div>`;
    $$("#scan-result tr.clickable").forEach((tr) => tr.addEventListener("click", () => {
      $("#scan-detail").innerHTML = renderAssessment(r.results[Number(tr.dataset.i)]);
      $("#scan-detail").scrollIntoView({ behavior: "smooth", block: "start" });
    }));
  } catch (err) {
    out.innerHTML = `<div class="notice err">${esc(err.message)}</div>`;
  } finally {
    btn.disabled = false;
  }
});

/* ---------------- traps (corpus) ---------------- */
let corpusData = null;
function statusPill(e) {
  if (e.status === "registered") return e.registered_after_prediction ? `<span class="pill block">registered after prediction</span>` : `<span class="pill warn">registered</span>`;
  if (e.status === "removed") return `<span class="pill neutral">taken down</span>`;
  return `<span class="pill neutral">unclaimed</span>`;
}
function renderTraps() {
  if (!corpusData) return;
  const s = corpusData.stats;
  $("#traps-stats").innerHTML = s.runs ? `
    <div class="stat"><div class="stat-num">${fmtInt(s.entries)}</div><div class="stat-label">hallucinated names tracked</div></div>
    <div class="stat"><div class="stat-num">${s.hallucination_rate == null ? "—" : (s.hallucination_rate * 100).toFixed(1) + "%"}</div><div class="stat-label">of suggested packages didn't exist</div></div>
    <div class="stat"><div class="stat-num">${fmtInt(s.responses)}</div><div class="stat-label">LLM answers analysed (${esc(s.models.length)} models)</div></div>
    <div class="stat"><div class="stat-num">${fmtInt(s.repeat_offenders)}</div><div class="stat-label">names suggested 2+ times</div></div>
    <div class="stat ${s.registered_after_prediction ? "alert" : ""}"><div class="stat-num">${fmtInt(s.registered_after_prediction)}</div><div class="stat-label">claimed after we predicted them</div></div>` : "";
  if (!s.runs) {
    $("#traps-table").innerHTML = `<div class="empty">No probe runs yet. Run <code>pkgward probe</code> with an LLM API key to populate this list with real model answers.</div>`;
    return;
  }
  const q = $("#traps-filter").value.trim().toLowerCase();
  const st = $("#traps-status").value;
  const rows = corpusData.entries.filter((e) => (!q || e.name.includes(q)) && (!st || (st === "registered" ? e.status === "registered" : e.status !== "registered")));
  if (!rows.length) { $("#traps-table").innerHTML = `<div class="empty">No names match.</div>`; return; }
  $("#traps-table").innerHTML = `<div class="tbl-wrap"><table>
    <thead><tr><th>Name</th><th>Registry</th><th>Suggested</th><th>Models</th><th>First seen</th><th>Status</th><th></th></tr></thead>
    <tbody>${rows.slice(0, 400).map((e, i) => `
      <tr class="clickable" data-i="${i}">
        <td class="name">${esc(e.name)}</td><td>${esc(e.ecosystem)}</td><td>${esc(e.times_suggested)}×</td>
        <td>${esc(Object.keys(e.models || {}).length)}</td><td>${fmtDate(e.first_seen)}</td><td>${statusPill(e)}</td>
        <td><a href="#" data-try="${esc(e.ecosystem)}:${esc(e.name)}">check</a></td>
      </tr>`).join("")}</tbody></table></div>`;
  $$("#traps-table tr.clickable").forEach((tr) => tr.addEventListener("click", (ev) => {
    if (ev.target.closest("[data-try]")) return;
    const next = tr.nextElementSibling;
    if (next?.classList.contains("detail")) { next.remove(); return; }
    const e = rows[Number(tr.dataset.i)];
    const ev2 = (e.evidence || []).map((x) => `<div style="margin:6px 0"><span class="muted">${esc(x.model)} · “${esc(x.task)}”</span><br><code>${esc(x.snippet || "(name appeared in the install command)")}</code></div>`).join("");
    const reg = e.status === "registered" ? `<div>Registered on ${fmtDate(e.registered_at)}${(e.registered_by || []).length ? ` by ${esc(e.registered_by.join(", "))}` : ""}.</div>` : "";
    tr.insertAdjacentHTML("afterend", `<tr class="detail"><td colspan="7">${reg}${ev2 || "<span class='muted'>No evidence stored.</span>"}<div class="muted">Last checked ${ago(e.checked_at)}.</div></td></tr>`);
  }));
}
loaders.traps = async () => {
  try {
    corpusData = await api("/api/corpus");
    renderTraps();
  } catch (e) {
    $("#traps-table").innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
  }
};
$("#traps-filter").addEventListener("input", renderTraps);
$("#traps-status").addEventListener("change", renderTraps);

/* ---------------- live watch ---------------- */
let feedItems = [];
let watchTimer = null;
function renderWatch() {
  const only = $("#watch-flagged").checked;
  const rows = feedItems.filter((x) => !only || x.flags.length);
  if (!rows.length) { $("#watch-table").innerHTML = `<div class="empty">${only ? "No flagged registrations in the current feed window." : "Feed is empty."}</div>`; return; }
  $("#watch-table").innerHTML = `<div class="tbl-wrap"><table>
    <thead><tr><th>Registered</th><th>Package</th><th>Flags</th><th>Description</th><th></th></tr></thead>
    <tbody>${rows.map((x) => `
      <tr>
        <td title="${esc(x.published)}">${ago(x.published)}</td>
        <td class="name">${esc(x.name)}</td>
        <td>${x.corpus ? `<span class="pill block">predicted name</span> ` : ""}${x.lookalike ? `<span class="pill warn">looks like ${esc(x.lookalike.target)}</span> ` : ""}${x.flags.includes("placeholder") ? `<span class="pill neutral">placeholder</span>` : ""}${!x.flags.length ? `<span class="muted">—</span>` : ""}</td>
        <td class="muted">${esc(x.summary)}</td>
        <td><a href="#" data-try="pypi:${esc(x.name)}">check</a></td>
      </tr>`).join("")}</tbody></table></div>`;
}
async function loadWatch() {
  try {
    const r = await api("/api/feed");
    feedItems = r.items || [];
    $("#watch-updated").textContent = `Updated ${new Date().toLocaleTimeString()} · ${feedItems.length} newest PyPI projects · ${feedItems.filter((x) => x.flags.length).length} flagged`;
    renderWatch();
  } catch (e) {
    $("#watch-table").innerHTML = `<div class="notice err">${esc(e.message)}</div>`;
  }
}
loaders.watch = () => {
  if (!feedItems.length) $("#watch-table").innerHTML = `<div class="notice"><span class="spinner"></span>Reading PyPI's newest registrations…</div>`;
  loadWatch();
  clearInterval(watchTimer);
  watchTimer = setInterval(() => { if (!$("#tab-watch").hidden) loadWatch(); }, 60000);
};
$("#watch-flagged").addEventListener("change", renderWatch);

/* ---------------- boot ---------------- */
(async () => {
  showTab(location.hash.slice(1) || "check");
  try {
    const c = await api("/api/corpus?limit=50");
    const pick = c.entries.find((e) => e.status === "registered") || c.entries[0];
    if (pick) {
      const chip = $("#try-predicted");
      chip.hidden = false;
      chip.textContent = `${pick.name} (predicted)`;
      chip.dataset.try = `${pick.ecosystem}:${pick.name}`;
    }
  } catch { /* corpus optional */ }
})();
