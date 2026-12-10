// App shell: sidebar, router, breadcrumbs, command palette, notifications, keyboard shortcuts.
import { api } from "./api.js";
import { icon } from "./icons.js";
import { $, $$, esc, ago, isMac } from "./util.js";
import { dialog, closeDialog, timelineItem } from "./components.js";

import * as dashboard from "./pages/dashboard.js";
import * as inspector from "./pages/inspector.js";
import * as intel from "./pages/intel.js";
import * as activity from "./pages/activity.js";
import * as analysis from "./pages/analysis.js";
import * as audit from "./pages/audit.js";
import * as integrations from "./pages/integrations.js";
import * as settings from "./pages/settings.js";

export const NAV = [
  { id: "dashboard", label: "Dashboard", icon: "dashboard", page: dashboard, key: "d" },
  { id: "inspect", label: "Package Inspector", icon: "inspect", page: inspector, key: "i" },
  { id: "intel", label: "Threat Intelligence", icon: "intel", page: intel, key: "t" },
  { id: "activity", label: "Firewall Activity", icon: "activity", page: activity, key: "f" },
  { id: "analysis", label: "Install Analysis", icon: "analysis", page: analysis, key: "n" },
  { id: "audit", label: "Audit Logs", icon: "audit", page: audit, key: "a" },
  { sep: true },
  { id: "integrations", label: "Integrations", icon: "integrations", page: integrations, key: "g" },
  { id: "settings", label: "Settings", icon: "settings", page: settings, key: "s" },
];

export const state = { status: null };

/* ---------------- sidebar ---------------- */
function renderSidebar() {
  $("#sidebar").innerHTML = `
    <a class="brand" href="#/dashboard" aria-label="Pkgward dashboard">
      <span class="brand-mark"><svg viewBox="0 0 16 16"><path d="M3.5 8.5l3 3 6-6.5"/></svg></span>pkgward
      <span class="brand-ver" id="brand-ver"></span>
    </a>
    ${NAV.map((n) => n.sep ? `<div class="nav-sep" role="separator"></div>` :
      `<a class="nav-item" href="#/${n.id}" data-nav="${n.id}">${icon(n.icon)}<span>${n.label}</span></a>`).join("")}
    <div class="sidebar-foot" id="sidebar-foot"></div>`;
}

function renderSidebarFoot() {
  const s = state.status;
  if (!s) return;
  $("#brand-ver").textContent = `v${s.version}`;
  const corpusOk = s.corpus.entries > 0;
  $("#sidebar-foot").innerHTML = `
    <div class="status-line"><span class="dot ok"></span>Registries: PyPI, npm</div>
    <div class="status-line" title="${corpusOk ? `${s.corpus.entries} hallucinated names from ${s.corpus.responses} model answers` : "Run `pkgward probe` to build the hallucination database"}">
      <span class="dot ${corpusOk ? "ok" : "warn"}"></span>${corpusOk ? `${s.corpus.entries} predicted names` : "No probe data yet"}</div>
    <div class="status-line" title="LLM used by pkgward probe"><span class="dot ${s.llm.configured ? "ok" : ""}"></span>Probe LLM: ${s.llm.configured ? esc(s.llm.provider) : "not configured"}</div>`;
  $("#workspace").innerHTML = `<span class="dot ${s.read_only ? "warn" : "ok"}"></span>${s.read_only ? "Public demo · read-only" : "Local workspace"}`;
}

/* ---------------- router ---------------- */
let cleanup = null;
function parseRoute() {
  const parts = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean).map(decodeURIComponent);
  const id = parts[0] || "dashboard";
  return { id, params: parts.slice(1) };
}

export function setCrumbs(items) {
  $("#crumbs").innerHTML = items.map((c, i) => i === items.length - 1
    ? `<span class="cur">${c.mono ? `<span class="mono">${esc(c.label)}</span>` : esc(c.label)}</span>`
    : `<a href="${esc(c.href)}">${esc(c.label)}</a><span class="sep">/</span>`).join("");
}

async function route() {
  const { id, params } = parseRoute();
  const entry = NAV.find((n) => n.id === id) || NAV[0];
  if (!NAV.find((n) => n.id === id)) { location.replace("#/dashboard"); return; }
  $$("[data-nav]").forEach((a) => (a.dataset.nav === entry.id ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  closeNav();
  try { cleanup?.(); } catch { /* ignore */ }
  cleanup = null;
  const view = $("#view");
  view.classList.remove("page-enter");
  void view.offsetWidth;
  view.classList.add("page-enter");
  setCrumbs([{ label: entry.label }]);
  document.title = `${entry.label} · Pkgward`;
  try {
    cleanup = (await entry.page.render(view, params, { state, setCrumbs })) || null;
  } catch (err) {
    view.innerHTML = `<div class="notice danger">${icon("error")}<div>This page failed to load: ${esc(err.message)}</div></div>`;
    console.error(err);
  }
}

/* ---------------- mobile nav ---------------- */
function openNav() {
  $("#app").classList.add("nav-open");
  $("#menu-btn").setAttribute("aria-expanded", "true");
  if (!$(".scrim")) { const s = document.createElement("div"); s.className = "scrim"; s.addEventListener("click", closeNav); document.body.appendChild(s); }
}
function closeNav() {
  $("#app").classList.remove("nav-open");
  $("#menu-btn").setAttribute("aria-expanded", "false");
  $(".scrim")?.remove();
}

/* ---------------- command palette ---------------- */
function parseQuery(q) {
  const m = q.trim().match(/^(npm|pypi|pip)\s*[: ]\s*(.+)$/i);
  if (m) return { eco: m[1].toLowerCase() === "npm" ? "npm" : "pypi", name: m[2].trim() };
  if (/^@[\w.-]+\/[\w.-]+$/.test(q.trim())) return { eco: "npm", name: q.trim() };
  return { eco: "pypi", name: q.trim() };
}

function openPalette(prefill = "") {
  const d = dialog({
    title: "Command menu",
    body: `<input class="palette-input" id="pal-input" placeholder="Inspect a package (try npm:lodahs) or jump to a page…" autocomplete="off" spellcheck="false" aria-label="Command">
      <ul class="palette-list" id="pal-list" role="listbox"></ul>
      <div class="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> navigate</span><span><kbd>Enter</kbd> select</span><span><kbd>Esc</kbd> close</span></div>`,
  });
  d.box.querySelector(".dialog-head").remove();
  d.box.querySelector(".dialog-body").style.padding = "0";
  const input = $("#pal-input", d.box), list = $("#pal-list", d.box);
  let items = [], sel = 0;
  const build = () => {
    const q = input.value.trim();
    items = [];
    if (q) {
      const { eco, name } = parseQuery(q);
      items.push({ group: "Inspect", label: `Inspect <span class="mono">${esc(name)}</span> on ${eco === "npm" ? "npm" : "PyPI"}`, icon: "inspect", go: `#/inspect/${eco}/${encodeURIComponent(name)}` });
      items.push({ group: "Inspect", label: `Analyse install code of <span class="mono">${esc(name)}</span>`, icon: "analysis", go: `#/analysis/${eco}/${encodeURIComponent(name)}` });
    }
    NAV.filter((n) => !n.sep && (!q || n.label.toLowerCase().includes(q.toLowerCase()))).forEach((n) =>
      items.push({ group: "Go to", label: n.label, icon: n.icon, go: `#/${n.id}`, keys: ["G", n.key.toUpperCase()] }));
    if (!q || "scan dependency file requirements".includes(q.toLowerCase()))
      items.push({ group: "Actions", label: "Scan a dependency file", icon: "scan", go: "#/inspect/file" });
    if (!q || "keyboard shortcuts help".includes(q.toLowerCase()))
      items.push({ group: "Actions", label: "Keyboard shortcuts", icon: "keyboard", run: showShortcuts, keys: ["?"] });
    sel = Math.min(sel, items.length - 1);
    let last = "";
    list.innerHTML = items.map((it, i) => {
      const g = it.group !== last ? `<li class="palette-group" role="presentation">${it.group}</li>` : "";
      last = it.group;
      return `${g}<li class="palette-item" role="option" id="pal-${i}" data-i="${i}" aria-selected="${i === sel}">${icon(it.icon)}<span>${it.label}</span>${it.keys ? `<span class="hint-r">${it.keys.map((k) => `<kbd>${k}</kbd>`).join("")}</span>` : ""}</li>`;
    }).join("");
    input.setAttribute("aria-activedescendant", `pal-${sel}`);
  };
  const choose = (i) => {
    const it = items[i];
    if (!it) return;
    d.close();
    if (it.run) setTimeout(it.run, 200); else location.hash = it.go;
  };
  input.addEventListener("input", () => { sel = 0; build(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = (sel + 1) % items.length; build(); $(`#pal-${sel}`, list)?.scrollIntoView({ block: "nearest" }); }
    if (e.key === "ArrowUp") { e.preventDefault(); sel = (sel - 1 + items.length) % items.length; build(); $(`#pal-${sel}`, list)?.scrollIntoView({ block: "nearest" }); }
    if (e.key === "Enter") { e.preventDefault(); choose(sel); }
  });
  list.addEventListener("mousemove", (e) => { const li = e.target.closest("[data-i]"); if (li && Number(li.dataset.i) !== sel) { sel = Number(li.dataset.i); build(); } });
  list.addEventListener("click", (e) => { const li = e.target.closest("[data-i]"); if (li) choose(Number(li.dataset.i)); });
  input.value = prefill;
  build();
  setTimeout(() => input.focus(), 20);
}

function showShortcuts() {
  const mod = isMac ? "⌘" : "Ctrl";
  const rows = [
    [[mod, "K"], "Open command menu"], [["/"], "Inspect a package"], [["?"], "Show shortcuts"], [["Esc"], "Close dialogs and menus"],
    ...NAV.filter((n) => !n.sep).map((n) => [["G", n.key.toUpperCase()], `Go to ${n.label}`]),
  ];
  dialog({ title: "Keyboard shortcuts", body: rows.map(([k, l]) => `<div class="kv-row"><span>${l}</span><span>${k.map((x) => `<kbd>${x}</kbd>`).join(" ")}</span></div>`).join("") });
}

/* ---------------- notifications ---------------- */
const SEEN_KEY = "pkgward.notif.seen";
let notifItems = [];
async function loadNotifications() {
  try {
    notifItems = (await api.notifications()).items;
  } catch { notifItems = []; }
  const seen = Number(localStorage.getItem(SEEN_KEY) || 0);
  const unread = notifItems.filter((n) => n.id > seen).length;
  const badge = $("#notif-badge");
  badge.hidden = !unread;
  badge.textContent = unread > 9 ? "9+" : String(unread);
}
function toggleNotifications(force) {
  const menu = $("#notif-menu");
  const show = force ?? !menu.classList.contains("show");
  menu.classList.toggle("show", show);
  $("#notif-btn").setAttribute("aria-expanded", String(show));
  if (!show) return;
  menu.innerHTML = `<div class="menu-head">Notifications<span class="faint" style="margin-left:auto;font-weight:400;font-size:12px">Registry alerts · stopped installs</span></div>
    ${notifItems.length ? `<ul class="timeline">${notifItems.map(timelineItem).join("")}</ul>`
      : `<div class="empty"><h4>Nothing to report</h4><div>You'll be notified when a predicted name is registered or an install is stopped.</div></div>`}`;
  if (notifItems.length) localStorage.setItem(SEEN_KEY, String(Math.max(...notifItems.map((n) => n.id))));
  $("#notif-badge").hidden = true;
}

/* ---------------- keyboard ---------------- */
let gPending = 0;
function onKey(e) {
  const tag = (e.target.tagName || "").toLowerCase();
  const typing = ["input", "textarea", "select"].includes(tag) || e.target.isContentEditable;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); return; }
  if (e.key === "Escape") { toggleNotifications(false); closeNav(); return; }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || document.querySelector(".dialog")) return;
  if (e.key === "/") { e.preventDefault(); if (parseRoute().id === "inspect" && $("#insp-name")) $("#insp-name").focus(); else openPalette(); return; }
  if (e.key === "?") { e.preventDefault(); showShortcuts(); return; }
  if (e.key.toLowerCase() === "g") { gPending = Date.now(); return; }
  if (gPending && Date.now() - gPending < 1200) {
    const n = NAV.find((x) => !x.sep && x.key === e.key.toLowerCase());
    gPending = 0;
    if (n) { e.preventDefault(); location.hash = `#/${n.id}`; }
  }
}

/* ---------------- boot ---------------- */
export async function refreshStatus() {
  try { state.status = await api.status(); renderSidebarFoot(); } catch { /* shown per page */ }
}

function boot() {
  renderSidebar();
  $("#menu-btn").innerHTML = icon("menu");
  $("#menu-btn").addEventListener("click", () => ($("#app").classList.contains("nav-open") ? closeNav() : openNav()));
  $("#mod-key").textContent = isMac ? "⌘K" : "Ctrl K";
  $("#search-trigger").addEventListener("click", () => openPalette());
  $("#notif-btn").addEventListener("click", (e) => { e.stopPropagation(); toggleNotifications(); });
  document.addEventListener("click", (e) => { if (!e.target.closest("#notif-menu") && !e.target.closest("#notif-btn")) toggleNotifications(false); });
  document.addEventListener("keydown", onKey);
  window.addEventListener("hashchange", route);
  window.pkgward = { openPalette, closeDialog };
  refreshStatus();
  loadNotifications();
  setInterval(loadNotifications, 60000);
  if (!location.hash) location.replace("#/dashboard");
  route();
}
boot();
