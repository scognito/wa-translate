import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function setup({ allowed = false, grant = true, chrome = false, chromeAI = false } = {}) {
  const dom = new JSDOM(read('../src/options/options.html').replace(/<script[^>]*><\/script>/g, ''), { runScripts: 'outside-only' });
  const { window } = dom;
  const store = {};
  const calls = [];
  let perm = allowed;
  window.browser = {
    runtime: chrome ? {} : { getBrowserInfo: async () => ({ name: 'Firefox' }) },
    storage: { local: { get: async (k) => ({ [k]: store[k] }), set: async (o) => Object.assign(store, o) } },
    permissions: {
      contains: async () => perm,
      request: async (p) => { calls.push(['request', p]); perm = grant; return grant; },
      remove: async (p) => { calls.push(['remove', p]); perm = false; return true; },
    },
  };
  if (chromeAI) window.Translator = { create: async () => ({}), availability: async () => 'available' };
  window.eval(read('../src/options/options.js'));
  return { window, doc: window.document, store, calls };
}

test('allow requests the Google origin and data-collection permission, and notifies tabs', async () => {
  const { doc, store, calls } = setup();
  await sleep(50);
  assert.match(doc.getElementById('status').textContent, /not allowed/);
  doc.getElementById('allow').click();
  await sleep(50);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['request', { origins: ['https://translate.googleapis.com/*'], data_collection: ['personalCommunications'] }]);
  assert.equal(store.google.allowed, true);
  assert.match(doc.getElementById('status').textContent, /is allowed/);
  assert.equal(doc.getElementById('allow').hidden, true);
});

test('disallow removes the permission; declined prompt shows a warning', async () => {
  const a = setup({ allowed: true });
  await sleep(50);
  a.doc.getElementById('revoke').click();
  await sleep(50);
  assert.equal(a.calls[0][0], 'remove');
  assert.equal(a.store.google.allowed, false);

  const b = setup({ grant: false });
  await sleep(50);
  b.doc.getElementById('allow').click();
  await sleep(50);
  assert.match(b.doc.getElementById('status').textContent, /Not allowed/);
});

test('default engine radio is saved', async () => {
  const { doc, store } = setup();
  await sleep(50);
  assert.equal(doc.querySelector('input[name="engine"]:checked').value, 'bergamot');
  const g = doc.querySelector('input[name="engine"][value="google"]');
  g.checked = true;
  g.dispatchEvent(new doc.defaultView.Event('change'));
  await sleep(50);
  assert.equal(store.defaults.engine, 'google');
});

test('Chrome: asks only for the Google origin (no data-collection permission there)', async () => {
  const { doc, calls } = setup({ chrome: true });
  await sleep(50);
  doc.getElementById('allow').click();
  await sleep(50);
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['request', { origins: ['https://translate.googleapis.com/*'] }]);
});

test('default engine on the settings page: Chrome built-in AI shown and preselected only where available', async () => {
  const c = setup({ chrome: true, chromeAI: true });
  await sleep(50);
  assert.equal(c.doc.getElementById('chrome-engine').hidden, false);
  assert.equal(c.doc.querySelector('input[name="engine"]:checked').value, 'chrome');

  const f = setup();
  await sleep(50);
  assert.equal(f.doc.getElementById('chrome-engine').hidden, true);
  assert.equal(f.doc.querySelector('input[name="engine"]:checked').value, 'bergamot');
});
