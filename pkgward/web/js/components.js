// Reusable UI components. Each returns an HTML string or manages its own DOM.
import { icon } from "./icons.js";
import { $, esc, fmtInt, ago, copyText } from "./util.js";

export const VERDICT_LABEL = { block: "Blocked", warn: "Needs review", allow: "Allowed", error: "Unverified" };
export const VERDICT_COLOR = { block: "var(--danger)", warn: "var(--warn)", allow: "var(--ok)", error: "var(--text-3)" };

export function verdictPill(v, label) {
  if (!v) return `<span class="pill neutral">—</span>`;
  return `<span class="pill ${esc(v)}">${icon(v)}${esc(label || VERDICT_LABEL[v] || v)}</span>`;
}

export function riskMeter(score, verdict) {
  if (score == null) return `<span class="faint">—</span>`;
  return `<span class="risk" title="Risk score ${score}/100"><span class="risk-bar"><span style="width:${Math.max(3, score)}%;background:${VERDICT_COLOR[verdict] || "var(--text-3)"}"></span></span>${esc(score)}</span>`;
}

export function metric({ label, value, sub, iconName }) {
  return `<div class="metric"><div class="metric-label">${iconName ? icon(iconName) : ""}${esc(label)}</div>
    <div class="metric-value">${value}</div>${sub ? `<div class="metric-sub">${sub}</div>` : ""}</div>`;
}

export function panel({ title, sub = "", right = "", body = "", flush = false, id = "" }) {
  return `<section class="panel"${id ? ` id="${id}"` : ""}>
    <header class="panel-head"><h3>${esc(title)}</h3>${sub ? `<span class="sub">${sub}</span>` : ""}<div class="right">${right}</div></header>
    <div class="panel-body${flush ? " flush" : ""}">${body}</div></section>`;
}

export function empty({ title, text = "", action = "" }) {
  return `<div class="empty"><h4>${esc(title)}</h4><div>${text}</div>${action}</div>`;
}

export function skeletonRows(n = 4) {
  return `<div style="padding:14px 16px;display:grid;gap:12px">${Array.from({ length: n }, (_, i) => `<div class="skel" style="width:${90 - i * 12}%"></div>`).join("")}</div>`;
}

export function notice(text, kind = "") {
  return `<div class="notice ${kind}">${icon(kind === "danger" ? "error" : kind === "warn" ? "warn" : "eye")}<div>${text}</div></div>`;
}

export function pageHead(title, sub, actions = "") {
  return `<div class="page-head"><div><h1>${esc(title)}</h1>${sub ? `<p>${sub}</p>` : ""}</div>${actions ? `<div class="actions">${actions}</div>` : ""}</div>`;
}

/* ---------- toasts ---------- */
export function toast(message, kind = "ok") {
  const el = document.createElement("div");
  el.className = "toast";
  el.innerHTML = `<span class="dot ${kind}"></span><span>${esc(message)}</span>`;
  $("#toasts").appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 200); }, 3200);
}

/* ---------- dialogs ---------- */
let openDialog = null;
export function dialog({ title, body, foot = "", wide = false, onClose }) {
  closeDialog();
  const overlay = document.createElement("div");
  overlay.className = "overlay";
  const box = document.createElement("div");
  box.className = `dialog${wide ? " wide" : ""}`;
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", title);
  box.innerHTML = `<div class="dialog-head"><h3>${esc(title)}</h3><button class="icon-btn" data-close aria-label="Close" style="margin-left:auto">${icon("close")}</button></div>
    <div class="dialog-body">${body}</div>${foot ? `<div class="dialog-foot">${foot}</div>` : ""}`;
  const prevFocus = document.activeElement;
  const close = () => {
    overlay.classList.remove("show"); box.classList.remove("show");
    setTimeout(() => { overlay.remove(); box.remove(); }, 180);
    document.removeEventListener("keydown", onKey, true);
    openDialog = null;
    onClose?.();
    prevFocus?.focus?.();
  };
  const onKey = (e) => {
    if (e.key === "Escape") { e.stopPropagation(); close(); }
    if (e.key === "Tab") { // focus trap
      const f = [...box.querySelectorAll("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((x) => !x.disabled);
      if (!f.length) return;
      if (e.shiftKey && document.activeElement === f[0]) { e.preventDefault(); f.at(-1).focus(); }
      else if (!e.shiftKey && document.activeElement === f.at(-1)) { e.preventDefault(); f[0].focus(); }
    }
  };
  overlay.addEventListener("click", close);
  box.addEventListener("click", (e) => { if (e.target.closest("[data-close]")) close(); });
  document.addEventListener("keydown", onKey, true);
  document.body.append(overlay, box);
  requestAnimationFrame(() => { overlay.classList.add("show"); box.classList.add("show"); });
  openDialog = { close, box };
  return openDialog;
}
export function closeDialog() { openDialog?.close(); }

export function confirmDialog({ title, text, confirm = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const d = dialog({
      title,
      body: `<p class="muted" style="margin:0">${text}</p>`,
      foot: `<button class="btn ghost" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" id="dlg-ok">${esc(confirm)}</button>`,
      onClose: () => { if (!done) resolve(false); },
    });
    $("#dlg-ok", d.box).addEventListener("click", () => { done = true; d.close(); resolve(true); });
    setTimeout(() => $("#dlg-ok", d.box)?.focus(), 30);
  });
}

/* ---------- code block with copy ---------- */
export function codeBlock(code) {
  return `<div class="copy-wrap"><pre class="code-block">${esc(code)}</pre><button class="btn sm ghost" data-copy="${esc(code)}" aria-label="Copy">${icon("copy")}Copy</button></div>`;
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-copy]");
  if (!b) return;
  const ok = await copyText(b.dataset.copy);
  toast(ok ? "Copied to clipboard" : "Copy failed — select the text manually", ok ? "ok" : "danger");
});

/* ---------- timeline ---------- */
const KIND_ICON = { inspect: "inspect", scan: "scan", install: "terminal", probe: "radar", watch: "eye", settings: "settings", alert: "warn" };
export const SOURCE_LABEL = { web: "Web", api: "API", cli: "CLI", agent: "AI agent", system: "System" };
export function eventTitle(e) {
  const pkg = e.package ? `<span class="mono">${esc(e.package)}</span>` : "";
  switch (e.kind) {
    case "inspect": return `${pkg} ${e.verdict === "block" ? "blocked" : e.verdict === "warn" ? "flagged for review" : e.verdict === "error" ? "could not be verified" : "allowed"}`;
    case "install": return `Install of ${pkg} ${e.verdict === "block" ? "stopped" : "allowed"}`;
    case "scan": return esc(e.headline || "Dependency scan");
    case "alert": return `${pkg} — ${esc(e.headline)}`;
    default: return esc(e.headline || e.kind);
  }
}
export function timelineItem(e) {
  const v = ["inspect", "install", "alert", "scan"].includes(e.kind) ? e.verdict : "";
  const meta = [SOURCE_LABEL[e.source] || e.source, e.ecosystem, e.kind === "inspect" || e.kind === "install" ? e.headline : ""].filter(Boolean).map(esc).join(" · ");
  const href = e.package && e.ecosystem ? ` href="#/inspect/${esc(e.ecosystem)}/${encodeURIComponent(e.package)}"` : "";
  return `<li class="tl-item">
    <span class="tl-icon ${esc(v)}">${icon(v ? (KIND_ICON[e.kind] === "inspect" ? v : KIND_ICON[e.kind]) : KIND_ICON[e.kind] || "activity")}</span>
    <div><div class="tl-title">${href ? `<a${href}>${eventTitle(e)}</a>` : eventTitle(e)}</div><div class="tl-meta">${meta}</div></div>
    <span class="tl-time" title="${esc(e.ts)}">${ago(e.ts)}</span></li>`;
}

/* ---------- charts ---------- */
const SERIES = [
  { key: "allow", label: "Allowed", color: "var(--ok)" },
  { key: "warn", label: "Needs review", color: "var(--warn)" },
  { key: "block", label: "Blocked", color: "var(--danger)" },
];

/** Stacked daily columns with a per-column tooltip. data: [{date, allow, warn, block}] */
export function stackedColumns(container, data) {
  const W = 640, H = 168, padL = 28, padB = 22, padT = 6;
  const max = Math.max(1, ...data.map((d) => SERIES.reduce((s, x) => s + (d[x.key] || 0), 0)));
  const nice = max <= 4 ? 4 : Math.ceil(max / 4) * 4;
  const plotW = W - padL, plotH = H - padB - padT;
  const step = plotW / data.length, bw = Math.min(22, step * 0.62);
  const ticks = [0, nice / 2, nice];
  let svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Inspections per day by verdict">`;
  ticks.forEach((t) => {
    const y = padT + plotH - (t / nice) * plotH;
    svg += `<line class="gridline" x1="${padL}" x2="${W}" y1="${y}" y2="${y}"/><text class="axis" x="${padL - 8}" y="${y + 4}" text-anchor="end">${t}</text>`;
  });
  data.forEach((d, i) => {
    const x = padL + i * step + (step - bw) / 2;
    let y = padT + plotH;
    let rects = "";
    const segs = SERIES.filter((s) => d[s.key] > 0);
    segs.forEach((s, j) => {
      const h = (d[s.key] / nice) * plotH;
      const gap = j > 0 ? 2 : 0; // 2px surface gap between stacked fills
      const hh = h - gap;
      if (hh > 0) {
        if (j === segs.length - 1) { // rounded data-end on the top segment only
          const r = Math.min(4, bw / 2, hh);
          rects += `<path d="M${x},${y - gap} V${y - gap - hh + r} Q${x},${y - gap - hh} ${x + r},${y - gap - hh} H${x + bw - r} Q${x + bw},${y - gap - hh} ${x + bw},${y - gap - hh + r} V${y - gap} Z" fill="${s.color}"/>`;
        } else {
          rects += `<rect x="${x}" y="${y - gap - hh}" width="${bw}" height="${hh}" fill="${s.color}"/>`;
        }
      }
      y -= h;
    });
    const label = new Date(d.date + "T00:00:00");
    const showLabel = data.length <= 14 ? i % 2 === (data.length - 1) % 2 : i % 7 === 0;
    svg += `<g class="col" data-i="${i}">${rects}<rect class="hit" x="${padL + i * step}" y="${padT}" width="${step}" height="${plotH}"/></g>`;
    if (showLabel) svg += `<text class="axis" x="${x + bw / 2}" y="${H - 6}" text-anchor="middle">${label.toLocaleDateString(undefined, { month: "short", day: "numeric" })}</text>`;
  });
  svg += `</svg>`;
  container.innerHTML = `<div class="legend" style="margin-bottom:10px">${SERIES.map((s) => `<span><i style="background:${s.color}"></i>${s.label}</span>`).join("")}</div>
    <div class="chart">${svg}<div class="tooltip"></div></div>`;
  const chart = container.querySelector(".chart");
  const tt = chart.querySelector(".tooltip");
  chart.querySelectorAll("g.col").forEach((g) => {
    g.addEventListener("mouseenter", () => {
      const d = data[Number(g.dataset.i)];
      const total = SERIES.reduce((s, x) => s + (d[x.key] || 0), 0);
      tt.innerHTML = `<div class="tt-title">${new Date(d.date + "T00:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</div>
        ${SERIES.map((s) => `<div class="tt-row"><i style="background:${s.color}"></i>${s.label}<b>${d[s.key] || 0}</b></div>`).join("")}
        <div class="tt-row" style="border-top:1px solid var(--border);margin-top:4px;padding-top:4px">Total<b>${total}</b></div>`;
      const r = g.querySelector(".hit").getBoundingClientRect(), cr = chart.getBoundingClientRect();
      let left = r.left - cr.left + r.width / 2 + 10;
      if (left + 160 > cr.width) left = r.left - cr.left - 160;
      tt.style.left = `${left}px`; tt.style.top = `8px`;
      tt.classList.add("show");
    });
    g.addEventListener("mouseleave", () => tt.classList.remove("show"));
  });
}

/** Horizontal bars: rows [{label, value, color, title}] */
export function hbars(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return rows.map((r) => `<div class="hbar" title="${esc(r.title || "")}"><span class="lbl">${esc(r.label)}</span>
    <span class="track"><span class="fill" style="width:${r.value ? Math.max(2, (r.value / max) * 100) : 0}%;background:${r.color}"></span></span>
    <span class="val">${fmtInt(r.value)}</span></div>`).join("");
}
