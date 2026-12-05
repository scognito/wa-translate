// Google Translate through its free, unofficial web endpoint (no API key).
// Only used for chats where the user picked the Google engine: message text
// is then sent to Google. Note: this endpoint is undocumented and outside
// Google's terms of service; it can be rate-limited or change at any time.
//
// Text goes in the POST body, never in the URL.

export const GOOGLE_ORIGIN = 'https://translate.googleapis.com/*';
const ENDPOINT = 'https://translate.googleapis.com/translate_a/single';

/** Error carrying a short, user-facing reason. */
export class GoogleError extends Error {}

import './markers.js';

const { toMarked, fromMarked, fromPieces } = globalThis.WAT_MARKERS;
export { toMarked, fromMarked };

/** One request: plain text (may contain newlines). Returns { text, detected }. */
async function requestTranslation(text, from, to, fetchImpl) {
  const params = new URLSearchParams({ client: 'gtx', sl: from || 'auto', tl: to, dt: 't' });
  let res;
  try {
    res = await fetchImpl(`${ENDPOINT}?${params}`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: new URLSearchParams({ q: text }).toString(),
    });
  } catch (e) {
    // Google answers suspected automated traffic with a redirect to its
    // "unusual traffic" page, which the browser reports as a network error.
    throw new GoogleError(`Google Translate did not answer (${e?.message || e}). Google may be temporarily blocking its free service after many requests: try again later, or switch this chat to an on-device engine. Also check the connection.`);
  }
  if (res.status === 429) throw new GoogleError('Google Translate is rate-limiting requests. Wait a few minutes, or switch this chat to an on-device engine.');
  if (!res.ok) throw new GoogleError(`Google Translate refused the request (HTTP ${res.status}). The free endpoint may have changed; the on-device engine still works.`);
  let data;
  try { data = await res.json(); } catch { throw new GoogleError('Unexpected response from Google Translate.'); }
  if (!Array.isArray(data) || !Array.isArray(data[0])) throw new GoogleError('Unexpected response from Google Translate.');
  return { text: data[0].map((seg) => (Array.isArray(seg) ? seg[0] || '' : '')).join(''), detected: typeof data[2] === 'string' ? data[2] : null };
}

/**
 * Translates one message (its lines, our HTML format). `from` null = detect.
 * Returns { lines: [html], detected }.
 */
export async function translateMessage(lines, from, to, fetchImpl = fetch) {
  const marked = lines.map(toMarked);
  const { text, detected } = await requestTranslation(marked.map((m) => m.text).join('\n'), from, to, fetchImpl);
  const outLines = text.split('\n');
  const result = [];
  for (let i = 0; i < marked.length; i++) {
    const m = marked[i];
    const out = outLines.length === marked.length ? fromMarked(outLines[i], m.atoms) : null;
    if (out !== null) { result.push(out); continue; }
    // Markers lost (or line count changed): translate the text around each
    // link/mention separately and put the originals back in between.
    const src = detected || from;
    const pieces = await Promise.all(m.parts.map((p) => (/\p{L}/u.test(p)
      ? requestTranslation(p, src, to, fetchImpl).then((r) => r.text)
      : Promise.resolve(p))));
    const html = fromPieces(m, pieces);
    result.push(html);
  }
  return { lines: result, detected };
}

// Batches stay well under the endpoint's request size limit.
const BATCH_CHARS = 4000;
const BATCH_MESSAGES = 25;

/**
 * Translates several messages in as few requests as possible. All messages
 * must be in the same, known source language (`from`), so Google does not have
 * to guess one language for a mixed batch.
 *
 * Each message is a list of lines (our HTML). All lines of a batch are sent as
 * one newline-separated text and split back by position. If Google's answer
 * does not line up (different number of lines, or lost link markers), the
 * affected messages are translated one by one instead.
 *
 * Returns [{ lines: [html], detected }] in input order.
 */
export async function translateMessages(messages, from, to, fetchImpl = fetch) {
  const results = new Array(messages.length);
  const batches = [];
  let current = [];
  let chars = 0;
  messages.forEach((lines, i) => {
    const size = lines.reduce((n, l) => n + l.length + 1, 0);
    if (current.length && (chars + size > BATCH_CHARS || current.length >= BATCH_MESSAGES)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(i);
    chars += size;
  });
  if (current.length) batches.push(current);

  for (const batch of batches) {
    if (batch.length === 1) {
      results[batch[0]] = await translateMessage(messages[batch[0]], from, to, fetchImpl);
      continue;
    }
    // Only lines with letters are sent; blank or emoji-only lines are kept
    // as they are (they could shift Google's line count).
    const hasText = (line) => /\p{L}/u.test(line.replace(/<[^>]*>/g, ''));
    const plan = batch.map((i) => messages[i].map((line) => (hasText(line) ? toMarked(line) : null)));
    const flat = plan.flat().filter(Boolean);
    if (!flat.length) {
      batch.forEach((i) => { results[i] = { lines: [...messages[i]], detected: from }; });
      continue;
    }
    const { text } = await requestTranslation(flat.map((m) => m.text).join('\n'), from, to, fetchImpl);
    const outLines = text.split('\n');
    const aligned = outLines.length === flat.length;
    let k = 0;
    for (const [b, i] of batch.entries()) {
      const lines = [];
      let ok = aligned;
      plan[b].forEach((m, li) => {
        if (!m) { lines.push(messages[i][li]); return; }
        const html = ok ? fromMarked(outLines[k], m.atoms) : null;
        k++;
        if (html === null) ok = false;
        else lines.push(html);
      });
      // Misaligned answer or lost markers: this message on its own.
      results[i] = ok ? { lines, detected: from } : await translateMessage(messages[i], from, to, fetchImpl);
    }
  }
  return results;
}

// Languages offered by Google Translate (codes as Google uses them).
export const GOOGLE_LANGUAGES = [
  'af', 'am', 'ar', 'as', 'ay', 'az', 'be', 'bg', 'bho', 'bm', 'bn', 'bs', 'ca', 'ceb', 'ckb', 'co', 'cs', 'cy', 'da', 'de',
  'doi', 'dv', 'ee', 'el', 'en', 'eo', 'es', 'et', 'eu', 'fa', 'fi', 'fil', 'fr', 'fy', 'ga', 'gd', 'gl', 'gn', 'gom', 'gu',
  'ha', 'haw', 'he', 'hi', 'hmn', 'hr', 'ht', 'hu', 'hy', 'id', 'ig', 'ilo', 'is', 'it', 'ja', 'jv', 'ka', 'kk', 'km', 'kn',
  'ko', 'kri', 'ku', 'ky', 'la', 'lb', 'lg', 'ln', 'lo', 'lt', 'lus', 'lv', 'mai', 'mg', 'mi', 'mk', 'ml', 'mn', 'mni-Mtei', 'mr',
  'ms', 'mt', 'my', 'ne', 'nl', 'no', 'nso', 'ny', 'om', 'or', 'pa', 'pl', 'ps', 'pt', 'qu', 'ro', 'ru', 'rw', 'sa', 'sd',
  'si', 'sk', 'sl', 'sm', 'sn', 'so', 'sq', 'sr', 'st', 'su', 'sv', 'sw', 'ta', 'te', 'tg', 'th', 'ti', 'tk', 'tr', 'ts',
  'tt', 'ug', 'uk', 'ur', 'uz', 'vi', 'xh', 'yi', 'yo', 'zh-CN', 'zh-TW', 'zu',
];
