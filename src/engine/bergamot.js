// On-device translation engine: Bergamot (WASM, in a Web Worker) with
// Mozilla's Firefox Translations models. Runs where Web Workers are allowed:
// the Firefox background page, or Chrome's offscreen document.
import { BatchTranslator, TranslatorBacking } from '../vendor/bergamot/translator.js';
import { canTranslate, getLanguages, loadModelFiles, registryPairs } from '../lib/registry.js';
import { setStatus, status } from '../lib/status.js';
import { log, step } from '../lib/step.js';

// The WASM engine has a fixed memory ceiling and its memory never shrinks.
// Each model takes 30-45 MB, so at most MAX_MODELS stay loaded and the engine
// is restarted (freeing everything) when a different language pair is needed.
const MAX_MODELS = 4;
// First use of a language pair may download ~2 x 40 MB.
const TIMEOUT_MS = 5 * 60_000;
const CACHE_MAX = 3000;

const isOutOfMemory = (e) => /Aborted\(\)|allocate memory|out of memory/i.test(String(e?.message || e));

export function createBergamotEngine() {
  const loadedModels = new Set(); // "from-to" models in the current engine
  let active = 0; // translations running on the current engine
  let generation = 0; // bumped on every engine start
  let idleWaiters = [];
  let translator = null;
  // Bergamot reports worker start-up failures only through `onerror` and then
  // leaves requests waiting forever. We turn that into rejected requests.
  const waiting = new Set();

  class Backing extends TranslatorBacking {
    async loadModelRegistery() { return registryPairs(); }

    async loadTranslationModel({ from, to }) {
      log(`need model ${from}-${to}`);
      loadedModels.add(`${from}-${to}`);
      setStatus({ phase: 'loading', pair: `${from}-${to}`, file: null, loaded: 0, total: 0 });
      const { model, shortlist, vocabs } = await step(`load model ${from}-${to}`, () => loadModelFiles(from, to));
      // Files are in memory; the engine now prepares the model.
      setStatus({ phase: 'loading', pair: `${from}-${to}`, file: null, loaded: 0, total: 0 });
      log(`model ${from}-${to} ready`, { model: model.byteLength, shortlist: shortlist.byteLength, vocabs: vocabs.map((v) => v.byteLength) });
      return { model, shortlist, vocabs, config: {} };
    }
  }

  function stopEngine() {
    const old = translator;
    translator = null; // next request starts a fresh engine
    loadedModels.clear();
    Promise.resolve().then(() => old?.delete()).catch(() => {});
  }

  function onFatal(err) {
    console.error('[wa-translate:bg] engine error', err);
    const error = err instanceof Error ? err : new Error(String(err?.message || err));
    for (const reject of [...waiting]) reject(error);
    waiting.clear();
    stopEngine();
  }

  function getTranslator() {
    if (!translator) {
      generation++;
      log('starting Bergamot engine');
      // Posted to the worker: plain data only. Error handlers set separately.
      const options = { workers: 1, batchSize: 8, cacheSize: 1 << 14, pivotLanguage: 'en' };
      const backing = new Backing(options);
      backing.onerror = onFatal;
      translator = new BatchTranslator(options, backing);
      translator.onerror = onFatal;
    }
    return translator;
  }

  const whenIdle = () => (active === 0 ? Promise.resolve() : new Promise((r) => idleWaiters.push(r)));

  // Models a pair needs: direct, or via English.
  async function modelsFor(from, to) {
    const pairs = new Set((await registryPairs()).map((p) => `${p.from}-${p.to}`));
    if (pairs.has(`${from}-${to}`)) return [`${from}-${to}`];
    return [from !== 'en' && `${from}-en`, to !== 'en' && `en-${to}`].filter(Boolean);
  }

  // Serialised so two requests do not restart the engine at the same time.
  let capacityLock = Promise.resolve();
  function ensureCapacity(from, to) {
    const run = capacityLock.then(async () => {
      const needed = await modelsFor(from, to);
      const missing = needed.filter((m) => !loadedModels.has(m));
      if (!missing.length || loadedModels.size + missing.length <= MAX_MODELS) return;
      await whenIdle();
      log(`restarting engine to free memory (had ${[...loadedModels].join(', ')}; need ${needed.join(', ')})`);
      stopEngine();
    });
    capacityLock = run.catch(() => {});
    return run;
  }

  function translateOnce(from, to, html) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => fail(new Error(`Translation timed out after ${TIMEOUT_MS / 1000}s`)), TIMEOUT_MS);
      const fail = (e) => { clearTimeout(timer); waiting.delete(fail); reject(e); };
      waiting.add(fail);
      step(`translate ${from}->${to}`, () => getTranslator().translate({ from, to, text: html, html: true })).then(
        (r) => {
          clearTimeout(timer);
          waiting.delete(fail);
          if (status.phase !== 'idle') setStatus({ phase: 'idle', pair: null, file: null, loaded: 0, total: 0 });
          resolve(r.target.text);
        },
        fail,
      );
    });
  }

  async function translateLine(from, to, html) {
    await ensureCapacity(from, to);
    active++;
    try {
      return await translateOnce(from, to, html);
    } catch (e) {
      if (!isOutOfMemory(e)) throw e;
      const failedGeneration = generation;
      log('engine ran out of memory: restarting it and retrying');
      active--;
      await whenIdle();
      // Several requests may fail together: only the first restarts the engine.
      if (translator && generation === failedGeneration) stopEngine();
      active++;
      return await translateOnce(from, to, html);
    } finally {
      active--;
      if (active === 0) { const w = idleWaiters; idleWaiters = []; w.forEach((r) => r()); }
    }
  }

  // LRU cache: "from>to|html" -> translated html.
  const cache = new Map();

  return {
    /** Translates one line of our HTML (links/mentions as placeholders). */
    async translate(from, to, html) {
      if (!/\p{L}/u.test(html.replace(/<[^>]*>/g, ''))) return html; // nothing to translate
      const key = `${from}>${to}|${html}`;
      if (cache.has(key)) { const v = cache.get(key); cache.delete(key); cache.set(key, v); return v; }
      const out = await translateLine(from, to, html);
      cache.set(key, out);
      if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value);
      return out;
    },
    canTranslate: (from, to) => canTranslate(from, to),
    languages: () => getLanguages(),
    status: () => ({ ...status }),
  };
}
