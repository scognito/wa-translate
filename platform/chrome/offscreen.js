// Chrome offscreen document: hosts the Bergamot engine and answers calls from
// the service worker. Only the chrome.runtime API is available here.
import { createBergamotEngine } from './engine/bergamot.js';

const engine = createBergamotEngine();
const OPS = new Set(['translate', 'canTranslate', 'languages', 'status']);

globalThis.addEventListener?.('unhandledrejection', (e) => console.error('[wa-translate:bg] unhandled rejection', e.reason, e.reason?.stack));

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.target !== 'offscreen' || !OPS.has(msg.op)) return false;
  Promise.resolve()
    .then(() => engine[msg.op](...(msg.args || [])))
    .then(
      (value) => sendResponse({ ok: true, value }),
      (e) => sendResponse({ ok: false, error: e?.message || String(e), name: e?.name }),
    );
  return true;
});
