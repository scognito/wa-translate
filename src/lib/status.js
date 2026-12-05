// What the engine is doing right now, polled by the content script to show
// progress. Plain data only.
export const status = {
  phase: 'idle', // idle | downloading | loading | translating
  pair: null, // "en-is" while downloading/loading a model
  file: null, // file name while downloading
  loaded: 0, // bytes received for the current pair
  total: 0, // expected bytes for the current pair (0 = unknown)
  messages: 0, // messages being translated
};

export function setStatus(patch) {
  Object.assign(status, patch);
}
