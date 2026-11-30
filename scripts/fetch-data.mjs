#!/usr/bin/env node
// Builds site/data/latest.json + site/data/history.json.
// Run by .github/workflows/update.yml on a schedule; can be run locally:
//   node scripts/fetch-data.mjs            (GITHUB_TOKEN optional, enables releases)
//
// No dependencies — Node 20+ (global fetch).

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

import { SHEET_ID, TABS, POPTRACKER_API, DATA_VERSION } from "../site/js/config.js";
import { diffSnapshots, hashSnapshot } from "../site/js/diff.js";
import { normalizePoptracker, extractGithubRepo } from "../site/js/matching.js";
import { fetchTab } from "./lib/sheet.mjs";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const DATA_DIR = path.join(ROOT, "site", "data");
const LATEST = path.join(DATA_DIR, "latest.json");
const HISTORY = path.join(DATA_DIR, "history.json");

const HISTORY_MAX_ENTRIES = 400;
const HISTORY_MAX_DAYS = 180;
// If a tab suddenly shrinks below this ratio, assume a broken fetch / sheet
// edit in progress and keep the previous data instead of reporting mass removals.
const MIN_TAB_RATIO = 0.6;

const token = process.env.GITHUB_TOKEN || "";

async function readJson(p, fallback) {
  if (!existsSync(p)) return fallback;
  try { return JSON.parse(await readFile(p, "utf8")); } catch { return fallback; }
}

async function fetchPoptracker() {
  const res = await fetch(POPTRACKER_API, {
    headers: { "User-Agent": "GameSupportTracker-web" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  return [...new Set((data?.query?.categorymembers || []).map((m) => normalizePoptracker(m.title || "")))].sort();
}

// GitHub GraphQL lets us fetch ~40 repos per request → ~15 requests total
// instead of ~600 REST calls.
async function fetchReleases(repoByGame) {
  const entries = Object.entries(repoByGame);
  const result = {};
  const BATCH = 40;
  for (let i = 0; i < entries.length; i += BATCH) {
    const chunk = entries.slice(i, i + BATCH);
    const fields = chunk.map(([, r], j) => `
      r${j}: repository(owner: ${JSON.stringify(r.owner)}, name: ${JSON.stringify(r.repo)}) {
        latestRelease { tagName publishedAt url }
        refs(refPrefix: "refs/tags/", last: 1, orderBy: {field: TAG_COMMIT_DATE, direction: ASC}) { nodes { name } }
      }`).join("\n");
    const res = await fetch("https://api.github.com/graphql", {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", "User-Agent": "GameSupportTracker-web" },
      body: JSON.stringify({ query: `query {${fields}\n}` }),
      signal: AbortSignal.timeout(60000),
    });
    if (!res.ok) throw new Error(`GraphQL HTTP ${res.status}`);
    const json = await res.json();
    chunk.forEach(([game, r], j) => {
      const repo = json.data?.[`r${j}`];
      if (!repo) return;                              // deleted / renamed / private
      const rel = repo.latestRelease;
      if (rel?.tagName) {
        result[game] = { tag: rel.tagName, date: (rel.publishedAt || "").slice(0, 10), url: rel.url, tab: r.tab };
      } else if (repo.refs?.nodes?.[0]?.name) {
        result[game] = { tag: repo.refs.nodes[0].name, date: "", url: `https://github.com/${r.owner}/${r.repo}/tags`, tab: r.tab };
      }
    });
  }
  return result;
}

async function main() {
  const prev = await readJson(LATEST, null);
  const prevUsable = prev && prev.version === DATA_VERSION ? prev : null;
  const history = await readJson(HISTORY, { version: DATA_VERSION, entries: [] });

  const snap = { games: {}, releases: {}, poptracker: [] };
  const sources = {};

  for (const tab of TABS) {
    const old = prevUsable?.games?.[tab.name];
    try {
      const { games, source } = await fetchTab(SHEET_ID, tab);
      const n = Object.keys(games).length;
      const oldN = old ? Object.keys(old).length : 0;
      if (n === 0 || (oldN > 20 && n < oldN * MIN_TAB_RATIO)) {
        throw new Error(`suspicious row count ${n} (previous ${oldN})`);
      }
      snap.games[tab.name] = games;
      sources[tab.name] = source;
      console.log(`✓ ${tab.name}: ${n} games (${source})`);
    } catch (e) {
      console.warn(`✗ ${tab.name}: ${e.message} — keeping previous data`);
      if (old) snap.games[tab.name] = old;
    }
  }

  try {
    snap.poptracker = await fetchPoptracker();
    console.log(`✓ PopTracker: ${snap.poptracker.length}`);
  } catch (e) {
    console.warn(`✗ PopTracker: ${e.message} — keeping previous`);
    snap.poptracker = prevUsable?.poptracker || [];
  }

  // Releases
  const repoByGame = {};
  for (const tab of TABS.filter((t) => t.releases)) {
    for (const [game, g] of Object.entries(snap.games[tab.name] || {})) {
      if (repoByGame[game]) continue;
      const r = extractGithubRepo(g.links, g.notes);
      if (r) repoByGame[game] = { ...r, tab: tab.name };
    }
  }
  if (token) {
    try {
      snap.releases = await fetchReleases(repoByGame);
      // Keep last known release when a repo temporarily failed
      for (const [game, rel] of Object.entries(prevUsable?.releases || {})) {
        if (!snap.releases[game] && repoByGame[game]) snap.releases[game] = rel;
      }
      console.log(`✓ Releases: ${Object.keys(snap.releases).length}/${Object.keys(repoByGame).length} repos`);
    } catch (e) {
      console.warn(`✗ Releases: ${e.message} — keeping previous`);
      snap.releases = prevUsable?.releases || {};
    }
  } else {
    console.warn("• GITHUB_TOKEN not set — releases not refreshed");
    snap.releases = prevUsable?.releases || {};
  }

  const hash = hashSnapshot(snap);
  if (prevUsable && prevUsable.hash === hash) {
    console.log("= No change since last run, nothing written.");
    return;
  }

  const now = new Date().toISOString();
  if (prevUsable) {
    const changes = diffSnapshots(prevUsable, snap);
    if (changes.length) {
      history.entries.unshift({ ts: now, changes });
      console.log(`→ ${changes.length} change(s) recorded in history`);
    }
  }
  const cutoff = Date.now() - HISTORY_MAX_DAYS * 864e5;
  history.version = DATA_VERSION;
  history.startedAt ||= now;
  const kept = history.entries.filter((e) => Date.parse(e.ts) >= cutoff).slice(0, HISTORY_MAX_ENTRIES);
  // `coverageStart`: earliest date from which "changes since <date>" is exact.
  if (kept.length < history.entries.length) history.coverageStart = kept.at(-1)?.ts || now;
  history.coverageStart ||= history.startedAt;
  history.entries = kept;
  history.updatedAt = now;

  await mkdir(DATA_DIR, { recursive: true });
  await writeFile(LATEST, JSON.stringify({ version: DATA_VERSION, generatedAt: now, hash, sources, ...snap }));
  await writeFile(HISTORY, JSON.stringify(history));
  console.log(`✓ Wrote latest.json (hash ${hash})`);
}

main().catch((e) => { console.error(e); process.exit(1); });
