// «الطائر الحائم» in the menu bar (phase 6 of the reimagining). The four
// template states and the renderer's references come from one geometry,
// scripts/bird-geometry.mjs, and one motion language, scripts/bird-motion.mjs;
// the native side draws every frame at run time (ت٩٧) and is checked against
// those references in src-tauri/src/bird.rs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { FAULT, OFF, PAUSED, REF_POSES, RUN, STATES, birdSvg, posesJson } from '../scripts/bird-geometry.mjs';
import { TIMELINES, timelinesJson } from '../scripts/bird-motion.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const project = path.join(here, '..');
const read = (file) => readFileSync(path.join(project, file));
const text = (file) => read(file).toString('utf8');
const render = (svg) => new Resvg(svg).render();
const close = (a, b) => Object.keys(b).every((k) => Math.abs(a[k] - b[k]) < 1e-9);

test('the four menu-bar states are the bird at rest, 20 × 16 pt templates from one geometry', () => {
  assert.deepEqual(Object.keys(STATES), ['capturing', 'paused', 'off', 'fault']);
  assert.deepEqual(
    Object.values(STATES).map((s) => s.pose),
    [RUN, PAUSED, OFF, FAULT],
  );
  const pngs = [];
  for (const [state, { pose, svg, png }] of Object.entries(STATES)) {
    const drawn = birdSvg(pose);
    assert.equal(text(`src/assets/brand/${svg}`), `${drawn}\n`, `${svg} is the generator's drawing`);
    assert.match(drawn, /viewBox="0 0 20 16"/u);
    assert.doesNotMatch(drawn, /(?:fill|stroke)="(?!#000"|#fff"|url\()[^"]*"/u, `${state} is a one-colour template`);
    const bytes = read(`src-tauri/icons/${png}`);
    assert.equal(bytes.readUInt32BE(16), 40, `${png} is 40 px wide, @2x of 20 pt`);
    assert.equal(bytes.readUInt32BE(20), 32, `${png} is 32 px high, @2x of 16 pt`);
    assert.ok(bytes.equals(render(drawn).asPng()), `${png} is rendered from ${svg}`);
    pngs.push(bytes.toString('base64'));
  }
  assert.equal(new Set(pngs).size, 4, 'each state has its own glyph');
});

test('the renderer’s references are what the generator writes now', () => {
  assert.equal(text('src-tauri/icons/bird-ref/poses.json'), posesJson());
  assert.equal(text('src-tauri/icons/bird-ref/timelines.json'), timelinesJson());
  for (const [name, pose] of Object.entries(REF_POSES)) {
    const ref = read(`src-tauri/icons/bird-ref/${name}.png`);
    assert.ok(ref.equals(render(birdSvg(pose)).asPng()), `${name}.png`);
  }
});

test('the motion keeps its approved lengths, and a glint waits 50 ms then shows for 700 (ت٩٨)', () => {
  const total = (name) => TIMELINES[name].total;
  assert.equal(total('pause'), 280);
  assert.equal(total('resume'), 360);
  assert.equal(total('off'), 580);
  assert.equal(total('fault'), 580);
  assert.equal(total('reset-off'), 520);
  assert.equal(total('reset-fault'), 520);
  for (const n of [1, 2, 3]) assert.equal(total(`copy-${n}`), 740);
  assert.equal(total('paste-2'), 780);
  const glint = TIMELINES['rm-copy-1'];
  assert.equal(glint.total, 750);
  assert.ok(close(glint.at(49.9), RUN), 'nothing moves in the first 50 ms');
  assert.ok(glint.at(60).dim < 1 && glint.at(60).hi === 1, 'then the tooth shows');
  assert.ok(close(glint.at(750), RUN), 'and it is gone at 750 ms');
  // No loop: every timeline ends on a still pose.
  for (const [name, tl] of Object.entries(TIMELINES)) {
    assert.deepEqual(tl.at(tl.total), tl.at(tl.total + 1000), `${name} comes to rest`);
  }
});

test('tray.rs draws the bird at run time at 60 fps, follows Reduce Motion, and stops when still', () => {
  const tray = text('src-tauri/src/tray.rs');
  const production = tray.split('\n#[cfg(test)]\n')[0];
  assert.match(production, /use crate::bird::\{[^}]*plan[^}]*\}/u, 'the frames come from the motion language');
  assert.match(production, /NSSize::new\(20\.0, 16\.0\)/u, 'a 20 × 16 pt glyph');
  assert.match(production, /setTemplate\(true\)/u, 'drawn as a template, so AppKit picks the colour');
  assert.match(production, /const FPS: f64 = 60\.0;/u);
  assert.match(production, /NSRunLoopCommonModes/u, 'frames keep coming while the menu is open');
  assert.match(production, /\.invalidate\(\)/u, 'the timer stops when the bird is still');
  assert.match(production, /accessibilityDisplayShouldReduceMotion\(\)/u);
  assert.match(production, /NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification/u, 'and Reduce Motion is followed');
  for (const png of ['tray.png', 'tray-paused.png', 'tray-off.png', 'tray-fault.png']) {
    assert.match(production, new RegExp(`include_bytes!\\("\\.\\./icons/${png.replace('.', '\\.')}"\\)`, 'u'), png);
  }
  // Copy and paste to a rack have their frames ready; phase 11 wires them.
  assert.doesNotMatch(production, /Cue::(?:Copy|Paste)\(/u);
  const motion = text('src-tauri/src/bird_motion.rs');
  assert.match(motion, /Cue::Copy\(n\)/u);
  assert.match(motion, /Cue::Paste\(n\)/u);
});

test('the welcome screen shows the glyph that is in the menu bar, at its own proportions', () => {
  const css = text('src/firstrun.css');
  const rule = css.match(/\.legend-glyph\s*\{([^}]*)\}/u)[1];
  assert.match(rule, /width:\s*30px;/u, '20 pt at 1.5×');
  assert.match(rule, /height:\s*24px;/u, '16 pt at 1.5×');
  assert.match(rule, /assets\/brand\/menubar\.svg/u);
});
