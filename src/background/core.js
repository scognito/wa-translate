// Background logic shared by Firefox and Chrome: language detection, routing
// to the on-device engine or Google, progress status, settings helpers.
//
// startBackground({ api, engine })
//   api:    the WebExtension namespace (browser in Firefox, chrome in Chrome)
//   engine: { translate(from, to, html), canTranslate(from, to), languages(), status() }
//           methods may be sync or async (in Chrome they run in another page)
import { ChatHints, decide, normaliseDetection } from '../lib/decide.js';
import { GOOGLE_LANGUAGES, GOOGLE_ORIGIN, GoogleError, translateMessage, translateMessages } from '../lib/google.js';
import { log, step } from '../lib/step.js';

const primary = (code) => String(code || '').toLowerCase().split(/[-_]/)[0];
const CACHE_MAX = 3000;
const HANDLED = new Set(['translate', 'decide', 'status', 'languages', 'openOptions']);

export function startBackground({ api, engine }) {
  const hints = new ChatHints();
  let pendingMessages = 0;

  // ---------- detection ----------
  async function detect(text) {
    if (!/\p{L}{2}/u.test(text)) return { reliable: false, lang: null };
    try {
      return normaliseDetection(await api.i18n.detectLanguage(text), primary, text);
    } catch {
      return { reliable: false, lang: null };
    }
  }

  // "OS language": extensions cannot read it directly, so use the browser's UI
  // language, then the user's preferred web languages.
  const preferredLanguages = () => [api.i18n.getUILanguage(), ...(globalThis.navigator?.languages || [])].map(primary).filter(Boolean);

  // ---------- Google engine ----------
  // Free web endpoint, no key. Allowed only after the user grants the optional
  // host permission on the settings page.
  async function googleReady() {
    const allowed = await api.permissions.contains({ origins: [GOOGLE_ORIGIN] }).catch(() => false);
    return allowed
      ? { ok: true }
      : { ok: false, error: 'Google Translate is not allowed yet: click "Allow Google Translate" in the extension settings.' };
  }

  const googleCache = new Map(); // "g:from>to|lines" -> { lines, detected }

  async function translateWithGoogle(items, decisions, { from, to }) {
    const ready = await googleReady();
    if (!ready.ok) throw new GoogleError(ready.error);
    const toPrimary = primary(to);
    const results = new Array(items.length);
    const byLang = new Map(); // known source language -> jobs, sent in batches
    const unknown = []; // language unknown: one request each, Google detects
    items.forEach((it, i) => {
      const d = decisions[i];
      const job = { i, lines: it.lines };
      if (d.translate) {
        job.lang = d.lang;
        job.key = `g:${d.lang}>${to}|${it.lines.join('\n')}`;
        if (!byLang.has(d.lang)) byLang.set(d.lang, []);
        byLang.get(d.lang).push(job);
      } else if (from === 'auto' && d.reason === 'undetected') {
        job.key = `g:auto>${to}|${it.lines.join('\n')}`;
        unknown.push(job);
      } else {
        results[i] = { lines: null, lang: d.lang, reason: d.reason };
      }
    });

    const missing = (jobs) => jobs.filter((j) => !googleCache.has(j.key));
    const store = (key, value) => {
      googleCache.set(key, value);
      while (googleCache.size > CACHE_MAX) googleCache.delete(googleCache.keys().next().value);
    };

    // One batch per language: a few requests instead of one per message.
    const groups = [...byLang.entries()].map(([lang, jobs]) => [lang, missing(jobs)]).filter(([, jobs]) => jobs.length);
    const todoUnknown = missing(unknown);
    if (groups.length || todoUnknown.length) {
      log(`google: ${groups.map(([l, j]) => `${j.length}× ${l}`).join(', ')}${todoUnknown.length ? `${groups.length ? ', ' : ''}${todoUnknown.length}× auto` : ''}`);
    }
    for (const [lang, jobs] of groups) {
      const out = await translateMessages(jobs.map((j) => j.lines), lang, to);
      jobs.forEach((j, k) => store(j.key, out[k]));
    }
    for (const j of todoUnknown) store(j.key, await translateMessage(j.lines, null, to));

    for (const j of [...byLang.values()].flat()) results[j.i] = { lines: googleCache.get(j.key).lines, lang: j.lang };
    for (const j of unknown) {
      const hit = googleCache.get(j.key);
      const lang = primary(hit.detected) || null;
      // Google found the message is already in the target language.
      results[j.i] = lang === toPrimary ? { lines: null, lang, reason: 'already-target' } : { lines: hit.lines, lang };
    }
    return results;
  }

  // ---------- translate ----------
  /**
   * items: [{ text: plain text for detection, lines: [html, ...] }]
   * returns: [{ lines: [html]|null, lang, reason? }]
   */
  async function handleTranslate({ items, from, to, chatKey, engine: engineName = 'bergamot' }) {
    const detected = await step('detect language', () => Promise.all(items.map((it) => detect(it.text))));
    // Learn this chat's language from clear messages before judging short ones.
    detected.forEach((d) => d.reliable && hints.add(chatKey, d.lang));
    const hint = hints.get(chatKey);
    const decisions = items.map((_, i) => decide(detected[i], { from, to, hint }));

    if (engineName === 'google') {
      return step('google translate', () => translateWithGoogle(items, decisions, { from, to }));
    }

    return Promise.all(items.map(async (it, i) => {
      const d = decisions[i];
      if (!d.translate) return { lines: null, lang: d.lang, reason: d.reason };
      if (!(await step('model registry', () => engine.canTranslate(d.lang, to)))) return { lines: null, lang: d.lang, reason: 'unsupported' };
      const lines = await Promise.all(it.lines.map((l) => engine.translate(d.lang, to, l)));
      return { lines, lang: d.lang };
    }));
  }

  /** Detection + decision only, for engines that run in the page (Chrome AI). */
  async function handleDecide({ items, from, to, chatKey }) {
    const detected = await Promise.all(items.map((it) => detect(it.text)));
    detected.forEach((d) => d.reliable && hints.add(chatKey, d.lang));
    const hint = hints.get(chatKey);
    return items.map((_, i) => decide(detected[i], { from, to, hint }));
  }

  // ---------- messages ----------
  async function handle(msg) {
    if (msg?.type === 'decide' && Array.isArray(msg.items)) {
      return { ok: true, decisions: await handleDecide(msg) };
    }
    if (msg?.type === 'translate' && Array.isArray(msg.items)) {
      log(`translate request: ${msg.items.length} message(s), ${msg.from} -> ${msg.to} (${msg.engine || 'bergamot'})`);
      pendingMessages += msg.items.length;
      try {
        const results = await handleTranslate(msg);
        log('done', results.map((r) => (r.lines ? r.lang : `skip:${r.reason}`)).join(' '));
        return { ok: true, results };
      } catch (err) {
        console.error('[wa-translate:bg] translate failed:', err?.message, err?.cause || err, err?.cause?.stack || err?.stack);
        // Google errors are already written for the user.
        const cause = err?.cause instanceof GoogleError ? err.cause : err instanceof GoogleError ? err : null;
        return { ok: false, error: cause ? cause.message : `${err?.name || 'Error'}: ${err?.message || err}`, setup: !!cause };
      } finally {
        pendingMessages -= msg.items.length;
      }
    }
    if (msg?.type === 'status') {
      const s = await Promise.resolve(engine.status()).catch(() => ({ phase: 'idle' }));
      const phase = s.phase && s.phase !== 'idle' ? s.phase : pendingMessages ? 'translating' : 'idle';
      return { ok: true, ...s, phase, messages: pendingMessages };
    }
    if (msg?.type === 'languages' && msg.engine === 'google') {
      const ready = await googleReady();
      if (!ready.ok) return { ok: false, error: ready.error, setup: true };
      const prefs = preferredLanguages();
      const defaultTo = prefs.map((p) => GOOGLE_LANGUAGES.find((l) => primary(l) === p)).find(Boolean) || 'en';
      return { ok: true, sources: GOOGLE_LANGUAGES, targets: GOOGLE_LANGUAGES, uiLanguage: prefs[0] || 'en', defaultTo };
    }
    if (msg?.type === 'languages') {
      try {
        const { sources, targets } = await engine.languages();
        const prefs = preferredLanguages();
        return { ok: true, sources, targets, uiLanguage: prefs[0] || 'en', defaultTo: prefs.find((l) => targets.includes(l)) || 'en' };
      } catch (e) {
        return { ok: false, error: String(e?.message || e) };
      }
    }
    if (msg?.type === 'openOptions') {
      await api.runtime.openOptionsPage();
      return { ok: true };
    }
    return undefined; // not ours
  }

  // sendResponse + `return true` works in both Firefox and Chrome (Chrome does
  // not accept a returned Promise).
  api.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    // Messages for the offscreen document carry a `target`; ignore them.
    if (msg?.target || !HANDLED.has(msg?.type)) return false;
    handle(msg).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e?.message || e) }));
    return true;
  });

  api.commands.onCommand.addListener(async (command) => {
    if (command !== 'toggle-translation') return;
    // No "tabs" permission needed: if the active tab is not WhatsApp, there is
    // no content script and sendMessage simply fails.
    const [tab] = await api.tabs.query({ active: true, currentWindow: true });
    if (tab) api.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
  });

  return { handle };
}
