// Audit Logs: the complete, filterable, exportable event log.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, fmtDate, fmtInt } from "../util.js";
import { pageHead, empty, notice, skeletonRows, verdictPill, SOURCE_LABEL } from "../components.js";

const PAGE = 50;
const KIND_LABEL = { inspect: "Inspection", scan: "File scan", install: "Guarded install", probe: "LLM probe", watch: "Registry watch", settings: "Settings", alert: "Alert" };

export async function render(view) {
  view.innerHTML = pageHead("Audit Logs", "The complete record of what Pkgward did, who or what asked, and the outcome. Export for compliance or review.",
    `<a class="btn" id="au-csv" href="#">${icon("download")}CSV</a><a class="btn" id="au-json" href="#">${icon("download")}JSON</a>`) +
    `<div class="toolbar">
      <select class="select" id="au-kind" aria-label="Event type"><option value="">All events</option>${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
      <select class="select" id="au-source" aria-label="Source"><option value="">All sources</option>${Object.entries(SOURCE_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select>
      <select class="select" id="au-verdict" aria-label="Outcome"><option value="">Any outcome</option><option value="block">Blocked</option><option value="warn">Review</option><option value="allow">Allowed</option><option value="error">Unverified</option></select>
      <select class="select" id="au-days" aria-label="Time range"><option value="">All time</option><option value="1">Last 24 hours</option><option value="7">Last 7 days</option><option value="30">Last 30 days</option></select>
      <input class="input grow" id="au-q" type="search" placeholder="Search package or summary…" aria-label="Search">
    </div>
    <section class="panel"><header class="panel-head"><h3>Events</h3><span class="sub" id="au-count"></span>
      <div class="right"><button class="btn sm ghost" id="au-prev" disabled>Previous</button><button class="btn sm ghost" id="au-next" disabled>Next</button></div></header>
      <div class="panel-body flush" id="au-table">${skeletonRows(8)}</div></section>`;

  let offset = 0, items = [];
  const params = () => ({ kind: $("#au-kind").value, source: $("#au-source").value, verdict: $("#au-verdict").value, days: $("#au-days").value, q: $("#au-q").value.trim() });
  const setExport = () => {
    const p = params();
    $("#au-csv").href = api.exportUrl({ ...p, fmt: "csv" });
    $("#au-json").href = api.exportUrl({ ...p, fmt: "json" });
  };
  const load = async () => {
    setExport();
    try {
      const r = await api.activity({ ...params(), limit: PAGE, offset });
      items = r.items;
      $("#au-count").textContent = r.total ? `${fmtInt(offset + 1)}–${fmtInt(offset + items.length)} of ${fmtInt(r.total)}` : "";
      $("#au-prev").disabled = offset === 0;
      $("#au-next").disabled = offset + items.length >= r.total;
      $("#au-table").innerHTML = items.length ? `<div class="table-wrap"><table class="tbl"><thead><tr><th>Time</th><th>Event</th><th class="hide-sm">Source</th><th>Package</th><th>Outcome</th><th class="hide-sm">Summary</th><th></th></tr></thead><tbody>
        ${items.map((e, i) => `<tr class="link" data-i="${i}"><td class="time">${fmtDate(e.ts, true)}</td><td>${esc(KIND_LABEL[e.kind] || e.kind)}</td><td class="hide-sm muted">${esc(SOURCE_LABEL[e.source] || e.source)}</td>
          <td class="pkg">${esc(e.package || "—")}</td><td>${e.verdict ? verdictPill(e.verdict) : `<span class="faint">—</span>`}</td>
          <td class="hide-sm muted" style="max-width:380px">${esc(e.headline || "")}</td><td class="num faint">${icon("chevron")}</td></tr>`).join("")}</tbody></table></div>`
        : empty({ title: "No events match these filters" });
      $$("#au-table tr[data-i]").forEach((tr) => tr.addEventListener("click", () => {
        const next = tr.nextElementSibling;
        if (next?.classList.contains("expand-row")) { next.remove(); return; }
        const e = items[Number(tr.dataset.i)];
        tr.insertAdjacentHTML("afterend", `<tr class="expand-row"><td colspan="7"><pre class="code-block">${esc(JSON.stringify({ id: e.id, ts: e.ts, kind: e.kind, source: e.source, ecosystem: e.ecosystem, package: e.package, verdict: e.verdict, score: e.score, headline: e.headline, detail: e.detail }, null, 2))}</pre></td></tr>`);
      }));
    } catch (err) {
      $("#au-table").innerHTML = `<div class="panel-body">${notice(esc(err.message), "danger")}</div>`;
    }
  };
  ["au-kind", "au-source", "au-verdict", "au-days"].forEach((id) => $(`#${id}`).addEventListener("change", () => { offset = 0; load(); }));
  let t; $("#au-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => { offset = 0; load(); }, 200); });
  $("#au-prev").addEventListener("click", () => { offset = Math.max(0, offset - PAGE); load(); });
  $("#au-next").addEventListener("click", () => { offset += PAGE; load(); });
  await load();
}
