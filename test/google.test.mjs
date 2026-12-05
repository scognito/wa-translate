import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromMarked, GOOGLE_LANGUAGES, GoogleError, toMarked, translateMessage } from '../src/lib/google.js';

// Fake endpoint: answers like translate_a/single (segments + detected language).
function fakeFetch(translate, { status = 200, detected = 'nl' } = {}) {
  const calls = [];
  const f = async (url, init) => {
    const q = new URLSearchParams(init.body).get('q');
    calls.push({ url: String(url), init, q, params: new URL(url).searchParams });
    const out = translate(q);
    return { ok: status < 400, status, json: async () => [[[out, q, null, null, 10]], null, detected] };
  };
  f.calls = calls;
  return f;
}

test('markers: our placeholders <-> <a i=N>, entities decoded for Google', () => {
  const m = toMarked('Zie <a data-w="0">https://x.nl/?a=1&amp;b=2</a> en bel <a data-w="1">@Bakker</a> &amp; co');
  assert.equal(m.text, 'Zie <a i=0>https://x.nl/?a=1&b=2</a> en bel <a i=1>@Bakker</a> & co');
  assert.deepEqual(m.parts, ['Zie ', ' en bel ', ' & co']);
  // Google may add spaces / change case inside tags.
  assert.equal(fromMarked('Vedi <A i = 0>link</a> e chiama < a i=1 >@B</ a > & co', m.atoms),
    'Vedi <a data-w="0">https://x.nl/?a=1&amp;b=2</a> e chiama <a data-w="1">@Bakker</a> &amp; co');
  assert.equal(fromMarked('Vedi link e chiama', m.atoms), null, 'lost markers are detected');
});

test('translateMessage: POST body (text not in URL), auto source, lines kept', async () => {
  const f = fakeFetch((q) => q.replace('Goedemorgen', 'Buongiorno').replace('Tot straks', 'A dopo'));
  const r = await translateMessage(['Goedemorgen', 'Tot straks'], null, 'it', f);
  assert.deepEqual(r.lines, ['Buongiorno', 'A dopo']);
  assert.equal(r.detected, 'nl');
  const c = f.calls[0];
  assert.equal(c.init.method, 'POST');
  assert.equal(c.init.credentials, 'omit');
  assert.ok(!c.url.includes('Goedemorgen'), 'message text must not be in the URL');
  assert.equal(c.params.get('sl'), 'auto');
  assert.equal(c.params.get('tl'), 'it');
  assert.equal(f.calls.length, 1, 'one request per message');
});

test('translateMessage: markers kept -> links in place; markers lost -> fallback per piece', async () => {
  const keep = fakeFetch((q) => q.replace('Zie', 'Vedi').replace('en bel', 'e chiama'));
  const r1 = await translateMessage(['Zie <a data-w="0">https://x.nl</a> en bel <a data-w="1">@Bakker</a>'], null, 'it', keep);
  assert.deepEqual(r1.lines, ['Vedi <a data-w="0">https://x.nl</a> e chiama <a data-w="1">@Bakker</a>']);

  const strip = fakeFetch((q) => q.replace(/<[^>]+>/g, '').replace('Zie', 'Vedi').replace('en bel', 'e chiama').replace('als er vragen zijn', 'se ci sono domande'));
  const r2 = await translateMessage(['Zie <a data-w="0">https://x.nl</a> en bel <a data-w="1">@Bakker</a> als er vragen zijn'], 'nl', 'it', strip);
  assert.equal(r2.lines[0], 'Vedi <a data-w="0">https://x.nl</a> e chiama <a data-w="1">@Bakker</a> se ci sono domande');
  assert.ok(strip.calls.length > 1, 'fallback translated the pieces');
});

test('errors are user friendly', async () => {
  await assert.rejects(translateMessage(['x'], null, 'it', fakeFetch((q) => q, { status: 429 })), /rate-limiting/);
  await assert.rejects(translateMessage(['x'], null, 'it', fakeFetch((q) => q, { status: 403 })), /refused/);
  await assert.rejects(translateMessage(['x'], null, 'it', async () => { throw new TypeError('NetworkError'); }), (e) => e instanceof GoogleError && /did not answer/.test(e.message));
  await assert.rejects(translateMessage(['x'], null, 'it', async () => ({ ok: true, status: 200, json: async () => ({ nope: 1 }) })), /Unexpected response/);
});

test('language list includes common languages', () => {
  for (const l of ['nl', 'it', 'en', 'ja', 'el', 'is', 'zh-CN']) assert.ok(GOOGLE_LANGUAGES.includes(l), l);
});
