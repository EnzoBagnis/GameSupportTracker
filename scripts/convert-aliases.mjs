#!/usr/bin/env node
// aliases.xlsx (A: Sheet Name, B: Aliases comma-separated) → site/data/aliases.json
//   node scripts/convert-aliases.mjs [path/to/aliases.xlsx]
// Zero dependencies: tiny zip reader + regex over the sheet XML.

import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { baseName } from "../site/js/matching.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const src = process.argv[2] || path.join(ROOT, "aliases.xlsx");
const out = path.join(ROOT, "site", "data", "aliases.json");

function unzip(buf) {
  const files = {};
  const eocd = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28), xlen = buf.readUInt16LE(p + 30), clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nlen);
    const dataStart = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const raw = buf.subarray(dataStart, dataStart + csize);
    files[name] = method === 8 ? inflateRawSync(raw) : raw;
    p += 46 + nlen + xlen + clen;
  }
  return files;
}

const xmlText = (s) => s.replace(/<[^>]+>/g, "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

const files = unzip(readFileSync(src));
const shared = [...(files["xl/sharedStrings.xml"]?.toString("utf8") || "").matchAll(/<si>([\s\S]*?)<\/si>/g)]
  .map((m) => xmlText(m[1]));
const sheetName = Object.keys(files).filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/.test(f)).sort()[0];
const sheet = files[sheetName].toString("utf8");

const rows = {};
for (const [, attrs, inner] of sheet.matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
  const ref = attrs.match(/r="([A-Z]+)(\d+)"/);
  if (!ref || !inner) continue;
  const type = (attrs.match(/t="(\w+)"/) || [])[1];
  let val;
  if (type === "s") val = shared[Number(xmlText((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || ""))];
  else if (type === "inlineStr") val = xmlText(inner);
  else val = xmlText((inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1] || "");
  (rows[ref[2]] ||= {})[ref[1]] = val;
}

const aliases = {};
for (const [r, cols] of Object.entries(rows)) {
  if (r === "1" || !cols.A) continue;
  const sheetBase = baseName(cols.A);
  const set = new Set([sheetBase]);
  for (const a of (cols.B || cols.A).split(",")) {
    const b = baseName(a.trim());
    if (b) set.add(b);
  }
  aliases[sheetBase] = [...set];
}
writeFileSync(out, JSON.stringify(aliases));
console.log(`✓ ${Object.keys(aliases).length} alias rows → ${path.relative(ROOT, out)}`);
