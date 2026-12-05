// Pure decision logic: which language is a message in, and should it be
// translated? Kept free of extension APIs so it can be unit-tested.

// Languages that language detectors routinely mix up. Informal Dutch is often
// "reliably" detected as Afrikaans, Norwegian as Danish, and so on. Within a
// group the chat's language (or the chosen source) wins over the detector.
export const LOOKALIKES = [
  ['nl', 'af', 'fy'],
  ['da', 'no', 'nb', 'nn', 'sv'],
  ['hr', 'bs', 'sr', 'sh', 'cnr'],
  ['cs', 'sk'],
  ['id', 'ms'],
  ['es', 'gl'],
  ['pt', 'gl'],
];
export const lookalike = (a, b) => !!a && !!b && (a === b || LOOKALIKES.some((g) => g.includes(a) && g.includes(b)));

/**
 * @param {{reliable: boolean, lang: string|null}} detected  detector result
 * @param {{from: string, to: string, hint: string|null}} s  'auto' or a code
 * @returns {{translate: true, lang: string} | {translate: false, reason: string, lang: string|null}}
 */
export function decide(detected, { from, to, hint }) {
  if (from === 'auto') {
    let lang = detected.reliable ? detected.lang : hint;
    // "Afrikaans" in a Dutch chat is Dutch.
    if (detected.reliable && hint && lookalike(detected.lang, hint)) lang = hint;
    if (!lang) return { translate: false, reason: 'undetected', lang: null };
    if (lang === to) return { translate: false, reason: 'already-target', lang };
    return { translate: true, lang };
  }
  // Fixed source: skip only messages we are confident are another language
  // (a look-alike of the chosen source counts as the source).
  if (detected.reliable && !lookalike(detected.lang, from)) return { translate: false, reason: 'other-language', lang: detected.lang };
  if (from === to) return { translate: false, reason: 'already-target', lang: from };
  return { translate: true, lang: from };
}

/** Per-chat language counts, used as a hint for short or unclear messages. */
export class ChatHints {
  constructor() { this.counts = new Map(); }

  add(chatKey, lang) {
    if (!chatKey || !lang) return;
    const c = this.counts.get(chatKey) || new Map();
    c.set(lang, (c.get(lang) || 0) + 1);
    this.counts.set(chatKey, c);
  }

  get(chatKey) {
    const c = this.counts.get(chatKey);
    if (!c) return null;
    let best = null;
    let n = 0;
    for (const [lang, k] of c) if (k > n) { best = lang; n = k; }
    return best;
  }
}

// Below these sizes the detector's guess is not trusted: short chat messages
// ("Top!", "Dankjulliewel 😁", names) are often confidently misdetected,
// e.g. Dutch as Afrikaans or English.
export const MIN_WORDS = 3;
export const MIN_LETTERS_RELIABLE = 12; // with the detector's own "reliable" flag
export const MIN_LETTERS_DOMINANT = 25; // with only a dominant single language

/**
 * Normalises browser.i18n.detectLanguage output.
 * `text` is the message text (used to judge how much there was to go on).
 */
export function normaliseDetection(res, primary, text = '') {
  const top = res?.languages?.[0];
  const lang = top && top.language !== 'und' ? primary(top.language) : null;
  const letters = (String(text).match(/\p{L}/gu) || []).length;
  const words = (String(text).match(/\p{L}+/gu) || []).length;
  const reliable = !!lang && words >= MIN_WORDS && (
    (res.isReliable && letters >= MIN_LETTERS_RELIABLE)
    || (top.percentage >= 90 && res.languages.length === 1 && letters >= MIN_LETTERS_DOMINANT)
  );
  return { reliable, lang };
}
