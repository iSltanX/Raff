// الجرد البصري (6.1): أزرار ورقة الطابور وحوار التقسيم `push-btn`، ونمطها
// كان في settings.css وحده، فظهرت في اللوحة أزرارًا أصلية رمادية. كل ما
// ترسمه اللوحة بهذا الصنف له نمط في ورقة أنماط تحمّلها اللوحة.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = (file) => readFileSync(new URL(`../../src/${file}`, import.meta.url), 'utf8');

test('the queue sheet’s buttons are styled by a stylesheet the panel loads', () => {
  const linked = [...source('index.html').matchAll(/<link rel="stylesheet" href="([^"]+)"/gu)].map((m) => m[1]);
  // css/racks.css is linked by panel/racks.js when the racks are drawn.
  assert.match(source('js/panel/racks.js'), /'css\/racks\.css'/u);
  const css = [...linked, 'css/racks.css'].map(source).join('\n');
  for (const module of ['js/panel/queue.js', 'js/panel/split.js']) assert.match(source(module), /push-btn/u);
  assert.match(css, /\.queue-sheet \.push-btn\s*\{[^}]*background:/u, 'a base look');
  assert.match(css, /\.queue-sheet \.push-btn:disabled\s*\{/u, 'and a disabled one');
});
