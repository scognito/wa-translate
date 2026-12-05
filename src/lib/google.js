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
