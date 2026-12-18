// The installer DMG is designed, not left to Finder's defaults: a background
// rendered from src-tauri/dmg/background.html, as on the approved board
// (18/12/2026): the word «رفّ» quiet at the top, Raff.app on the left, the
// Applications link on the right, an arrow between them and the instruction
// under them. Both release paths (local candidate and CI) must style the
// image they build from the patched app, before compressing it — never a
// separately built DMG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { ICON_CENTRES, ICON_SIZE, WINDOW } from '../scripts/dmg-layout.mjs';
import { COLOUR, FRAME } from '../scripts/brand-geometry.mjs';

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

test('the approved window: 660 × 400, icons at 128, Raff on the left and Applications on the right', () => {
  assert.deepEqual(WINDOW, { width: 660, height: 400 });
  assert.equal(ICON_SIZE, 128);
  assert.deepEqual(ICON_CENTRES, { 'Raff.app': [174, 196], Applications: [486, 196] });
});

test('the word is centred above the icons and keeps its proportions', () => {
  const html = read('src-tauri/dmg/background.html');
  const word = rule(html, '.word');
  const [left, top, width, height] = [word.left, word.top, word.width, word.height].map(px);
  assert.ok(Math.abs(width / height - FRAME.width / FRAME.height) < 0.001, 'the word keeps its proportions');
  assert.ok(Math.abs(left + width / 2 - WINDOW.width / 2) < 0.1, 'centred');
  assert.ok(top + height <= ICON_CENTRES['Raff.app'][1] - ICON_SIZE / 2 - 8, 'clear of the icons');
  assert.match(html, /اسحب رفّ إلى «التطبيقات»/u);
  assert.match(html, /Drag Raff to Applications/u);
});

test('the arrow runs from Raff to Applications without touching either', () => {
  const html = read('src-tauri/dmg/background.html');
  const [ax, ay] = ICON_CENTRES['Raff.app'];
  const [bx, by] = ICON_CENTRES.Applications;
  assert.equal(ay, by, 'both icons, and their names, on one line');
  const shaft = rule(html, '.shaft');
  const head = rule(html, '.head');
  assert.equal(px(shaft.top) + px(shaft.height) / 2, ay, 'the arrow runs at the icons\' centre line');
  assert.ok(px(shaft.left) - (ax + ICON_SIZE / 2) >= 8, 'clear of Raff');
  const tip = px(head.left) + px(head['border-left'].split(' ')[0]);
  assert.ok(bx - ICON_SIZE / 2 - tip >= 8, 'clear of Applications');
  assert.ok(px(rule(html, '.instruction').top) >= ay + ICON_SIZE / 2 + 32, 'the instruction is under the icon names');
});

test('a dark Finder label reads on the word and on the window', () => {
  // Finder writes the icon names in dark type over a background picture
  // (see background.html); both tones under a name must carry it.
  const html = read('src-tauri/dmg/background.html');
  for (const [where, value] of [['word', rule(html, '.word span').background], ['window', rule(html, 'body').background]]) {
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
  // The word and the arrow are decoration (board §8): seen, never loud. What
  // the person has to read is in the lines below, which keep AA.
  const quiet = contrast(hex('.word span', 'background'), ground);
  assert.ok(quiet >= 1.3 && quiet <= 1.6, `the word on the window: ${quiet.toFixed(2)}:1`);
  for (const selector of ['.instruction', '.gatekeeper']) {
    const ratio = contrast(hex(selector, 'color'), ground);
    assert.ok(ratio >= 4.5, `${selector} on the window: ${ratio.toFixed(2)}:1, at least 4.5`);
  }
});

test('the design takes its identity from the app, not from copied values', () => {
  const html = read('src-tauri/dmg/background.html');
  assert.match(html, /href="\.\.\/\.\.\/src\/tokens\.css"/u, 'colours and fonts come from tokens.css');
  for (const mask of ['mark-base', 'mark-card']) {
    assert.ok(html.includes(`url('../../src/assets/brand/${mask}.svg')`), `the word is the app's own ${mask}`);
  }
  assert.doesNotMatch(html, /shelf-mask/u, 'not the previous shelf');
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
