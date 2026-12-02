// The رفّ mark «المدّ», by construction (approved 2026-11-19; canvas «رفّ —
// الهوية», boards R3-Madd and F-Mark). The mark is the word «رفّ» itself,
// drawn with arcs and straight lines on a 26 × 16 grid:
//
//   across, the faa and its plank take 13, its head 8, the gap and «ر» 5;
//   down, the dot and its gap take 3, the body 8, the tail of «ر» 5;
//   consecutive Fibonacci numbers, so the whole word is a golden rectangle
//   (26 : 16 = 13 : 8) while every edge stays on a whole unit.
//
// One unit is one point at 16 pt, the menu-bar size. The stroke is 2 units in
// the letters and 1 in the shadda; the tail of the faa and of «ر» are rings of
// radii 5 and 3, the head of the faa 4 and 2, the cups of the shadda 1.5 and
// 0.5. Each letter is one outline (with its counter), so nothing overlaps.
//
// Two masters share that construction: the pixel one (≤ 32 px) keeps every
// straight edge on a whole point, and the optical one (larger) thins the
// horizontal strokes to 1.88 and lets the round ends overshoot by 0.12.
//
// The shadda is the copy mark. In the menu bar it flies alone: «الطائر
// الحائم» is that shadda over a plank (scripts/bird-geometry.mjs).
//
// Flat: one colour per shape, no gradient, no shadow.

export const COLOUR = Object.freeze({
  plate: '#edfafa', // teal/50
  ink: '#111919', // neutral/950
  shadda: '#158186', // teal/600 — oklch(0.55 0.089 200)
  darkInk: '#f8fafa', // neutral/50
  darkShadda: '#62bfc4', // teal/400 — oklch(0.75 0.089 200)
});

export const FRAME = Object.freeze({ width: 26, height: 16 });
export const ZONES = Object.freeze({ columns: [13, 8, 5], rows: [3, 8, 5] });
export const PIXEL = Object.freeze({ sh: 2, sv: 2, os: 0, w: 1 });
export const OPTICAL = Object.freeze({ sh: 1.88, sv: 2, os: 0.12, w: 1 });

const TOP = 11; // the dot's top, with the baseline at 0 (y grows upwards here)
const PHI = (1 + Math.sqrt(5)) / 2;

const fmt = (v) => {
  const s = v.toFixed(4).replace(/\.?0+$/u, '');
  return s === '-0' || s === '' ? '0' : s;
};

/** A path pen in grid units, y up; it writes SVG coordinates (y down). */
function pen(dx = 0) {
  const d = [];
  const pt = (x, y) => `${fmt(x + dx)} ${fmt(TOP - y)}`;
  const p = {
    M: (x, y) => (d.push(`M${pt(x, y)}`), p),
    L: (x, y) => (d.push(`L${pt(x, y)}`), p),
    // Counter-clockwise in grid units is counter-clockwise on screen too.
    A: (rx, ry, x, y, ccw) => (d.push(`A${fmt(rx)} ${fmt(ry)} 0 0 ${ccw ? 0 : 1} ${pt(x, y)}`), p),
    Z: () => (d.push('Z'), p),
    d: () => d.join(''),
  };
  return p;
}

/** The faa: plank, tail and head as one outline, with its counter. */
function faa({ sh, sv, os }, t = 6) {
  const p = pen();
  const rxo = 4 + os;
  const jx = 17 - rxo * Math.sqrt(Math.max(0, 1 - ((sh - 4) / 4) ** 2));
  p.M(5, 0).L(21, 0).L(21, 8).L(17, 8);
  p.A(rxo, 4, jx, sh, true);
  p.L(5, sh);
  p.A(5 - sv, 5 - sh, sv, 5, false);
  p.L(sv, t).L(0, t).L(0, 5);
  p.A(5, 5, 5, 0, true).Z();
  p.M(17, 8 - sh).L(21 - sv, 8 - sh).L(21 - sv, sh).L(17, sh);
  p.A(4 - sv, 4 - sh, 17, 8 - sh, false).Z();
  return p.d();
}

const dot = () => pen().M(16, 9).L(18, 9).L(18, 11).L(16, 11).Z().d();

/** «ر»: the stem and the ring of its tail, ending under the faa's head. */
function raa({ sh, sv, os }) {
  const p = pen();
  p.M(26 - sv, 8).L(26 - sv, 0);
  p.A(5 - sv, 5 - sh, 21, -(5 - sh), false);
  p.L(21, -5 - os);
  p.A(5, 5 + os, 26, 0, true);
  p.L(26, 8).Z();
  return p.d();
}

/** The shadda on the plank: two cups on three teeth, the middle one lower. */
function shadda({ w }, ox = 5, oy = 3, m = 2.5) {
  const p = pen();
  const X = (x) => ox + x;
  const Y = (y) => oy + y;
  const c1 = (2.5 + w / 2) / 2;
  const [ro, ri, c2] = [c1, c1 - w, 5 - c1];
  const yi = ro - Math.sqrt(Math.max(0, ro ** 2 - (2.5 - c1) ** 2));
  p.M(X(0), Y(3)).L(X(0), Y(ro));
  p.A(ro, ro, X(2.5), Y(yi), true);
  p.A(ro, ro, X(5), Y(ro), true);
  p.L(X(5), Y(3)).L(X(5 - w), Y(3)).L(X(5 - w), Y(ro));
  p.A(ri, ri, X(c2 - ri), Y(ro), false);
  p.L(X(2.5 + w / 2), Y(m)).L(X(2.5 - w / 2), Y(m)).L(X(2.5 - w / 2), Y(ro));
  p.A(ri, ri, X(w), Y(ro), false);
  p.L(X(w), Y(3)).Z();
  return p.d();
}

/** The word (faa, its dot and «ر») and the shadda, in one master. */
export function word(master = PIXEL) {
  return { base: [faa(master), dot(), raa(master)].join(' '), shadda: shadda(master) };
}

const svg = (width, height, body, viewBox = `0 0 ${width} ${height}`) =>
  `<svg width="${width}" height="${height}" viewBox="${viewBox}" fill="none" xmlns="http://www.w3.org/2000/svg">\n${body}\n</svg>\n`;

const OPTICAL_HEIGHT = FRAME.height + OPTICAL.os; // room for the overshoot under «ر»

/** The full mark in colour (docs, the DMG of phase 2), the optical master. */
export function markSvg({ ink = COLOUR.ink, accent = COLOUR.shadda } = {}) {
  const { base, shadda: s } = word(OPTICAL);
  return svg(FRAME.width, OPTICAL_HEIGHT, `<path d="${base}" fill="${ink}"/>\n<path d="${s}" fill="${accent}"/>`);
}

/** The two halves as masks, sharing one frame so they overlay exactly. */
export const markBaseSvg = () => svg(FRAME.width, OPTICAL_HEIGHT, `<path d="${word(OPTICAL).base}" fill="#000"/>`);
export const markCardSvg = () => svg(FRAME.width, OPTICAL_HEIGHT, `<path d="${word(OPTICAL).shadda}" fill="#000"/>`);
export const microBaseSvg = () => svg(FRAME.width, FRAME.height, `<path d="${word(PIXEL).base}" fill="#000"/>`);
export const microCardSvg = () => svg(FRAME.width, FRAME.height, `<path d="${word(PIXEL).shadda}" fill="#000"/>`);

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

// On the 1024 canvas the plate is 824 at 100 (r 185.4), and the word's width
// is the plate divided by φ, centred on the 16-unit grid.
const ICON_SCALE = 824 / PHI / FRAME.width;
const ICON_AT = [512 - (FRAME.width * ICON_SCALE) / 2, 512 - (FRAME.height * ICON_SCALE) / 2];
const iconGroup = (body) =>
  `<g transform="translate(${fmt(ICON_AT[0])} ${fmt(ICON_AT[1])}) scale(${fmt(ICON_SCALE)})">${body}</g>`;

/** The 1024 app icon: the 824 plate and the word, light in every appearance (ت٦٨). */
export function appIconSvg({ plate = COLOUR.plate, ink = COLOUR.ink, accent = COLOUR.shadda } = {}) {
  const { base, shadda: s } = word(OPTICAL);
  return svg(
    1024,
    1024,
    [
      `<path d="${squirclePath(100, 100, 824, 185.4)}" fill="${plate}"/>`,
      iconGroup(`<path d="${base}" fill="${ink}"/><path d="${s}" fill="${accent}"/>`),
    ].join('\n')
  );
}

/** One Icon Composer layer: a white mask on the 1024 canvas. */
export function iconLayerSvg(layer) {
  const { base, shadda: s } = word(OPTICAL);
  const d = { word: base, shadda: s }[layer];
  if (d === undefined) throw new Error(`unknown icon layer ${layer}`);
  return svg(1024, 1024, iconGroup(`<path d="${d}" fill="white"/>`));
}

/**
 * The app icon drawn for 32 and 16 px: a smaller plate and the pixel master.
 * At 32 the word is one unit a pixel, so its straight edges are crisp; at 16 it
 * is half that, the smallest it can be and still keep a stroke of a pixel.
 */
export function microAppIconSvg(size) {
  const spec = { 32: { plate: [2, 28, 6.3], unit: 1 }, 16: { plate: [1, 14, 3.15], unit: 0.5 } }[size];
  if (!spec) throw new Error(`no pixel-grid icon at ${size}`);
  const [offset, plateSize, radius] = spec.plate;
  const { base, shadda: s } = word(PIXEL);
  const at = [(size - FRAME.width * spec.unit) / 2, (size - FRAME.height * spec.unit) / 2];
  return svg(
    size,
    size,
    [
      `<path d="${squirclePath(offset, offset, plateSize, radius)}" fill="${COLOUR.plate}"/>`,
      `<g transform="translate(${fmt(at[0])} ${fmt(at[1])}) scale(${spec.unit})">`,
      `<path d="${base}" fill="${COLOUR.ink}"/>`,
      `<path d="${s}" fill="${COLOUR.shadda}"/>`,
      '</g>',
    ].join('\n')
  );
}
