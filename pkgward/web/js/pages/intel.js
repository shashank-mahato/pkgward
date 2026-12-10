// Threat Intelligence: the hallucination database (predicted names) and the live registry watch.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, fmtInt, fmtDate, ago, debounce } from "../util.js";
import { pageHead, panel, empty, notice, skeletonRows, metric } from "../components.js";

let timer = null;

export async function render(view, params, { setCrumbs, state }) {
  const tab = params[0] === "watch" ? "watch" : "predicted";
  setCrumbs([{ label: "Threat Intelligence", href: "#/intel" }, { label: tab === "watch" ? "Registry watch" : "Predicted names" }]);
  view.innerHTML = pageHead("Threat Intelligence", "Package names that language models invent, and the registry activity around them.") +
    `<div class="tabs-line" role="tablist">
      <button role="tab" aria-selected="${tab === "predicted"}" data-go="#/intel">Predicted names</button>
      <button role="tab" aria-selected="${tab === "watch"}" data-go="#/intel/watch">Registry watch</button>
    </div><div id="intel-body"></div>`;
  $$("[data-go]", view).forEach((b) => b.addEventListener("click", () => (location.hash = b.dataset.go)));
  if (tab === "watch") return renderWatch(state);
  return renderPredicted();
}

/* ---------------- predicted names ---------------- */
async function renderPredicted() {
  const body = $("#intel-body");
  body.innerHTML = `<section class="panel">${skeletonRows(6)}</section>`;
  let data;
  try { data = await api.corpus(5000); } catch (e) { body.innerHTML = notice(esc(e.message), "danger"); return; }
  const s = data.stats;
  if (!s.runs) {
    body.innerHTML = `<section class="panel">${empty({
      title: "No probe runs yet",
      text: `The hallucination database is built by asking LLMs realistic coding questions and recording the package names they recommend that do not exist.<br>Add an LLM key to <code>.env</code> and run <code>pkgward probe</code>.`,
    })}</section>`;
    return;
  }
  body.innerHTML = `<div class="metrics">
      ${metric({ label: "Hallucinated names", iconName: "radar", value: fmtInt(s.entries), sub: `${fmtInt(s.repeat_offenders)} suggested 2+ times` })}
      ${metric({ label: "Hallucination rate", iconName: "warn", value: s.hallucination_rate == null ? "—" : (s.hallucination_rate * 100).toFixed(1) + "%", sub: `of ${fmtInt(s.names_extracted)} recommended packages` })}
      ${metric({ label: "Model answers", iconName: "agent", value: fmtInt(s.responses), sub: `${s.models.length} model(s), ${s.runs} run(s)` })}
      ${metric({ label: "Registered since", iconName: "package", value: fmtInt(s.registered), sub: "names now taken on the registry" })}
      ${metric({ label: "Claimed after prediction", iconName: "block", value: `<span style="color:${s.registered_after_prediction ? "var(--danger)" : "inherit"}">${fmtInt(s.registered_after_prediction)}</span>`, sub: "registered after we first saw them" })}
    </div>
    <section class="panel"><header class="panel-head"><h3>Predicted names</h3><span class="sub" id="pred-count"></span>
      <div class="right"><input class="input" id="pred-q" type="search" placeholder="Filter…" aria-label="Filter names" style="width:180px;height:28px">
        <select class="select" id="pred-status" aria-label="Status" style="height:28px"><option value="">All</option><option value="registered">Registered since</option><option value="unregistered">Unclaimed</option></select>
        <select class="select" id="pred-eco" aria-label="Registry" style="height:28px"><option value="">All registries</option><option value="pypi">PyPI</option><option value="npm">npm</option></select></div></header>
      <div class="panel-body flush" id="pred-table"></div></section>
    <section class="panel" style="margin-top:14px"><header class="panel-head"><h3>Probe runs</h3><span class="sub">most recent first</span></header>
      <div class="panel-body flush"><div class="table-wrap"><table class="tbl"><thead><tr><th>Finished</th><th>Models</th><th class="num">Answers</th><th class="num">Names</th><th class="num">Hallucinated</th><th class="num hide-sm">Errors</th></tr></thead><tbody>
      ${data.runs.slice().reverse().map((r) => `<tr><td class="time">${fmtDate(r.finished_at, true)}</td><td class="mono" style="font-size:12px">${esc(r.models.join(", "))}</td><td class="num">${fmtInt(r.responses)}</td><td class="num">${fmtInt(r.names_extracted)}</td><td class="num">${fmtInt(r.hallucinated)}</td><td class="num hide-sm">${fmtInt(r.errors)}</td></tr>`).join("")}
      </tbody></table></div></div></section>`;
  const draw = () => {
    const q = $("#pred-q").value.trim().toLowerCase(), st = $("#pred-status").value, eco = $("#pred-eco").value;
    const rows = data.entries.filter((e) => (!q || e.name.includes(q)) && (!eco || e.ecosystem === eco) && (!st || (st === "registered" ? e.status === "registered" : e.status !== "registered")));
    $("#pred-count").textContent = `${fmtInt(rows.length)} of ${fmtInt(data.entries.length)}`;
    $("#pred-table").innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Name</th><th class="hide-sm">Registry</th><th class="num">Suggested</th><th class="num hide-sm">Models</th><th class="hide-sm">First seen</th><th>Status</th><th></th></tr></thead><tbody>
      ${rows.slice(0, 500).map((e, i) => `<tr class="link" data-i="${i}"><td class="pkg">${esc(e.name)}</td><td class="hide-sm"><span class="tag">${esc(e.ecosystem)}</span></td>
        <td class="num">${fmtInt(e.times_suggested)}×</td><td class="num hide-sm">${Object.keys(e.models || {}).length}</td><td class="time hide-sm">${fmtDate(e.first_seen)}</td>
        <td>${e.status === "registered" ? `<span class="pill ${e.registered_after_prediction ? "block" : "warn"}">${e.registered_after_prediction ? "Claimed after prediction" : "Registered"}</span>` : e.status === "removed" ? `<span class="pill neutral">Taken down</span>` : `<span class="pill neutral">Unclaimed</span>`}</td>
        <td class="num faint">${icon("chevron")}</td></tr>`).join("")}</tbody></table></div>` : empty({ title: "No names match" });
    $$("#pred-table tr[data-i]").forEach((tr) => tr.addEventListener("click", () => {
      const next = tr.nextElementSibling;
      if (next?.classList.contains("expand-row")) { next.remove(); return; }
      const e = rows[Number(tr.dataset.i)];
      tr.insertAdjacentHTML("afterend", `<tr class="expand-row"><td colspan="7">
        ${(e.evidence || []).map((x) => `<div class="quote"><div class="q-meta">${esc(x.model)} · asked: “${esc(x.task)}”</div><code>${esc(x.snippet || "(name appeared in the install command)")}</code></div>`).join("") || `<span class="muted">No evidence stored.</span>`}
        <div class="vc-meta">${e.registered_at ? `<span>Registered <b>${fmtDate(e.registered_at)}</b>${(e.registered_by || []).length ? ` by <b class="mono">${esc(e.registered_by.join(", "))}</b>` : ""}</span>` : ""}<span>Last checked <b>${ago(e.checked_at)}</b></span>
        <a class="btn sm" href="#/inspect/${esc(e.ecosystem)}/${encodeURIComponent(e.name)}">${icon("inspect")}Inspect</a></div></td></tr>`);
    }));
  };
  $("#pred-q").addEventListener("input", debounce(draw, 120));
  $("#pred-status").addEventListener("change", draw);
  $("#pred-eco").addEventListener("change", draw);
  draw();
}

/* ---------------- registry watch ---------------- */
async function renderWatch() {
  const body = $("#intel-body");
  let refresh = 60;
  try { refresh = (await api.settings()).settings.watch_refresh_seconds; } catch { /* default */ }
  body.innerHTML = `<section class="panel"><header class="panel-head"><h3>Newest PyPI registrations</h3><span class="sub" id="watch-meta">loading…</span>
      <div class="right"><label class="switch"><input type="checkbox" id="watch-only"><span class="track"></span>Flagged only</label>
      <button class="btn sm" id="watch-refresh">${icon("refresh")}Refresh</button></div></header>
    <div class="panel-body flush" id="watch-table">${skeletonRows(8)}</div></section>
    <div class="hint" style="margin-top:10px">Source: <a href="https://pypi.org/rss/packages.xml" target="_blank" rel="noopener" class="mono" style="border-bottom:1px solid var(--border)">pypi.org/rss/packages.xml</a> (the ~40 most recent registrations). Each name is checked against the hallucination database, the 5,000 most-downloaded packages and placeholder patterns. Refreshes every ${refresh}s.</div>`;
  let items = [];
  const draw = () => {
    const only = $("#watch-only").checked;
    const rows = items.filter((x) => !only || x.flags.length);
    $("#watch-table").innerHTML = rows.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Registered</th><th>Package</th><th>Signals</th><th class="hide-sm">Description</th><th></th></tr></thead><tbody>
      ${rows.map((x) => `<tr><td class="time" title="${esc(x.published)}">${ago(x.published)}</td><td class="pkg">${esc(x.name)}</td>
        <td>${x.corpus ? `<span class="pill block">Predicted name</span> ` : ""}${x.lookalike ? `<span class="pill warn" title="${esc(x.lookalike.technique)}">Looks like ${esc(x.lookalike.target)}</span> ` : ""}${x.flags.includes("placeholder") ? `<span class="pill neutral">Placeholder</span>` : ""}${!x.flags.length ? `<span class="faint">—</span>` : ""}</td>
        <td class="hide-sm muted" style="max-width:420px">${esc(x.summary)}</td>
        <td class="num"><a class="btn sm ghost" href="#/inspect/pypi/${encodeURIComponent(x.name)}">Inspect</a></td></tr>`).join("")}</tbody></table></div>`
      : empty({ title: only ? "Nothing flagged right now" : "Feed is empty", text: only ? "None of the newest registrations match a predicted name, a popular package or a placeholder pattern." : "" });
  };
  const load = async () => {
    try {
      const r = await api.feed();
      items = r.items || [];
      $("#watch-meta").textContent = `${items.length} projects · ${items.filter((x) => x.flags.length).length} flagged · updated ${new Date().toLocaleTimeString()}`;
      draw();
    } catch (e) {
      $("#watch-table").innerHTML = `<div class="panel-body">${notice(esc(e.message), "danger")}</div>`;
    }
  };
  $("#watch-only").addEventListener("change", draw);
  $("#watch-refresh").addEventListener("click", load);
  await load();
  clearInterval(timer);
  timer = setInterval(load, refresh * 1000);
  return () => clearInterval(timer);
}
