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
