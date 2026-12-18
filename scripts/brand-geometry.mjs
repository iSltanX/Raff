// The رفّ brand as the app draws it (approved 18 December 2026).
//
// The one source is docs/brand/assets/: the approved Arabic word, its paths
// byte for byte from Sultan's source file, under a uniform scale and a shift
// only. Nothing here redraws a letter; this module reads those files and
// composes what the app needs from them (masks, the app icon, the Icon
// Composer layers).
//
// Flat: one colour per shape, no gradient, no shadow.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const COLOUR = Object.freeze({
  plate: '#edfafa', // teal/50
  ink: '#111919', // neutral/950
  shadda: '#158186', // teal/600 — oklch(0.55 0.089 200)
  darkInk: '#f8fafa', // neutral/50
  darkShadda: '#62bfc4', // teal/400 — oklch(0.75 0.089 200)
});

const asset = (name) =>
  readFileSync(fileURLToPath(new URL(`../docs/brand/assets/${name}`, import.meta.url)), 'utf8');

const paths = (name) =>
  new Map([...asset(name).matchAll(/<path data-src="([^"]+)" d="([^"]+)"/gu)].map((m) => [m[1], m[2]]));

const WORD_BASE = ['ar:raa', 'ar:faa', 'ar:dot'];
const WORD_SHADDA = 'ar:shadda';
const WORD_EN = ['en:R', 'en:a', 'en:f-1', 'en:f-2'];

/** The frame the Arabic word occupies in its own units; the source starts at 1,1. */
export const FRAME = Object.freeze({ x: 1, y: 1, width: 454, height: 283.62 });

/** The word (without its shadda), its shadda, and the English word: path data. */
export function word() {
  const ar = paths('ar-color.svg');
  const en = paths('en-color.svg');
  return {
    base: WORD_BASE.map((key) => ar.get(key)).join(' '),
    shadda: ar.get(WORD_SHADDA),
    en: WORD_EN.map((key) => en.get(key)).join(' '),
  };
}

const svg = (width, height, body, viewBox = `0 0 ${width} ${height}`) =>
  `<svg width="${width}" height="${height}" viewBox="${viewBox}" fill="none" fill-rule="evenodd" xmlns="http://www.w3.org/2000/svg">\n${body}\n</svg>\n`;

const framed = (body) => `<g transform="translate(${-FRAME.x} ${-FRAME.y})">${body}</g>`;

/** The Arabic word in colour: ink, with its shadda in teal. */
export function markSvg({ ink = COLOUR.ink, accent = COLOUR.shadda } = {}) {
  const { base, shadda } = word();
  return svg(FRAME.width, FRAME.height, framed(`<path d="${base}" fill="${ink}"/>\n<path d="${shadda}" fill="${accent}"/>`));
}

/** The two halves as masks, sharing one frame so they overlay exactly. */
export const markBaseSvg = () => svg(FRAME.width, FRAME.height, framed(`<path d="${word().base}" fill="#000"/>`));
export const markCardSvg = () => svg(FRAME.width, FRAME.height, framed(`<path d="${word().shadda}" fill="#000"/>`));

/**
 * A continuous-curvature rounded rectangle — Figma's corner smoothing, the
 * same construction as the macOS icon plate (smoothing 0.6). Four identical
 * corners of radius `r`, at (x, y).
 */
export function squirclePath(x, y, size, r, smoothing = 0.6) {
  const budget = size / 2;
  let s = smoothing;
  let p = (1 + s) * r;
  if (p > budget) {
    s = Math.min(s, budget / r - 1);
    p = Math.min(p, budget);
  }
  const rad = (deg) => (deg * Math.PI) / 180;
  const arcMeasure = 90 * (1 - s);
  const arc = Math.sin(rad(arcMeasure / 2)) * r * Math.SQRT2;
  const alpha = (90 - arcMeasure) / 2;
  const p3p4 = r * Math.tan(rad(alpha / 2));
  const beta = 45 * s;
  const c = p3p4 * Math.cos(rad(beta));
  const d = c * Math.tan(rad(beta));
  const b = (p - arc - c - d) / 3;
  const a = 2 * b;
  const n = (v) => Number(v.toFixed(3));
  const [A, AB, ABC, BC, C, D, L, R] = [a, a + b, a + b + c, b + c, c, d, arc, r].map(n);
  return [
    `M${n(x + size - p)} ${n(y)}`,
    `c${A} 0 ${AB} 0 ${ABC} ${D}a${R} ${R} 0 0 1 ${L} ${L}c${D} ${C} ${D} ${BC} ${D} ${ABC}`,
    `L${n(x + size)} ${n(y + size - p)}`,
    `c0 ${A} 0 ${AB} ${-D} ${ABC}a${R} ${R} 0 0 1 ${-L} ${L}c${-C} ${D} ${-BC} ${D} ${-ABC} ${D}`,
    `L${n(x + p)} ${n(y + size)}`,
    `c${-A} 0 ${-AB} 0 ${-ABC} ${-D}a${R} ${R} 0 0 1 ${-L} ${-L}c${-D} ${-C} ${-D} ${-BC} ${-D} ${-ABC}`,
    `L${n(x)} ${n(y + p)}`,
    `c0 ${-A} 0 ${-AB} ${D} ${-ABC}a${R} ${R} 0 0 1 ${L} ${-L}c${C} ${-D} ${BC} ${-D} ${ABC} ${-D}`,
    'Z',
  ].join('');
}

/** The 1024 app icon, as approved: the word on the 824 plate, 824 ÷ φ wide. */
export const appIconSvg = () => `${asset('app-icon.svg').trimEnd()}\n`;

/** One Icon Composer layer: a white mask on the 1024 canvas. */
export function iconLayerSvg(layer) {
  const { base, shadda } = word();
  const d = { word: base, shadda }[layer];
  if (d === undefined) throw new Error(`unknown icon layer ${layer}`);
  const transform = appIconSvg().match(/<g transform="(translate\([^)]*\) scale\([^)]*\))">/u)[1];
  return svg(1024, 1024, `<g transform="${transform}"><path d="${d}" fill="white"/></g>`);
}

/* ───────────────────────── the menu-bar glyph ───────────────────────── */

// «المستندة» (ج٣, chosen by Sultan, 18/12/2026): the faa's plank with its
// right end rising — the raa's tail turned into a shelf and its bookend —
// holding the logo's square nuqta and one card that leans on the bookend.
// A template image on an 18 × 18 pt frame; AppKit colours it for the bar.
// Straight edges sit on half points, so they fall on whole pixels at 2×.

/** The frame, in points; the bundled PNGs are 2×. */
export const MENUBAR = Object.freeze({ width: 18, height: 18, scale: 2 });

/** The card's resting lean, in degrees, towards the bookend. */
export const LEAN = 15;

/** The two motions a rack makes (ت-٣), as frames between rest and peak:
 *  a copy stands the card up, a paste lifts the nuqta off the shelf. */
export const MOTION = Object.freeze({
  frames: 5,
  copy: { lean: [12, 9, 6, 3, 0], up: 140, hold: 120, down: 240 },
  paste: { lift: [0.5, 1, 1.5, 2, 2.5], up: 120, hold: 80, down: 200 },
});

/** The glyph in one state: capturing, paused, off or fault. */
export function menubarSvg({ state = 'capturing', lean = LEAN, lift = 0 } = {}) {
  const f = (v) => Number(v.toFixed(3)).toString();
  // The plank: 2.5 thick from x 1.5 to 16, its bookend rising to y 3, the
  // outer corner round by 3, the free end round by half its thickness.
  const plank = '<path d="M13.5 13.5V3H16V13A3 3 0 0 1 13 16H2.75A1.25 1.25 0 0 1 1.5 14.75A1.25 1.25 0 0 1 2.75 13.5Z"/>';
  const nuqta = `<rect x="3" y="${f(9.5 - lift)}" width="3" height="3" rx="0.6"/>`;
  const card = `<path transform="rotate(${f(lean)} 11 12.5)" d="M8 12.5V5.5A1 1 0 0 1 9 4.5H10A1 1 0 0 1 11 5.5V12.5Z"/>`;
  const shelf = plank + nuqta + card;
  const frame = (body) =>
    `<svg width="${MENUBAR.width}" height="${MENUBAR.height}" viewBox="0 0 18 18" fill="#000" xmlns="http://www.w3.org/2000/svg">${body}</svg>\n`;
  // The corner a badge takes, cut from the shelf with a clear point round it.
  const cut = (id, shape) =>
    `<mask id="${id}" maskUnits="userSpaceOnUse"><rect width="18" height="18" fill="white"/>${shape}</mask>`;
  const corner = '<rect x="10.5" y="9.5" width="8" height="9" rx="2" fill="black"/>';
  switch (state) {
    case 'capturing':
      return frame(shelf);
    case 'paused':
      return frame(
        `${cut('m', corner)}<g mask="url(#m)">${shelf}</g>` +
          '<rect x="12" y="11" width="1.75" height="6" rx="0.5"/><rect x="15.25" y="11" width="1.75" height="6" rx="0.5"/>',
      );
    case 'fault':
      return frame(
        `${cut('m', corner)}<g mask="url(#m)">${shelf}</g>` +
          '<rect x="13.5" y="10.5" width="2" height="4.5" rx="1"/><rect x="13.5" y="15.5" width="2" height="2" rx="1"/>',
      );
    case 'off':
      return frame(
        `${cut('m', '<path d="M1.5 0.5L17.5 16.5" stroke="black" stroke-width="4.5" stroke-linecap="round"/>')}` +
          `<g mask="url(#m)">${shelf}</g><path d="M1.75 1.25L16.75 16.25" stroke="#000" stroke-width="1.5" stroke-linecap="round"/>`,
      );
    default:
      throw new Error(`unknown menu-bar state ${state}`);
  }
}

/** The four states, their asset and the PNG tray.rs bundles. */
export const MENUBAR_STATES = Object.freeze({
  capturing: { svg: 'menubar.svg', png: 'tray.png' },
  paused: { svg: 'menubar-paused.svg', png: 'tray-paused.png' },
  off: { svg: 'menubar-off.svg', png: 'tray-off.png' },
  fault: { svg: 'menubar-fault.svg', png: 'tray-fault.png' },
});
