// Paste into the Web Console of the WhatsApp Web tab (with a chat open).
// Prints the structure the extension depends on and copies it to the
// clipboard. Message text, names and digits are masked: only tags, UI ids
// (data-testid, data-icon) and class names are kept.
(() => {
  const KEEP_RAW = ['data-testid', 'data-icon', 'role', 'class', 'dir'];
  const ATTRS = [...KEEP_RAW, 'id', 'data-id', 'aria-label', 'title', 'data-pre-plain-text'];
  const mask = (s) => String(s ?? '').replace(/\d/g, '9').replace(/[^\s@._9-]/g, 'x');
  const cls = (v) => v.split(' ').filter((c) => !/^x[a-z0-9]{3,}$/.test(c)).join(' ');
  const shape = (el, depth, max, rawLabels) => {
    if (!el || depth > max) return '';
    const attrs = [...el.attributes].filter((a) => ATTRS.includes(a.name)).map((a) => {
      let v = a.value;
      if (a.name === 'class') v = cls(v);
      else if (a.name === 'aria-label' && rawLabels) v = v.replace(/\d/g, '9');
      else if (!KEEP_RAW.includes(a.name)) v = mask(v);
      else v = v.replace(/\d/g, '9').replace(/[A-Za-z0-9]{16,}/g, 'ID');
      return v ? `${a.name}="${v}"` : '';
    }).filter(Boolean).join(' ');
    const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.nodeValue.trim()) ? ' [text]' : '';
    const kids = [...el.children].map((c) => shape(c, depth + 1, max, rawLabels)).join('');
    return `${'  '.repeat(depth)}<${el.tagName.toLowerCase()} ${attrs}>${text}\n${kids}`;
  };
  const main = document.querySelector('#main');
  const header = main?.querySelector('header');
  const rows = [...(main?.querySelectorAll('[data-id]') || [])].slice(-4);
  const out = [
    `#main: ${!!main} | header: ${!!header} | [data-id]: ${main?.querySelectorAll('[data-id]').length}`,
    `.message-in: ${main?.querySelectorAll('.message-in').length} | .message-out: ${main?.querySelectorAll('.message-out').length}`,
    `span.selectable-text.copyable-text: ${main?.querySelectorAll('span.selectable-text.copyable-text').length}`,
    `[data-pre-plain-text]: ${main?.querySelectorAll('[data-pre-plain-text]').length}`,
    `data-icons in #main: ${JSON.stringify([...new Set([...(main?.querySelectorAll('[data-icon]') || [])].map((e) => e.getAttribute('data-icon')))])}`,
    `data-testids in #main: ${JSON.stringify([...new Set([...(main?.querySelectorAll('[data-testid]') || [])].map((e) => e.getAttribute('data-testid').replace(/\d/g, '9').replace(/[A-Za-z0-9]{16,}/g, 'ID')))])}`,
    '--- header (depth 9) ---',
    shape(header, 0, 9, true),
    '--- last 4 [data-id] elements (masked) ---',
    ...rows.map((el, i) => `# row ${i + 1}\n` + shape(el, 0, 18, false)),
  ].join('\n');
  console.log(out);
  try { copy(out); console.log('(copied to clipboard)'); } catch { /* copy() only exists in the console */ }
})();
