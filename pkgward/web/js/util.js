export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function esc(v) {
  return String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

export const fmtInt = (n) => (n == null ? "—" : Number(n).toLocaleString("en-US"));

export function fmtCompact(n) {
  if (n == null) return "—";
  return Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
}

export function fmtDate(s, withTime = false) {
  if (!s) return "—";
  const d = new Date(s);
  if (isNaN(d)) return esc(s);
  return d.toLocaleString(undefined, withTime
    ? { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }
    : { year: "numeric", month: "short", day: "numeric" });
}

export function ago(s) {
  if (!s) return "—";
  const sec = (Date.now() - new Date(s).getTime()) / 1000;
  if (!isFinite(sec)) return "—";
  if (sec < 45) return "just now";
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)}h ago`;
  if (sec < 86400 * 30) return `${Math.round(sec / 86400)}d ago`;
  return fmtDate(s);
}

export function ageText(iso) {
  if (!iso) return "unknown";
  const days = (Date.now() - new Date(iso).getTime()) / 86400000;
  if (!isFinite(days)) return "unknown";
  if (days < 1) return "less than a day";
  if (days < 60) return `${Math.round(days)} days`;
  if (days < 730) return `${Math.round(days / 30.4)} months`;
  return `${(days / 365).toFixed(1)} years`;
}

export function safeUrl(u) {
  try {
    const x = new URL(String(u).replace(/^git\+/, "").replace(/^git:\/\//, "https://"));
    return ["http:", "https:"].includes(x.protocol) ? x.href.replace(/\.git$/, "") : null;
  } catch { return null; }
}

export function registryUrl(eco, name) {
  return eco === "npm" ? `https://www.npmjs.com/package/${encodeURIComponent(name)}` : `https://pypi.org/project/${encodeURIComponent(name)}/`;
}

export function debounce(fn, ms = 200) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

export const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function dayKey(s) {
  const d = new Date(s);
  return isNaN(d) ? "" : d.toDateString();
}

export function dayLabel(s) {
  const d = new Date(s);
  const today = new Date();
  const y = new Date(); y.setDate(today.getDate() - 1);
  if (d.toDateString() === today.toDateString()) return "Today";
  if (d.toDateString() === y.toDateString()) return "Yesterday";
  return d.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}
