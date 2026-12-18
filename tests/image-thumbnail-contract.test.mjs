import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(here, '..');
const read = (file) => readFileSync(path.join(project, file), 'utf8');
/** The panel's source since 2.1: panel.js and its modules under src/js/panel/
 *  and src/js/actions/, read in full. */
const panelSource = () =>
  [
    'src/js/panel.js',
    ...['panel', 'actions'].flatMap((dir) =>
      readdirSync(new URL(`../src/js/${dir}`, import.meta.url), { recursive: true })
        .filter((f) => f.endsWith('.js'))
        .sort()
        .map((f) => `src/js/${dir}/${f}`)
    ),
  ]
    .map(read)
    .join('\n');

test('native and CSS thumbnail contracts agree at 2x without cropping', () => {
  const monitor = read('src-tauri/src/monitor.rs');
  assert.match(monitor, /const THUMB_MAX_W: u32 = 128;/u);
  assert.match(monitor, /const THUMB_MAX_H: u32 = 80;/u);
  assert.match(monitor, /decoded\.thumbnail\(THUMB_MAX_W, THUMB_MAX_H\)/u);

  const css = read('src/panel.css');
  assert.match(css, /\.preview-thumb\s*\{[^}]*width:\s*64px;[^}]*height:\s*40px;/su);
  assert.match(css, /\.preview-thumb img\s*\{[^}]*object-fit:\s*contain;/su);
  assert.doesNotMatch(css, /\.preview-thumb img\s*\{[^}]*object-fit:\s*cover;/su);
});

test('image rows expose a designed loading/fallback surface', () => {
  const panel = panelSource();
  assert.match(panel, /placeholder\.append\(createIcon\(IMAGE, 'preview-thumb-icon'\)\)/u);
  assert.match(panel, /thumb\.dataset\.state = 'loading'/u);
  assert.match(panel, /thumb\.dataset\.state = 'ready'/u);
  assert.match(panel, /thumb\.dataset\.state = 'unavailable'/u);

  const css = read('src/panel.css');
  assert.match(css, /\.preview-thumb-placeholder\s*\{/u);
  assert.match(css, /\.preview-thumb\[data-state='ready'\] img\s*\{[^}]*opacity:\s*1;/su);
});
