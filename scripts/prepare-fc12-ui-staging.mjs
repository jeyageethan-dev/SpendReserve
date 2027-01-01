import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';

const output = process.argv[2];
if (!output) throw new Error('Pass a staging-only Vercel output directory.');
const root = resolve(output, 'static', 'SpendReserve');
const basename = '/SpendReserve/';
const appRoutes = ['dashboard', 'transactions', 'analytics', 'lend-borrow', 'integrations', 'settings'];
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const backend = new URL(process.env.VITE_SUPABASE_URL || 'invalid');
if (backend.origin === 'https://nlomzcogrzaejbwnhmjx.supabase.co' ||
    !/^https:\/\/[a-z0-9]{20}\.supabase\.co$/.test(backend.origin)) {
  throw new Error('Set the isolated staging backend.');
}
const publicAssets = [
  'manifest.webmanifest',
  ...['sr-light', 'sr-dark', 'sr-light-padded', 'sr-dark-padded', 'sr-word-light', 'sr-word-dark'].map(name => name + '.png'),
  ...['icon-192', 'icon-512', 'icon-192-maskable', 'icon-512-maskable'].map(name => `pwa/${name}.png`),
];
for (const asset of publicAssets) {
  const target = resolve(root, asset);
  await mkdir(resolve(target, '..'), { recursive: true });
  await cp(asset, target);
}
for (const page of ['privacy', 'terms']) {
  const file = resolve(root, `${page}.html`);
  const html = await readFile(file, 'utf8');
  await writeFile(file, html.replaceAll('./assets/', basename + 'assets/'));
}

const polish = await readFile('scripts/postbuild-ui-fix.js', 'utf8');
const raw = await readFile(resolve(root, 'app/index.html'), 'utf8');
const shell = raw
  .replace(/<link rel="manifest"[^>]*>/g, '')
  .replace('<head>', `<head><link rel="manifest" href="${basename}manifest.webmanifest?v=1">`)
  .replace('</body>', '<script>/* Final interaction polish */' + polish + '</script></body>');
await writeFile(resolve(root, 'app/index.html'), shell);
for (const route of appRoutes) {
  const directory = resolve(root, 'app', route);
  await mkdir(directory, { recursive: true });
  await writeFile(resolve(directory, 'index.html'), shell.replaceAll('../assets/', '../../assets/'));
}

const privateRoot = resolve(output, 'static/index.html');
await writeFile(privateRoot, '<!doctype html><html lang="en"><meta charset="utf-8"><title>SpendReserve</title><a href="/SpendReserve/">Open SpendReserve</a><script>location.replace("/SpendReserve/" + location.search + location.hash)</script></html>');
const routes = [{
  src: '/(.*)',
  headers: {
    'Content-Security-Policy': `connect-src 'self' ${backend.origin} wss://${backend.host}`,
    'X-Robots-Tag': 'noindex, nofollow',
    'X-Content-Type-Options': 'nosniff',
    'X-FC12-Commit': revision,
  },
  continue: true,
}, { handle: 'filesystem' }];
for (const page of ['', 'login', 'signup', 'app', ...appRoutes.map(route => 'app/' + route)]) {
  const path = basename + page;
  const canonical = path.replace(/\/$/, '');
  routes.push({ src: canonical + '/?', dest: canonical + '/index.html' });
}
routes.push({ src: '/(?:SpendReserve/(?:login|signup)/)?(terms|privacy)\\.html', dest: '/SpendReserve/$1.html' });
await writeFile(resolve(output, 'config.json'), JSON.stringify({ version: 3, routes }, null, 2));
