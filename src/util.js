import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { USER_AGENT } from './config.js';
export * from './helpers.js';

export const storageReady = Promise.resolve();

export const DATA_DIR = path.resolve('data');
const CACHE_DIR = path.join(DATA_DIR, 'cache');
fs.mkdirSync(CACHE_DIR, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// fetch with timeout + retries + optional disk cache (ttl in minutes).
export async function getText(url, { timeoutMs = 90000, retries = 2, ttlMin = 0, headers = {} } = {}) {
  const key = crypto.createHash('sha1').update(url).digest('hex');
  const file = path.join(CACHE_DIR, key);
  if (ttlMin > 0 && fs.existsSync(file)) {
    const age = (Date.now() - fs.statSync(file).mtimeMs) / 60000;
    if (age < ttlMin) return fs.readFileSync(file, 'utf8');
  }
  let lastErr;
  for (let i = 0; i <= retries; i++) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), timeoutMs);
      const res = await fetch(url, {
        signal: ctrl.signal,
        headers: { 'User-Agent': USER_AGENT, Accept: 'application/json, text/csv, */*', ...headers },
      });
      const body = await res.text();
      clearTimeout(t);
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url.slice(0, 120)}`);
      if (ttlMin > 0) fs.writeFileSync(file, body);
      return body;
    } catch (e) {
      lastErr = e;
      await sleep(1500 * (i + 1));
    }
  }
  // Serve stale cache rather than nothing when an upstream is down.
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
  throw lastErr;
}

export async function getJSON(url, opts) {
  const txt = await getText(url, opts);
  return JSON.parse(txt);
}

export function readJSONFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
export function writeJSONFile(file, obj) {
  fs.writeFileSync(file + '.tmp', JSON.stringify(obj, null, 1));
  fs.renameSync(file + '.tmp', file);
}

export const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
