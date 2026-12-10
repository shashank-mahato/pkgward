// Thin client for the Pkgward HTTP API. Every screen reads real data through here.
const HEADERS = { "X-Pkgward-Client": "web" };

export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

async function request(path, opts = {}) {
  let r;
  try {
    r = await fetch(path, { ...opts, headers: { ...HEADERS, ...(opts.headers || {}) } });
  } catch {
    throw new ApiError("Cannot reach the Pkgward server. Is it running?", 0);
  }
  let body = null;
  try { body = await r.json(); } catch { /* non-JSON */ }
  if (!r.ok) {
    const d = body?.detail;
    const msg = Array.isArray(d) ? d.map((x) => x.msg).join("; ") : d || body?.error || `Request failed (HTTP ${r.status})`;
    throw new ApiError(msg, r.status);
  }
  return body;
}

const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== "")).toString();

export const api = {
  status: () => request("/api/status"),
  check: (name, ecosystem = "pypi", deep = false) => request(`/api/check?${qs({ name, ecosystem, deep })}`),
  scan: (content, filename, deep = false) => request("/api/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ content, filename, deep }) }),
  corpus: (limit = 500) => request(`/api/corpus?${qs({ limit })}`),
  feed: () => request("/api/feed"),
  dashboard: (days = 14) => request(`/api/dashboard?${qs({ days })}`),
  activity: (params = {}) => request(`/api/activity?${qs(params)}`),
  exportUrl: (params = {}) => `/api/activity/export?${qs(params)}`,
  notifications: () => request("/api/notifications"),
  settings: () => request("/api/settings"),
  saveSettings: (s) => request("/api/settings", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(s) }),
  clearActivity: () => request("/api/activity", { method: "DELETE" }),
};
