// Content script for web.whatsapp.com:
// - injects a translate control in the chat header: [AUTO→IT] [▾]
//   the first part turns translation on/off, ▾ opens per-chat settings,
// - stores per-chat settings { enabled, from: 'auto'|code, to: code },
// - shows incoming messages translated (links and mentions kept), and the
//   original on hover. Messages already in the target language, or (with a
//   fixed source) clearly in another language, are left as they are.
(() => {
  const D = globalThis.WAT_DOM;
  const S = globalThis.WAT_SEL;
  const BATCH = 12;

  /** @type {Record<string, {title: string, enabled: boolean, from: string, to: string|null}>} */
  let chats = {};
  // Defaults for chats without their own settings. New chats always start
  // with "Auto-detect" as source; to: null = browser language; engine: unset =
  // Chrome built-in AI where available, else on-device Bergamot.
  let defaults = { to: null };
  // Per engine ('bergamot' | 'google'): { sources, targets, defaultTo, uiLanguage }
  const langCache = {};
  const langErrors = {}; // engine -> { error, setup }
  const languagesFor = (engine) => langCache[engine] || null;
  let state = 'idle'; // idle | loading | error
  // The chat that `state`, `lastError` and `needsClick` belong to: an error in
  // one chat (e.g. Google) must not show up in another chat.
  let stateKey = null;
  const ownState = (key) => stateKey === key;
  // After an error, wait before retrying automatically, so a failing service
  // (e.g. Google blocking its free endpoint) is not hit on every page change.
  const RETRY_MS = 2 * 60_000;
  let retryAt = 0;
  let retryTimer = null;
  let lastError = '';
  const inFlight = new Set();
  let progress = null; // engine status from the background while waiting
  let pollTimer = null;
  const memo = new Map(); // settingsKey|html -> result from background

  const log = (...a) => console.info('[wa-translate]', ...a);

  // ---------- language names ----------
  let names = null;
  function langName(code) {
    if (code === 'auto') return 'Auto-detect';
    try {
      names ??= new Intl.DisplayNames([langCache.bergamot?.uiLanguage || langCache.google?.uiLanguage || navigator.language, 'en'], { type: 'language' });
      const n = names.of(code);
      return n ? n.charAt(0).toUpperCase() + n.slice(1) : code;
    } catch {
      return code;
    }
  }

  // ---------- Chrome built-in AI (Translator API, Chrome 138+ desktop) ----------
  // Runs in the page context (not in workers or the service worker), so this
  // engine translates here in the content script. Undefined in Firefox.
  const ChromeTranslator = globalThis.Translator;
  const CHROME_AI = typeof ChromeTranslator?.create === 'function';
  // Languages documented by Chrome; there is no API to list them yet.
  const CHROME_LANGS = ['ar', 'bg', 'bn', 'cs', 'da', 'de', 'el', 'en', 'es', 'fi', 'fr', 'he', 'hi', 'hr', 'hu', 'id', 'it',
    'ja', 'kn', 'ko', 'lt', 'mr', 'nl', 'no', 'pl', 'pt', 'ro', 'ru', 'sk', 'sl', 'sv', 'ta', 'te', 'th', 'tr', 'uk', 'vi', 'zh', 'zh-Hant'];
  const chromeTranslators = new Map(); // "from>to" -> Promise<Translator>
  let needsClick = false; // Chrome needs a click before downloading a language pack

  async function chromeTranslator(from, to) {
    const key = `${from}>${to}`;
    if (chromeTranslators.has(key)) return chromeTranslators.get(key);
    const availability = await ChromeTranslator.availability({ sourceLanguage: from, targetLanguage: to });
    if (availability === 'unavailable') throw new Error(`Chrome's built-in AI cannot translate ${langName(from)} → ${langName(to)}.`);
    // A language pack can only be downloaded right after a click.
    if (availability !== 'available' && !navigator.userActivation?.isActive) {
      const err = new Error(`Click the button to let Chrome download its ${langName(from)} → ${langName(to)} language pack.`);
      err.needsClick = true;
      throw err;
    }
    const created = ChromeTranslator.create({
      sourceLanguage: from,
      targetLanguage: to,
      monitor(m) {
        m.addEventListener('downloadprogress', (e) => {
          progress = { phase: 'downloading', pair: `${from}-${to}`, loaded: e.loaded, total: 1, fraction: true };
          renderControl();
          renderStatusLine();
        });
      },
    });
    chromeTranslators.set(key, created);
    created.catch(() => chromeTranslators.delete(key));
    return created;
  }

  const ENGINES = ['bergamot', 'google', ...(CHROME_AI ? ['chrome'] : [])];
  const engineLabel = (e) => ({ google: 'Google Translate', chrome: 'Chrome built-in AI (on-device)' }[e] || 'On-device (Bergamot)');

  async function loadLanguages(engine = 'bergamot') {
    if (langCache[engine]) return langCache[engine];
    if (engine === 'chrome') {
      if (!CHROME_AI) {
        langErrors.chrome = { error: "Chrome's built-in AI is not available in this browser (needs desktop Chrome 138 or newer).", setup: false };
        throw new Error(langErrors.chrome.error);
      }
      // Same default target as the other engines (browser UI language first).
      const base = await loadLanguages('bergamot').catch(() => null);
      const prefs = [base?.defaultTo, base?.uiLanguage, ...(navigator.languages || [navigator.language])]
        .filter(Boolean).map((l) => l.toLowerCase().split('-')[0]);
      langCache.chrome = { ok: true, sources: CHROME_LANGS, targets: CHROME_LANGS, uiLanguage: prefs[0] || 'en', defaultTo: prefs.find((l) => CHROME_LANGS.includes(l)) || 'en' };
      return langCache.chrome;
    }
    const res = await browser.runtime.sendMessage({ type: 'languages', engine }).catch((e) => ({ ok: false, error: String(e) }));
    if (!res?.ok) {
      langErrors[engine] = { error: res?.error || 'Cannot load language list', setup: !!res?.setup };
      throw new Error(langErrors[engine].error);
    }
    delete langErrors[engine];
    langCache[engine] = res;
    return res;
  }

  // ---------- storage ----------
  async function loadSettings() {
    const data = await browser.storage.local.get(['chats', 'defaults', 'enabledChats']);
    chats = data.chats || {};
    defaults = { ...defaults, ...(data.defaults || {}) };
    // Up to 0.6.0 the last chosen source language became the default for every
    // new chat (e.g. "Dutch" for an English chat). New chats now use Auto-detect.
    if ('from' in defaults) {
      delete defaults.from;
      await browser.storage.local.set({ defaults });
    }
    // Migrate v0.1 settings (NL→IT on/off per chat).
    if (data.enabledChats && !data.chats) {
      for (const [key, title] of Object.entries(data.enabledChats)) chats[key] = { title, enabled: true, from: 'auto', to: null };
      await browser.storage.local.set({ chats });
      await browser.storage.local.remove('enabledChats');
    }
  }
  browser.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.chats) chats = changes.chats.newValue || {};
    if (changes.defaults) defaults = { ...defaults, ...(changes.defaults.newValue || {}) };
    if (changes.google) { delete langCache.google; delete langErrors.google; }
    if (changes.chats || changes.defaults || changes.google) refresh();
  });

  const currentKey = () => D.getChatKey(D.getMain(document));

  /** Effective settings for a chat (stored values, else defaults). */
  // Default engine: Chrome's built-in AI where the browser has it, else Bergamot.
  // A chat's own choice, then the default set on the settings page, win.
  const engineFor = (key) => {
    const fallback = CHROME_AI ? 'chrome' : 'bergamot';
    const engine = (key && chats[key]?.engine) || defaults.engine || fallback;
    return engine === 'chrome' && !CHROME_AI ? 'bergamot' : engine; // e.g. a Chrome setting seen in Firefox
  };
  function settingsFor(key) {
    const c = (key && chats[key]) || {};
    const engine = engineFor(key);
    const to = c.to || defaults.to || languagesFor(engine)?.defaultTo || 'en';
    return { enabled: !!c.enabled, engine, from: c.from || 'auto', to };
  }
  const settingsKey = (s) => `${s.engine}:${s.from}>${s.to}`;

  async function saveChat(key, patch) {
    const main = D.getMain(document);
    const prev = chats[key] || { title: D.getChatTitle(main), enabled: false, from: null, to: null };
    chats = { ...chats, [key]: { ...prev, ...patch, title: D.getChatTitle(main) || prev.title } };
    await browser.storage.local.set({ chats });
  }

  async function toggleCurrent() {
    try {
      state = 'idle';
      lastError = '';
      const main = D.getMain(document);
      const key = D.getChatKey(main);
      log('toggle', { key, incoming: D.findIncomingTextSpans(main).length, ...D.describeRows(main) });
      if (!key) { fail('Cannot identify this chat (WhatsApp layout changed?). Run scripts/diagnose.js.'); return; }
      await loadLanguages(engineFor(key)).catch(() => {});
      await saveChat(key, { enabled: !settingsFor(key).enabled });
      refresh();
    } catch (e) {
      fail(String(e?.message || e));
    }
  }

  function fail(message, key = currentKey()) {
    stateKey = key;
    state = 'error';
    lastError = message;
    retryAt = Date.now() + RETRY_MS;
    clearTimeout(retryTimer);
    retryTimer = setTimeout(schedule, RETRY_MS + 100);
    console.error('[wa-translate]', message);
    renderControl();
  }

  // Changing a setting, or turning translation off and on, retries at once.
  function clearError(key = currentKey()) {
    if (!ownState(key)) return;
    state = 'idle';
    lastError = '';
    needsClick = false;
    retryAt = 0;
  }

  function setStatus(res, key = currentKey()) {
    if (res?.ok) { stateKey = key; state = 'idle'; lastError = ''; }
    else fail(res?.error || 'unknown error', key);
    renderControl();
  }

  // Settings changed: drop shown translations and translate again.
  function refresh() {
    clearError();
    const main = D.getMain(document);
    if (main) restoreAll(main);
    renderControl();
    renderPanel();
    schedule();
  }

  // ---------- progress ----------
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      const st = await browser.runtime.sendMessage({ type: 'status' }).catch(() => null);
      progress = st?.ok ? st : null;
      renderControl();
      renderStatusLine();
    }, 400);
  }

  function stopPolling() {
    clearInterval(pollTimer);
    pollTimer = null;
    progress = null;
    renderControl();
    renderStatusLine();
  }

  const mb = (n) => (n / 1e6).toFixed(n < 1e7 ? 1 : 0);
  const pairName = (pair) => {
    const [a, b] = String(pair || '').split('-');
    return a && b ? `${langName(a)}→${langName(b)}` : '';
  };

  /** { phase, percent|null, text } for the current engine status. */
  function describeProgress() {
    const p = progress;
    if (!p || p.phase === 'idle') return { phase: 'translating', percent: null, text: 'Translating…' };
    if (p.phase === 'downloading') {
      const percent = p.total ? Math.min(99, Math.floor((p.loaded / p.total) * 100)) : null;
      const amount = p.total && !p.fraction ? ` ${mb(p.loaded)} / ${mb(p.total)} MB` : '';
      return { phase: 'downloading', percent, text: `Downloading ${pairName(p.pair)} model (first time only)…${amount}` };
    }
    if (p.phase === 'loading') return { phase: 'loading', percent: null, text: `Loading ${pairName(p.pair)} model…` };
    return { phase: 'translating', percent: null, text: `Translating ${p.messages || ''} message${p.messages === 1 ? '' : 's'}…`.replace('  ', ' ') };
  }

  // ---------- header control ----------
  function renderControl() {
    const main = D.getMain(document);
    if (!main) return;
    const slot = D.findHeaderSlot(main);
    if (!slot) return;
    let ctl = main.querySelector('.wat-control');
    if (!ctl) {
      ctl = document.createElement('div');
      ctl.className = 'wat-control';
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'wat-toggle';
      const menu = document.createElement('button');
      menu.type = 'button';
      menu.className = 'wat-menu';
      menu.textContent = '▾';
      menu.setAttribute('aria-label', 'Translation settings');
      menu.title = 'Translation settings';
      // WhatsApp's header reacts to clicks (opens chat info): stop events here.
      for (const ev of ['pointerdown', 'mousedown', 'mouseup']) ctl.addEventListener(ev, (e) => e.stopPropagation());
      toggle.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Chrome is waiting for a click to download a language pack: this is it.
        if (needsClick && ownState(currentKey()) && settingsFor(currentKey()).enabled) {
          needsClick = false;
          state = 'idle';
          lastError = '';
          renderControl();
          scan();
          return;
        }
        toggleCurrent();
      });
      menu.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); togglePanel(ctl); });
      ctl.append(toggle, menu);
      if (slot.parent) slot.parent.insertBefore(ctl, slot.before);
      else { ctl.classList.add('wat-floating'); slot.header.appendChild(ctl); }
    }

    const chatKey = D.getChatKey(main);
    const s = settingsFor(chatKey);
    const mine = ownState(chatKey);
    const toggle = ctl.querySelector('.wat-toggle');
    // Only touch the DOM when something changed: our MutationObserver would
    // otherwise trigger a new scan, forever.
    const busy = s.enabled && mine && state === 'loading';
    const pr = busy ? describeProgress() : null;
    const label = pr?.phase === 'downloading' && pr.percent !== null
      ? `↓ ${pr.percent}%`
      : `${s.from === 'auto' ? 'Auto' : s.from.toUpperCase()}→${s.to.toUpperCase()}`; // the engine is shown in the ▾ panel
    if (toggle.textContent !== label) toggle.textContent = label;
    const phase = pr ? pr.phase : '';
    if (ctl.dataset.phase !== phase) ctl.dataset.phase = phase;
    const pct = pr?.percent !== null && pr?.percent !== undefined ? `${pr.percent}%` : '0%';
    if (ctl.style.getPropertyValue('--wat-progress') !== pct) ctl.style.setProperty('--wat-progress', pct);
    toggle.setAttribute('aria-pressed', String(s.enabled));
    ctl.dataset.on = String(s.enabled);
    // "action": Chrome is waiting for a click to download a language pack.
    const chatState = mine ? state : 'idle';
    ctl.dataset.state = chatState === 'error' ? (needsClick ? 'action' : 'error') : s.enabled ? chatState : 'idle';
    toggle.title = chatState === 'error'
      ? `Translation error: ${lastError}\n\nRetrying automatically in a few minutes. Turn translation off and on, or change a setting, to retry now.`
      : busy
        ? pr.text
        : s.enabled
          ? `Translating ${langName(s.from)} → ${langName(s.to)} with ${engineLabel(s.engine)}. Click to show originals (Alt+Shift+T)`
          : `Translate this chat: ${langName(s.from)} → ${langName(s.to)} with ${engineLabel(s.engine)} (Alt+Shift+T)`;
  }

  // ---------- settings panel ----------
  let panel = null;
  let panelAnchor = null;

  function closePanel() {
    panel?.remove();
    panel = null;
    panelAnchor = null;
  }

  async function togglePanel(anchor) {
    if (panel) { closePanel(); return; }
    panelAnchor = anchor;
    panel = document.createElement('div');
    panel.className = 'wat-panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Translation settings');
    for (const ev of ['pointerdown', 'mousedown', 'mouseup', 'click', 'keydown']) panel.addEventListener(ev, (e) => e.stopPropagation());
    document.body.appendChild(panel);
    renderPanel();
    await loadLanguages(engineFor(currentKey())).catch(() => {});
    renderPanel();
  }

  function renderStatusLine() {
    const el = panel?.querySelector('.wat-status');
    if (!el) return;
    const key = currentKey();
    const s = settingsFor(key);
    const mine = ownState(key);
    const text = mine && state === 'error' ? `Error: ${lastError}` : mine && s.enabled && state === 'loading' ? describeProgress().text : '';
    if (el.textContent !== text) el.textContent = text;
    el.hidden = !text;
  }

  function select(id, options, value, onChange) {
    const sel = document.createElement('select');
    sel.id = id;
    for (const [code, label] of options) {
      const o = document.createElement('option');
      o.value = code;
      o.textContent = label;
      sel.appendChild(o);
    }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }

  function renderPanel() {
    if (!panel) return;
    const main = D.getMain(document);
    const key = D.getChatKey(main);
    const s = settingsFor(key);
    panel.replaceChildren();

    const title = document.createElement('div');
    title.className = 'wat-panel-title';
    title.textContent = D.getChatTitle(main) || 'This chat';
    panel.appendChild(title);

    const on = document.createElement('label');
    on.className = 'wat-row';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = s.enabled;
    cb.addEventListener('change', () => key && saveChat(key, { enabled: cb.checked }));
    on.append(cb, document.createTextNode(' Translate this chat'));
    panel.appendChild(on);

    const engineSel = select('wat-engine', ENGINES.map((e) => [e, engineLabel(e)]), s.engine, (v) => {
      if (key) saveChat(key, { engine: v });
    });
    const engineRow = document.createElement('div');
    engineRow.className = 'wat-grid';
    const le = document.createElement('label');
    le.htmlFor = 'wat-engine';
    le.textContent = 'Engine';
    engineRow.append(le, engineSel);
    panel.appendChild(engineRow);

    const languages = languagesFor(s.engine);
    const langError = langErrors[s.engine];
    if (!languages && langError?.setup) {
      const p = document.createElement('div');
      p.className = 'wat-note wat-warn';
      p.textContent = langError.error;
      const open = document.createElement('button');
      open.type = 'button';
      open.className = 'wat-swap';
      open.textContent = 'Open settings';
      open.addEventListener('click', () => browser.runtime.sendMessage({ type: 'openOptions' }).catch(() => {}));
      panel.append(p, open);
    } else if (!languages) {
      const p = document.createElement('div');
      p.className = 'wat-note';
      p.textContent = langError ? `Cannot load languages: ${langError.error}` : 'Loading languages…';
      panel.appendChild(p);
      if (!langError) loadLanguages(s.engine).then(renderPanel, renderPanel);
    } else {
      const byName = (codes) => codes.map((c) => [c, langName(c)]).sort((a, b) => a[1].localeCompare(b[1]));
      const fromSel = select('wat-from', [['auto', langName('auto')], ...byName(languages.sources)], s.from, (v) => {
        if (!key) return;
        saveChat(key, { from: v }); // this chat only
      });
      const toSel = select('wat-to', byName(languages.targets), s.to, (v) => {
        if (!key) return;
        saveChat(key, { to: v });
        browser.storage.local.set({ defaults: { ...defaults, to: v } });
      });
      const swap = document.createElement('button');
      swap.type = 'button';
      swap.className = 'wat-swap';
      swap.textContent = '⇄';
      swap.title = 'Swap languages';
      swap.disabled = s.from === 'auto' || !languages.targets.includes(s.from) || !languages.sources.includes(s.to);
      swap.addEventListener('click', () => key && saveChat(key, { from: s.to, to: s.from }));

      const grid = document.createElement('div');
      grid.className = 'wat-grid';
      const l1 = document.createElement('label');
      l1.htmlFor = 'wat-from';
      l1.textContent = 'From';
      const l2 = document.createElement('label');
      l2.htmlFor = 'wat-to';
      l2.textContent = 'To';
      grid.append(l1, fromSel, swap, l2, toSel);
      panel.appendChild(grid);

      const note = document.createElement('div');
      note.className = 'wat-note';
      note.textContent = s.from === 'auto'
        ? `Each message's language is detected; messages already in ${langName(s.to)} stay as they are.`
        : `Only messages in ${langName(s.from)} are translated.`;
      panel.appendChild(note);
    }

    const statusLine = document.createElement('div');
    statusLine.className = 'wat-status';
    panel.appendChild(statusLine);
    renderStatusLine();

    const privacy = document.createElement('div');
    privacy.className = 'wat-note';
    privacy.textContent = s.engine === 'chrome'
      ? "Translation runs on this device with Chrome's built-in AI. Chrome downloads a language pack the first time a language pair is used."
      : s.engine === 'google'
      ? 'Messages in this chat are sent to Google Translate (free web service, not an official API).'
      : 'Translation runs on this device. A language model (≈20 MB download) is fetched from Mozilla the first time a language is used.';
    if (s.engine === 'google') privacy.classList.add('wat-warn');
    panel.appendChild(privacy);

    // The browser hides extension options deep in its menus: link them here.
    const settings = document.createElement('a');
    settings.href = '#';
    settings.className = 'wat-settings';
    settings.textContent = 'Extension settings';
    settings.title = 'Default engine and Google Translate permission';
    settings.addEventListener('click', (e) => {
      e.preventDefault();
      browser.runtime.sendMessage({ type: 'openOptions' }).catch(() => {});
    });
    panel.appendChild(settings);

    // Position under the control.
    const r = panelAnchor?.getBoundingClientRect();
    if (r) {
      panel.style.top = `${Math.round(r.bottom + 6)}px`;
      panel.style.left = `${Math.round(Math.max(8, Math.min(r.right - 300, window.innerWidth - 308)))}px`;
    }
  }

  document.addEventListener('click', (e) => {
    if (panel && !panel.contains(e.target) && !panelAnchor?.contains(e.target)) closePanel();
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });

  // ---------- translation ----------
  function applyResult(span, original, result, atoms, s) {
    span.setAttribute('data-wat-orig', original);
    span.setAttribute('data-wat-hidden', '');
    let tr = span.nextElementSibling;
    if (!tr || !tr.classList.contains('wat-translation')) {
      tr = document.createElement('span');
      tr.className = 'wat-translation';
      span.insertAdjacentElement('afterend', tr);
    }
    tr.replaceChildren(D.buildResult(document, result.lines, atoms));
    tr.title = `${langName(result.lang)} → ${langName(s.to)}\n\n${original}`;
  }

  function restoreAll(root) {
    root.querySelectorAll('.wat-translation').forEach((n) => n.remove());
    root.querySelectorAll('[data-wat-hidden], [data-wat-orig]').forEach((n) => {
      n.removeAttribute('data-wat-hidden');
      n.removeAttribute('data-wat-orig');
    });
  }

  // Translations whose source span was re-rendered away.
  let orphansRemoved = 0;
  function removeOrphans(root) {
    let n = 0;
    root.querySelectorAll('.wat-translation').forEach((el) => {
      const prev = el.previousElementSibling;
      if (!prev || !prev.hasAttribute('data-wat-hidden')) { el.remove(); n++; }
    });
    if (n) {
      orphansRemoved += n;
      log(`removed ${n} translation(s) after WhatsApp re-rendered their message (total ${orphansRemoved})`);
    }
  }

  async function translateChat(main, key) {
    // Recently failed: wait (unless the user changes something), see RETRY_MS.
    if (ownState(key) && state === 'error' && !needsClick && Date.now() < retryAt) return;
    await loadLanguages(engineFor(key)).catch(() => {}); // for the default target language
    const s = settingsFor(key);
    const sk = settingsKey(s);
    removeOrphans(main);

    const todo = new Map(); // memoKey -> {text, lines}
    for (const span of D.findIncomingTextSpans(main)) {
      const original = D.extractText(span).trim();
      if (!original || !/\p{L}/u.test(original)) continue;
      if (span.getAttribute('data-wat-orig') === original && span.nextElementSibling?.classList.contains('wat-translation')) continue;
      const src = D.buildSource(span);
      const mk = `${sk}|${src.lines.join('\n')}`;
      const done = memo.get(mk);
      if (done) {
        if (done.lines) applyResult(span, original, done, src.atoms, s);
        continue; // skipped messages stay as they are
      }
      if (!inFlight.has(mk)) todo.set(mk, { text: src.text, lines: src.lines });
    }
    if (!todo.size) return;

    // Newest messages first: they are at the bottom of the chat.
    const entries = [...todo.entries()].reverse();
    log(`translating ${entries.length} message(s), ${s.from} -> ${s.to} (${s.engine})`);
    let ok = false;
    if (s.engine === 'chrome') {
      ok = await translateEntriesChrome(entries, key, s, sk);
    } else {
      startPolling();
      try {
        ok = await translateEntries(entries, key, s, sk);
      } finally {
        if (!inFlight.size) stopPolling();
      }
    }
    if (ok) schedule(); // apply to the DOM as it is now (not after an error: no retry loop)
  }

  async function translateEntries(entries, key, s, sk) {
    for (let i = 0; i < entries.length; i += BATCH) {
      const chunk = entries.slice(i, i + BATCH);
      chunk.forEach(([mk]) => inFlight.add(mk));
      if (!(ownState(key) && state === 'error')) { stateKey = key; state = 'loading'; renderControl(); }
      const res = await browser.runtime.sendMessage({
        type: 'translate', chatKey: key, engine: s.engine, from: s.from, to: s.to, items: chunk.map(([, v]) => v),
      }).catch((e) => ({ ok: false, error: String(e) }));
      chunk.forEach(([mk]) => inFlight.delete(mk));
      setStatus(res, key);
      if (!res?.ok) return false;
      chunk.forEach(([mk], j) => memo.set(mk, res.results[j]));
      logSkips(res.results);
      if (settingsKey(settingsFor(key)) !== sk) return true; // settings changed meanwhile
    }
    return true;
  }

  // Why messages were left untranslated (reason and detected language only,
  // never the text): helps when "this message was not translated".
  function logSkips(results) {
    const skipped = results.filter((r) => !r.lines);
    if (!skipped.length) return;
    const counts = {};
    for (const r of skipped) { const k = `${r.reason}${r.lang ? ` (${r.lang})` : ''}`; counts[k] = (counts[k] || 0) + 1; }
    log('not translated:', Object.entries(counts).map(([k, n]) => `${n}× ${k}`).join(', '));
  }

  // Chrome built-in AI: the background detects and decides, we translate here.
  async function translateEntriesChrome(entries, key, s, sk) {
    if (!CHROME_AI) { fail("Chrome's built-in AI is not available in this browser (needs desktop Chrome 138 or newer).", key); return false; }
    const M = globalThis.WAT_MARKERS;
    entries.forEach(([mk]) => inFlight.add(mk));
    stateKey = key;
    state = 'loading';
    progress = { phase: 'translating', messages: entries.length };
    renderControl();
    try {
      const res = await browser.runtime.sendMessage({
        type: 'decide', chatKey: key, from: s.from, to: s.to, items: entries.map(([, v]) => v),
      }).catch((e) => ({ ok: false, error: String(e) }));
      if (!res?.ok) { fail(res?.error || 'Language detection failed', key); return false; }
      logSkips(res.decisions.map((d) => (d.translate ? { lines: [] } : d)));
      for (const [j, [mk, item]] of entries.entries()) {
        const d = res.decisions[j];
        if (!d.translate) { memo.set(mk, { lines: null, lang: d.lang, reason: d.reason }); continue; }
        const translator = await chromeTranslator(d.lang, s.to);
        if (progress?.phase === 'downloading') progress = { phase: 'translating', messages: entries.length - j };
        const lines = [];
        for (const line of item.lines) lines.push(await M.translateLine(line, (t) => translator.translate(t)));
        memo.set(mk, { lines, lang: d.lang });
        if (settingsKey(settingsFor(key)) !== sk) return true; // settings changed meanwhile
      }
      state = 'idle';
      lastError = '';
      return true;
    } catch (e) {
      needsClick = !!e?.needsClick;
      fail(String(e?.message || e), key);
      return false;
    } finally {
      entries.forEach(([mk]) => inFlight.delete(mk));
      progress = null;
      renderControl();
      renderStatusLine();
    }
  }

  // ---------- main loop ----------
  let timer = null;
  let lastLoggedKey;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(scan, 150);
  }

  function scan() {
    const main = D.getMain(document);
    if (!main) { closePanel(); return; }
    renderControl();
    const key = D.getChatKey(main);
    if (key !== lastLoggedKey) {
      lastLoggedKey = key;
      closePanel();
      log('chat', { key, ...settingsFor(key), incoming: D.findIncomingTextSpans(main).length, ...D.describeRows(main) });
    }
    if (settingsFor(key).enabled) translateChat(main, key).catch((e) => fail(String(e?.message || e), key));
    else if (main.querySelector('.wat-translation, [data-wat-hidden]')) restoreAll(main);
  }

  browser.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'toggle') toggleCurrent();
  });

  loadSettings().then(() => {
    new MutationObserver((records) => {
      // Ignore our own panel; everything else may be WhatsApp re-rendering.
      if (records.every((r) => panel && panel.contains(r.target))) return;
      schedule();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    loadLanguages(engineFor(currentKey())).then(() => renderControl(), () => {});
    schedule();
    log('ready');
  });

  // Debugging from the console: in Chrome DevTools pick the "WA Translate"
  // context in the console's context menu, then run WAT_DEBUG.last().
  // Reports states and lengths only, never message text.
  function describeSpan(span, s) {
    const original = D.extractText(span).trim();
    const src = D.buildSource(span);
    const mk = `${settingsKey(s)}|${src.lines.join('\n')}`;
    const done = memo.get(mk);
    return {
      letters: (original.match(/\p{L}/gu) || []).length,
      lines: src.lines.length,
      links: src.atoms.length,
      hidden: span.hasAttribute('data-wat-hidden'),
      translationShown: !!span.nextElementSibling?.classList.contains('wat-translation'),
      result: done ? (done.lines ? `translated (${done.lang})` : `skipped: ${done.reason} (${done.lang})`) : inFlight.has(mk) ? 'in flight' : 'not requested yet',
    };
  }
  globalThis.WAT_DEBUG = {
    last(n = 1) {
      const main = D.getMain(document);
      const key = D.getChatKey(main);
      const s = settingsFor(key);
      const spans = D.findIncomingTextSpans(main);
      return { settings: s, state, lastError, inFlight: inFlight.size, memo: memo.size, orphansRemoved, messages: spans.slice(-n).map((sp) => describeSpan(sp, s)) };
    },
  };

  globalThis.WAT_TEST = { scan, toggleCurrent, currentKey, settingsFor };
})();
