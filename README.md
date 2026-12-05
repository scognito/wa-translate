# WA Translate

Browser extension for **Firefox** and **Chrome** that translates the WhatsApp Web chats you choose.

- **On-device by default:** translation runs on your computer with [Bergamot](https://github.com/browsermt/bergamot-translator), the engine behind Firefox Translations, using Mozilla's models. Message text never leaves the browser.
- **Optional engines per chat:** Chrome's built-in AI (on-device, Chrome only) or Google Translate.
- **Per chat settings:** turn translation on/off, source language (auto-detect or fixed), target language and engine.
- **Language detection:** messages already in your language are left as they are.
- **Links and @mentions are preserved.** Hover over a translated message to see the original.

> Not affiliated with WhatsApp or Meta.

## Install for development

Requires Node.js 20+.

```bash
npm install
npm run build        # → dist/firefox and dist/chrome
```

### Firefox

```bash
npm run dev
```

This opens a separate Firefox with a persistent dev profile (`.dev-profile/`) and loads WhatsApp Web.
- The first time, scan the QR code. The login is kept.
- Edits in `src/` or `platform/` rebuild `dist/firefox`, and the extension reloads automatically.

Alternatively, in your normal Firefox: `about:debugging` → *Load Temporary Add-on* → `dist/firefox/manifest.json`.

### Chrome

```bash
npm run watch        # rebuilds dist/ on every change
```

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and select `dist/chrome`. It stays installed after restarts.
3. After a change, click the reload icon on the extension card, then reload WhatsApp.

## Usage

- In a chat, click the header control (**Auto→IT**) or press **Alt+Shift+T** (Option+Shift+T on macOS) to translate that chat.
- **▾** opens the chat's settings:
  - **From:** *Auto-detect*, or a fixed language.
  - **To:** defaults to the browser language. The last target you choose becomes the default for new chats.
  - New chats always start with **From: Auto-detect**. A fixed source language applies only to the chat where you set it.
  - **Engine:** on-device or Google.
- While a model downloads, the control shows `↓ 42%`. While it loads or translates, it shows a spinner.

### Engines

| Engine | Where translation happens | Setup |
|---|---|---|
| **On-device (Bergamot)**, the default in Firefox | On this computer | None. Each language model (~37 MB) downloads once from Mozilla and is cached |
| **Chrome built-in AI** (Chrome 138+ desktop only), the default in Chrome | On this computer, with Chrome's [Translator API](https://developer.chrome.com/docs/ai/translator-api) | None. Chrome downloads a language pack per pair; the first time, the button turns amber: click it once to allow the download |
| **Google Translate** | Google's servers; message text is sent to Google | Settings page → **Allow Google Translate** |

The Chrome built-in AI engine runs in the content script, because Chrome offers the Translator API only in page contexts, not in workers or the service worker.
- It supports 39 languages; Chrome has no API to list the supported pairs yet.
- Links and mentions use the same markers as the Google engine.
- It only appears in the ▾ panel when the browser provides the API, so never in Firefox.
- Where available, it is the default engine for chats without their own choice. You can change the default on the settings page.

The Google engine uses Google Translate's free web endpoint (`translate.googleapis.com/translate_a/single`), with no key.
- It is **not an official API and is outside Google's terms of service**. Google can rate-limit or change it at any time.
- Text is sent in the POST body, never in a URL. Messages are batched by language, with up to about 4,000 characters per request, and results are cached.
- If an answer does not line up with its batch, the affected messages are retried one by one.
- Google may still block the free endpoint after heavy use (an "I'm not a robot" page). The chat then shows an error, pauses retries for 2 minutes, and the on-device engines keep working.
- Access to `translate.googleapis.com` is an optional permission, requested only when you click **Allow**.

## Project layout

```
src/                     shared by both browsers
  content/               content script on web.whatsapp.com
    selectors.js         ALL WhatsApp DOM selectors (fix here when WhatsApp changes)
    dom.js               pure DOM helpers: chat id, incoming messages, links/mentions
    content.js           header control, settings panel, translation display
    compat.js            `browser` = `chrome` in Chrome
  background/core.js     detection, engine routing, Google, status, messages
  engine/bergamot.js     on-device engine: Bergamot worker, memory limits, cache
  lib/                   decide (skip/translate), registry (Mozilla models),
                         google (free endpoint client), markers (links/mentions
                         for plain-text engines), status, step
  options/               settings page: default engine, Google permission
platform/
  firefox/               MV2 manifest, background page (runs the engine)
  chrome/                MV3 manifest, service worker, offscreen document (runs the engine)
scripts/
  build.mjs              src + platform + Bergamot → dist/<browser>
  dev.mjs                Firefox dev loop (build --watch + web-ext run)
  package.mjs            zips for the stores + source zip
  diagnose.js            paste into the WhatsApp console to inspect its DOM (masked)
test/                    node --test (jsdom for the content script)
```

### How it works

- **Messages:** each message is a `[data-testid^="conv-msg-"]` row. A row is incoming if it has the `tail-in` icon, is outgoing if it has `tail-out` or status ticks, and otherwise is judged by its position.
- **Display:** the original text is hidden (`data-wat-hidden`) and a translated `<span>` is inserted after it. WhatsApp's own nodes are never rewritten.
- **Links and mentions:** these become placeholders that the engine keeps in place. The result is parsed in an inert document, so only text nodes and clones of the original links reach the page.
- **Memory:** at most 4 models stay loaded in the WASM engine. Switching to another language pair restarts the engine.
- **Chrome:** the service worker cannot run Web Workers, so the engine lives in an offscreen document and the service worker forwards calls to it.

## Scripts

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run build` | Build `dist/firefox` and `dist/chrome` |
| `npm run watch` | Rebuild on change |
| `npm run dev` | Firefox dev loop |
| `npm run lint` | `web-ext lint` on the Firefox build |
| `npm run package` | Zips for AMO / Chrome Web Store, plus a source zip from the last commit |

The version comes from `package.json` and is written into both manifests at build time.

## Releasing

- **Firefox (self-distributed):** run `npm run package`, then upload `dist/wa-translate-firefox-<version>.zip` on addons.mozilla.org (*On your own*) together with `dist/wa-translate-source-<version>.zip`. The reviewer note: `npm install && npm run build` reproduces `dist/firefox`. The engine is `@browsermt/bergamot-translator` 0.4.9 from npm, unmodified.
- **Chrome:** load `dist/chrome` unpacked, or upload `dist/wa-translate-chrome-<version>.zip` to the Chrome Web Store.

## Troubleshooting

- **Red button:** hover over it to read the error.
- **Content script log:** messages start with `[wa-translate]` in the WhatsApp tab's console.
- **Background log:** messages start with `[wa-translate:bg]`.
  - Firefox: `about:debugging` → WA Translate → Inspect.
  - Chrome: `chrome://extensions` → *service worker* and *offscreen.html* links.
- **WhatsApp changed its layout:** paste `scripts/diagnose.js` into the WhatsApp console and update `src/content/selectors.js`.

## Known limits

- **Mentions:** a kept @mention looks the same but is not clickable.
- **Detection:** close languages can be confused on short texts. Pick a fixed **From** language if needed.
- **Renamed chats:** chats are keyed by name when WhatsApp exposes no chat id, so turn translation on again after a rename.

## License

[MPL-2.0](LICENSE). Bergamot (bundled at build time) is MPL-2.0. The translation models are Mozilla's and are downloaded at run time.
