// Firefox: a persistent background page can run the Bergamot engine (WASM in a
// Web Worker) directly.
import { createBergamotEngine } from './engine/bergamot.js';
import { startBackground } from './background/core.js';

globalThis.addEventListener?.('unhandledrejection', (e) => console.error('[wa-translate:bg] unhandled rejection', e.reason, e.reason?.stack));

startBackground({ api: browser, engine: createBergamotEngine() });
