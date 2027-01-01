import { createServer } from 'vite';

// Execute through Vite's module runner so browser modules receive import.meta.env
// without inheriting any local or production environment files.
const server = await createServer({
  configFile: false,
  envFile: false,
  mode: 'test',
  optimizeDeps: { noDiscovery: true, include: [] },
  server: { middlewareMode: true, hmr: false, watch: null },
});
try {
  await server.ssrLoadModule('/scripts/verify-core-engine.ts');
} finally {
  await server.close();
}
