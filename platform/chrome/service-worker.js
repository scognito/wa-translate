// Chrome (MV3): the service worker cannot start the Web Worker that Bergamot
// needs, and Chrome stops it when idle. So the engine runs in an offscreen
// document, and this worker forwards engine calls to it.
import { startBackground } from './background/core.js';

const OFFSCREEN_URL = 'offscreen.html';
let creating = null;

async function hasOffscreen() {
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function ensureOffscreen() {
  if (await hasOffscreen()) return;
  creating ??= chrome.offscreen.createDocument({
    url: OFFSCREEN_URL,
    reasons: ['WORKERS'],
    justification: 'Runs the on-device translation engine (WebAssembly in a Web Worker).',
  }).finally(() => { creating = null; });
  await creating;
}

async function call(op, ...args) {
  await ensureOffscreen();
  const res = await chrome.runtime.sendMessage({ target: 'offscreen', op, args });
  if (!res) throw new Error('No response from the translation engine');
  if (!res.ok) throw Object.assign(new Error(res.error), { name: res.name || 'Error' });
  return res.value;
}

const engine = {
  translate: (from, to, html) => call('translate', from, to, html),
  canTranslate: (from, to) => call('canTranslate', from, to),
  languages: () => call('languages'),
  // Do not start the engine just to ask how it is doing.
  status: async () => ((await hasOffscreen()) ? call('status') : { phase: 'idle' }),
};

startBackground({ api: chrome, engine });
