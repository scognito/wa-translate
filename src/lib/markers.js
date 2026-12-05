// Link/mention markers for engines that translate plain text (Google's free
// endpoint, Chrome's built-in Translator). Our line HTML uses
// <a data-w="N">…</a> placeholders; plain-text engines get <a i=N>…</a>.
//
// Written as a classic script that sets globalThis.WAT_MARKERS, so it works
// both as a content script and when imported as an ES module.
(() => {
  const unescapeHtml = (t) => t.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const PLACEHOLDER = /<a data-w="(\d+)">(.*?)<\/a>/g;
  // Engines may add spaces inside tags or change case.
  const MARKER = /<\s*a\s+i\s*=\s*"?(\d+)"?\s*>(.*?)<\s*\/\s*a\s*>/gi;

  /**
   * Our line HTML -> plain text with links/mentions as <a i=N>…</a>.
   * Returns { text, parts, atoms }; parts are the plain pieces between markers.
   */
  function toMarked(lineHtml) {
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

  /** Engine text with markers -> our line HTML, or null if markers were lost. */
  function fromMarked(text, atoms) {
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

  /** Fallback: translated pieces between links/mentions -> our line HTML. */
  function fromPieces(marked, pieces) {
    let html = '';
    pieces.forEach((p, k) => {
      html += escapeHtml(p);
      const atom = marked.atoms[k];
      if (atom) html += `${/\s$/.test(p) || !p ? '' : ' '}<a data-w="${atom.i}">${atom.inner}</a>${/^\s/.test(marked.parts[k + 1] || ' ') ? '' : ' '}`;
    });
    return html;
  }

  /**
   * Translates one line of our HTML with a plain-text translate function:
   * markers first; if the engine loses them, the pieces between links are
   * translated separately and the originals put back in between.
   */
  async function translateLine(lineHtml, translateText) {
    const m = toMarked(lineHtml);
    if (!m.atoms.length) return escapeHtml(await translateText(m.text));
    const out = fromMarked(await translateText(m.text), m.atoms);
    if (out !== null) return out;
    const pieces = await Promise.all(m.parts.map((p) => (/\p{L}/u.test(p) ? translateText(p) : Promise.resolve(p))));
    return fromPieces(m, pieces);
  }

  globalThis.WAT_MARKERS = { toMarked, fromMarked, fromPieces, translateLine, escapeHtml, unescapeHtml };
})();
