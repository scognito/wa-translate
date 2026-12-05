// Chrome exposes the extension API as `chrome` (promise-based in MV3);
// the rest of the code uses Firefox's `browser`. Harmless in Firefox.
globalThis.browser ??= globalThis.chrome;
