// The installer DMG is designed, not left to Finder's defaults: a background
// rendered from src-tauri/dmg/background.html, in which the word «رفّ» is drawn
// without its shadda and Finder sets the real Raff.app in the shadda's place
// (option A «في موضع الشدّة», approved 2026-12-02). Both release paths (local
// candidate and CI) must style the image they build from the patched app,
// before compressing it — never a separately built DMG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { ICON_CENTRES, ICON_SIZE, WINDOW } from '../scripts/dmg-layout.mjs';
import { COLOUR, FRAME, OPTICAL } from '../scripts/brand-geometry.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const pngSize = (file) => {
  const bytes = readFileSync(path.join(root, file));
  return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
};

/** Width × height of every image in a TIFF, read from its IFD chain. */
function tiffSizes(file) {
  const bytes = readFileSync(path.join(root, file));
  const order = bytes.subarray(0, 2).toString();
  assert.ok(order === 'MM' || order === 'II', `${file} is a TIFF`);
  const u16 = (at) => (order === 'II' ? bytes.readUInt16LE(at) : bytes.readUInt16BE(at));
  const u32 = (at) => (order === 'II' ? bytes.readUInt32LE(at) : bytes.readUInt32BE(at));
  const sizes = [];
  for (let ifd = u32(4); ifd !== 0 && sizes.length < 8; ) {
    const count = u16(ifd);
    const size = {};
    for (let i = 0; i < count; i += 1) {
      const entry = ifd + 2 + i * 12;
      const [tag, type] = [u16(entry), u16(entry + 2)];
      const value = type === 3 ? u16(entry + 8) : u32(entry + 8);
      if (tag === 256) size.width = value;
      if (tag === 257) size.height = value;
    }
    sizes.push([size.width, size.height]);
    ifd = u32(ifd + 2 + count * 12);
  }
  return sizes;
}

/** The declarations of one rule in the design source, whatever its layout. */
function rule(html, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const body = html.match(new RegExp(`(?:^|\\n)[ \\t]*${escaped}\\s*\\{([^}]*)\\}`, 'u'))?.[1];
  assert.ok(body, `background.html has a ${selector} rule`);
  return Object.fromEntries(
    body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
      const at = d.indexOf(':');
      return [d.slice(0, at).trim(), d.slice(at + 1).trim()];
    })
  );
}
const px = (value) => Number(String(value).replace(/px$/u, ''));

/** A light token's value from tokens.css, and its contrast with a dark label. */
function tokenHex(name) {
  const light = read('src/tokens.css').match(/:root\s*\{([\s\S]*?)\n\}/u)[1];
  return light.match(new RegExp(`${name}:\\s*(#[0-9a-f]{6})`, 'iu'))[1];
}
function luminance(hex) {
  const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [1, 3, 5].map((i) => lin(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}
const contrastWithBlack = (hex) => contrast(hex, '#000000');
const tokenOf = (value) => value.match(/var\((--[a-z0-9-]+)\)/u)?.[1];

test('the background exists at 1× and Retina 2×, at the window size, and so does the TIFF Finder reads', () => {
  assert.deepEqual(pngSize('src-tauri/dmg/background.png'), [WINDOW.width, WINDOW.height]);
  assert.deepEqual(pngSize('src-tauri/dmg/background@2x.png'), [WINDOW.width * 2, WINDOW.height * 2]);
  // dmg-layout.mjs copies only the TIFF into the image: both resolutions in it.
  assert.deepEqual(tiffSizes('src-tauri/dmg/background.tiff'), [[WINDOW.width, WINDOW.height], [WINDOW.width * 2, WINDOW.height * 2]]);
  const page = rule(read('src-tauri/dmg/background.html'), 'html, body');
  assert.deepEqual([px(page.width), px(page.height)], [WINDOW.width, WINDOW.height], 'the design source is drawn at the window size');
});

test('the approved window: 660 × 400, icons at 128, Raff on the right and Applications on the left', () => {
  assert.deepEqual(WINDOW, { width: 660, height: 400 });
  assert.equal(ICON_SIZE, 128);
  assert.deepEqual(ICON_CENTRES, { 'Raff.app': [371, 186], Applications: [118, 186] });
});

// The plate of a Finder icon is 824 of its 1024 (the macOS icon grid).
const PLATE = (ICON_SIZE * 824) / 1024;
/** The word's box in the design source, and where its parts fall in points. */
function wordBox(html) {
  const word = rule(html, '.word');
  const [left, top, width, height] = [word.left, word.top, word.width, word.height].map(px);
  const unit = width / FRAME.width;
  return {
    left, top, width, height, unit,
    plank: top + (11 - OPTICAL.sh) * unit, // the top of the faa's plank
    tail: left + 5 * unit, // where the tail's inner curve meets the plank
    head: left + (17 - 4 - OPTICAL.os) * unit, // the head's leftmost point
  };
}

test('Raff.app takes the shadda\'s place: its plate rests on the plank, between the tail and the head', () => {
  const html = read('src-tauri/dmg/background.html');
  const w = wordBox(html);
  assert.ok(Math.abs(w.height - (FRAME.height + OPTICAL.os) * w.unit) < 0.05, 'the word keeps its proportions');
  const [x, y] = ICON_CENTRES['Raff.app'];
  assert.ok(Math.abs(y + PLATE / 2 - w.plank) < 0.1, `the plate rests on the plank: ${(w.plank - y - PLATE / 2).toFixed(2)} pt`);
  const [toTail, toHead] = [x - PLATE / 2 - w.tail, w.head - (x + PLATE / 2)];
  assert.ok(toTail >= 2 && toHead >= 2, `the plate clears the tail (${toTail.toFixed(1)}) and the head (${toHead.toFixed(1)})`);
  assert.ok(Math.abs(toTail - toHead) < 0.5, 'the plate sits in the middle of the cup');
  assert.ok(w.left + w.width <= WINDOW.width - 16, 'the word stays inside the window');
  assert.ok(w.top + w.height <= px(rule(html, '.gatekeeper').top) - 8, 'the tail of «ر» stays clear of the Gatekeeper line');
  const [ax, ay] = ICON_CENTRES.Applications;
  assert.equal(ay, y, 'both icons, and their names, on one line');
  assert.ok(ax + ICON_SIZE / 2 <= w.left, 'Applications is left of the word: the drag runs right to left');
  assert.match(html, /اسحب رفّ إلى التطبيقات/u);
});

test('the drag hint runs from the word to Applications without touching either', () => {
  const html = read('src-tauri/dmg/background.html');
  const w = wordBox(html);
  // Measured in Finder on macOS 27 (2026-10-22): the Applications folder art
  // reaches 66 pt right of its centre at icon size 144, so 66 × 128/144 here.
  const folderRight = ICON_CENTRES.Applications[0] + (66 * ICON_SIZE) / 144;
  const dots = [...html.matchAll(/class="abs dot" style="left: ([\d.]+)px"/gu)].map((m) => Number(m[1]));
  assert.ok(dots.length >= 4, 'the hint is a row of dots');
  // The chevron's vertex is at x 2 of its box, and half its 3-pt round stroke
  // reaches 1.5 further left.
  const tip = px(rule(html, '.chevron').left) + 2 - 1.5;
  assert.ok(tip - folderRight >= 8, `the chevron clears the folder: ${(tip - folderRight).toFixed(1)} pt`);
  assert.ok(w.left - (Math.max(...dots) + 4) >= 6, `the dots stop before the tail of the faa: ${(w.left - Math.max(...dots) - 4).toFixed(1)} pt`);
  assert.ok(Math.min(...dots) > tip + 8, 'the dots start right of the chevron');
  const centre = ICON_CENTRES['Raff.app'][1];
  assert.equal(px(rule(html, '.dot').top) + 2, centre, 'the dots run at the icons\' centre line');
});

test('a dark Finder label reads on the word and on the window', () => {
  // Finder writes the icon names in dark type over a background picture
  // (see background.html); both tones under a name must carry it.
  const html = read('src-tauri/dmg/background.html');
  for (const [where, value] of [['word', rule(html, '.word').background], ['window', rule(html, 'body').background]]) {
    const name = tokenOf(value);
    assert.ok(name, `the ${where} takes its tone from a token`);
    const ratio = contrastWithBlack(tokenHex(name));
    assert.ok(ratio >= 7, `a black label on the ${where} (${name}) reads at ${ratio.toFixed(1)}:1, at least 7:1`);
  }
});

test('the icon\'s light plate stands out from the window by its own colour, and every line keeps AA', () => {
  // Finder on macOS 27 draws a soft shadow around every icon. On a window as
  // light as the plate (#eff3f3 against teal/50, 1.05:1) that shadow was the
  // plate's only edge and read as a halo (Sultan, 2026-12-02): the window is a
  // step darker, and so is the word on it.
  const html = read('src-tauri/dmg/background.html');
  const hex = (selector, property) => tokenHex(tokenOf(rule(html, selector)[property]));
  const ground = hex('body', 'background');
  const plate = contrast(COLOUR.plate, ground);
  assert.ok(plate >= 1.3, `the plate on the window: ${plate.toFixed(2)}:1, at least 1.3`);
  const word = contrast(hex('.word', 'background'), ground);
  assert.ok(word >= 1.3, `the word on the window: ${word.toFixed(2)}:1, at least 1.3`);
  for (const selector of ['.instruction', '.instruction-en', '.gatekeeper']) {
    const ratio = contrast(hex(selector, 'color'), ground);
    assert.ok(ratio >= 4.5, `${selector} on the window: ${ratio.toFixed(2)}:1, at least 4.5`);
  }
  const drag = contrast(hex('.dot', 'background'), ground);
  assert.ok(drag >= 3, `the drag hint on the window: ${drag.toFixed(2)}:1, at least 3`);
  assert.match(html, /style="stroke: var\(--brand-accent\)"/u, 'the chevron is the dots\' colour');
});

test('the design takes its identity from the app, not from copied values', () => {
  const html = read('src-tauri/dmg/background.html');
  assert.match(html, /href="\.\.\/\.\.\/src\/tokens\.css"/u, 'colours and fonts come from tokens.css');
  assert.match(html, /url\('\.\.\/\.\.\/src\/assets\/brand\/mark-base\.svg'\)/u, 'the word is the app\'s own mark, without its shadda');
  assert.doesNotMatch(html, /shelf-mask|mark-card|mark\.svg/u, 'not the previous shelf, nor the shadda: Raff.app takes its place');
  assert.equal(existsSync(path.join(root, 'src-tauri/dmg/shelf-mask.svg')), false, 'the frozen outline of the previous mark is gone');
  assert.doesNotMatch(html, /app-icon/u, 'the icon is the real one Finder draws, never a picture of it');
  const hexes = html.replace(/<!--[\s\S]*?-->/gu, '').match(/#[0-9a-f]{3,8}\b/giu) ?? [];
  assert.deepEqual(hexes, [], 'no colour is written into the design source');
});

test('both release paths style the DMG between creating and compressing it', () => {
  for (const file of ['scripts/build-candidate.mjs', 'scripts/ci-fix-release-icon.mjs']) {
    const script = read(file);
    assert.match(script, /import \{ styleDmg \} from '\.\/dmg-layout\.mjs';/u, `${file} uses the shared layout`);
    const created = script.search(/hdiutil['"],\s*\[\s*\n?\s*['"]create['"]/u);
    const styled = script.indexOf('styleDmg(rwDmg)');
    const compressed = script.search(/hdiutil['"],\s*\[['"]convert['"],\s*rwDmg/u);
    assert.ok(created > 0 && created < styled && styled < compressed, `${file}: create → style → convert`);
  }
});

test('the layout addresses its own mount, and the window shows the background unscaled', () => {
  const layout = read('scripts/dmg-layout.mjs');
  assert.match(layout, /'-mountpoint', mountPoint/u, 'mounted at a path of its own, so another «Raff» volume cannot be styled instead');
  assert.match(layout, /POSIX file "\$\{mountPoint\}"/u, 'Finder is pointed at that path, not at a volume name');
  assert.match(layout, /background picture of vo to file "\.background:background\.tiff"/u);
  assert.match(layout, /WINDOW\.width\}, \$\{y \+ WINDOW\.height \+ TITLE_BAR\}/u, 'bounds are the background size plus the title bar');
  assert.doesNotMatch(layout, /rmSync\(mountPoint/u, 'a mount point is never deleted recursively');
});
