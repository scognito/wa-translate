// Runs one step and labels any error with the step's name, so a bare
// DOMException ("The operation was aborted") still says where it came from.
export async function step(name, fn) {
  try {
    return await fn();
  } catch (e) {
    if (e?.watStep) throw e;
    const err = new Error(`${name}: ${e?.name || 'Error'}: ${e?.message || e}`);
    err.watStep = name;
    err.cause = e;
    throw err;
  }
}

export const log = (...a) => console.info('[wa-translate:bg]', ...a);
