// Browser replacement for src/util.js (same exports). Storage = IndexedDB; HTTP cache = IndexedDB.
export * from '../helpers.js';

export const DATA_DIR = 'data';
export const log = (...a) => console.log('[lead-radar]', ...a);

const DB_NAME = 'lead-radar', FILES = 'files', HTTP = 'http';
const files = new Map();
let db = null;

function openDB() {
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(FILES);
        req.result.createObjectStore(HTTP);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch { resolve(null); }
  });
}
const tx = (store, mode, fn) => new Promise((resolve) => {
  if (!db) return resolve(undefined);
  try {
    const t = db.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r?.result);
    t.onerror = t.onabort = () => resolve(undefined);
  } catch { resolve(undefined); }
});

// Saved app files (state, lead pipeline, parcel store) are loaded into memory once at start-up.
export const storageReady = (async () => {
  db = await openDB();
  if (!db) { log('IndexedDB unavailable — data will not persist between visits'); return; }
  await new Promise((resolve) => {
    const t = db.transaction(FILES, 'readonly');
    const cur = t.objectStore(FILES).openCursor();
    cur.onsuccess = () => { const c = cur.result; if (c) { files.set(c.key, c.value); c.continue(); } };
    t.oncomplete = t.onerror = () => resolve();
  });
})();

export function readJSONFile(file, fallback) { return files.has(file) ? files.get(file) : fallback; }

const pending = new Map();
export function writeJSONFile(file, obj) {
  files.set(file, obj);
  // Debounced: large objects (state ~ several MB) are written at most every 2 s.
  clearTimeout(pending.get(file));
  pending.set(file, setTimeout(() => tx(FILES, 'readwrite', (s) => s.put(JSON.parse(JSON.stringify(obj)), file)), 2000));
}

const mem = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function getText(url, { timeoutMs = 60000, retries = 2, ttlMin = 0, headers = {} } = {}) {
  const cached = mem.get(url) || (ttlMin > 0 ? await tx(HTTP, 'readonly', (s) => s.get(url)) : undefined);
  if (cached && ttlMin > 0 && (Date.now() - cached.t) / 60000 < ttlMin) return cached.body;
  // Browsers forbid User-Agent; only CORS-safelisted headers are kept so no preflight is needed.
  const safe = {};
  if (headers.Accept) safe.Accept = headers.Accept;
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(url, { signal: ctrl.signal, headers: safe });
      const body = await res.text();
      clearTimeout(timer);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (ttlMin > 0) {
        const rec = { t: Date.now(), body };
        mem.set(url, rec);
        tx(HTTP, 'readwrite', (s) => s.put(rec, url));
      }
      return body;
    } catch (e) {
      lastErr = e;
      if (i < retries) await sleep(1200 * (i + 1));
    }
  }
  if (cached) return cached.body; // stale beats nothing
  throw lastErr;
}

export async function getJSON(url, opts) { return JSON.parse(await getText(url, opts)); }

/** Wipe cached HTTP responses (keeps lead statuses). */
export async function clearHttpCache() { mem.clear(); await tx(HTTP, 'readwrite', (s) => s.clear()); }
