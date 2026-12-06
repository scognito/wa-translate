# Privacy policy: WA Translate

Last updated: 6 December 2026

WA Translate is a browser extension for Firefox and Chrome that translates the WhatsApp Web chats the user selects. It is an independent open-source project and is not affiliated with WhatsApp or Meta.

## What the extension does not do

- It does not collect, store or transmit personal data to the developer.
- It has no server, no analytics, no advertising and no tracking.
- It does not sell or share data with anyone.

## Data processed on the device

To translate a chat, the extension reads the text of the messages shown on the WhatsApp Web page inside the browser. What happens next depends on the translation engine the user chooses:

- **Bergamot (on-device):** the translation runs entirely in the browser. Message text never leaves the device. The only network traffic is the one-time download of language models from Mozilla's public model storage (hosted on `storage.googleapis.com`). No message content is included in these downloads.
- **Chrome built-in AI (Chrome only, on-device):** the translation runs inside Chrome using its built-in Translator API. Message text never leaves the device. Chrome itself may download language packs the first time a language pair is used.
- **Google Translate (optional, off by default):** this engine is used only after the user explicitly allows it in the extension settings, and the browser asks for permission. When used, the text of the messages to translate is sent to Google's translation service (`translate.googleapis.com`) and is subject to Google's privacy policy. The user can withdraw this permission at any time in the extension settings.

## Data stored on the device

The extension stores the following in the browser's local extension storage:

- per-chat settings (whether translation is on, source and target language, chosen engine), keyed by the chat's identifier or title;
- the default engine and other preferences;
- downloaded language models and a cache of recent translations.

This data stays on the device and is removed when the extension is uninstalled.

## Permissions

- `storage`: save the settings and caches described above.
- Access to `web.whatsapp.com`: show the translation button and translate messages on that page.
- Access to `storage.googleapis.com`: download Bergamot language models.
- `offscreen` (Chrome only): run the Bergamot engine in the background.
- Optional access to `translate.googleapis.com`: requested only if the user enables the Google Translate engine.

## Contact

Questions and issues: https://github.com/scognito/wa-translate/issues
