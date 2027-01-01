// Keep CommonJS mocks and browser globals local to each verifier process.
const { registerHooks } = require('node:module');
const { readFileSync } = require('node:fs');
const { fileURLToPath } = require('node:url');
const { transformSync } = require('esbuild');

// Browser-only modules read the trusted URL origin during initialization.
globalThis.location ??= new URL("http://127.0.0.1:3000/");

registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      if (error.code !== 'MODULE_NOT_FOUND' || !specifier.startsWith('.')) throw error;
      return nextResolve(specifier + '.ts', context);
    }
  },
  load(url, context, nextLoad) {
    if (!url.startsWith('file:') || !url.endsWith('.ts')) return nextLoad(url, context);
    const sourcefile = fileURLToPath(url);
    const { code } = transformSync(readFileSync(sourcefile, 'utf8'), {
      loader: 'ts',
      format: 'cjs',
      target: 'node22',
      sourcefile,
      sourcemap: 'inline',
      define: { 'import.meta.env': JSON.stringify({ MODE: 'test' }) },
    });
    return { format: 'commonjs', source: code, shortCircuit: true };
  },
});
