import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ChatHints, decide, normaliseDetection } from '../src/lib/decide.js';

const primary = (c) => c.toLowerCase().split('-')[0];

test('auto: translates a reliably detected foreign message', () => {
  assert.deepEqual(decide({ reliable: true, lang: 'nl' }, { from: 'auto', to: 'it', hint: null }), { translate: true, lang: 'nl' });
});

test('auto: skips messages already in the target language', () => {
  assert.equal(decide({ reliable: true, lang: 'it' }, { from: 'auto', to: 'it', hint: 'nl' }).reason, 'already-target');
});

test('auto: short unclear message uses the chat hint, or is skipped without one', () => {
  assert.deepEqual(decide({ reliable: false, lang: 'af' }, { from: 'auto', to: 'it', hint: 'nl' }), { translate: true, lang: 'nl' });
  assert.equal(decide({ reliable: false, lang: null }, { from: 'auto', to: 'it', hint: null }).reason, 'undetected');
});

test('fixed source: skips only messages clearly in another language', () => {
  assert.equal(decide({ reliable: true, lang: 'en' }, { from: 'nl', to: 'it', hint: null }).reason, 'other-language');
  assert.deepEqual(decide({ reliable: false, lang: 'af' }, { from: 'nl', to: 'it', hint: null }), { translate: true, lang: 'nl' });
  assert.deepEqual(decide({ reliable: true, lang: 'nl' }, { from: 'nl', to: 'it', hint: null }), { translate: true, lang: 'nl' });
});

test('chat hints pick the most frequent language per chat', () => {
  const h = new ChatHints();
  h.add('a', 'nl'); h.add('a', 'nl'); h.add('a', 'en'); h.add('b', 'de');
  assert.equal(h.get('a'), 'nl');
  assert.equal(h.get('b'), 'de');
  assert.equal(h.get('c'), null);
});

test('detector output is normalised', () => {
  const long = 'Goedemorgen allemaal, de container wordt morgen opgehaald';
  assert.deepEqual(normaliseDetection({ isReliable: true, languages: [{ language: 'nl', percentage: 98 }] }, primary, long), { reliable: true, lang: 'nl' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'zh-Hant', percentage: 95 }] }, primary, long), { reliable: true, lang: 'zh' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'nl', percentage: 60 }, { language: 'af', percentage: 40 }] }, primary, long), { reliable: false, lang: 'nl' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'und', percentage: 0 }] }, primary, long), { reliable: false, lang: null });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [] }, primary, long), { reliable: false, lang: null });
});

test('short messages are never "reliably" another language', () => {
  // The detector is often confidently wrong on short texts.
  const top = { isReliable: true, languages: [{ language: 'af', percentage: 100 }] };
  for (const t of ['Top! 👍👍👍', 'Super', 'Haha ok', 'Dankjulliewel 😁🤗🎉', 'Hartelijk gefeliciteerd!']) {
    const d = normaliseDetection(top, primary, t);
    assert.equal(d.reliable, false, t);
    // Fixed source: translated as the chosen language.
    assert.deepEqual(decide(d, { from: 'nl', to: 'it', hint: null }), { translate: true, lang: 'nl' }, t);
    // Auto: the chat's usual language is used.
    assert.deepEqual(decide(d, { from: 'auto', to: 'it', hint: 'nl' }), { translate: true, lang: 'nl' }, t);
  }
  // A longer message clearly in another language is still skipped with a fixed Dutch source.
  const long = normaliseDetection({ isReliable: true, languages: [{ language: 'en', percentage: 99 }] }, primary, 'Thanks everyone, see you all tomorrow at the meeting');
  assert.equal(decide(long, { from: 'nl', to: 'it', hint: null }).reason, 'other-language');
});

test('look-alike languages: Dutch detected as Afrikaans is still Dutch', () => {
  // Real case: an 11-word Dutch sentence "reliably" detected as Afrikaans.
  const text = 'Voorlopig elke zaterdag. Totdat het groffe werk klaar is👍🏼 nr 80';
  const af = normaliseDetection({ isReliable: true, languages: [{ language: 'af', percentage: 97 }] }, primary, text);
  assert.equal(af.reliable, true);
  assert.deepEqual(decide(af, { from: 'nl', to: 'it', hint: null }), { translate: true, lang: 'nl' }, 'fixed source');
  assert.deepEqual(decide(af, { from: 'auto', to: 'it', hint: 'nl' }), { translate: true, lang: 'nl' }, 'auto, Dutch chat');
  // Without a Dutch hint, auto keeps the detector's answer.
  assert.deepEqual(decide(af, { from: 'auto', to: 'it', hint: null }), { translate: true, lang: 'af' });
  // Other groups, and unrelated languages are still skipped.
  const no = { reliable: true, lang: 'no' };
  assert.deepEqual(decide(no, { from: 'da', to: 'it', hint: null }), { translate: true, lang: 'da' });
  assert.equal(decide({ reliable: true, lang: 'en' }, { from: 'nl', to: 'it', hint: null }).reason, 'other-language');
  assert.equal(decide({ reliable: true, lang: 'it' }, { from: 'auto', to: 'it', hint: 'nl' }).reason, 'already-target');
});
