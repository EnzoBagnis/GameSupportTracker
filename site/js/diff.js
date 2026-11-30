// Snapshot diffing — shared by the browser (baseline vs latest) and the
// GitHub Action (previous vs new snapshot → data/history.json).
//
// A snapshot is { games: { [tab]: { [name]: {status, ...} } }, releases: { [name]: {tag,date,url} } }
//
// A change is { type, tab, game, before, after, url? }
//   type "added"   before=null        after=status
//   type "removed" before=status      after=null
//   type "status"  before=oldStatus   after=newStatus
//   type "release" before=oldTag|null after=newTag
// Using uniform before/after makes changes composable over time (compose()).

export function diffSnapshots(oldSnap, newSnap) {
  const changes = [];
  const oldGames = oldSnap?.games || {};
  const newGames = newSnap?.games || {};

  for (const tab of Object.keys(newGames)) {
    const cur = newGames[tab] || {};
    const prev = oldGames[tab];
    // A tab that didn't exist before (new tab in the sheet) is not reported
    // game by game — that would flood the list.
    if (!prev) continue;
    for (const [game, g] of Object.entries(cur)) {
      if (!(game in prev)) changes.push({ type: "added", tab, game, before: null, after: g.status });
      else if ((prev[game].status || "") !== (g.status || ""))
        changes.push({ type: "status", tab, game, before: prev[game].status, after: g.status });
    }
    for (const [game, g] of Object.entries(prev)) {
      if (!(game in cur)) changes.push({ type: "removed", tab, game, before: g.status, after: null });
    }
  }

  const oldRel = oldSnap?.releases || {};
  // Reference without any release info (first token-enabled run, desktop
  // import without the GitHub option…) → don't report hundreds of "new releases".
  if (!Object.keys(oldRel).length) return changes;
  for (const [game, rel] of Object.entries(newSnap?.releases || {})) {
    const before = oldRel[game]?.tag || null;
    if (rel?.tag && rel.tag !== before) {
      // First time we ever see a release for an already-known game is
      // reported; a release for a brand new game is implied by "added".
      if (!before && !isKnownGame(oldGames, game)) continue;
      changes.push({ type: "release", tab: rel.tab || "", game, before, after: rel.tag, url: rel.url || "" });
    }
  }
  return changes;
}

function isKnownGame(games, name) {
  return Object.values(games).some((t) => t && name in t);
}

/**
 * Fold a chronological list of change batches into the net effect.
 * e.g. added then removed → nothing; Stable→Unstable→Stable → nothing.
 */
export function compose(batches) {
  const acc = new Map();
  for (const batch of batches) {
    for (const c of batch) {
      const kind = c.type === "release" ? "release" : "entry";
      const key = `${kind}|${c.tab}|${c.game}`;
      const prev = acc.get(key);
      if (prev) { prev.after = c.after; prev.url = c.url || prev.url; }
      else acc.set(key, { kind, tab: c.tab, game: c.game, before: c.before, after: c.after, url: c.url || "" });
    }
  }
  const out = [];
  for (const c of acc.values()) {
    if (c.before === c.after) continue;
    let type;
    if (c.kind === "release") { if (!c.after) continue; type = "release"; }
    else if (c.before == null && c.after == null) continue;
    else if (c.before == null) type = "added";
    else if (c.after == null) type = "removed";
    else type = "status";
    out.push({ type, tab: c.tab, game: c.game, before: c.before, after: c.after, url: c.url });
  }
  return out;
}

/** Stable content hash (FNV-1a) used to skip no-op updates. */
export function hashSnapshot(snap) {
  const s = JSON.stringify([snap.games, snap.releases, snap.poptracker]);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}
