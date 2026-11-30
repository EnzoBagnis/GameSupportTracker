// node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
import { diffSnapshots, compose, hashSnapshot } from "../site/js/diff.js";
import { matchPoptracker, createOwnedMatcher, buildOwnedIndex, extractGithubRepo } from "../site/js/matching.js";
import { parseHtmlGrid, parseCsvGrid, gridToGames } from "../scripts/lib/sheet.mjs";

const snap = (games, releases = {}) => ({ games: { "Playable Worlds": games }, releases, poptracker: [] });

test("diff: added / removed / status / release", () => {
  const a = snap({ A: { status: "Stable" }, B: { status: "Unstable" }, C: { status: "Stable" } }, { A: { tag: "v1" } });
  const b = snap({ A: { status: "Stable" }, B: { status: "Stable" }, D: { status: "Unstable" } }, { A: { tag: "v2", url: "u" }, D: { tag: "v1" } });
  const ch = diffSnapshots(a, b);
  const byType = Object.fromEntries(ch.map((c) => [c.type + ":" + c.game, c]));
  assert.ok(byType["added:D"]);
  assert.ok(byType["removed:C"]);
  assert.equal(byType["status:B"].after, "Stable");
  assert.equal(byType["release:A"].before, "v1");
  assert.ok(!byType["release:D"], "release of a brand-new game is implied by 'added'");
  assert.equal(ch.length, 4);
});

test("diff: a new tab is not reported game by game", () => {
  const a = snap({ A: { status: "Stable" } });
  const b = { ...snap({ A: { status: "Stable" } }), games: { "Playable Worlds": { A: { status: "Stable" } }, "Tools & Meta": { X: { status: "Tool" } } } };
  assert.equal(diffSnapshots(a, b).length, 0);
});

test("compose: nets out over several runs", () => {
  const runs = [
    [{ type: "added", tab: "P", game: "X", before: null, after: "Unstable" },
     { type: "status", tab: "P", game: "Y", before: "Stable", after: "Unstable" }],
    [{ type: "status", tab: "P", game: "X", before: "Unstable", after: "Stable" },
     { type: "status", tab: "P", game: "Y", before: "Unstable", after: "Stable" }],
    [{ type: "removed", tab: "P", game: "Z", before: "Stable", after: null },
     { type: "added", tab: "P", game: "Z", before: null, after: "Stable" }],
  ];
  const out = compose(runs);
  assert.equal(out.length, 1);
  assert.deepEqual([out[0].type, out[0].game, out[0].after], ["added", "X", "Stable"]);
});

test("hash is stable and content-sensitive", () => {
  const a = snap({ A: { status: "Stable" } });
  assert.equal(hashSnapshot(a), hashSnapshot(structuredClone(a)));
  assert.notEqual(hashSnapshot(a), hashSnapshot(snap({ A: { status: "Unstable" } })));
});

test("poptracker matching", () => {
  const pt = new Set(["actraiser", "ape escape 2"]);
  assert.ok(matchPoptracker("ActRaiser", pt));
  assert.ok(matchPoptracker("Ape Escape 2", pt));
  assert.ok(!matchPoptracker("Celeste", pt));
});

test("owned matching: asymmetric acronyms + aliases", () => {
  const lib = buildOwnedIndex(["Totally Accurate Battle Simulator", "LIS", "Hollow Knight"]);
  const m = createOwnedMatcher({}, [lib]);
  assert.ok(m("Totally Accurate Battle Simulator (TABS)"));
  assert.ok(!m("Life is Strange"), "generated acronym must not match another generated/short name");
  const withAlias = createOwnedMatcher({ "hollow knight  beta apworld": ["hollow knight  beta apworld", "hollow knight"] }, [lib]);
  assert.ok(withAlias("Hollow Knight - Beta APWorld"));
});

test("github repo extraction skips PRs and the core repo", () => {
  assert.deepEqual(extractGithubRepo([{ url: "https://github.com/ArchipelagoMW/Archipelago/pull/1" }, { url: "https://github.com/foo/bar.git" }]), { owner: "foo", repo: "bar" });
  assert.equal(extractGithubRepo([{ url: "https://github.com/ArchipelagoMW/Archipelago" }]), null);
});

test("sheet parsing: htmlview with google redirect links and checkboxes", () => {
  const html = `<table class="waffle"><tbody>
    <tr><th>1</th><td>Hover</td></tr>
    <tr><th>2</th><td>Game</td><td class="freezebar-cell"></td><td>Stability</td><td>PR Status</td><td>18+ / Unrated</td><td>Links &amp; Downloads</td><td>Notes</td></tr>
    <tr><th>3</th><td>Foo &amp; Bar</td><td class="freezebar-cell"></td><td><span>Stable</span></td><td><span>--</span></td>
      <td><svg><use href="#checked-checkbox-id"/></svg></td>
      <td><a href="https://www.google.com/url?q=https://github.com/a/b/releases&amp;sa=D">APWorld</a>, <a href="https://www.google.com/url?q=https://x.y/z&amp;sa=D">Poptracker</a></td>
      <td>line1<br>line2</td></tr>
  </tbody></table>`;
  const games = gridToGames(parseHtmlGrid(html), { name: "Playable Worlds" });
  const g = games["Foo & Bar"];
  assert.equal(g.status, "Stable");
  assert.equal(g.pr, "");
  assert.equal(g.mature, true);
  assert.deepEqual(g.links.map((l) => l.label), ["APWorld", "PopTracker"]);
  assert.equal(g.links[0].url, "https://github.com/a/b/releases");
  assert.equal(g.notes, "line1\nline2");
});

test("sheet parsing: CSV fallback with fixed status", () => {
  const csv = `"intro\nmultiline",,\nGame,Game Page,Setup Guide\nAdventure,Game Page,Setup Guide\n`;
  const games = gridToGames(parseCsvGrid(csv), { name: "Core Verified", fixedStatus: "Core Verified" });
  assert.deepEqual(Object.keys(games), ["Adventure"]);
  assert.equal(games.Adventure.status, "Core Verified");
});

test("playnite: zip (deflate) + games.db name extraction", async () => {
  const { readZipEntry, parseGamesDb } = await import("../site/js/playnite.js");
  const { deflateRawSync } = await import("node:zlib");
  const str = (s) => { const b = Buffer.from(s + "\0", "utf8"); const l = Buffer.alloc(4); l.writeUInt32LE(b.length); return Buffer.concat([l, b]); };
  const game = (name) => Buffer.concat([
    Buffer.from("\x02Name\x00", "latin1"), str("Homepage"), Buffer.from("\x02Url\x00", "latin1"), str("https://x"),   // link sub-doc: skipped
    Buffer.from("\x02Name\x00", "latin1"), str(name), Buffer.alloc(30, 0x20),
    Buffer.from("\x08Favorite\x00\x00", "latin1"), Buffer.alloc(64, 0x20),
  ]);
  const db = Buffer.concat([game("Hollow Knight"), game("Celeste"), game("Celeste")]);

  // build a one-entry zip by hand
  const name = Buffer.from("library/games.db");
  const data = deflateRawSync(db);
  const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(data.length, 18); local.writeUInt32LE(db.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50); central.writeUInt16LE(8, 10);
  central.writeUInt32LE(data.length, 20); central.writeUInt32LE(db.length, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(0, 42);
  const cdOffset = 30 + name.length + data.length;
  const eocd = Buffer.alloc(22); eocd.writeUInt32LE(0x06054b50); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(46 + name.length, 12); eocd.writeUInt32LE(cdOffset, 16);
  const zip = Buffer.concat([local, name, data, central, name, eocd]);

  const out = await readZipEntry(zip.buffer.slice(zip.byteOffset, zip.byteOffset + zip.length), "library/games.db");
  assert.deepEqual(parseGamesDb(out).sort(), ["Celeste", "Hollow Knight"]);
});

test("diff: no release flood when the reference had no release data", () => {
  const a = snap({ A: { status: "Stable" }, B: { status: "Stable" } }, {});
  const b = snap({ A: { status: "Stable" }, B: { status: "Stable" } }, { A: { tag: "v1" }, B: { tag: "v2" } });
  assert.equal(diffSnapshots(a, b).length, 0);
});
