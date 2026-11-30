import { TABS, SHEET_URL, POPTRACKER_WIKI, STATUS_ORDER, STEAM_PROXY_URL, DATA_VERSION } from "./config.js";
import { diffSnapshots, compose } from "./diff.js";
import { matchPoptracker, createOwnedMatcher, buildOwnedIndex } from "./matching.js";
import * as db from "./db.js";
import { t, loadLang, detectLang, translateDom, formatDate, relativeTime, LANGS } from "./i18n.js";
import { loadPlayniteBackup } from "./playnite.js";

// ── State ───────────────────────────────────────────────────────────────────────
const state = {
  latest: null,            // data/latest.json (server snapshot)
  baseline: null,          // last snapshot the user acknowledged (IndexedDB)
  runs: [],                // local history: [{ts, dataTs, changes}]
  viewRun: 0,
  pending: [],             // diff(baseline, latest) — not yet acknowledged
  firstVisit: false,
  changesMode: "mine",     // "mine" | "since"
  serverHistory: null,
  sinceValue: "7d",
  settings: { lang: "", historyLimit: 10, hideMature: false },
  manualOwned: new Set(),
  playnite: null,
  steam: null,
  aliases: {},
  ptSet: new Set(),
  isOwned: () => false,
  filters: { tab: "all", q: "", status: "all", pr: "all", pt: "all", owned: "all" },
  sort: { col: null, asc: true },
  editOwned: false,
  checking: false,
  installPrompt: null,
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
const TYPE_ICON = { added: "➕", removed: "➖", status: "🔄", release: "🏷️" };

// ── Boot ────────────────────────────────────────────────────────────────────────
async function boot() {
  registerServiceWorker();
  const saved = await db.get("settings", {});
  Object.assign(state.settings, saved);
  await loadLang(detectLang(state.settings.lang));
  translateDom();

  const stored = await db.getAll(["baseline", "runs", "manualOwned", "playnite", "steam"]);
  state.baseline = stored.baseline?.version === DATA_VERSION ? stored.baseline : null;
  state.runs = stored.runs || [];
  state.manualOwned = new Set(stored.manualOwned || []);
  state.playnite = stored.playnite || null;
  state.steam = stored.steam || null;

  bindUi();
  refreshDerived();
  renderAll();

  // Static data (aliases) and the latest snapshot, in parallel
  const [aliases] = await Promise.all([
    fetchJson("data/aliases.json").catch(() => ({})),
    loadLatest({ silent: true }),
  ]);
  state.aliases = aliases;
  refreshDerived();
  renderAll();
}

async function fetchJson(url, fresh = false) {
  const res = await fetch(url, fresh ? { cache: "no-store" } : {});
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

/** Fetch latest.json; compute pending changes against the baseline. */
async function loadLatest({ silent }) {
  try {
    const latest = await fetchJson(`data/latest.json?t=${Date.now()}`, true);
    if (latest.version !== DATA_VERSION) throw new Error("data version mismatch");
    state.latest = latest;
  } catch (e) {
    if (!silent) toast(t("toast_offline"), "warn");
    return false;
  }
  if (!state.baseline) {
    // First visit on this device: the current data becomes the reference.
    state.firstVisit = true;
    state.baseline = state.latest;
    await db.set("baseline", state.baseline);
  }
  state.pending = state.baseline.hash === state.latest.hash ? [] : diffSnapshots(state.baseline, state.latest);
  return true;
}

// ── Check (acknowledge) ─────────────────────────────────────────────────────────────
async function check() {
  if (state.checking) return;
  state.checking = true;
  renderCheckButton();
  db.requestPersistence().then(renderStorageInfo);   // needs a user gesture on some browsers
  const ok = await loadLatest({ silent: false });
  if (ok) {
    const changes = state.firstVisit && !state.runs.length ? [] : state.pending;
    const run = { ts: new Date().toISOString(), dataTs: state.latest.generatedAt, changes };
    state.runs = [run, ...state.runs].slice(0, state.settings.historyLimit);
    state.baseline = state.latest;
    state.pending = [];
    state.viewRun = 0;
    state.changesMode = "mine";
    await db.set("baseline", state.baseline);
    await db.set("runs", state.runs);
    toast(t("toast_check_done", { n: changes.length }), changes.length ? "ok" : "");
  }
  state.checking = false;
  refreshDerived();
  renderAll();
}

// ── Derived data ────────────────────────────────────────────────────────────────
function data() { return state.latest || state.baseline; }

function refreshDerived() {
  const d = data();
  state.ptSet = new Set(d?.poptracker || []);
  const matcher = createOwnedMatcher(state.aliases, [state.playnite, state.steam]);
  state.isOwned = (name) => state.manualOwned.has(name) || matcher(name);
}

function allRows() {
  const d = data();
  if (!d) return [];
  const rows = [];
  const seen = new Set();
  for (const tab of TABS) {
    const games = d.games[tab.name] || {};
    if (state.filters.tab !== "all" && state.filters.tab !== tab.name) continue;
    for (const [name, g] of Object.entries(games)) {
      if (state.filters.tab === "all") { if (seen.has(name)) continue; seen.add(name); }
      rows.push({ name, tab: tab.name, ...g });
    }
  }
  return rows;
}

function newNames() {
  const s = new Set(state.pending.filter((c) => c.type === "added").map((c) => c.game));
  for (const c of state.runs[0]?.changes || []) if (c.type === "added") s.add(c.game);
  return s;
}

function filteredRows() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const rows = allRows().filter((r) => {
    if (state.settings.hideMature && r.mature) return false;
    if (q && !`${r.name}\n${r.status}\n${r.pr}\n${r.notes}`.toLowerCase().includes(q)) return false;
    if (f.status !== "all" && r.status !== f.status) return false;
    if (f.pr !== "all" && (r.pr || "—") !== f.pr) return false;
    r.hasPt = matchPoptracker(r.name, state.ptSet);
    if (f.pt === "yes" && !r.hasPt) return false;
    if (f.pt === "no" && r.hasPt) return false;
    r.owned = state.isOwned(r.name);
    if (f.owned === "yes" && !r.owned) return false;
    if (f.owned === "no" && r.owned) return false;
    return true;
  });
  const { col, asc } = state.sort;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const keyFns = {
    status: (r) => STATUS_ORDER[r.status] ?? 50,
    pr: (r) => (r.pr ? r.pr.toLowerCase() : "~"),
    pt: (r) => (r.hasPt ? 0 : 1),
    owned: (r) => (r.owned ? 0 : 1),
  };
  rows.sort((a, b) => {
    if (col && col !== "game") {
      const ka = keyFns[col](a), kb = keyFns[col](b);
      if (ka !== kb) return (ka < kb ? -1 : 1) * (asc ? 1 : -1);
      return byName(a, b);
    }
    return byName(a, b) * (col === "game" && !asc ? -1 : 1);
  });
  return rows;
}

// ── Rendering ───────────────────────────────────────────────────────────────────
function slug(status) {
  const s = (status || "").toLowerCase();
  if (s.startsWith("stable")) return "stable";
  if (s.startsWith("unstable")) return "unstable";
  if (s.includes("broken")) return "broken";
  if (s.includes("core")) return "core";
  if (s.includes("review")) return "review";
  if (s.includes("merged")) return "merged";
  if (s === "tool") return "tool";
  if (s.includes("meta")) return "meta";
  if (s.includes("hint")) return "hint";
  return "other";
}
const badge = (txt, cls = slug(txt)) => (txt ? `<span class="badge b-${cls}">${esc(txt)}</span>` : "");

function renderAll() {
  renderHeader();
  renderTabs();
  renderFilters();
  renderTable();
  renderChanges();
}

function renderHeader() {
  renderCheckButton();
  const d = data();
  $("#data-age").textContent = d ? t("data_updated", { when: relativeTime(d.generatedAt) }) : t("status_no_data");
  $("#data-age").title = d ? formatDate(d.generatedAt) : "";
  $("#install-btn").hidden = !state.installPrompt;
}

function renderCheckButton() {
  const btn = $("#check-btn");
  btn.disabled = state.checking;
  btn.classList.toggle("is-busy", state.checking);
  $("#check-label").textContent = state.checking ? t("btn_checking") : t("btn_check");
  const n = state.pending.length;
  const b = $("#pending-badge");
  b.hidden = !n;
  b.textContent = n > 99 ? "99+" : String(n);
  const nb = $("#nav-badge");
  nb.hidden = !n;
  nb.textContent = b.textContent;
}

function tabLabel(name) {
  const k = `tab_${name}`;
  return t(k) === k ? name : t(k);
}

function renderTabs() {
  const d = data();
  const counts = Object.fromEntries(TABS.map((tb) => [tb.name, Object.keys(d?.games?.[tb.name] || {}).length]));
  const tabs = [{ key: "all", label: t("tab_all") }, ...TABS.map((tb) => ({ key: tb.name, label: tabLabel(tb.name) }))];
  $("#tabs").innerHTML = tabs.map((tb) => `
    <button role="tab" class="chip" data-tab="${esc(tb.key)}" aria-selected="${state.filters.tab === tb.key}">
      ${esc(tb.label)}${tb.key !== "all" ? ` <span class="chip-count">${counts[tb.key]}</span>` : ""}
    </button>`).join("");
}

function renderFilters() {
  const rows = allRows();
  const uniq = (arr) => [...new Set(arr)].sort((a, b) => (STATUS_ORDER[a] ?? 50) - (STATUS_ORDER[b] ?? 50) || a.localeCompare(b));
  const fill = (sel, values, current) => {
    const el = $(sel);
    el.innerHTML = `<option value="all">${esc(t("filter_all"))}</option>` +
      values.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join("");
    el.value = values.includes(current) ? current : "all";
  };
  fill("#f-status", uniq(rows.map((r) => r.status).filter(Boolean)), state.filters.status);
  fill("#f-pr", uniq(rows.map((r) => r.pr || "—")), state.filters.pr);
  state.filters.status = $("#f-status").value;
  state.filters.pr = $("#f-pr").value;
  $("#f-pt").value = state.filters.pt;
  $("#f-owned").value = state.filters.owned;
  $("#f-mature").checked = state.settings.hideMature;
  $("#edit-owned-btn").setAttribute("aria-pressed", String(state.editOwned));
  $("#edit-owned-btn").textContent = state.editOwned ? t("btn_edit_owned_done") : t("btn_edit_owned");
}

function renderTable() {
  const rows = filteredRows();
  const news = newNames();
  const showTab = state.filters.tab === "all";
  const { col, asc } = state.sort;
  const arrow = (c) => (col === c ? (asc ? " ↑" : " ↓") : "");
  const head = `
    <div class="row head" role="row">
      <button class="th" data-sort="game" role="columnheader">${esc(t("col_game"))}${arrow("game")}</button>
      <button class="th" data-sort="status" role="columnheader">${esc(t("col_status"))}${arrow("status")}</button>
      <button class="th" data-sort="pr" role="columnheader">${esc(t("col_pr"))}${arrow("pr")}</button>
      <button class="th" data-sort="pt" role="columnheader">PopTracker${arrow("pt")}</button>
      <button class="th" data-sort="owned" role="columnheader">${esc(t("col_owned"))}${arrow("owned")}</button>
      <span class="th th-notes" role="columnheader">${esc(t("col_notes"))}</span>
    </div>`;
  const body = rows.map((r) => {
    const owned = state.editOwned
      ? `<label class="owned-toggle"><input type="checkbox" data-own="${esc(r.name)}" ${state.manualOwned.has(r.name) ? "checked" : ""}><span class="sr-only">${esc(t("col_owned"))}</span></label>`
      : r.owned ? `<span class="yes">✓ <span class="m-only">${esc(t("col_owned"))}</span></span>` : `<span class="no d-only">—</span>`;
    return `
    <div class="row${news.has(r.name) ? " is-new" : ""}${r.owned ? " is-owned" : ""}" role="row" tabindex="0" data-game="${esc(r.name)}" data-tab="${esc(r.tab)}">
      <span class="c-name" role="cell">
        <span class="name">${esc(r.name)}</span>
        ${news.has(r.name) ? `<span class="new-dot">${esc(t("new"))}</span>` : ""}
        ${r.mature ? `<span class="badge b-mature">18+</span>` : ""}
        ${showTab && r.tab !== TABS[0].name ? `<span class="tab-tag">${esc(tabLabel(r.tab))}</span>` : ""}
      </span>
      <span class="c-status" role="cell">${badge(r.status)}</span>
      <span class="c-pr" role="cell">${badge(r.pr)}</span>
      <span class="c-pt" role="cell">${r.hasPt ? `<span class="yes">✓ <span class="m-only">PopTracker</span></span>` : `<span class="no d-only">—</span>`}</span>
      <span class="c-owned" role="cell">${owned}</span>
      <span class="c-notes" role="cell">${esc(r.notes)}</span>
    </div>`;
  }).join("");
  $("#table").innerHTML = head + (rows.length ? body : `<p class="empty">${esc(data() ? t("table_empty") : t("status_no_data"))}</p>`);
  $("#count").textContent = t("count_label", { n: rows.length });
}

function changeDesc(c) {
  switch (c.type) {
    case "added": return `${t("change_added")} · ${c.after || ""}`;
    case "removed": return t("change_removed");
    case "status": return `${c.before} → ${c.after}`;
    case "release": return c.before ? `${t("change_release")} ${c.before} → ${c.after}` : `${t("change_release_new")} ${c.after}`;
    default: return "";
  }
}

function renderChangeList(changes) {
  if (!changes.length) return `<p class="empty">${esc(t("changes_none"))}</p>`;
  const sorted = [...changes].sort((a, b) => (state.isOwned(b.game) - state.isOwned(a.game)));
  return `<ul class="changes">${sorted.map((c) => `
    <li class="change c-${c.type}${state.isOwned(c.game) ? " is-owned" : ""}">
      <button class="change-main" data-game="${esc(c.game)}" data-tab="${esc(c.tab)}">
        <span class="change-icon" aria-hidden="true">${TYPE_ICON[c.type] || "•"}</span>
        <span class="change-text">
          <span class="change-game">${esc(c.game)}</span>
          <span class="change-desc">${esc(c.tab)} — ${esc(changeDesc(c))}</span>
        </span>
      </button>
      ${c.url ? `<a class="change-link" href="${esc(safeUrl(c.url))}" target="_blank" rel="noopener" aria-label="${esc(t("open_release"))}">↗</a>` : ""}
    </li>`).join("")}</ul>`;
}

function summary(changes) {
  const counts = {};
  for (const c of changes) counts[c.type] = (counts[c.type] || 0) + 1;
  const parts = ["added", "removed", "status", "release"].filter((k) => counts[k]).map((k) => `${TYPE_ICON[k]}×${counts[k]}`);
  return parts.length ? parts.join("  ") : t("changes_none_short");
}

function renderChanges() {
  $$("#changes-mode [data-mode]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === state.changesMode)));
  const el = $("#changes-body");

  if (state.changesMode === "since") { renderSince(el); return; }

  let html = "";
  if (state.pending.length) {
    html += `<button class="pending-banner" id="pending-banner">
      <strong>${esc(t("pending_title", { n: state.pending.length }))}</strong>
      <span>${esc(t("pending_hint"))}</span></button>`;
  }
  if (state.firstVisit && !state.runs.length) {
    html += `<div class="note">${esc(t("first_visit"))}
      <button class="link-btn" data-mode-switch="since">${esc(t("first_visit_cta"))}</button></div>`;
  }
  const run = state.runs[state.viewRun];
  if (run) {
    html += `<p class="muted small">${esc(state.viewRun === 0 ? t("last_check_label") : t("viewing_run"))} ${esc(formatDate(run.ts))}</p>`;
    html += renderChangeList(run.changes);
  } else if (!state.firstVisit) {
    html += `<p class="empty">${esc(t("last_check_never"))}</p>`;
  }
  if (state.runs.length > 1) {
    html += `<details class="history" ${state.viewRun > 0 ? "open" : ""}><summary>${esc(t("history_title"))} (${state.runs.length})</summary><ul>` +
      state.runs.map((r, i) => `<li><button class="history-row" data-run="${i}" aria-current="${i === state.viewRun}">
        <span>${esc(formatDate(r.ts))}</span><span class="muted">${esc(summary(r.changes))}</span></button></li>`).join("") +
      `</ul></details>`;
  }
  el.innerHTML = html;
}

async function renderSince(el) {
  el.innerHTML = `<p class="muted">${esc(t("loading"))}</p>`;
  if (!state.serverHistory) {
    try { state.serverHistory = await fetchJson(`data/history.json?t=${Date.now()}`, true); }
    catch { el.innerHTML = `<p class="empty">${esc(t("toast_offline"))}</p>`; return; }
  }
  const h = state.serverHistory;
  const presets = { "1d": 1, "7d": 7, "30d": 30, "90d": 90 };
  let sinceTs;
  if (presets[state.sinceValue]) sinceTs = Date.now() - presets[state.sinceValue] * 864e5;
  else sinceTs = Date.parse(state.sinceValue) || Date.now() - 7 * 864e5;
  const entries = h.entries.filter((e) => Date.parse(e.ts) > sinceTs).reverse(); // chronological
  const changes = compose(entries.map((e) => e.changes));
  const partial = sinceTs < Date.parse(h.coverageStart);
  const customVal = presets[state.sinceValue] ? "" : state.sinceValue.slice(0, 10);

  el.innerHTML = `
    <div class="since-controls">
      <label for="since-select">${esc(t("since_label"))}</label>
      <select id="since-select">
        ${Object.keys(presets).map((k) => `<option value="${k}" ${state.sinceValue === k ? "selected" : ""}>${esc(t(`since_${k}`))}</option>`).join("")}
        <option value="custom" ${customVal ? "selected" : ""}>${esc(t("since_custom"))}</option>
      </select>
      <input type="date" id="since-date" value="${esc(customVal)}" ${customVal ? "" : "hidden"} aria-label="${esc(t("since_custom"))}">
    </div>
    <p class="muted small">${esc(t("since_info", { date: formatDate(h.coverageStart, false) }))}</p>
    ${partial ? `<p class="note warn small">${esc(t("since_partial", { date: formatDate(h.coverageStart, false) }))}</p>` : ""}
    ${renderChangeList(changes)}`;
}

// ── Detail ──────────────────────────────────────────────────────────────────────
function openDetail(name, tab) {
  const d = data();
  let g = d?.games?.[tab]?.[name];
  if (!g) { for (const tb of TABS) if (d?.games?.[tb.name]?.[name]) { g = d.games[tb.name][name]; tab = tb.name; break; } }
  if (!g) { toast(t("detail_missing"), "warn"); return; }
  const rel = d.releases?.[name];
  const hasPt = matchPoptracker(name, state.ptSet);
  const owned = state.isOwned(name);
  const linkify = (txt) => esc(txt).replace(/https?:\/\/[^\s<]+/g, (u) => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`).replace(/\n/g, "<br>");

  $("#detail-body").innerHTML = `
    <header class="detail-head">
      <p class="muted small">${esc(tab)}</p>
      <h2 id="detail-title">${esc(name)}</h2>
      <div class="badges">${badge(g.status)} ${badge(g.pr)} ${g.mature ? `<span class="badge b-mature">18+</span>` : ""}
        ${g.disclosure && g.disclosure !== "Unknown" ? `<span class="badge b-other" title="${esc(t("detail_disclosure"))}">${esc(t("detail_disclosure"))}: ${esc(g.disclosure)}</span>` : ""}</div>
    </header>
    <dl class="facts">
      <dt>PopTracker</dt>
      <dd>${hasPt ? `<a href="${esc(POPTRACKER_WIKI + encodeURIComponent(name.replace(/ /g, "_")))}" target="_blank" rel="noopener">✓ ${esc(t("yes"))} ↗</a>` : `<span class="muted">${esc(t("no"))}</span>`}</dd>
      <dt>${esc(t("detail_release"))}</dt>
      <dd>${rel ? `<a href="${esc(safeUrl(rel.url))}" target="_blank" rel="noopener">${esc(rel.tag)}${rel.date ? ` — ${esc(rel.date)}` : ""} ↗</a>` : `<span class="muted">—</span>`}</dd>
      <dt>${esc(t("col_owned"))}</dt>
      <dd><label class="switch"><input type="checkbox" id="detail-owned" data-own="${esc(name)}" ${state.manualOwned.has(name) ? "checked" : ""}>
        <span>${owned && !state.manualOwned.has(name) ? esc(t("owned_auto")) : esc(t("owned_manual"))}</span></label></dd>
    </dl>
    ${g.links?.length ? `<h3>${esc(t("detail_links"))}</h3><ul class="links">${g.links.map((l) => `
      <li><a href="${esc(safeUrl(l.url))}" target="_blank" rel="noopener"><span>${esc(l.label)}</span><span class="muted small">${esc(shortUrl(l.url))}</span></a></li>`).join("")}</ul>` : ""}
    ${g.notes ? `<h3>${esc(t("col_notes"))}</h3><p class="notes">${linkify(g.notes)}</p>` : ""}
    <p class="small"><a href="${esc(SHEET_URL)}" target="_blank" rel="noopener">${esc(t("open_sheet"))} ↗</a></p>`;
  $("#detail").showModal();
}

function shortUrl(u) {
  try { const x = new URL(u); const p = x.pathname.length > 32 ? x.pathname.slice(0, 32) + "…" : x.pathname; return x.host.replace(/^www\./, "") + p; }
  catch { return u.slice(0, 48); }
}

// ── Settings ────────────────────────────────────────────────────────────────────
async function saveSettings() { await db.set("settings", state.settings); }

async function renderStorageInfo() {
  const st = await db.persistenceState();
  const el = $("#storage-state");
  if (!el) return;
  let usage = "";
  try { const est = await navigator.storage?.estimate?.(); if (est) usage = ` · ${(est.usage / 1048576).toFixed(1)} MB`; } catch { /* ignore */ }
  el.textContent = (db.isVolatile() ? t("storage_volatile") : t(`storage_${st}`)) + usage;
  el.className = `storage-state s-${db.isVolatile() ? "denied" : st}`;
  $("#persist-btn").hidden = st === "granted" || st === "unsupported";
}

function renderSettings() {
  $("#set-lang").innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
  $("#set-lang").value = detectLang(state.settings.lang);
  $("#set-history").value = state.settings.historyLimit;
  $("#playnite-state").textContent = state.playnite ? t("library_loaded", { n: state.playnite.count, date: formatDate(state.playnite.ts, false) }) : t("library_none");
  $("#playnite-clear").hidden = !state.playnite;
  $("#steam-section").hidden = !STEAM_PROXY_URL;
  $("#steam-ids").value = (state.settings.steamIds || []).join("\n");
  $("#steam-state").textContent = state.steam ? t("library_loaded", { n: state.steam.count, date: formatDate(state.steam.ts, false) }) : t("library_none");
  $("#manual-count").textContent = t("manual_count", { n: state.manualOwned.size });
  const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;
  $("#ios-hint").hidden = !(isIos && !standalone);
  const d = data();
  $("#about-data").textContent = d ? t("about_data", { date: formatDate(d.generatedAt) }) : "";
  renderStorageInfo();
}

// ── Backup / import ──────────────────────────────────────────────────────────────
async function exportBackup() {
  const payload = {
    app: "GameSupportTracker", kind: "backup", version: 1, exportedAt: new Date().toISOString(),
    baseline: state.baseline, runs: state.runs, manualOwned: [...state.manualOwned],
    playnite: state.playnite, steam: state.steam, settings: state.settings,
  };
  download(`gst-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(payload), "application/json");
  state.settings.lastBackup = payload.exportedAt;
  await saveSettings();
}

/** Desktop app cache (archipelago_cache.json) → web baseline. */
function fromDesktopCache(c) {
  const games = {};
  for (const tb of TABS) {
    const src = c[tb.name];
    if (!src || typeof src !== "object") continue;
    games[tb.name] = {};
    for (const [name, g] of Object.entries(src)) {
      games[tb.name][name] = { status: g.status || "", pr: "", mature: false, disclosure: "", notes: g.notes || "", links: [] };
    }
  }
  const releases = {};
  for (const [tab, rels] of Object.entries(c._releases || {})) {
    for (const [name, r] of Object.entries(rels || {})) releases[name] = { ...r, tab };
  }
  const idx = (all, bases) => (all?.length ? { all, bases: bases || all, count: bases?.length || all.length, ts: new Date().toISOString() } : null);
  return {
    baseline: { version: DATA_VERSION, generatedAt: new Date(c._timestamp || Date.now()).toISOString(), hash: "desktop", games, releases, poptracker: c._poptracker || [] },
    steam: idx(c._steam_owned, c._steam_bases),
    playnite: idx(c._playnite_owned, c._playnite_bases),
  };
}

async function importBackup(file) {
  let json;
  try { json = JSON.parse(await file.text()); } catch { toast(t("import_invalid"), "warn"); return; }

  if (json.app === "GameSupportTracker" && json.kind === "backup") {
    if (!confirm(t("import_confirm"))) return;
    state.baseline = json.baseline?.version === DATA_VERSION ? json.baseline : state.baseline;
    state.runs = json.runs || [];
    state.manualOwned = new Set(json.manualOwned || []);
    state.playnite = json.playnite || null;
    state.steam = json.steam || null;
    Object.assign(state.settings, json.settings || {});
  } else if (json["Playable Worlds"] || json._timestamp) {
    // archipelago_cache.json from the desktop app (or its settings.json for manual_owned)
    if (!confirm(t("import_desktop_confirm"))) return;
    const conv = fromDesktopCache(json);
    state.baseline = conv.baseline;
    state.steam = conv.steam || state.steam;
    state.playnite = conv.playnite || state.playnite;
    state.runs = [];
  } else if (Array.isArray(json.manual_owned)) {
    for (const n of json.manual_owned) state.manualOwned.add(n);
  } else { toast(t("import_invalid"), "warn"); return; }

  await Promise.all([
    db.set("baseline", state.baseline), db.set("runs", state.runs), db.set("manualOwned", [...state.manualOwned]),
    db.set("playnite", state.playnite), db.set("steam", state.steam), saveSettings(),
  ]);
  state.firstVisit = false;
  if (state.latest) state.pending = diffSnapshots(state.baseline, state.latest);
  refreshDerived(); renderAll(); renderSettings();
  toast(t("import_done"), "ok");
}

function download(filename, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportCsv() {
  const rows = filteredRows();
  if (!rows.length) { toast(t("table_empty"), "warn"); return; }
  const cell = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const head = [t("col_game"), t("tab_label"), t("col_status"), t("col_pr"), "PopTracker", t("col_owned"), "18+", t("col_notes"), t("detail_links")];
  const lines = rows.map((r) => [r.name, r.tab, r.status, r.pr, r.hasPt ? t("yes") : t("no"), r.owned ? t("yes") : t("no"),
    r.mature ? t("yes") : t("no"), r.notes, (r.links || []).map((l) => `${l.label}: ${l.url}`).join(" | ")].map(cell).join(","));
  download(`gst-${state.filters.tab === "all" ? "all" : state.filters.tab.replace(/\W+/g, "-")}.csv`, "﻿" + [head.map(cell).join(","), ...lines].join("\r\n"), "text/csv");
}

// ── Owned ───────────────────────────────────────────────────────────────────────
async function toggleOwned(name, on) {
  if (on) state.manualOwned.add(name); else state.manualOwned.delete(name);
  await db.set("manualOwned", [...state.manualOwned]);
  refreshDerived();
}

async function importPlaynite(file) {
  const st = $("#playnite-state");
  st.textContent = t("loading");
  try {
    const names = await loadPlayniteBackup(file);
    if (!names.length) throw new Error("empty");
    state.playnite = { ...buildOwnedIndex(names), ts: new Date().toISOString() };
    await db.set("playnite", state.playnite);
    refreshDerived(); renderTable(); renderSettings();
    toast(t("library_imported", { n: names.length }), "ok");
  } catch (e) {
    console.error(e);
    st.textContent = t("playnite_error");
  }
}

async function refreshSteam() {
  const ids = $("#steam-ids").value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
  state.settings.steamIds = ids;
  await saveSettings();
  if (!ids.length) { $("#steam-state").textContent = t("steam_missing"); return; }
  $("#steam-state").textContent = t("loading");
  try {
    const res = await fetch(`${STEAM_PROXY_URL}?steamids=${encodeURIComponent(ids.join(","))}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { names } = await res.json();
    state.steam = { ...buildOwnedIndex(names || []), ts: new Date().toISOString() };
    await db.set("steam", state.steam);
    refreshDerived(); renderTable(); renderSettings();
    toast(t("library_imported", { n: state.steam.count }), "ok");
  } catch (e) {
    console.error(e);
    $("#steam-state").textContent = t("steam_error");
  }
}

// ── UI wiring ───────────────────────────────────────────────────────────────────
function debounce(fn, ms) { let id; return (...a) => { clearTimeout(id); id = setTimeout(() => fn(...a), ms); }; }

function bindUi() {
  $("#check-btn").addEventListener("click", check);
  $("#settings-btn").addEventListener("click", () => { renderSettings(); $("#settings").showModal(); });
  $("#install-btn").addEventListener("click", async () => {
    if (!state.installPrompt) return;
    state.installPrompt.prompt();
    await state.installPrompt.userChoice;
    state.installPrompt = null; renderHeader();
  });

  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]"); if (!b) return;
    state.filters.tab = b.dataset.tab;
    renderTabs(); renderFilters(); renderTable();
  });
  $("#search").addEventListener("input", debounce((e) => { state.filters.q = e.target.value; renderTable(); }, 90));
  for (const [id, key] of [["#f-status", "status"], ["#f-pr", "pr"], ["#f-pt", "pt"], ["#f-owned", "owned"]]) {
    $(id).addEventListener("change", (e) => { state.filters[key] = e.target.value; renderTable(); });
  }
  $("#f-mature").addEventListener("change", async (e) => { state.settings.hideMature = e.target.checked; await saveSettings(); renderTable(); });
  $("#edit-owned-btn").addEventListener("click", () => { state.editOwned = !state.editOwned; renderFilters(); renderTable(); });
  $("#export-csv").addEventListener("click", exportCsv);
  $("#filters-toggle").addEventListener("click", () => {
    const open = $("#filters").classList.toggle("is-open");
    $("#filters-toggle").setAttribute("aria-expanded", String(open));
  });

  const table = $("#table");
  table.addEventListener("click", (e) => {
    const sortBtn = e.target.closest("[data-sort]");
    if (sortBtn) {
      const c = sortBtn.dataset.sort;
      if (state.sort.col !== c) state.sort = { col: c, asc: true };
      else if (state.sort.asc) state.sort.asc = false;
      else state.sort = { col: null, asc: true };
      renderTable(); return;
    }
    if (e.target.closest(".owned-toggle")) return;
    const row = e.target.closest(".row[data-game]");
    if (row) openDetail(row.dataset.game, row.dataset.tab);
  });
  table.addEventListener("change", async (e) => {
    const cb = e.target.closest("input[data-own]"); if (!cb) return;
    await toggleOwned(cb.dataset.own, cb.checked);
    cb.closest(".row")?.classList.toggle("is-owned", state.isOwned(cb.dataset.own));
  });
  table.addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    const row = e.target.closest(".row[data-game]");
    if (row) openDetail(row.dataset.game, row.dataset.tab);
  });

  // Changes panel
  $("#changes-mode").addEventListener("click", (e) => {
    const b = e.target.closest("[data-mode]"); if (!b) return;
    state.changesMode = b.dataset.mode; renderChanges();
  });
  const cb = $("#changes-body");
  cb.addEventListener("click", (e) => {
    if (e.target.closest("#pending-banner")) { check(); return; }
    const sw = e.target.closest("[data-mode-switch]");
    if (sw) { state.changesMode = sw.dataset.modeSwitch; renderChanges(); return; }
    const run = e.target.closest("[data-run]");
    if (run) { state.viewRun = Number(run.dataset.run); renderChanges(); return; }
    const ch = e.target.closest(".change-main");
    if (ch) openDetail(ch.dataset.game, ch.dataset.tab);
  });
  cb.addEventListener("change", (e) => {
    if (e.target.id === "since-select") {
      if (e.target.value === "custom") { $("#since-date").hidden = false; $("#since-date").focus(); return; }
      state.sinceValue = e.target.value; renderChanges();
    }
    if (e.target.id === "since-date" && e.target.value) { state.sinceValue = e.target.value; renderChanges(); }
  });

  // Mobile bottom nav
  $("#bottom-nav").addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]"); if (!b) return;
    if (b.dataset.view === "settings") { renderSettings(); $("#settings").showModal(); return; }
    document.body.dataset.view = b.dataset.view;
    $$("#bottom-nav [data-view]").forEach((x) => x.setAttribute("aria-current", String(x === b)));
    window.scrollTo({ top: 0 });
  });

  // Detail dialog
  $("#detail").addEventListener("change", async (e) => {
    if (e.target.id !== "detail-owned") return;
    await toggleOwned(e.target.dataset.own, e.target.checked);
    renderTable();
  });

  // Dialogs: close buttons + click on backdrop
  $$("dialog").forEach((d) => {
    d.addEventListener("click", (e) => { if (e.target === d || e.target.closest("[data-close]")) d.close(); });
  });

  // Settings
  $("#set-lang").addEventListener("change", async (e) => {
    state.settings.lang = e.target.value; await saveSettings();
    await loadLang(e.target.value); translateDom(); renderAll(); renderSettings();
  });
  $("#set-history").addEventListener("change", async (e) => {
    const v = Math.min(50, Math.max(1, Number(e.target.value) || 10));
    state.settings.historyLimit = v; e.target.value = v;
    state.runs = state.runs.slice(0, v);
    await saveSettings(); await db.set("runs", state.runs); renderChanges();
  });
  $("#persist-btn").addEventListener("click", async () => {
    const r = await db.requestPersistence();
    if (r !== "granted") toast(t("storage_denied_hint"), "warn");
    renderStorageInfo();
  });
  $("#backup-export").addEventListener("click", exportBackup);
  $("#backup-import").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) importBackup(f); e.target.value = ""; });
  $("#reset-baseline").addEventListener("click", async () => {
    if (!confirm(t("reset_confirm"))) return;
    await db.del("baseline"); await db.del("runs");
    state.baseline = null; state.runs = []; state.pending = [];
    if (state.latest) { state.baseline = state.latest; state.firstVisit = true; await db.set("baseline", state.baseline); }
    renderAll(); toast(t("reset_done"), "ok");
  });
  $("#playnite-file").addEventListener("change", (e) => { const f = e.target.files[0]; if (f) importPlaynite(f); e.target.value = ""; });
  $("#playnite-clear").addEventListener("click", async () => { state.playnite = null; await db.del("playnite"); refreshDerived(); renderTable(); renderSettings(); });
  $("#steam-refresh").addEventListener("click", refreshSteam);
  $("#manual-clear").addEventListener("click", async () => {
    if (!confirm(t("manual_clear_confirm"))) return;
    state.manualOwned.clear(); await db.set("manualOwned", []); refreshDerived(); renderTable(); renderSettings();
  });

  // Install prompt (Chrome / Edge / Android)
  window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); state.installPrompt = e; renderHeader(); });
  window.addEventListener("appinstalled", () => { state.installPrompt = null; renderHeader(); db.requestPersistence(); });

  // Refresh pending count when the app comes back to foreground
  document.addEventListener("visibilitychange", async () => {
    if (document.visibilityState !== "visible" || state.checking) return;
    const age = Date.now() - Date.parse(state.latest?.generatedAt || 0);
    if (age > 15 * 60e3 && await loadLatest({ silent: true })) { refreshDerived(); renderAll(); }
  });
  window.addEventListener("online", () => document.body.classList.remove("is-offline"));
  window.addEventListener("offline", () => document.body.classList.add("is-offline"));
  if (!navigator.onLine) document.body.classList.add("is-offline");
}

// ── Toasts ──────────────────────────────────────────────────────────────────────
function toast(msg, kind = "", action = null) {
  const el = document.createElement("div");
  el.className = `toast ${kind ? `t-${kind}` : ""}`;
  el.setAttribute("role", "status");
  el.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) {
    const b = Object.assign(document.createElement("button"), { textContent: action.label, className: "toast-action" });
    b.addEventListener("click", action.run);
    el.append(b);
  }
  $("#toasts").append(el);
  setTimeout(() => el.remove(), action ? 15000 : 4000);
}

// ── Service worker ──────────────────────────────────────────────────────────────
function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  // During local development the SW cache would serve stale files:
  // disabled on localhost unless the URL contains ?sw
  const isLocal = ["localhost", "127.0.0.1"].includes(location.hostname);
  if (isLocal && !new URLSearchParams(location.search).has("sw")) {
    navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()));
    return;
  }
  navigator.serviceWorker.register("sw.js").then((reg) => {
    const onWaiting = (w) => toast(t("update_available"), "", {
      label: t("update_reload"),
      run: () => { w.postMessage("skipWaiting"); },
    });
    if (reg.waiting && navigator.serviceWorker.controller) onWaiting(reg.waiting);
    reg.addEventListener("updatefound", () => {
      const w = reg.installing;
      w?.addEventListener("statechange", () => {
        if (w.state === "installed" && navigator.serviceWorker.controller) onWaiting(w);
      });
    });
  }).catch((e) => console.warn("SW registration failed", e));
  let reloaded = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded) { reloaded = true; location.reload(); } });
}

boot();
