// Node ESM resolve hook: lets node import the Vite-style extensionless relative imports used
// by src/racingLeague/** (e.g. `import … from '../shared/pointsSystem'`).
// On ERR_MODULE_NOT_FOUND / ERR_UNSUPPORTED_DIR_IMPORT for a relative or absolute-path specifier,
// retries with '.js', '.mjs', '/index.js', '/index.mjs'. Installed by tests/sim/register.mjs.

const CANDIDATES = ['.js', '.mjs', '/index.js', '/index.mjs'];

const isPathLike = (s) => s.startsWith('./') || s.startsWith('../') || s.startsWith('/') || s.startsWith('file:');

export async function resolve(specifier, context, nextResolve) {
  try {
    return await nextResolve(specifier, context);
  } catch (err) {
    const retryable = err && (err.code === 'ERR_MODULE_NOT_FOUND' || err.code === 'ERR_UNSUPPORTED_DIR_IMPORT');
    if (!retryable || !isPathLike(specifier)) throw err;
    const base = specifier.replace(/\/$/, '');
    for (const suffix of CANDIDATES) {
      try {
        return await nextResolve(base + suffix, context);
      } catch {
        // try next candidate
      }
    }
    throw err;
  }
}
