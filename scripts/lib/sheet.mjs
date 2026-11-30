// Fetch + parse the Archipelago community Google Sheet.
//
// Two sources per tab:
//   1. htmlview  — keeps the hyperlinks of the "Links & Downloads" columns
//   2. CSV export — fallback (hidden tabs such as "Core Verified" are only
//      reachable this way), text only
//
// Columns are located by their header label (row whose first cell is "Game"),
// so the parser survives the sheet maintainers re-ordering columns.

const UA = { "User-Agent": "GameSupportTracker-web (+github actions)" };

export const SKIP_NAMES = new Set([
  "Game", "Do not sort",
  "Headers are locked to prevent auto-sorts from being done",
  "If something is missing, leave a comment!",
]);

// Header label (lowercase) → field name
const HEADER_MAP = {
  "game": "name",
  "stability": "status",
  "status": "status",
  "type": "status",          // Tools / Meta tab
  "pr status": "pr",
  "18+ / unrated": "mature",
  "disclosures": "disclosure",
  "notes": "notes",
};

// Columns whose hyperlinks are collected, with the prefix shown in the UI
const LINK_COLUMNS = {
  "links & downloads": "",
  "game page": "",
  "setup guides": "Setup Guide",
  "setup guide": "Setup Guide",
  "support": "Support",
  "discord channel": "Support",
  "disclosures": "Disclosure",
};

const LINK_LABELS = {
  "github releases": "GitHub Releases", "releases": "GitHub Releases",
  "github release": "GitHub Releases", "apworld": "APWorld", "ap world": "APWorld",
  "client": "Client", "client mod": "Client Mod", "poptracker": "PopTracker",
  "tracker": "Tracker", "universal tracker": "Universal Tracker",
  "itch.io releases": "Itch.io", "discord releases": "Discord",
  "thread": "Discord Thread", "channel": "Discord Channel",
  "discord thread": "Discord Thread", "discord channel": "Discord Channel",
  "gitlab releases": "GitLab Releases", "core pr": "Core PR",
  "source code": "Source Code", "web client": "Web Client",
};

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " ", apos: "'" };

function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === "#") {
      const code = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

function unwrapGoogleUrl(href) {
  const url = decode(href);
  try {
    const u = new URL(url);
    if (u.hostname === "www.google.com" && u.pathname === "/url") {
      return u.searchParams.get("q") || url;
    }
  } catch { /* keep raw */ }
  return url;
}

function stripTags(html) {
  return decode(
    html
      .replace(/<svg[\s\S]*?<\/svg>/gi, (svg) =>
        svg.includes("#checked-checkbox-id") ? "TRUE" : svg.includes("checkbox-id") ? "FALSE" : "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<[^>]+>/g, "")
  ).replace(/[ \t]+/g, " ").trim();
}

/** htmlview page → grid of cells {text, links:[{text,url}]} */
export function parseHtmlGrid(html) {
  const start = html.indexOf("<table");
  if (start < 0) return [];
  const body = html.slice(start);
  const grid = [];
  for (const [, rowHtml] of body.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/g)) {
    const row = [];
    for (const [, tag, attrs, inner] of rowHtml.matchAll(/<(td|th)([^>]*)>([\s\S]*?)<\/\1>/g)) {
      if (tag === "th") continue;                       // row numbers
      if (/freezebar-cell/.test(attrs)) continue;       // frozen-pane spacer
      const links = [];
      for (const [, href, text] of inner.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/g)) {
        links.push({ text: stripTags(text), url: unwrapGoogleUrl(href) });
      }
      const cell = { text: stripTags(inner), links };
      row.push(cell);
      const span = Number((attrs.match(/colspan="(\d+)"/) || [])[1] || 1);
      for (let i = 1; i < span; i++) row.push({ text: "", links: [] });
    }
    if (row.length) grid.push(row);
  }
  return grid;
}

/** Minimal RFC4180 CSV parser → grid of cells */
export function parseCsvGrid(text) {
  const rows = [];
  let row = [], field = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"') q = true;
    else if (c === ",") { row.push(field); field = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const urlRe = /https?:\/\/[^\s,]+/g;
  return rows.map((r) => r.map((t) => ({
    text: t.trim(),
    links: (t.match(urlRe) || []).map((u) => ({ text: u, url: u })),
  })));
}

/** Grid → { [gameName]: GameEntry } using header labels */
export function gridToGames(grid, tab) {
  const headerIdx = grid.findIndex((r) => r[0] && /^game$/i.test(r[0].text.split("\n").pop().trim()));
  if (headerIdx < 0) return {};
  const headers = grid[headerIdx].map((c) => c.text.split("\n").pop().trim().toLowerCase());
  const games = {};

  for (const row of grid.slice(headerIdx + 1)) {
    const name = (row[0]?.text || "").replace(/\s+/g, " ").trim();
    if (!name || SKIP_NAMES.has(name) || name.length > 120) continue;

    const g = { status: tab.fixedStatus || "", pr: "", mature: false, disclosure: "", notes: "", links: [] };
    headers.forEach((h, i) => {
      const cell = row[i];
      if (!cell) return;
      const field = HEADER_MAP[h];
      if (field && field !== "name") {
        if (field === "mature") g.mature = /^(true|yes|1)$/i.test(cell.text);
        else if (!(field === "status" && tab.fixedStatus)) g[field] = cell.text;
      }
      if (h in LINK_COLUMNS) {
        const prefix = LINK_COLUMNS[h];
        for (const l of cell.links) {
          if (!l.url || !l.text) continue;
          const base = LINK_LABELS[l.text.toLowerCase()] || l.text;
          g.links.push({ label: prefix ? `${prefix}: ${base}` : base, url: l.url });
        }
      }
    });
    if (!tab.fixedStatus && !g.status) continue;          // section/separator rows
    if (/^(status|stability|type|game)$/i.test(g.status)) continue;
    if (g.pr === "--") g.pr = "";
    if (!games[name]) games[name] = g;
  }
  return games;
}

async function get(url, timeoutMs = 30000) {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** Fetch one tab. Returns { games, source } or throws. */
export async function fetchTab(sheetId, tab) {
  const base = `https://docs.google.com/spreadsheets/d/${sheetId}`;
  if (!tab.csvOnly) {
    try {
      const html = await get(`${base}/htmlview/sheet?headers=true&gid=${tab.gid}`);
      const games = gridToGames(parseHtmlGrid(html), tab);
      if (Object.keys(games).length > 0) return { games, source: "html" };
    } catch (e) {
      console.warn(`  htmlview failed for ${tab.name}: ${e.message}`);
    }
  }
  const csv = await get(`${base}/export?format=csv&gid=${tab.gid}`);
  const games = gridToGames(parseCsvGrid(csv), tab);
  if (tab.linkTemplate) {
    for (const [name, g] of Object.entries(games)) {
      if (!g.links.length) g.links.push({ label: "Game Page", url: tab.linkTemplate(name) });
    }
  }
  return { games, source: "csv" };
}
