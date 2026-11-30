// Name matching helpers (port of data.py) — shared browser / Node.

// ── PopTracker ────────────────────────────────────────────────────────────────
export function normalizePoptracker(name) {
  let n = name.toLowerCase();
  for (const p of ["category:", "game:"]) if (n.startsWith(p)) n = n.slice(p.length);
  return n.replace(/[:\-_'"!.,&()]/g, " ").replace(/\s+/g, " ").trim();
}

export function matchPoptracker(gameName, ptSet) {
  const norm = normalizePoptracker(gameName);
  if (ptSet.has(norm)) return true;
  if (norm.length <= 4) return false;
  for (const pt of ptSet) {
    if (pt.length > 4 && (norm.includes(pt) || pt.includes(norm))) return true;
  }
  return false;
}

// ── GitHub repo extraction ──────────────────────────────────────────────────────
const GITHUB_REPO_RE = /https?:\/\/(?:www\.)?github\.com\/([^/\s]+)\/([^/\s#?]+)/;
const URL_RE = /https?:\/\/\S+/g;
const IGNORED_REPOS = new Set(["archipelagomw/archipelago"]);

export function extractGithubRepo(links = [], notes = "") {
  const urls = [...links.map((l) => l.url), ...(notes.match(URL_RE) || [])];
  for (const url of urls) {
    const m = url && url.match(GITHUB_REPO_RE);
    if (!m) continue;
    if (/\/pull\//.test(url)) continue;
    const owner = m[1];
    const repo = m[2].replace(/\.git$/, "");
    if (IGNORED_REPOS.has(`${owner}/${repo}`.toLowerCase())) continue;
    return { owner, repo };
  }
  return null;
}

// ── Owned games (Steam / Playnite) ──────────────────────────────────────────────
const STOP = new Set(["a", "an", "the", "of", "vs", "vs.", "and", "&", "in", "on", "at", "to", "for", "is", "be"]);

export function baseName(name) {
  return name.replace(/\s*\(.*?\)/g, "").trim().toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
}

export function typedVariants(name) {
  const clean = name.replace(/\s*\(.*?\)/g, "").trim();
  const base = baseName(name);
  const ex = name.match(/\(([A-Z]{2,})\)/);
  const explicit = ex ? ex[1].toLowerCase() : null;
  const words = clean.replace(/[^a-zA-Z0-9 ]/g, " ").split(/\s+/)
    .filter((w) => w && !STOP.has(w.toLowerCase()) && /[a-zA-Z]/.test(w[0]));
  let generated = null;
  if (words.length >= 3) {
    const acr = words.map((w) => w[0]).join("").toLowerCase();
    if (acr.length >= 3) generated = acr;
  }
  return { base, explicit, generated };
}

/** Library names → { all:[], bases:[] } (stored in IndexedDB) */
export function buildOwnedIndex(names) {
  const all = new Set(), bases = new Set();
  for (const n of names) {
    if (!n) continue;
    const t = typedVariants(n);
    bases.add(t.base); all.add(t.base);
    if (t.explicit) all.add(t.explicit);
    if (t.generated) all.add(t.generated);
  }
  return { all: [...all], bases: [...bases], count: names.length };
}

/**
 * Matcher bound to an alias table and owned indexes.
 * aliases: { [sheetBase]: [aliasBase, ...] } (from data/aliases.json)
 */
export function createOwnedMatcher(aliases, indexes) {
  const sets = indexes.filter(Boolean).map((i) => ({ all: new Set(i.all), bases: new Set(i.bases) }));
  const hasAliases = aliases && Object.keys(aliases).length > 0;
  return function isOwned(sheetName) {
    if (!sets.length) return false;
    const b = baseName(sheetName);
    if (hasAliases && aliases[b]) {
      const al = aliases[b];
      return sets.some((s) => al.some((a) => s.all.has(a)));
    }
    const t = typedVariants(sheetName);
    return sets.some((s) =>
      s.all.has(t.base) ||
      (t.explicit && s.all.has(t.explicit)) ||
      (t.generated && s.bases.has(t.generated)));   // asymmetric: avoids LIS ↔ "LIS"
  };
}
