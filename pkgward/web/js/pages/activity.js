// Firewall Activity: the verdict timeline — every inspection, guarded install and registry alert.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, dayKey, dayLabel } from "../util.js";
import { pageHead, empty, notice, skeletonRows, timelineItem } from "../components.js";

const PAGE = 50;

export async function render(view) {
  view.innerHTML = pageHead("Firewall Activity", "Every decision Pkgward made: package inspections, guarded installs and registry alerts, newest first.") +
    `<div class="toolbar">
      <div class="seg" role="group" aria-label="Verdict filter" id="fa-verdict">
        <button data-v="" aria-pressed="true">All</button><button data-v="block" aria-pressed="false">Blocked</button>
        <button data-v="warn" aria-pressed="false">Review</button><button data-v="allow" aria-pressed="false">Allowed</button>
      </div>
      <select class="select" id="fa-kind" aria-label="Event type"><option value="inspect,install,alert">All events</option><option value="inspect">Inspections</option><option value="install">Guarded installs</option><option value="alert">Registry alerts</option></select>
      <select class="select" id="fa-source" aria-label="Source"><option value="">All sources</option><option value="web">Web</option><option value="api">API</option><option value="cli">CLI</option><option value="agent">AI agent</option><option value="system">System</option></select>
      <input class="input grow" id="fa-q" type="search" placeholder="Filter by package…" aria-label="Filter by package">
    </div>
    <section class="panel"><div class="panel-body flush" id="fa-list">${skeletonRows(8)}</div></section>
    <div style="display:flex;justify-content:center;margin-top:12px"><button class="btn" id="fa-more" hidden>Load more</button></div>`;

  let verdict = "", offset = 0, items = [], total = 0;
  const params = () => ({ kind: $("#fa-kind").value, verdict, source: $("#fa-source").value, q: $("#fa-q").value.trim(), limit: PAGE, offset });
  const draw = () => {
    if (!items.length) {
      $("#fa-list").innerHTML = empty({ title: "No activity matches", text: "Inspect a package or run a guarded install to see decisions here.", action: `<a class="btn primary" href="#/inspect">${icon("inspect")}Inspect a package</a>` });
      $("#fa-more").hidden = true;
      return;
    }
    let html = "", last = "";
    for (const e of items) {
      const k = dayKey(e.ts);
      if (k !== last) { html += `${last ? "</ul>" : ""}<div class="day-label">${esc(dayLabel(e.ts))}</div><ul class="timeline">`; last = k; }
      html += timelineItem(e);
    }
    $("#fa-list").innerHTML = html + "</ul>";
    $("#fa-more").hidden = items.length >= total;
    $("#fa-more").textContent = `Load more (${total - items.length} remaining)`;
  };
  const load = async (append = false) => {
    if (!append) { offset = 0; items = []; }
    try {
      const r = await api.activity(params());
      total = r.total;
      items = append ? items.concat(r.items) : r.items;
      draw();
    } catch (e) { $("#fa-list").innerHTML = `<div class="panel-body">${notice(esc(e.message), "danger")}</div>`; }
  };
  $$("#fa-verdict button").forEach((b) => b.addEventListener("click", () => {
    verdict = b.dataset.v;
    $$("#fa-verdict button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    load();
  }));
  ["fa-kind", "fa-source"].forEach((id) => $(`#${id}`).addEventListener("change", () => load()));
  let t; $("#fa-q").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => load(), 200); });
  $("#fa-more").addEventListener("click", () => { offset = items.length; load(true); });
  await load();
}
