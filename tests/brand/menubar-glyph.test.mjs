// The menu-bar glyph «المستندة» (ج٣, Sultan, 18/12/2026): one drawing in
// scripts/brand-geometry.mjs, four template states and the frames of a rack's
// copy and paste, all bundled as written by `npm run icons`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import * as brand from '../../scripts/brand-geometry.mjs';

const project = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(project, file));
const png = (svg) => new Resvg(svg, { fitTo: { mode: 'width', value: 36 } }).render();

test('the four states are one-colour 18 × 18 templates, each its own', () => {
  assert.deepEqual(Object.keys(brand.MENUBAR_STATES), ['capturing', 'paused', 'off', 'fault']);
  const seen = new Set();
  for (const [state, { svg, png: out }] of Object.entries(brand.MENUBAR_STATES)) {
    const drawn = brand.menubarSvg({ state });
    assert.equal(read(`src/assets/brand/${svg}`).toString(), drawn, `${svg} is current (npm run icons)`);
    assert.match(drawn, /viewBox="0 0 18 18"/u);
    // A template: black, and white or black only inside its masks.
    assert.doesNotMatch(drawn.replace(/<mask[\s\S]*?<\/mask>/gu, ''), /(?:fill|stroke)="(?!#000")[^"]*"/u, state);
    const bytes = read(`src-tauri/icons/${out}`);
    assert.ok(bytes.equals(png(drawn).asPng()), `${out} is rendered from ${svg}`);
    seen.add(bytes.toString('base64'));
  }
  assert.equal(seen.size, 4);
});

test('a rack\'s copy and paste are bundled frames, from rest to peak', () => {
  for (const [kind, key] of [['copy', 'lean'], ['paste', 'lift']]) {
    const values = brand.MOTION[kind][key];
    assert.equal(values.length, brand.MOTION.frames);
    values.forEach((value, k) => {
      const bytes = read(`src-tauri/icons/tray-motion/${kind}-${k + 1}.png`);
      assert.ok(bytes.equals(png(brand.menubarSvg({ [key]: value })).asPng()), `${kind}-${k + 1}.png`);
    });
  }
  // The peak: the card upright; the nuqta lifted, still clear of the frame.
  assert.equal(brand.MOTION.copy.lean.at(-1), 0);
  assert.ok(9.5 - brand.MOTION.paste.lift.at(-1) >= 1);
  // tray.rs plays them with the same lengths.
  const tray = read('src-tauri/src/tray.rs').toString();
  const ms = ({ up, hold, down }) => `[${[up, hold, down].map((v) => `${v}.0`).join(', ')}]`;
  assert.ok(tray.includes(`const COPY_MS: [f64; 3] = ${ms(brand.MOTION.copy)};`));
  assert.ok(tray.includes(`const PASTE_MS: [f64; 3] = ${ms(brand.MOTION.paste)};`));
  assert.ok(tray.includes(`const FRAMES: usize = ${brand.MOTION.frames};`));
});

test('at 2× every straight edge of the resting glyph falls on a whole pixel', () => {
  // Alpha is 0 or 255 along the plank's top and the bookend's sides.
  const image = png(brand.menubarSvg()).pixels;
  const alpha = (x, y) => image[(y * 36 + x) * 4 + 3];
  for (const x of [4, 12, 20, 26]) assert.equal(alpha(x, 26), 0, `x ${x} above the plank`);
  for (const x of [8, 16, 24]) assert.equal(alpha(x, 27), 255, `x ${x} on the plank`);
  for (const y of [7, 20]) {
    assert.equal(alpha(26, y), 0, `y ${y} left of the bookend`);
    assert.equal(alpha(27, y), 255, `y ${y} in the bookend`);
  }
});
