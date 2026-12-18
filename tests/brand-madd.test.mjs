// «المدّ»: the approved word (18 December 2026). These are the decisions a
// regression would pass through: every drawing is the source paths byte for
// byte, the two halves share one frame, and the brand has one set of colours
// in the generator and tokens.css. The menu-bar glyph has its own test
// (tests/brand/menubar-glyph.test.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import * as brand from '../scripts/brand-geometry.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(here, '..');
const read = (file) => readFileSync(path.join(project, file), 'utf8');

const viewBox = (svg) => svg.match(/viewBox="([^"]+)"/u)[1].split(/\s+/u).map(Number);
const paths = (svg) => [...svg.matchAll(/<path[^>]*? d="([^"]+)"/gu)].map((m) => m[1]);
/** The source file's paths, one per letter. */
const source = new Map(
  [...read('docs/brand/source/Raff-AR.svg').matchAll(/<path[^>]*>/gu)].map((m, i) => [i, m[0]]),
);
const approved = read('docs/brand/assets/ar-color.svg');
const letter = (name) => approved.match(new RegExp(`data-src="ar:${name}" d="([^"]+)"`, 'u'))[1];

test('the word the app draws is the approved file, letter for letter', () => {
  assert.equal(source.size, 4, 'raa, faa, dot and shadda in the source');
  const { base, shadda } = brand.word();
  assert.equal(base, ['raa', 'faa', 'dot'].map(letter).join(' '));
  assert.equal(shadda, letter('shadda'));
  assert.deepEqual([brand.FRAME.width, brand.FRAME.height], viewBox(approved).slice(2), 'the frame is the word, no more');
});

test('the brand colours are one in the generator and in tokens.css', () => {
  const tokens = read('src/tokens.css');
  const pick = (scope, name) =>
    tokens.match(new RegExp(`${scope.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\s*\\{[^}]*${name}:\\s*(#[0-9a-f]{6});`, 'u'))?.[1];
  assert.equal(pick(':root', '--brand-ink'), brand.COLOUR.ink);
  assert.equal(pick(':root', '--brand-accent'), brand.COLOUR.shadda);
  assert.equal(pick(":root[data-appearance='dark']", '--brand-ink'), brand.COLOUR.darkInk);
  assert.equal(pick(":root[data-appearance='dark']", '--brand-accent'), brand.COLOUR.darkShadda);
  // The icon is light in every appearance (ت٦٨): its plate is teal 50.
  assert.equal(brand.COLOUR.plate, '#edfafa');
  const icon = brand.appIconSvg();
  for (const colour of [brand.COLOUR.plate, brand.COLOUR.ink, brand.COLOUR.shadda]) {
    assert.ok(icon.includes(`fill="${colour}"`), `the 1024 master uses ${colour}`);
  }
});

test('the two halves share one frame, so the shadda lands where the source puts it', () => {
  assert.deepEqual(viewBox(brand.markBaseSvg()), viewBox(brand.markCardSvg()));
  assert.equal(paths(brand.markCardSvg()).length, 1, 'the card is the shadda alone');
  // What the panel's footer and every mask draws, as written by npm run icons.
  for (const [file, svg] of [
    ['mark', brand.markSvg()],
    ['mark-base', brand.markBaseSvg()],
    ['mark-card', brand.markCardSvg()],
    ['mark-micro-base', brand.markBaseSvg()],
    ['mark-micro-card', brand.markCardSvg()],
  ]) {
    assert.equal(read(`src/assets/brand/${file}.svg`), svg, `${file}.svg is current (run npm run icons)`);
  }
});

test('the app icon is the approved one, and its layers sit where it draws the word', () => {
  assert.equal(read('src/assets/app-icon/raff-app-icon.svg'), read('docs/brand/assets/app-icon.svg'));
  const transform = /<g transform="translate\([\d.]+ [\d.]+\) scale\([\d.]+\)">/u;
  const master = brand.appIconSvg().match(transform)[0];
  for (const layer of ['word', 'shadda']) {
    const svg = brand.iconLayerSvg(layer);
    assert.equal(svg.match(transform)[0], master, layer);
    assert.equal(read(`src/assets/brand/icon-layer-${layer}.svg`), svg, `icon-layer-${layer}.svg is current`);
  }
});

/** Renders an SVG at `width` px and reads the alpha (0–255) at SVG coordinates. */
function raster(svg, width) {
  const image = new Resvg(svg, { fitTo: { mode: 'width', value: width } }).render();
  const [, , w] = viewBox(svg);
  const k = image.width / w;
  const rgba = image.pixels;
  return {
    width: image.width,
    height: image.height,
    alphaAtPixel: (px, py) => rgba[(py * image.width + px) * 4 + 3],
    alpha: (x, y) => rgba[(Math.floor(y * k) * image.width + Math.floor(x * k)) * 4 + 3],
  };
}

test('the word on the 1024 icon is the plate divided by φ, centred', () => {
  const [, x, y, k] = brand.appIconSvg().match(/translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/u).map(Number);
  const phi = (1 + Math.sqrt(5)) / 2;
  const { x: left, y: top, width, height } = brand.FRAME;
  assert.ok(Math.abs(width * k - 824 / phi) < 0.05, 'width = 824 ÷ φ');
  assert.ok(Math.abs(x + (left + width / 2) * k - 512) < 0.05, 'centred across');
  assert.ok(Math.abs(y + (top + height / 2) * k - 512) < 0.05, 'centred down');
});

test('the icon draws ink and teal inside its plate, down to 16 px', () => {
  for (const size of [16, 32, 128]) {
    const image = raster(brand.appIconSvg(), size);
    assert.equal(image.width, size);
    assert.equal(image.alphaAtPixel(0, 0), 0, `${size} px: the corner is clear`);
    assert.equal(image.alphaAtPixel(size / 2, size / 2), 255, `${size} px: the plate is solid`);
  }
});
