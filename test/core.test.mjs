// The shared background core with a fake engine and a fake extension API.
// Runs once with Firefox-like and once with Chrome-like messaging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startBackground } from '../src/background/core.js';

function fakeApi({ googleAllowed = false } = {}) {
  let listener;
  const api = {
    i18n: {
      getUILanguage: () => 'it-IT',
      detectLanguage: async (t) => (/ciao/i.test(t)
        ? { isReliable: true, languages: [{ language: 'it', percentage: 99 }] }
        : t.length > 15 ? { isReliable: true, languages: [{ language: 'nl', percentage: 99 }] } : { isReliable: false, languages: [] }),
    },
    permissions: { contains: async () => googleAllowed },
    runtime: { onMessage: { addListener: (l) => { listener = l; } }, openOptionsPage: async () => { api.opened = true; } },
    commands: { onCommand: { addListener: (l) => { api.command = l; } } },
    tabs: { query: async () => [{ id: 7 }], sendMessage: async (id, m) => { api.sentToTab = [id, m]; } },
  };
  // Sends a message the way a content script would, via sendResponse.
  api.send = (msg) => new Promise((resolve) => {
    const keep = listener(msg, {}, resolve);
    if (keep !== true) resolve('<not handled>');
  });
  return api;
}

function fakeEngine() {
  const calls = [];
  return {
    calls,
    translate: async (from, to, html) => { calls.push([from, to, html]); return `[${from}>${to}] ${html}`; },
    canTranslate: async (from, to) => from !== 'xx' && from !== to,
    languages: async () => ({ sources: ['en', 'nl'], targets: ['en', 'it'] }),
    status: async () => ({ phase: 'idle' }),
  };
}

const items = [
  { text: 'Goedemorgen allemaal, hoe gaat het?', lines: ['Goedemorgen allemaal, hoe gaat het?'] },
  { text: 'Ciao a tutti, come va', lines: ['Ciao a tutti, come va'] },
  { text: 'Top!', lines: ['Top!'] },
];

test('on-device: detects, skips the target language, uses the chat hint for short messages', async () => {
  const api = fakeApi();
  const engine = fakeEngine();
  startBackground({ api, engine });
  const r = await api.send({ type: 'translate', chatKey: 'c', engine: 'bergamot', from: 'auto', to: 'it', items });
  assert.equal(r.ok, true);
  assert.deepEqual(r.results.map((x) => x.lines?.[0] ?? `skip:${x.reason}`), [
    '[nl>it] Goedemorgen allemaal, hoe gaat het?',
    'skip:already-target',
    '[nl>it] Top!',
  ]);
});

test('languages, default target from the UI language, status, unknown messages', async () => {
  const api = fakeApi();
  startBackground({ api, engine: fakeEngine() });
  const l = await api.send({ type: 'languages' });
  assert.deepEqual([l.ok, l.defaultTo, l.uiLanguage], [true, 'it', 'it']);
  const s = await api.send({ type: 'status' });
  assert.deepEqual([s.ok, s.phase, s.messages], [true, 'idle', 0]);
  assert.equal(await api.send({ type: 'something-else' }), '<not handled>');
  assert.equal(await api.send({ target: 'offscreen', op: 'status' }), '<not handled>', 'offscreen messages are ignored');
  await api.send({ type: 'openOptions' });
  assert.equal(api.opened, true);
});

test('Google not allowed: clear setup error; languages report setup', async () => {
  const api = fakeApi({ googleAllowed: false });
  startBackground({ api, engine: fakeEngine() });
  const r = await api.send({ type: 'translate', chatKey: 'c', engine: 'google', from: 'auto', to: 'it', items });
  assert.deepEqual([r.ok, r.setup], [false, true]);
  assert.match(r.error, /not allowed yet/);
  const l = await api.send({ type: 'languages', engine: 'google' });
  assert.deepEqual([l.ok, l.setup], [false, true]);
});

test('engine errors are reported with the failing step', async () => {
  const api = fakeApi();
  const engine = fakeEngine();
  engine.translate = async () => { throw new DOMException('The operation was aborted.', 'AbortError'); };
  startBackground({ api, engine });
  const r = await api.send({ type: 'translate', chatKey: 'c', engine: 'bergamot', from: 'nl', to: 'it', items: [items[0]] });
  assert.equal(r.ok, false);
  assert.match(r.error, /AbortError/);
});

test('keyboard shortcut toggles translation in the active tab', async () => {
  const api = fakeApi();
  startBackground({ api, engine: fakeEngine() });
  await api.command('toggle-translation');
  assert.deepEqual(api.sentToTab, [7, { type: 'toggle' }]);
});

test('decide: detection and skip decisions only, for engines running in the page', async () => {
  const api = fakeApi();
  const engine = fakeEngine();
  startBackground({ api, engine });
  const r = await api.send({ type: 'decide', chatKey: 'c', from: 'auto', to: 'it', items });
  assert.equal(r.ok, true);
  assert.deepEqual(r.decisions.map((d) => (d.translate ? `translate:${d.lang}` : `skip:${d.reason}`)), ['translate:nl', 'skip:already-target', 'translate:nl']);
  assert.equal(engine.calls.length, 0, 'the background engine is not used');
});

test('Google: one batched request per source language instead of one per message', async () => {
  const api = fakeApi({ googleAllowed: true });
  startBackground({ api, engine: fakeEngine() });
  const requests = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const q = new URLSearchParams(init.body).get('q');
    const sl = new URL(url).searchParams.get('sl');
    requests.push({ sl, lines: q.split('\n').length });
    const out = q.split('\n').map((l) => `IT(${l})`).join('\n');
    return { ok: true, status: 200, json: async () => [[[out, q]], null, sl === 'auto' ? 'nl' : sl] };
  };
  try {
    const many = [
      { text: 'Goedemorgen allemaal, hoe gaat het?', lines: ['Goedemorgen allemaal, hoe gaat het?'] },
      { text: 'De container wordt morgen opgehaald', lines: ['De container wordt morgen opgehaald'] },
      { text: 'Zaterdag is er weer een vergadering', lines: ['Zaterdag is er weer een vergadering', 'Tot dan'] },
      { text: 'Ciao a tutti, come va', lines: ['Ciao a tutti, come va'] },
      { text: 'Top!', lines: ['Top!'] },
    ];
    const r = await api.send({ type: 'translate', chatKey: 'g', engine: 'google', from: 'auto', to: 'it', items: many });
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.results.map((x) => x.lines?.[0] ?? `skip:${x.reason}`), [
      'IT(Goedemorgen allemaal, hoe gaat het?)',
      'IT(De container wordt morgen opgehaald)',
      'IT(Zaterdag is er weer een vergadering)',
      'skip:already-target',
      'IT(Top!)',
    ]);
    assert.deepEqual(r.results[2].lines, ['IT(Zaterdag is er weer een vergadering)', 'IT(Tot dan)']);
    assert.deepEqual(requests, [{ sl: 'nl', lines: 5 }], 'one request with all Dutch lines (short message uses the chat hint)');
    // Same messages again: served from the cache, no new request.
    await api.send({ type: 'translate', chatKey: 'g', engine: 'google', from: 'auto', to: 'it', items: many });
    assert.equal(requests.length, 1);
  } finally {
    globalThis.fetch = realFetch;
  }
});
