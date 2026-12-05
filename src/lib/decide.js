// Pure decision logic: which language is a message in, and should it be
// translated? Kept free of extension APIs so it can be unit-tested.

/**
 * @param {{reliable: boolean, lang: string|null}} detected  detector result
 * @param {{from: string, to: string, hint: string|null}} s  'auto' or a code
 * @returns {{translate: true, lang: string} | {translate: false, reason: string, lang: string|null}}
 */
export function decide(detected, { from, to, hint }) {
  if (from === 'auto') {
    const lang = detected.reliable ? detected.lang : hint;
    if (!lang) return { translate: false, reason: 'undetected', lang: null };
    if (lang === to) return { translate: false, reason: 'already-target', lang };
    return { translate: true, lang };
  }
  // Fixed source: skip only messages we are confident are another language.
  if (detected.reliable && detected.lang !== from) return { translate: false, reason: 'other-language', lang: detected.lang };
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

/** Normalises browser.i18n.detectLanguage output. */
export function normaliseDetection(res, primary) {
  const top = res?.languages?.[0];
  const lang = top && top.language !== 'und' ? primary(top.language) : null;
  // CLD is "reliable" only for longer texts; a dominant single language in a
  // medium text is good enough for chat messages.
  const reliable = !!lang && (res.isReliable || (top.percentage >= 90 && res.languages.length === 1));
  return { reliable, lang };
}
