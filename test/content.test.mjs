// Runs the real content scripts against a mock WhatsApp page in jsdom, with a
// fake `browser` API. The fake background "translates" by prefixing "[IT] "
// to each line (keeping placeholders) and skips text containing "Ciao".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = 'title:Vrienden NL';

function setup(initialStore = {}, { translateDelay = 0, statusSeq = [] } = {}) {
  const dom = new JSDOM(read('./mock-whatsapp.html'), { runScripts: 'outside-only', pretendToBeVisual: true });
  const { window } = dom;
  const store = structuredClone(initialStore);
  const sent = [];
  const listeners = { storage: [], message: [] };
  window.browser = {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, store[k] === undefined ? undefined : structuredClone(store[k])])),
        set: async (obj) => {
          Object.assign(store, structuredClone(obj));
          const changes = Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, { newValue: structuredClone(v) }]));
          listeners.storage.forEach((l) => l(changes, 'local'));
        },
        remove: async (k) => { delete store[k]; },
      },
      onChanged: { addListener: (l) => listeners.storage.push(l) },
    },
    runtime: {
      sendMessage: async (msg) => {
        sent.push(msg);
        if (msg.type === 'languages' && msg.engine === 'google') {
          return store.google?.allowed
            ? { ok: true, sources: ['en', 'nl', 'de', 'zh-CN'], targets: ['en', 'it', 'de', 'zh-CN'], uiLanguage: 'it', defaultTo: 'it' }
            : { ok: false, setup: true, error: 'Google Translate is not allowed yet: click "Allow Google Translate" in the extension settings.' };
        }
        if (msg.type === 'languages') return { ok: true, sources: ['en', 'nl', 'de'], targets: ['en', 'it', 'de'], uiLanguage: 'it', defaultTo: 'it' };
        if (msg.type === 'status') return { ok: true, ...(statusSeq.length > 1 ? statusSeq.shift() : statusSeq[0] || { phase: 'idle' }) };
        if (msg.type === 'translate') {
          if (msg.engine === 'google' && !store.google?.allowed) return { ok: false, setup: true, error: 'Google Translate is not allowed yet: click "Allow Google Translate" in the extension settings.' };
          if (translateDelay) await new Promise((r) => setTimeout(r, translateDelay));
          return {
            ok: true,
            results: msg.items.map((it) => (/Ciao|Come/.test(it.text)
              ? { lines: null, lang: 'it', reason: 'already-target' }
              : { lines: it.lines.map((l) => `${msg.engine === 'google' ? '[G]' : '[IT]'} ${l}`), lang: 'nl' })),
          };
        }
        return { ok: true };
      },
      onMessage: { addListener: (l) => listeners.message.push(l) },
    },
  };
  for (const f of ['selectors.js', 'dom.js', 'content.js']) window.eval(read(`../src/content/${f}`));
  return { window, doc: window.document, store, sent, listeners };
}

const translations = (doc) => [...doc.querySelectorAll('.wat-translation')].map((n) => n.textContent);
const translatedTexts = (sent) => sent.filter((m) => m.type === 'translate').flatMap((m) => m.items.map((i) => i.text));

test('chat key falls back to the header title when data-ids are opaque', async () => {
  const { window } = setup();
  await sleep(50);
  assert.equal(window.WAT_TEST.currentKey(), KEY);
});

test('direction: tail markers, status ticks, and runs without markers', async () => {
  const { window, doc } = setup();
  const rows = [...doc.querySelectorAll('[data-testid^="conv-msg-"]')];
  assert.deepEqual(rows.map((r) => window.WAT_DOM.rowDirection(r, null)), ['in', null, 'out', 'out', 'in', null, null]);
});

test('control is injected before search; default is Auto → browser language, off', async () => {
  const { doc } = setup();
  await sleep(250);
  const ctl = doc.querySelector('#main header .wat-control');
  assert.ok(ctl);
  assert.equal(ctl.nextElementSibling.querySelector('button').getAttribute('aria-label'), 'Cerca');
  assert.equal(ctl.querySelector('.wat-toggle').textContent, 'Auto→IT');
  assert.equal(ctl.querySelector('.wat-toggle').getAttribute('aria-pressed'), 'false');
});

test('chat is untouched while translation is off', async () => {
  const { doc, sent } = setup();
  await sleep(250);
  assert.equal(doc.querySelectorAll('.wat-translation').length, 0);
  assert.equal(translatedTexts(sent).length, 0);
});

test('turning on translates incoming messages, keeps emoji, line breaks, links and mentions', async () => {
  const { doc, store, sent } = setup();
  await sleep(250);
  doc.querySelector('.wat-toggle').click();
  await sleep(600);

  assert.equal(store.chats[KEY].enabled, true);
  assert.deepEqual(translations(doc), [
    '[IT] Goedemorgen allemaal 😀',
    '[IT] Hoe gaat het?\n[IT] Tot straks',
    '[IT] Goedemorgen allemaal',
    '[IT] Goed, dank je',
    '[IT] Zie https://www.haarlem.nl/afval en bel @Bakker als er vragen zijn',
  ]);

  // Link and mention are clones of the originals, not translated text.
  const last = [...doc.querySelectorAll('.wat-translation')].at(-1);
  const a = last.querySelector('a');
  assert.equal(a.getAttribute('href'), 'https://www.haarlem.nl/afval');
  assert.equal(a.getAttribute('rel'), 'noopener noreferrer');
  assert.equal(last.querySelector('.mention').textContent, '@Bakker');

  // Placeholders were sent instead of the link/mention text.
  const item = sent.filter((m) => m.type === 'translate').flatMap((m) => m.items).find((i) => i.lines[0].startsWith('Zie'));
  assert.equal(item.lines[0], 'Zie <a data-w="0">https://www.haarlem.nl/afval</a> en bel <a data-w="1">@Bakker</a> als er vragen zijn');
  assert.ok(!item.text.includes('haarlem.nl'), 'links are not used for language detection');

  // Outgoing messages, emoji-only, header subtitle and compose box never sent.
  for (const t of ['Ciao a tutti', 'Come state', 'concept', '👍', 'Jan, Piet, Tu']) assert.ok(!translatedTexts(sent).includes(t), t);
  assert.equal(doc.querySelector('.wat-toggle').getAttribute('aria-pressed'), 'true');
  assert.equal(doc.querySelectorAll('[data-wat-hidden]').length, 5);
});

test('messages the background skips (already in target language) stay as they are', async () => {
  const { doc } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  const row = doc.createElement('div');
  row.innerHTML = '<div data-testid="conv-msg-X" data-id="X"><div data-testid="msg-container"><span data-icon="tail-in"></span><span data-testid="selectable-text" class="selectable-text copyable-text"><span>Ciao ragazzi, tutto bene</span></span></div></div>';
  doc.querySelector('[data-testid="conversation-panel-messages"]').appendChild(row.firstElementChild);
  await sleep(600);
  assert.ok(!translations(doc).some((t) => t.includes('Ciao')));
  assert.ok(doc.body.textContent.includes('Ciao ragazzi, tutto bene'));
});

test('new incoming messages get translated; turning off restores originals', async () => {
  const { doc, window } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  await sleep(500);
  assert.equal(translations(doc).length, 5);

  const row = doc.createElement('div');
  row.innerHTML = '<div data-id="3EB0FFF" data-testid="conv-msg-3EB0FFF"><div data-testid="msg-container"><span data-icon="tail-in"></span><span data-testid="selectable-text" class="selectable-text copyable-text"><span>Tot morgen</span></span></div></div>';
  doc.querySelector('[data-testid="conversation-panel-messages"]').appendChild(row.firstElementChild);
  await sleep(500);
  assert.ok(translations(doc).includes('[IT] Tot morgen'));

  await window.WAT_TEST.toggleCurrent();
  await sleep(300);
  assert.equal(doc.querySelectorAll('.wat-translation').length, 0);
  assert.equal(doc.querySelectorAll('[data-wat-hidden]').length, 0);
});

test('edited message text is re-translated', async () => {
  const { doc } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  await sleep(500);
  doc.querySelector('[data-id="3EB0AAA2"] span.selectable-text > span').textContent = 'Bewerkt bericht';
  await sleep(500);
  assert.ok(translations(doc).includes('[IT] Bewerkt bericht'));
  assert.equal(translations(doc).length, 5);
});

test('settings panel: change source and target per chat, saved as defaults too', async () => {
  const { doc, store, sent } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  await sleep(500);
  doc.querySelector('.wat-menu').click();
  await sleep(100);
  const panel = doc.querySelector('.wat-panel');
  assert.ok(panel, 'panel opens');
  const from = panel.querySelector('#wat-from');
  const to = panel.querySelector('#wat-to');
  assert.equal(from.value, 'auto');
  assert.equal(to.value, 'it');
  assert.ok([...from.options].some((o) => o.value === 'nl'));

  from.value = 'nl';
  from.dispatchEvent(new doc.defaultView.Event('change'));
  await sleep(50);
  const to2 = doc.querySelector('#wat-to');
  to2.value = 'de';
  to2.dispatchEvent(new doc.defaultView.Event('change'));
  await sleep(600);

  assert.equal(store.chats[KEY].from, 'nl');
  assert.equal(store.chats[KEY].to, 'de');
  assert.deepEqual({ ...store.defaults }, { from: 'nl', to: 'de' });
  assert.equal(doc.querySelector('.wat-toggle').textContent, 'NL→DE');
  const last = sent.filter((m) => m.type === 'translate').at(-1);
  assert.equal(last.from, 'nl');
  assert.equal(last.to, 'de');
});

test('v0.1 settings are migrated', async () => {
  const { store, doc } = setup({ enabledChats: { [KEY]: 'Vrienden NL' } });
  await sleep(500);
  assert.equal(store.chats[KEY].enabled, true);
  assert.equal(store.chats[KEY].from, 'auto');
  assert.equal(store.enabledChats, undefined);
  assert.equal(translations(doc).length, 5);
});

test('keyboard shortcut message toggles the chat', async () => {
  const { store, listeners } = setup();
  await sleep(250);
  listeners.message.forEach((l) => l({ type: 'toggle' }));
  await sleep(100);
  assert.equal(store.chats[KEY].enabled, true);
});

test('an outer wrapper with a data-id does not hide the messages', async () => {
  const { window, doc } = setup();
  doc.querySelector('[data-testid="conversation-panel-messages"]').setAttribute('data-id', 'wrapper');
  const main = doc.querySelector('#main');
  assert.equal(window.WAT_DOM.findIncomingTextSpans(main).length, 6);
  const d = window.WAT_DOM.describeRows(main);
  assert.equal(d.rows, 7);
  assert.equal(d.in, 2);
  assert.equal(d.out, 2);
});

test('result builder: neighbour word pulled into a placeholder is kept, missing placeholders appended', async () => {
  const { window, doc } = setup();
  const D = window.WAT_DOM;
  const span = doc.createElement('span');
  span.innerHTML = '<span role="button">@Piet</span> heeft gelijk';
  const src = D.buildSource(span);
  assert.deepEqual([...src.lines], ['<a data-w="0">@Piet</a> heeft gelijk']);
  const host = doc.createElement('div');
  host.appendChild(D.buildResult(doc, ['<a data-w="0">@Piet ha</a> ragione'], src.atoms));
  assert.equal(host.textContent, '@Piet ha ragione');
  const host2 = doc.createElement('div');
  host2.appendChild(D.buildResult(doc, ['ha ragione'], src.atoms));
  assert.equal(host2.textContent, 'ha ragione @Piet');
  // Model output can never inject markup into the page.
  const host3 = doc.createElement('div');
  host3.appendChild(D.buildResult(doc, ['<img src=x onerror=alert(1)><b>vet</b>'], []));
  assert.equal(host3.innerHTML, 'vet');
});

test('diagnostic snippet runs and masks digits', async () => {
  const { window } = setup();
  const lines = [];
  window.console.log = (s) => lines.push(s);
  window.eval(read('../scripts/diagnose.js'));
  const out = lines.join('\n');
  assert.match(out, /#main: true/);
  assert.match(out, /# row 1/);
  assert.doesNotMatch(out, /120363|316000|Vrienden/);
});

test('progress: download percentage, then model loading, then back to the label', async () => {
  const statusSeq = [
    { phase: 'downloading', pair: 'en-is', loaded: 12e6, total: 28e6, messages: 5 },
    { phase: 'downloading', pair: 'en-is', loaded: 12e6, total: 28e6, messages: 5 },
    { phase: 'loading', pair: 'en-is', messages: 5 },
  ];
  const { doc } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: 'is' } } }, { translateDelay: 2500, statusSeq });
  await sleep(700);
  const ctl = doc.querySelector('.wat-control');
  const toggle = ctl.querySelector('.wat-toggle');
  assert.equal(ctl.dataset.phase, 'downloading');
  assert.equal(toggle.textContent, '↓ 42%');
  assert.equal(ctl.style.getPropertyValue('--wat-progress'), '42%');
  assert.match(toggle.title, /Downloading .* model .*12 \/ 28 MB/);
  await sleep(900);
  assert.equal(ctl.dataset.phase, 'loading');
  assert.match(toggle.title, /Loading .* model/);
  await sleep(1500);
  assert.equal(ctl.dataset.phase, '');
  assert.equal(toggle.textContent, 'Auto→IS');
  assert.equal(translations(doc).length, 5);
});

test('after an error the chat is not retried in a loop', async () => {
  const { doc, sent, window } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  window.browser.runtime.sendMessage = async (msg) => {
    sent.push(msg);
    if (msg.type === 'languages') return { ok: true, sources: ['nl'], targets: ['it'], uiLanguage: 'it', defaultTo: 'it' };
    if (msg.type === 'translate') return { ok: false, error: 'boom' };
    return { ok: true, phase: 'idle' };
  };
  await sleep(1500);
  const n = sent.filter((m) => m.type === 'translate').length;
  assert.ok(n <= 2, `translate requests after error: ${n}`);
  assert.equal(doc.querySelector('.wat-control').dataset.state, 'error');
});

test('engine dropdown: Google not allowed shows setup; once allowed translates with Google', async () => {
  const { doc, store, sent } = setup({ chats: { [KEY]: { title: 'x', enabled: true, from: 'auto', to: null } } });
  await sleep(500);
  assert.ok(translations(doc).every((t) => t.startsWith('[IT]')), 'on-device by default');
  doc.querySelector('.wat-menu').click();
  await sleep(100);
  const engine = doc.querySelector('#wat-engine');
  assert.equal(engine.value, 'bergamot');
  engine.value = 'google';
  engine.dispatchEvent(new doc.defaultView.Event('change'));
  await sleep(600);
  assert.equal(store.chats[KEY].engine, 'google');
  const panel = doc.querySelector('.wat-panel');
  assert.match(panel.textContent, /not allowed yet/);
  assert.match(panel.textContent, /sent to Google/);
  [...panel.querySelectorAll('button')].find((b) => b.textContent === 'Open settings').click();
  await sleep(50);
  assert.ok(sent.some((m) => m.type === 'openOptions'));
  assert.equal(doc.querySelector('.wat-control').dataset.state, 'error', 'translation fails until set up');

  // The settings page grants the permission: Google is used for this chat only.
  await doc.defaultView.browser.storage.local.set({ google: { allowed: true, changedAt: 1 } });
  doc.querySelector('.wat-toggle').click(); // retry: off
  await sleep(200);
  doc.querySelector('.wat-toggle').click(); // on
  await sleep(700);
  assert.ok(translations(doc).length > 0);
  assert.ok(translations(doc).every((t) => t.startsWith('[G]')), translations(doc).join(' | '));
  assert.equal(doc.querySelector('.wat-toggle').textContent, 'Auto→IT · G');
  const last = sent.filter((m) => m.type === 'translate').at(-1);
  assert.equal(last.engine, 'google');
  assert.equal(store.defaults?.engine, undefined, 'switching one chat does not change the default');
});
