import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, esc, fmtInt, ago } from "../util.js";
import { metric, panel, empty, skeletonRows, pageHead, stackedColumns, hbars, timelineItem, verdictPill, riskMeter, notice, SOURCE_LABEL } from "../components.js";

export async function render(view) {
  view.innerHTML = pageHead("Dashboard", "Every number here comes from inspections recorded by this Pkgward instance: web, API, CLI and AI-agent checks.") +
    `<div class="metrics">${Array.from({ length: 5 }, () => `<div class="metric"><div class="skel" style="width:60%"></div><div class="skel" style="width:40%;height:22px;margin-top:10px"></div></div>`).join("")}</div>
     <div class="grid main-side"><section class="panel">${skeletonRows(6)}</section><section class="panel">${skeletonRows(6)}</section></div>`;
  let d;
  try {
    d = await api.dashboard(14);
  } catch (err) {
    view.innerHTML = pageHead("Dashboard") + notice(esc(err.message), "danger");
    return;
  }
  const s = d.summary;
  const v = s.by_verdict;
  const pct = (n) => (s.inspections ? ` · ${Math.round((n / s.inspections) * 100)}%` : "");

  if (!s.inspections && !d.recent_events.length) {
    view.innerHTML = pageHead("Dashboard", "Every number here comes from inspections recorded by this Pkgward instance.") +
      `<section class="panel">${empty({
        title: "No inspections yet",
        text: "Inspect a package, scan a dependency file, or connect an AI agent. Results will appear here.",
        action: `<div style="display:flex;gap:8px;justify-content:center"><a class="btn primary" href="#/inspect">${icon("inspect")}Inspect a package</a><a class="btn" href="#/integrations">Connect an agent</a></div>`,
      })}</section>` + corpusStrip(d.corpus);
    return;
  }

  view.innerHTML = pageHead("Dashboard", "Every number here comes from inspections recorded by this Pkgward instance: web, API, CLI and AI-agent checks.",
    `<a class="btn" href="#/inspect/file">${icon("scan")}Scan file</a><a class="btn primary" href="#/inspect">${icon("inspect")}Inspect package</a>`) +
    `<div class="metrics">
      ${metric({ label: "Packages inspected", iconName: "package", value: fmtInt(s.unique_packages), sub: `${fmtInt(s.inspections)} inspections` })}
      ${metric({ label: "Safe", iconName: "allow", value: fmtInt(v.allow), sub: `allowed${pct(v.allow)}` })}
      ${metric({ label: "Suspicious", iconName: "warn", value: fmtInt(v.warn), sub: `need review${pct(v.warn)}` })}
      ${metric({ label: "Blocked", iconName: "block", value: fmtInt(v.block), sub: `block verdicts${pct(v.block)}` })}
      ${metric({ label: "Installs stopped", iconName: "terminal", value: fmtInt(s.installs.stopped), sub: `${fmtInt(s.installs.allowed)} guarded installs allowed` })}
    </div>
    <div class="grid main-side">
      <div class="grid">
        ${panel({ title: "Inspections", sub: "last 14 days, by verdict", body: `<div id="dash-chart"></div>` })}
        ${panel({ title: "Latest investigations", right: `<a class="btn sm ghost" href="#/activity">View all ${icon("arrow")}</a>`, flush: true, body: latestTable(d.latest_inspections) })}
      </div>
      <div class="grid" style="align-content:start">
        ${panel({ title: "Risk distribution", sub: "all inspections", body: riskDist(s.risk_distribution) })}
        ${panel({ title: "Recent security events", right: `<a class="btn sm ghost" href="#/audit">Audit log ${icon("arrow")}</a>`, flush: true,
          body: d.recent_events.length ? `<ul class="timeline">${d.recent_events.map(timelineItem).join("")}</ul>` : empty({ title: "No events yet" }) })}
        ${panel({ title: "Where checks come from", body: sources(s.sources) })}
      </div>
    </div>` + corpusStrip(d.corpus);

  stackedColumns($("#dash-chart"), s.daily);
  view.querySelectorAll("tr[data-href]").forEach((tr) => tr.addEventListener("click", () => (location.hash = tr.dataset.href)));
}

function latestTable(items) {
  if (!items.length) return empty({ title: "No inspections yet" });
  return `<div class="table-wrap"><table class="tbl"><thead><tr><th>Package</th><th class="hide-sm">Registry</th><th>Verdict</th><th class="num">Risk</th><th class="hide-sm">Source</th><th class="num">When</th></tr></thead><tbody>
    ${items.map((e) => `<tr class="link" data-href="#/inspect/${esc(e.ecosystem)}/${encodeURIComponent(e.package)}">
      <td class="pkg">${esc(e.package)}</td><td class="hide-sm"><span class="tag">${esc(e.ecosystem)}</span></td>
      <td>${verdictPill(e.verdict)}</td><td class="num">${riskMeter(e.score, e.verdict)}</td>
      <td class="hide-sm muted">${esc(SOURCE_LABEL[e.source] || e.source)}</td><td class="num time">${ago(e.ts)}</td></tr>`).join("")}
    </tbody></table></div>`;
}

function riskDist(rows) {
  const color = (b) => (b === "80-100" || b === "60-79" ? "var(--danger)" : b === "40-59" || b === "20-39" ? "var(--warn)" : "var(--ok)");
  const total = rows.reduce((a, r) => a + r.count, 0);
  if (!total) return `<div class="muted">No scored inspections yet.</div>`;
  return hbars(rows.slice().reverse().map((r) => ({ label: r.bucket, value: r.count, color: color(r.bucket), title: `${r.count} inspections scored ${r.bucket}` }))) +
    `<div class="hint" style="margin-top:8px">Risk score buckets. Verdict thresholds are set in <a href="#/settings" style="border-bottom:1px solid var(--border)">Settings</a>.</div>`;
}

function sources(src) {
  const rows = ["web", "api", "cli", "agent"].map((k) => ({ label: SOURCE_LABEL[k], value: src[k] || 0, color: "var(--text-2)" }));
  return hbars(rows);
}

function corpusStrip(c) {
  return `<section class="panel" style="margin-top:14px"><header class="panel-head"><h3>Threat intelligence</h3><span class="sub">hallucination database</span>
    <div class="right"><a class="btn sm ghost" href="#/intel">Open ${icon("arrow")}</a></div></header>
    <div class="panel-body">${c.runs ? `<div class="grid cols-3">
      <div><div class="metric-value">${fmtInt(c.entries)}</div><div class="metric-sub">package names invented by LLMs</div></div>
      <div><div class="metric-value">${c.hallucination_rate == null ? "—" : (c.hallucination_rate * 100).toFixed(1) + "%"}</div><div class="metric-sub">of recommended packages did not exist</div></div>
      <div><div class="metric-value" style="color:${c.registered_after_prediction ? "var(--danger)" : "inherit"}">${fmtInt(c.registered_after_prediction)}</div><div class="metric-sub">registered after we predicted them</div></div>
    </div>` : `<div class="muted">No probe runs yet. Run <code>pkgward probe</code> with an LLM key to discover which package names models invent.</div>`}</div></section>`;
}
