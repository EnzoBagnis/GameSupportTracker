// Playnite library import — runs entirely in the browser.
// Port of data.py::_parse_games_db: reads library/games.db (LiteDB/BSON)
// from a Playnite backup .zip and extracts game names.
//
// User side: Playnite ☰ → Library → Save library data → pick the .zip here.

const enc = new TextEncoder();
const FAV = enc.encode("\x08Favorite\x00");
const NAME = enc.encode("\x02Name\x00");
const URL_N = enc.encode("\x02Url\x00");
const RECENT = enc.encode("RecentActivity");
const LOOK_BACK = 80000;
const LOOK_FWD = 50000;

function indexOfBytes(hay, needle, from = 0, to = hay.length) {
  const first = needle[0];
  let i = hay.indexOf(first, from);
  while (i !== -1 && i <= to - needle.length) {
    let ok = true;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return i;
    i = hay.indexOf(first, i + 1);
  }
  return -1;
}

function lastIndexOfBytes(hay, needle, from, lowerBound) {
  const first = needle[0];
  let i = hay.lastIndexOf(first, from - needle.length);
  while (i >= lowerBound && i !== -1) {
    let ok = true;
    for (let j = 1; j < needle.length; j++) if (hay[i + j] !== needle[j]) { ok = false; break; }
    if (ok) return i;
    i = hay.lastIndexOf(first, i - 1);
  }
  return -1;
}

const dec = new TextDecoder("utf-8", { fatal: false });

function readBsonString(data, view, pos) {
  if (pos + 4 > data.length) return null;
  const n = view.getUint32(pos, true);
  if (n < 1 || n > 512) return null;
  const end = pos + 4 + n - 1;
  if (end > data.length) return null;
  const v = dec.decode(data.subarray(pos + 4, end));
  if (v.includes("\x00") || (v.match(/�/g) || []).length > 1) return null;
  return v;
}

function isSubDocName(data, valEnd) {
  const after = data.subarray(valEnd, valEnd + 20);
  return indexOfBytes(after, URL_N) !== -1 || indexOfBytes(after, RECENT) !== -1;
}

function findGameName(data, view, anchor) {
  const lower = Math.max(0, anchor - LOOK_BACK);
  let ni = anchor;
  while (true) {
    ni = lastIndexOfBytes(data, NAME, ni, lower);
    if (ni === -1) break;
    const c = readBsonString(data, view, ni + NAME.length);
    if (c) {
      const valEnd = ni + NAME.length + 4 + enc.encode(c).length;
      if (!isSubDocName(data, valEnd)) return c;
    }
  }
  const fwdEnd = Math.min(data.length, anchor + LOOK_FWD);
  ni = anchor;
  while (true) {
    ni = indexOfBytes(data, NAME, ni + 1, fwdEnd);
    if (ni === -1) break;
    const c = readBsonString(data, view, ni + NAME.length);
    if (c) {
      const valEnd = ni + NAME.length + 4 + enc.encode(c).length;
      if (!isSubDocName(data, valEnd)) return c;
    }
  }
  return null;
}

export function parseGamesDb(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const seen = new Set();
  let pos = 0;
  while (true) {
    const fi = indexOfBytes(data, FAV, pos);
    if (fi === -1) break;
    pos = fi + 1;
    const name = findGameName(data, view, fi);
    if (name) seen.add(name);
  }
  return [...seen];
}

/** Extract one entry from a zip (ArrayBuffer) using the browser's inflater. */
export async function readZipEntry(buffer, wanted) {
  const data = new Uint8Array(buffer);
  const view = new DataView(buffer);
  let eocd = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("not a zip file");
  const count = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const td = new TextDecoder();
  for (let i = 0; i < count; i++) {
    const method = view.getUint16(p + 10, true);
    const csize = view.getUint32(p + 20, true);
    const nlen = view.getUint16(p + 28, true), xlen = view.getUint16(p + 30, true), clen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = td.decode(data.subarray(p + 46, p + 46 + nlen)).replace(/\\/g, "/");
    if (name.toLowerCase() === wanted.toLowerCase()) {
      const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const raw = data.subarray(start, start + csize);
      if (method === 0) return raw;
      if (method !== 8) throw new Error(`unsupported zip method ${method}`);
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    }
    p += 46 + nlen + xlen + clen;
  }
  throw new Error(`${wanted} not found in zip`);
}

export async function loadPlayniteBackup(file) {
  const db = await readZipEntry(await file.arrayBuffer(), "library/games.db");
  return parseGamesDb(db);
}
