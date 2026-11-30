#!/usr/bin/env node
// Local static server for development: npm run serve → http://localhost:8080
// (Service workers need http://localhost or https — opening index.html as a file won't work.)
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.join(path.dirname(path.dirname(fileURLToPath(import.meta.url))), "site");
const PORT = Number(process.env.PORT || 8080);
const BUILD = `dev-${Date.now()}`;
const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml",
};

createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  let p = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname)));
  if (!p.startsWith(ROOT)) { res.writeHead(403).end(); return; }
  if (url.pathname.endsWith("/")) p = path.join(p, "index.html");
  try {
    let body = await readFile(p);
    // same substitution as the deploy workflow, so ?sw testing gets a fresh cache per server start
    if (p.endsWith("sw.js")) body = body.toString().replaceAll("__BUILD__", BUILD);
    res.writeHead(200, { "Content-Type": TYPES[path.extname(p)] || "application/octet-stream", "Cache-Control": "no-cache" });
    res.end(body);
  } catch {
    res.writeHead(404).end("Not found");
  }
}).listen(PORT, () => console.log(`GST → http://localhost:${PORT}`));
