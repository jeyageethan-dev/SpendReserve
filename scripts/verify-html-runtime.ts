import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInitialHtmlRuntimeState, isHtmlRuntimeRoute } from '../src/html-runtime/contracts';
import { htmlRuntimePath, safeHtmlRuntimeRoute } from '../src/html-runtime/navigation';

const root = resolve(import.meta.dirname, '..');
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

const dist = resolve(root, process.env.VERIFY_HTML_DIST || 'dist');
assert.ok(existsSync(resolve(dist, 'html-runtime.html')), 'Vite must build the HTML-first entry');
const html = readFileSync(resolve(dist, 'html-runtime.html'), 'utf8');
assert.match(html, /id="spenddesk-html-runtime"/);
const asset = html.match(/<script type="module"[^>]* src="(?:\.\/|\/)?(assets\/html-runtime-[^"]+\.js)"/)?.[1];
assert.ok(asset, 'HTML foundation must load its own built module');
const javascript = readFileSync(resolve(dist, asset), 'utf8');
assert.match(javascript, /Ready — engine initialized, no React mounted/);
assert.doesNotMatch(html, /src="[^"]*(?:main\.tsx|assets\/app-)/);
assert.doesNotMatch(read('src/html-runtime/entry.ts'), /from ['"]react['"]/);

const state = createInitialHtmlRuntimeState('foundation');
assert.equal(state.schemaVersion, 1);
assert.equal(state.identity.storageScope, 'guest');
assert.equal(state.workspace, null);
assert.equal(isHtmlRuntimeRoute('dashboard'), true);
assert.equal(isHtmlRuntimeRoute('unknown'), false);
assert.equal(safeHtmlRuntimeRoute('../../outside'), 'foundation');
assert.equal(htmlRuntimePath('foundation'), './html-runtime.html');
assert.equal(htmlRuntimePath('records'), './records.html');

console.log('HTML runtime foundation checks passed.');
