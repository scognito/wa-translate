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

const unescapeHtml = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const PLACEHOLDER = /<a data-w="(\d+)">(.*?)<\/a>/g;
// Google may add spaces inside tags or change case.
const MARKER = /<\s*a\s+i\s*=\s*"?(\d+)"?\s*>(.*?)<\s*\/\s*a\s*>/gi;

/**
 * Our line HTML -> plain text for Google, with links/mentions as <a i=N>…</a>.
 * Returns { text, parts } where parts are the plain pieces between markers.
 */
export function toMarked(lineHtml) {
  const parts = [];
  const atoms = [];
  let last = 0;
  let text = '';
  for (const m of lineHtml.matchAll(PLACEHOLDER)) {
    const before = unescapeHtml(lineHtml.slice(last, m.index));
    parts.push(before);
    atoms.push({ i: m[1], inner: m[2] });
    text += `${before}<a i=${m[1]}>${unescapeHtml(m[2])}</a>`;
    last = m.index + m[0].length;
  }
  const tail = unescapeHtml(lineHtml.slice(last));
  parts.push(tail);
  return { text: text + tail, parts, atoms };
}

/** Google's text with markers -> our line HTML, or null if markers were lost. */
export function fromMarked(text, atoms) {
  const found = new Set();
  let html = '';
  let last = 0;
  for (const m of text.matchAll(MARKER)) {
    html += escapeHtml(text.slice(last, m.index));
    const atom = atoms.find((a) => a.i === m[1]);
    if (atom && !found.has(atom.i)) {
      found.add(atom.i);
      html += `<a data-w="${atom.i}">${atom.inner}</a>`;
    }
    last = m.index + m[0].length;
  }
  html += escapeHtml(text.slice(last));
  return found.size === atoms.length ? html : null;
}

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
    throw new GoogleError(`Cannot reach Google Translate (${e?.message || e}). Check the connection and that Google Translate is allowed in the extension settings.`);
  }
  if (res.status === 429) throw new GoogleError('Google Translate is rate-limiting requests. Wait a few minutes, or switch this chat to the on-device engine.');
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
    let html = '';
    pieces.forEach((p, k) => {
      html += escapeHtml(p);
      const atom = m.atoms[k];
      if (atom) html += `${/\s$/.test(p) || !p ? '' : ' '}<a data-w="${atom.i}">${atom.inner}</a>${/^\s/.test(m.parts[k + 1] || ' ') ? '' : ' '}`;
    });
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
