// Pure DOM helpers (no extension APIs), so they can be unit-tested in jsdom.
(() => {
  const S = globalThis.WAT_SEL;
  // A group or contact JID anywhere inside a message data-id.
  // Group JIDs (@g.us) win, because in groups the sender's JID also appears.
  const JID_RE = /(\d[\d-]*@(?:g\.us|c\.us|s\.whatsapp\.net|lid|newsletter))/g;

  const getMain = (doc) => doc.querySelector(S.main);

  function getChatTitle(main) {
    const header = main?.querySelector(S.header);
    if (!header) return '';
    for (const sel of S.title) {
      for (const el of header.querySelectorAll(sel)) {
        if (el.closest('.wat-control')) continue;
        const t = (el.getAttribute('title') || el.textContent || '').trim();
        if (t) return t;
      }
    }
    return '';
  }

  function jidFromDataId(dataId) {
    const jids = (dataId || '').match(JID_RE) || [];
    return jids.find((j) => j.endsWith('@g.us')) || jids[0] || null;
  }

  // Stable chat id: the JID embedded in message data-ids. Falls back to the
  // chat title when no message carries a recognisable id.
  function getChatKey(main) {
    if (!main) return null;
    for (const el of main.querySelectorAll(S.message)) {
      const jid = jidFromDataId(el.getAttribute('data-id'));
      if (jid) return jid;
    }
    const title = getChatTitle(main);
    return title ? `title:${title}` : null;
  }

  // Message rows. Prefer the explicit row marker; otherwise use the
  // innermost [data-id] elements (an outer wrapper may carry a data-id too).
  function getRows(main) {
    const rows = [...main.querySelectorAll(S.row)];
    if (rows.length) return rows;
    return [...main.querySelectorAll(S.message)].filter((el) => !el.querySelector(S.message));
  }

  // 'in' | 'out' | null (unknown). Explicit markers first, then position:
  // incoming bubbles sit on the left half of the message panel.
  function rowDirection(row, panelRect) {
    if (row.querySelector(S.outgoingMarker) || row.matches(S.outgoingMarker)) return 'out';
    if (row.querySelector(S.incomingMarker) || row.matches(S.incomingMarker)) return 'in';
    const bubble = row.querySelector(S.bubble);
    const r = bubble?.getBoundingClientRect();
    if (r && r.width > 0 && panelRect && panelRect.width > 0) {
      return r.left + r.width / 2 < panelRect.left + panelRect.width / 2 ? 'in' : 'out';
    }
    return null;
  }

  // Summary for logs: how many rows and which direction each got.
  function describeRows(main) {
    if (!main) return {};
    const panelRect = (main.querySelector(S.panel) || main).getBoundingClientRect();
    const count = { rows: 0, in: 0, out: 0, unknown: 0, withText: 0, dataIdWrappers: 0 };
    for (const row of getRows(main)) {
      count.rows++;
      const d = rowDirection(row, panelRect);
      count[d ?? 'unknown']++;
      if (row.querySelector(S.text)) count.withText++;
    }
    count.dataIdWrappers = [...main.querySelectorAll(S.message)].filter((el) => el.querySelector(S.message)).length;
    return count;
  }

  function findIncomingTextSpans(main) {
    if (!main) return [];
    const panelRect = (main.querySelector(S.panel) || main).getBoundingClientRect();
    const spans = [];
    let last = null; // a message without markers continues the previous run
    for (const row of getRows(main)) {
      const dir = rowDirection(row, panelRect) ?? last;
      last = dir;
      if (dir !== 'in') continue;
      for (const span of row.querySelectorAll(S.text)) {
        if (!span.closest('.wat-translation')) spans.push(span);
      }
    }
    return spans;
  }

  // Plain text of a message span: emoji images become their alt text and
  // <br> becomes a newline.
  function extractText(node) {
    let out = '';
    for (const child of node.childNodes) {
      if (child.nodeType === 3) out += child.nodeValue;
      else if (child.nodeType === 1) {
        if (child.tagName === 'IMG') out += child.getAttribute('alt') || '';
        else if (child.tagName === 'BR') out += '\n';
        else out += extractText(child);
      }
    }
    return out;
  }

  // Where to put the toggle: just before the second-to-last header icon
  // (usually search), inside the row that holds the icons. Each icon is often
  // wrapped in its own <div>, so we climb to the common ancestor of the last
  // two icons and insert before the child that contains the first of them.
  // Returns {header, parent, before} or {header, parent: null} for fallback.
  function findHeaderSlot(main) {
    const header = main?.querySelector(S.header);
    if (!header) return null;
    const buttons = [...header.querySelectorAll(S.headerButtons)]
      .filter((b) => !b.closest('.wat-control') && !b.parentElement?.closest(S.headerButtons));
    if (buttons.length < 2) return { header, parent: null };
    const a = buttons[buttons.length - 2];
    const b = buttons[buttons.length - 1];
    let row = a.parentElement;
    while (row && !row.contains(b)) row = row.parentElement;
    if (!row || row === header.parentElement) return { header, parent: null };
    let before = a;
    while (before.parentElement !== row) before = before.parentElement;
    return { header, parent: row, before };
  }

  // ---------- translation source / result ----------

  const escapeHtml = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // "@Name" in its own element (not the whole message span).
  function isMention(el) {
    if (el.matches(S.text)) return false;
    const t = (el.textContent || '').trim();
    return t.length > 1 && t.length <= 60 && t.startsWith('@') && !el.querySelector(S.text);
  }

  const isAtom = (el) => el.matches(S.link) || isMention(el);

  /**
   * Turns a message span into what the translator needs:
   * - lines: one HTML string per line; links and mentions become
   *   <a data-w="i">…</a> placeholders that Bergamot keeps in place
   * - atoms: the original link/mention elements, by placeholder index
   * - text: plain text for language detection (without links and mentions)
   */
  function buildSource(span) {
    const lines = [''];
    const atoms = [];
    let text = '';
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) {
          lines[lines.length - 1] += escapeHtml(child.nodeValue);
          text += child.nodeValue;
        } else if (child.nodeType === 1) {
          if (child.tagName === 'BR') { lines.push(''); text += '\n'; }
          else if (child.tagName === 'IMG') {
            const alt = child.getAttribute('alt') || '';
            lines[lines.length - 1] += escapeHtml(alt);
            text += alt;
          } else if (isAtom(child)) {
            const i = atoms.length;
            const atomText = (child.textContent || '').trim();
            atoms.push({ el: child, text: atomText });
            lines[lines.length - 1] += `<a data-w="${i}">${escapeHtml(atomText)}</a>`;
            text += ' ';
          } else walk(child);
        }
      }
    };
    walk(span);
    // Text nodes may contain newlines too.
    const split = lines.flatMap((l) => l.split('\n'));
    return { lines: split, atoms, text: text.trim() };
  }

  // Clone of a link or mention for display in the translation.
  function cloneAtom(atom) {
    const c = atom.el.cloneNode(true);
    c.removeAttribute('id');
    c.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    if (c.matches(S.link)) { c.setAttribute('target', '_blank'); c.setAttribute('rel', 'noopener noreferrer'); }
    return c;
  }

  /**
   * Builds the translated content from Bergamot's HTML output. The output is
   * parsed in an inert document and only text nodes and clones of the
   * original links/mentions are inserted into WhatsApp's page.
   */
  function buildResult(doc, outLines, atoms) {
    const frag = doc.createDocumentFragment();
    const used = new Set();
    const parser = new DOMParser();
    const pieces = []; // {text} | {atom}
    outLines.forEach((html, li) => {
      if (li > 0) pieces.push({ text: '\n' });
      const body = parser.parseFromString(`<body>${html}</body>`, 'text/html').body;
      const walk = (node) => {
        for (const child of node.childNodes) {
          if (child.nodeType === 3) pieces.push({ text: child.nodeValue });
          else if (child.nodeType === 1) {
            const w = child.getAttribute('data-w');
            const atom = w !== null ? atoms[Number(w)] : null;
            if (atom && !used.has(atom)) {
              used.add(atom);
              pieces.push({ atom });
              // Bergamot may pull a neighbouring word into the placeholder:
              // keep whatever follows the original text.
              const inner = child.textContent || '';
              if (inner.startsWith(atom.text)) pieces.push({ text: inner.slice(atom.text.length) });
            } else if (!atom) walk(child);
          }
        }
      };
      walk(body);
    });
    // Placeholders the translation dropped: keep them at the end.
    for (const atom of atoms) if (!used.has(atom)) { pieces.push({ text: ' ' }); pieces.push({ atom }); }

    // Make sure links/mentions are separated from neighbouring words.
    const wordChar = /[\p{L}\p{N}]/u;
    let prevText = '';
    pieces.forEach((p, i) => {
      if (p.text !== undefined) {
        frag.appendChild(doc.createTextNode(p.text));
        prevText = p.text;
        return;
      }
      if (wordChar.test(prevText.slice(-1))) frag.appendChild(doc.createTextNode(' '));
      frag.appendChild(cloneAtom(p.atom));
      const next = pieces[i + 1];
      if (next?.text && wordChar.test(next.text[0])) next.text = ` ${next.text}`;
      prevText = '';
    });
    return frag;
  }

  globalThis.WAT_DOM = { getMain, getChatTitle, getChatKey, findIncomingTextSpans, extractText, findHeaderSlot, rowDirection, describeRows, buildSource, buildResult };
})();
