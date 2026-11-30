// Tiny key/value store on IndexedDB (falls back to memory if unavailable,
// e.g. Firefox private windows on old versions).
//
// IndexedDB ≠ HTTP cache: it is never evicted by "cache refresh", survives
// reloads and app restarts, and becomes eviction-proof once
// navigator.storage.persist() is granted (or the PWA is installed).

const DB_NAME = "gst";
const STORE = "kv";
let dbPromise = null;
const memory = new Map();
let useMemory = false;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { reject(e); return; }
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }).catch((e) => { console.warn("IndexedDB unavailable, using memory", e); useMemory = true; return null; });
  return dbPromise;
}

function tx(mode, fn) {
  return open().then((db) => {
    if (!db) return fn(null);
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const store = t.objectStore(STORE);
      const out = fn(store);
      t.oncomplete = () => resolve(out instanceof IDBRequest ? out.result : out);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  });
}

export async function get(key, fallback = undefined) {
  await open();
  if (useMemory) return memory.has(key) ? structuredClone(memory.get(key)) : fallback;
  const v = await tx("readonly", (s) => s.get(key));
  return v === undefined ? fallback : v;
}

export async function set(key, value) {
  await open();
  if (useMemory) { memory.set(key, structuredClone(value)); return; }
  await tx("readwrite", (s) => s.put(value, key));
}

export async function del(key) {
  await open();
  if (useMemory) { memory.delete(key); return; }
  await tx("readwrite", (s) => s.delete(key));
}

export async function getAll(keys) {
  const out = {};
  for (const k of keys) out[k] = await get(k);
  return out;
}

export function isVolatile() { return useMemory; }

/** Ask the browser not to evict our data. Returns "granted" | "denied" | "unsupported". */
export async function requestPersistence() {
  if (!navigator.storage?.persist) return "unsupported";
  try {
    if (await navigator.storage.persisted()) return "granted";
    return (await navigator.storage.persist()) ? "granted" : "denied";
  } catch { return "unsupported"; }
}

export async function persistenceState() {
  if (!navigator.storage?.persisted) return "unsupported";
  try { return (await navigator.storage.persisted()) ? "granted" : "denied"; } catch { return "unsupported"; }
}
