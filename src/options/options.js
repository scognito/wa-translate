// Settings page: default engine and permission for Google Translate.
const GOOGLE_ORIGIN = 'https://translate.googleapis.com/*';
const $ = (id) => document.getElementById(id);

function setStatus(text, kind = '') {
  $('status').textContent = text;
  $('status').dataset.kind = kind;
}

async function refresh() {
  const allowed = await browser.permissions.contains({ origins: [GOOGLE_ORIGIN] }).catch(() => false);
  $('allow').hidden = allowed;
  $('revoke').hidden = !allowed;
  setStatus(allowed ? 'Google Translate is allowed.' : 'Google Translate is not allowed. Chats set to Google will show an error.', allowed ? 'ok' : '');
  return allowed;
}

// Tells open WhatsApp tabs that the permission changed.
const notify = (allowed) => browser.storage.local.set({ google: { allowed, changedAt: Date.now() } });

async function load() {
  const { defaults = {} } = await browser.storage.local.get('defaults');
  // Chrome's built-in AI (Translator API) exists only in Chrome 138+ desktop.
  const chromeAI = typeof globalThis.Translator?.create === 'function';
  $('chrome-engine').hidden = !chromeAI;
  const fallback = chromeAI ? 'chrome' : 'bergamot';
  const engine = defaults.engine === 'chrome' && !chromeAI ? 'bergamot' : defaults.engine || fallback;
  document.querySelector(`input[name="engine"][value="${engine}"]`).checked = true;
  await refresh();
}

// Firefox (140+, our minimum) also asks the user about data collection;
// Chrome has no such permission.
const IS_FIREFOX = typeof browser.runtime.getBrowserInfo === 'function';
const googlePermission = () => (IS_FIREFOX
  ? { origins: [GOOGLE_ORIGIN], data_collection: ['personalCommunications'] }
  : { origins: [GOOGLE_ORIGIN] });

// Must run directly from the click (user gesture) for the browser to show the prompt.
$('allow').addEventListener('click', async () => {
  const granted = await browser.permissions.request(googlePermission()).catch(() => false);
  await notify(!!granted);
  if (!(await refresh())) setStatus('Not allowed, so Google Translate cannot be used.', 'warn');
});

$('revoke').addEventListener('click', async () => {
  await browser.permissions.remove(googlePermission()).catch(() => {});
  await notify(false);
  await refresh();
});

document.querySelectorAll('input[name="engine"]').forEach((r) => r.addEventListener('change', async () => {
  const { defaults = {} } = await browser.storage.local.get('defaults');
  await browser.storage.local.set({ defaults: { ...defaults, engine: r.value } });
}));

load();
