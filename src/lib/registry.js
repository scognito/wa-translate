// Mozilla's public registry of Firefox Translations models, and on-demand
// model download with integrity check and local caching. Only model files are
// downloaded; message text never leaves the device.

export const REGISTRY_URL = 'https://storage.googleapis.com/moz-fx-translations-data--303e-prod-translations-data/db/models.json';
const REGISTRY_TTL_MS = 7 * 24 * 3600 * 1000;
const CACHE_NAME = 'wat-models-v1';
const REGISTRY_CACHE = 'wat-registry-v1';
// Smaller first: faster to download and to run.
const ARCH_ORDER = ['tiny', 'base-memory', 'base'];

import { setStatus } from './status.js';

const log = (...a) => console.info('[wa-translate:bg]', ...a);

/** "nl-en" -> ["nl", "en"]; keys with regional parts are skipped. */
const parsePair = (key) => { const p = key.split('-'); return p.length === 2 ? p : null; };

/** Primary language subtag: "it-IT" -> "it". */
export const primary = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];

function pickEntry(entries) {
  const released = entries.filter((e) => e.releaseStatus === 'Release');
  const pool = released.length ? released : entries;
  const rank = (e) => { const i = ARCH_ORDER.indexOf(e.architecture); return i < 0 ? 99 : i; };
  return [...pool].sort((a, b) => rank(a) - rank(b))[0];
}

let registryPromise = null;

// The registry JSON is kept in Cache Storage (works in every extension
// context, including Chrome's offscreen document) and refreshed weekly.
async function cachedRegistry() {
  try {
    const cache = await globalThis.caches?.open(REGISTRY_CACHE);
    const hit = await cache?.match(REGISTRY_URL);
    if (!hit) return null;
    return { fetchedAt: Number(hit.headers.get('x-fetched-at')) || 0, data: await hit.json(), cache };
  } catch {
    return null;
  }
}

async function storeRegistry(data) {
  try {
    const cache = await globalThis.caches?.open(REGISTRY_CACHE);
    await cache?.put(REGISTRY_URL, new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json', 'x-fetched-at': String(Date.now()) } }));
  } catch (e) {
    console.warn('[wa-translate:bg] cannot cache model registry', e);
  }
}

/**
 * Returns { baseUrl, pairs: Map<"from-to", entry> }. Uses the cached copy for
 * a week and falls back to a stale copy when the network is unavailable.
 */
export function getRegistry() {
  registryPromise ??= (async () => {
    const cached = await cachedRegistry();
    let raw = cached?.data;
    if (!raw || Date.now() - cached.fetchedAt > REGISTRY_TTL_MS) {
      try {
        const res = await fetch(REGISTRY_URL, { credentials: 'omit', cache: 'no-cache' });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        raw = await res.json();
        await storeRegistry(raw);
        log('model registry updated');
      } catch (e) {
        if (!raw) throw new Error(`Cannot download the model list from Mozilla: ${e.message}`);
        console.warn('[wa-translate:bg] registry download failed, using cached copy', e);
      }
    }
    const pairs = new Map();
    for (const [key, entries] of Object.entries(raw?.models || {})) {
      if (Array.isArray(entries) && entries.length) pairs.set(key, pickEntry(entries));
    }
    return { baseUrl: String(raw?.baseUrl || '').replace(/\/$/, ''), pairs };
  })().catch((e) => { registryPromise = null; throw e; });
  return registryPromise;
}

/** Languages usable as source (X->en exists) and as target (en->X exists). */
export async function getLanguages() {
  const { pairs } = await getRegistry();
  const sources = new Set(['en']);
  const targets = new Set(['en']);
  for (const key of pairs.keys()) {
    const p = parsePair(key);
    if (!p) continue;
    const [from, to] = p;
    if (to === 'en') sources.add(from);
    if (from === 'en') targets.add(to);
  }
  return { sources: [...sources].sort(), targets: [...targets].sort() };
}

export async function canTranslate(from, to) {
  if (from === to) return false;
  const { pairs } = await getRegistry();
  if (pairs.has(`${from}-${to}`)) return true;
  return (from === 'en' || pairs.has(`${from}-en`)) && (to === 'en' || pairs.has(`en-${to}`));
}

// ---------- model files ----------

async function sha256Hex(buf) {
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const filePath = (file) => (typeof file === 'string' ? file : file?.path);

async function gunzipIfNeeded(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b[0] !== 0x1f || b[1] !== 0x8b) return buf; // already decompressed (e.g. by the server)
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).arrayBuffer();
}

// Cache Storage is optional: any error there is logged and ignored.
async function cacheGet(cache, url) {
  try { return (await cache?.match(url)) || null; } catch (e) { console.warn('[wa-translate:bg] cache read failed', e); return null; }
}
async function cachePut(cache, url, buf) {
  try { await cache?.put(url, new Response(buf)); } catch (e) { console.warn('[wa-translate:bg] cache write failed', e); }
}

/** Download (or read from cache) one registry file, decompressed. */
// Reads a response body while reporting progress (total from Content-Length).
async function readWithProgress(res, onProgress) {
  const total = Number(res.headers.get('content-length')) || 0;
  if (!res.body?.getReader) { const b = await res.arrayBuffer(); onProgress(b.byteLength, total); return b; }
  const reader = res.body.getReader();
  const chunks = [];
  let loaded = 0;
  let lastReport = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    if (loaded - lastReport > 256 * 1024) { lastReport = loaded; onProgress(loaded, total); }
  }
  onProgress(loaded, total);
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.byteLength; }
  return out.buffer;
}

async function getFile(baseUrl, file, cache, onProgress = () => {}) {
  const path = filePath(file);
  if (!path) throw new Error('registry entry without file path');
  const name = path.split('/').pop();
  const url = `${baseUrl}/${path}`;
  const hit = await cacheGet(cache, url);
  if (hit) { log(`cached ${name}`); return hit.arrayBuffer(); }

  log(`downloading ${name}`);
  let buf;
  try {
    const res = await fetch(url, { credentials: 'omit' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    buf = await readWithProgress(res, onProgress);
  } catch (e) {
    throw new Error(`download of ${name} failed: ${e.name}: ${e.message}`);
  }
  try {
    buf = await gunzipIfNeeded(buf);
  } catch (e) {
    throw new Error(`unpacking ${name} failed: ${e.name}: ${e.message}`);
  }
  const hash = typeof file === 'object' ? file.uncompressedHash : null;
  if (hash) {
    const got = await sha256Hex(buf);
    if (got !== hash) throw new Error(`checksum mismatch for ${name}`);
  }
  log(`downloaded ${name} (${(buf.byteLength / 1e6).toFixed(1)} MB)`);
  await cachePut(cache, url, buf);
  return buf;
}

/** { model, shortlist, vocabs } for a direct pair, from the cache or downloaded. */
export async function loadModelFiles(from, to) {
  const { baseUrl, pairs } = await getRegistry();

  const entry = pairs.get(`${from}-${to}`);
  if (!entry?.files) throw new Error(`No model for ${from}-${to}`);
  const f = entry.files;
  // Cache Storage keeps downloaded models across restarts; without it we
  // still work, but download again after each browser start.
  let cache = null;
  try { cache = await globalThis.caches?.open(CACHE_NAME); } catch (e) { console.warn('[wa-translate:bg] no model cache', e); }
  const vocabFiles = f.vocab ? [f.vocab] : [f.srcVocab, f.trgVocab].filter(Boolean);
  if (!vocabFiles.length) throw new Error(`Model ${from}-${to} has no vocabulary`);
  log(`model ${from}-${to}: ${entry.architecture} (${entry.releaseStatus ?? 'unreleased'})`);
  // One file at a time: gentler on memory and easier to follow in the log.
  const files = [f.model, f.lexicalShortlist, ...vocabFiles];
  const bufs = [];
  const pair = `${from}-${to}`;
  for (const [i, file] of files.entries()) {
    try {
      // The model file is ~85% of the bytes, so its progress is what we show.
      const onProgress = i === 0
        ? (loaded, total) => setStatus({ phase: 'downloading', pair, file: filePath(file).split('/').pop(), loaded, total })
        : () => setStatus({ phase: 'downloading', pair, file: filePath(file).split('/').pop(), loaded: 0, total: 0 });
      bufs.push(await getFile(baseUrl, file, cache, onProgress));
    } catch (e) {
      throw new Error(`Model ${from}-${to}: ${e.message}`);
    }
  }
  const [model, shortlist, ...vocabs] = bufs;
  return { model, shortlist, vocabs };
}
/** All direct pairs, for Bergamot's pivot search. */
export async function registryPairs() {
  const { pairs } = await getRegistry();
  return [...pairs.keys()].map(parsePair).filter(Boolean).map(([from, to]) => ({ from, to }));
}
