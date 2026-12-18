// The READMEs' pictures (8.0, two languages since 6.2): every one they show is
// in docs/assets/readme/, nothing there is left behind when a picture is
// replaced, each <picture> is one image in Light and Dark at the same 2× size,
// the two languages show the same pictures, and every image is described in
// its page's language.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = 'docs/assets/readme';
const READMES = ['README.md', 'README.en.md'].map((file) => ({ file, text: readFileSync(path.join(project, file), 'utf8') }));

/** A PNG's width and height in pixels, from its IHDR. */
function pngSize(file) {
  const bytes = readFileSync(path.join(project, file));
  assert.equal(bytes.toString('latin1', 1, 4), 'PNG', `${file} is a PNG`);
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
}

const referenced = (text) => [...text.matchAll(/(?:src|srcset)="(docs\/assets\/readme\/[^"]+)"/gu)].map((m) => m[1]);
const pictures = (text) => [...text.matchAll(/<picture>([\s\S]*?)<\/picture>/gu)].map((m) => m[1]);

test('every README picture is in the folder, and nothing in the folder is left unused', () => {
  const files = readdirSync(path.join(project, DIR))
    .filter((f) => !f.startsWith('.'))
    .map((f) => `${DIR}/${f}`);
  const used = READMES.flatMap(({ text }) => referenced(text));
  for (const ref of used) assert.ok(files.includes(ref), `${ref} is missing`);
  for (const file of files) assert.ok(used.includes(file), `${file} is in neither README`);
});

test('each <picture> is one image in Dark and Light, the same size, at 2×', () => {
  for (const { file, text } of READMES) {
    assert.ok(pictures(text).length >= 12, `${file}: only ${pictures(text).length} pictures`);
    for (const body of pictures(text)) {
      const dark = body.match(/media="\(prefers-color-scheme: dark\)" srcset="([^"]+)"/u)?.[1];
      const light = body.match(/<img src="([^"]+)"/u)?.[1];
      assert.ok(dark && light, `${file}: a picture without both appearances: ${body}`);
      assert.match(dark, /-dark\.png$/u);
      assert.match(light, /-light\.png$/u);
      assert.equal(dark.replace(/-dark\.png$/u, ''), light.replace(/-light\.png$/u, ''), `${dark} and ${light} are two images`);
      const [w, h] = pngSize(light);
      assert.deepEqual(pngSize(dark), [w, h], `${dark} and ${light} differ in size`);
      assert.equal((w % 2) + (h % 2), 0, `${light} is not drawn at 2×`);
    }
  }
});

test('both READMEs show the same pictures, each in its own language', () => {
  // The installer window is one picture for both: the DMG has no language.
  const slots = (text) => pictures(text).map((body) => body.match(/<img src="([^"]+)"/u)[1].replace(/(-en)?-light\.png$/u, ''));
  assert.deepEqual(slots(READMES[0].text), slots(READMES[1].text));
  for (const ref of referenced(READMES[1].text)) {
    if (/raff-icon|install-dmg/u.test(ref)) continue;
    assert.match(ref, /-en-(light|dark)\.png$/u, `README.en.md shows an Arabic picture: ${ref}`);
  }
  for (const ref of referenced(READMES[0].text)) assert.doesNotMatch(ref, /-en-(light|dark)\.png$/u);
});

test('every README image is described in the page’s language', () => {
  for (const { file, text } of READMES) {
    const images = [...text.matchAll(/<img [^>]*>/gu)].map((m) => m[0]);
    assert.ok(images.length >= 14, `${file}: only ${images.length} images`);
    for (const img of images) {
      const alt = img.match(/alt="([^"]*)"/u)?.[1] ?? '';
      if (file === 'README.md') assert.match(alt, /[؀-ۿ]{3}/u, `${img} needs an Arabic description`);
      else assert.match(alt, /[A-Za-z]{3}/u, `${img} needs an English description`);
    }
  }
});
