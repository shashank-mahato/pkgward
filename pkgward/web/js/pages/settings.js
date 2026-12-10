// Settings: firewall policy, watch interval, LLM status, storage and data management.
import { api } from "../api.js";
import { icon } from "../icons.js";
import { $, $$, esc, fmtInt } from "../util.js";
import { pageHead, notice, toast, confirmDialog, VERDICT_COLOR } from "../components.js";

export async function render(view, params, { state }) {
  view.innerHTML = pageHead("Settings", "Policy for this workspace. Changes apply to the web app, API, CLI and MCP tools on this server.") + `<div id="set-body"><div class="skel" style="height:200px"></div></div>`;
  let s, defaults, status;
  try {
    [{ settings: s, defaults }, status] = await Promise.all([api.settings(), api.status()]);
    state.status = status;
  } catch (e) { $("#set-body").innerHTML = notice(esc(e.message), "danger"); return; }
  const ro = status.read_only;
  const dis = ro ? "disabled" : "";
  $("#set-body").innerHTML = `
    ${ro ? notice(`${icon("eye")}<div>This is a public demo, so settings are read-only. Run Pkgward locally to change policy.</div>`, "warn") : ""}
    <section class="panel"><header class="panel-head"><h3>Risk policy</h3><span class="sub">score thresholds, 0–100</span></header>
      <div class="panel-body">
        <div class="form-row"><label for="warn_at">Review at <span class="faint">(warn)</span></label><input class="input" type="number" id="warn_at" min="5" max="95" value="${s.warn_at}" ${dis}></div>
        <div class="form-row"><label for="block_at">Block at</label><input class="input" type="number" id="block_at" min="10" max="100" value="${s.block_at}" ${dis}></div>
        <div class="policy-bar" id="policy-bar" aria-hidden="true"></div>
        <div class="hint" id="policy-text"></div>
        <div class="form-row" style="margin-top:16px"><label>Install analysis by default</label><label class="switch"><input type="checkbox" id="deep_scan_default" ${s.deep_scan_default ? "checked" : ""} ${dis}><span class="track"></span><span class="muted">Statically analyse install code on every inspection (slower)</span></label></div>
        <div class="form-row"><label for="watch_refresh_seconds">Registry watch refresh</label><select class="select" id="watch_refresh_seconds" ${dis}>${[30, 60, 120, 300, 600].map((v) => `<option value="${v}" ${v === s.watch_refresh_seconds ? "selected" : ""}>${v < 60 ? v + " seconds" : v / 60 + " minute" + (v > 60 ? "s" : "")}</option>`).join("")}</select></div>
      </div>
      <footer class="panel-head" style="border-top:1px solid var(--border-soft);border-bottom:0"><span class="sub" id="set-err"></span>
        <div class="right"><button class="btn ghost" id="set-reset" ${dis}>Restore defaults</button><button class="btn primary" id="set-save" ${dis}>Save changes</button></div></footer>
    </section>
    <div class="grid cols-2" style="margin-top:14px">
      <section class="panel"><header class="panel-head"><h3>LLM probing</h3><span class="right">${status.llm.configured ? `<span class="pill allow">${icon("allow")}Configured</span>` : `<span class="pill neutral">Not configured</span>`}</span></header>
        <div class="panel-body"><dl class="facts" style="margin:0">
          <dt>Provider</dt><dd class="mono">${esc(status.llm.provider || "—")}</dd>
          <dt>Models</dt><dd class="mono">${esc((status.llm.models || []).join(", ") || "—")}</dd>
          <dt>Database</dt><dd>${fmtInt(status.corpus.entries)} predicted names from ${fmtInt(status.corpus.runs)} run(s)</dd></dl>
          <div class="hint" style="margin-top:10px">The API key is read from the server's environment (<span class="mono">PKGWARD_LLM_API_KEY</span>) and is never sent to the browser. Run probes with <span class="mono">pkgward probe</span>.</div></div></section>
      <section class="panel"><header class="panel-head"><h3>Storage</h3><span class="right"><span class="pill ${status.storage === "persistent" ? "allow" : "warn"}">${status.storage === "persistent" ? "Persistent" : "Ephemeral"}</span></span></header>
        <div class="panel-body"><p class="muted" style="margin:0">${status.storage === "persistent"
          ? "Activity, settings and the hallucination database are stored on this machine (SQLite and JSON in the data directory)."
          : "This deployment runs on serverless functions. The activity log lives in temporary storage and resets when an instance is recycled; the hallucination database ships with the code."}</p></div></section>
    </div>
    <section class="panel danger-zone" style="margin-top:14px"><header class="panel-head"><h3>Danger zone</h3></header>
      <div class="panel-body" style="display:flex;align-items:center;gap:14px;flex-wrap:wrap"><div style="flex:1;min-width:220px"><div>Clear activity log</div><div class="muted" style="font-size:12.5px">Deletes every recorded inspection, install and alert. Policy and the hallucination database are kept.</div></div>
        <button class="btn danger" id="set-clear" ${dis}>${icon("trash")}Clear log</button></div></section>`;

  const read = () => ({ warn_at: Number($("#warn_at").value), block_at: Number($("#block_at").value), deep_scan_default: $("#deep_scan_default").checked, watch_refresh_seconds: Number($("#watch_refresh_seconds").value) });
  const preview = () => {
    const { warn_at: w, block_at: b } = read();
    const bad = !(w > 0 && b > w && b <= 100);
    $("#policy-bar").innerHTML = bad ? "" : `<span style="width:${w}%;background:${VERDICT_COLOR.allow}"></span><span style="width:${b - w}%;background:${VERDICT_COLOR.warn}"></span><span style="width:${100 - b}%;background:${VERDICT_COLOR.block}"></span>`;
    $("#policy-text").textContent = bad ? "Review threshold must be lower than the block threshold." : `0–${w - 1} allowed · ${w}–${b - 1} review · ${b}–100 blocked`;
    $("#set-err").textContent = "";
  };
  $$("#warn_at, #block_at").forEach((i) => i.addEventListener("input", preview));
  preview();
  if (ro) return;
  $("#set-save").addEventListener("click", async () => {
    try {
      await api.saveSettings(read());
      toast("Policy saved");
    } catch (e) { $("#set-err").textContent = e.message; }
  });
  $("#set-reset").addEventListener("click", () => {
    $("#warn_at").value = defaults.warn_at; $("#block_at").value = defaults.block_at;
    $("#deep_scan_default").checked = defaults.deep_scan_default; $("#watch_refresh_seconds").value = defaults.watch_refresh_seconds;
    preview();
  });
  $("#set-clear").addEventListener("click", async () => {
    const ok = await confirmDialog({ title: "Clear the activity log?", text: "Every recorded inspection, guarded install and alert will be deleted. This cannot be undone.", confirm: "Clear log", danger: true });
    if (!ok) return;
    try { const r = await api.clearActivity(); toast(`Removed ${fmtInt(r.removed)} events`); } catch (e) { toast(e.message, "danger"); }
  });
}
