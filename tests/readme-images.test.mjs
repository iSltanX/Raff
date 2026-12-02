// The README's pictures (8.0): every one it shows is in docs/assets/readme/,
// nothing there is left behind when a picture is replaced, each <picture> is
// one image in Light and Dark at the same 2× size, and every image is
// described in Arabic.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const readme = readFileSync(path.join(project, 'README.md'), 'utf8');
const DIR = 'docs/assets/readme';

/** A PNG's width and height in pixels, from its IHDR. */
function pngSize(file) {
  const bytes = readFileSync(path.join(project, file));
  assert.equal(bytes.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

const referenced = [...readme.matchAll(/(?:src|srcset)="(docs\/assets\/readme\/[^"]+)"/gu)].map((m) => m[1]);

test('every README picture is in the folder, and nothing in the folder is left unused', () => {
  const files = readdirSync(path.join(project, DIR))
    .filter((f) => !f.startsWith('.'))
    .map((f) => `${DIR}/${f}`);
  for (const ref of referenced) assert.ok(files.includes(ref), `${ref} is missing`);
  for (const file of files) assert.ok(referenced.includes(file), `${file} is not in the README`);
});

test('each <picture> is one image in Dark and Light, the same size, at 2×', () => {
  const pictures = [...readme.matchAll(/<picture>([\s\S]*?)<\/picture>/gu)].map((m) => m[1]);
  assert.ok(pictures.length >= 10, `only ${pictures.length} pictures`);
  for (const body of pictures) {
    const dark = body.match(/media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"/u)?.[1];
    const light = body.match(/<img src="([^"]+)"/u)?.[1];
    assert.ok(dark && light, `a picture without both appearances: ${body}`);
    assert.match(dark, /-dark\.png$/u);
    assert.match(light, /-light\.png$/u);
    assert.equal(dark.replace(/-dark\.png$/u, ''), light.replace(/-light\.png$/u, ''), `${dark} and ${light} are two images`);
    const [w, h] = pngSize(light);
    assert.deepEqual(pngSize(dark), [w, h], `${dark} and ${light} differ in size`);
    assert.equal((w % 2) + (h % 2), 0, `${light} is not drawn at 2×`);
  }
});

test('every README image is described in Arabic', () => {
  const images = [...readme.matchAll(/<img [^>]*>/gu)].map((m) => m[0]);
  assert.ok(images.length >= 12);
  for (const img of images) {
    const alt = img.match(/alt="([^"]*)"/u)?.[1] ?? '';
    assert.match(alt, /[؀-ۿ]{3}/u, `${img} needs an Arabic description`);
  }
});
