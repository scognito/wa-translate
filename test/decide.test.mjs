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
  assert.deepEqual(normaliseDetection({ isReliable: true, languages: [{ language: 'nl', percentage: 98 }] }, primary), { reliable: true, lang: 'nl' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'zh-Hant', percentage: 95 }] }, primary), { reliable: true, lang: 'zh' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'nl', percentage: 60 }, { language: 'af', percentage: 40 }] }, primary), { reliable: false, lang: 'nl' });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [{ language: 'und', percentage: 0 }] }, primary), { reliable: false, lang: null });
  assert.deepEqual(normaliseDetection({ isReliable: false, languages: [] }, primary), { reliable: false, lang: null });
});
