// «المدّ» by construction: the approved word mark (2026-11-19, canvas «رفّ —
// الهوية», boards F-Mark and R3-Madd). These are the decisions a regression
// would pass through: the grid and its golden zones, the pixel master's edges
// on whole points, the two halves sharing one frame, the four menu-bar states
// differing in the shadda's slot only, and one colour for the brand in both
// the generator and tokens.css.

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
const paths = (svg) => [...svg.matchAll(/<path d="([^"]+)"/gu)].map((m) => m[1]);

/** The fixed coordinate of every horizontal or vertical straight segment. */
function straightEdges(d) {
  const tokens = d.match(/[MLAZ]|-?\d*\.?\d+(?:e-?\d+)?/gu);
  const edges = [];
  let i = 0;
  let cmd = null;
  let cur = [0, 0];
  let start = [0, 0];
  const take = (n) => tokens.slice(i, (i += n)).map(Number);
  const seg = ([ax, ay], [bx, by]) => {
    if (ax === bx && ay !== by) edges.push(bx);
    else if (ay === by && ax !== bx) edges.push(by);
  };
  while (i < tokens.length) {
    if (/[MLAZ]/u.test(tokens[i])) {
      cmd = tokens[i++];
      if (cmd === 'Z') {
        seg(cur, start);
        cur = start;
        continue;
      }
    }
    if (cmd === 'M') {
      cur = start = take(2);
      cmd = 'L';
    } else if (cmd === 'L') {
      const next = take(2);
      seg(cur, next);
      cur = next;
    } else if (cmd === 'A') {
      cur = take(7).slice(5);
    }
  }
  return edges;
}

test('the word sits on a 26 × 16 grid whose zones are consecutive Fibonacci numbers', () => {
  assert.deepEqual(brand.FRAME, { width: 26, height: 16 });
  // Across: the faa and its plank 13, its head 8, the gap and «ر» 5.
  // Down: the dot and its gap 3, the body 8, the tail of «ر» 5.
  assert.deepEqual(brand.ZONES.columns, [13, 8, 5]);
  assert.deepEqual(brand.ZONES.rows, [3, 8, 5]);
  assert.equal(brand.ZONES.columns.reduce((a, b) => a + b), brand.FRAME.width);
  assert.equal(brand.ZONES.rows.reduce((a, b) => a + b), brand.FRAME.height);
  const phi = (1 + Math.sqrt(5)) / 2;
  assert.ok(Math.abs(brand.FRAME.width / brand.FRAME.height - phi) < 0.01, 'the whole word is a golden rectangle, 13 : 8');
});

test('at 16 pt every straight edge of the pixel master falls on a whole point', () => {
  // One unit is one point, so a 16 pt glyph is crisp: only the arcs are
  // smoothed, and the one half unit is the top of the shadda's middle tooth.
  const base = brand.microBaseSvg();
  const card = brand.microCardSvg();
  assert.deepEqual(viewBox(base), [0, 0, 26, 16]);
  assert.deepEqual(viewBox(card), [0, 0, 26, 16]);
  const edges = [...paths(base), ...paths(card)].flatMap(straightEdges);
  const off = edges.filter((v) => !Number.isInteger(v));
  assert.equal(edges.length, 27);
  assert.deepEqual(off, [5.5], 'only the middle tooth of the shadda');
});

test('the two halves share one frame, so the shadda lands on the plank', () => {
  for (const [base, card] of [
    [brand.markBaseSvg(), brand.markCardSvg()],
    [brand.microBaseSvg(), brand.microCardSvg()],
  ]) {
    assert.deepEqual(viewBox(base), viewBox(card));
    assert.equal(paths(card).length, 1, 'the card is the shadda alone');
  }
  // The large drawing lets its round ends overshoot by 0.12 below the grid.
  assert.deepEqual(viewBox(brand.markBaseSvg()), [0, 0, 26, 16.12]);
});

test('the four menu-bar states keep the word and change the shadda’s slot only', () => {
  const states = ['capturing', 'paused', 'off', 'fault'];
  const svgs = states.map((s) => brand.menubarSvg(s));
  const word = paths(brand.microBaseSvg())[0];
  for (const [i, svg] of svgs.entries()) {
    assert.deepEqual(viewBox(svg), [0, 0, 26, 16], states[i]);
    assert.ok(svg.includes(word), `${states[i]} keeps the word`);
    assert.doesNotMatch(svg, /<(?:path|g|rect|circle)\b[^>]*fill="(?!#000")[^"]*"/u, `${states[i]} is a one-colour template`);
  }
  assert.equal(new Set(svgs).size, 4, 'each state has its own glyph');
  assert.ok(svgs[0].includes(paths(brand.microCardSvg())[0]), 'capturing carries the shadda');
  assert.throws(() => brand.menubarSvg('busy'));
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

test('every arc bends the way it is drawn: ink in the strokes, none in the counters', () => {
  // A flipped sweep keeps every straight edge in place and turns an arc
  // inside out, so these points sit on either side of each arc. Coordinates
  // are the SVG's (y down), on the 26 × 16 grid.
  const ink = [
    [9, 10, 'the plank'],
    [2.17, 8.83, 'the outer ring of the faa’s tail'],
    [14, 7, 'the round head of the faa'],
    [17, 1, 'the dot'],
    [25, 7, 'the stem of «ر»'],
    [23.83, 13.83, 'the ring of «ر»'],
    [6.5, 7.5, 'the bottom of the shadda’s first cup'],
    [8.5, 7.5, 'the bottom of the shadda’s second cup'],
  ];
  const empty = [
    [0.5, 10.5, 'outside the faa’s tail'],
    [4, 7, 'inside the tail’s curve'],
    [17.5, 7, 'the counter of the head'],
    [22.5, 7, 'between the head and «ر»'],
    [21, 12, 'inside the ring of «ر»'],
    [25.5, 15.5, 'outside the ring of «ر»'],
    [6.5, 6.5, 'inside the shadda’s first cup'],
    [8.5, 6.75, 'inside the shadda’s second cup'],
    [22.2, 12.2, 'in the hollow of «ر», near its inner curve'],
  ];
  const svg = brand.microBaseSvg().replace('</svg>', `${brand.microCardSvg().match(/<path[^>]+>/u)[0]}</svg>`);
  for (const [name, image] of [['the pixel master', raster(svg, 260)], ['the optical master', raster(brand.markSvg(), 260)]]) {
    for (const [x, y, where] of ink) assert.ok(image.alpha(x, y) > 200, `${name}: ink in ${where}`);
    for (const [x, y, where] of empty) assert.ok(image.alpha(x, y) < 55, `${name}: no ink ${where}`);
  }
});

test('the 16 and 32 px icons keep the word inside their plate', () => {
  for (const [size, plate] of [[16, [1, 15]], [32, [2, 30]]]) {
    const image = raster(brand.microAppIconSvg(size), size);
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const outside = x < plate[0] || x >= plate[1] || y < plate[0] || y >= plate[1];
        if (outside) assert.equal(image.alphaAtPixel(x, y), 0, `${size} px: nothing drawn at ${x},${y}, outside the plate`);
      }
    }
  }
});

test('on the 1024 icon the word is the plate divided by φ, centred', () => {
  const [, x, y, s] = brand.appIconSvg().match(/translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/u).map(Number);
  const phi = (1 + Math.sqrt(5)) / 2;
  assert.ok(Math.abs(brand.FRAME.width * s - 824 / phi) < 0.05, 'width = 824 ÷ φ');
  assert.ok(Math.abs(x + (brand.FRAME.width * s) / 2 - 512) < 0.05, 'centred across');
  assert.ok(Math.abs(y + (brand.FRAME.height * s) / 2 - 512) < 0.05, 'centred on the 16-unit grid');
});
