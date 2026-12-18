// Colours (feature 16): a whole text that is one CSS colour, shown and turned
// between HEX, RGB, HSL and OKLCH. Pure. Held internally as sRGB in 0..1 plus
// alpha.
//
// Declared precision: HEX and RGB to 8 bits a channel; HSL to 0.1; OKLCH L and
// C to 4 decimals, h to 2; alpha to 3. A round trip through any of the four
// moves no channel by more than 1/255.
//
// A colour outside sRGB (only `oklch()` can name one) keeps its own words and
// gets a fallback: the same lightness and hue at the largest chroma sRGB holds.

const num = '[+-]?(?:\\d+\\.?\\d*|\\.\\d+)(?:e[+-]?\\d+)?';
const VALUE = new RegExp(`^(${num})(%|deg|turn|rad|grad)?$`, 'iu');

const clamp = (x, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, x));
const round = (x, places) => {
  const k = 10 ** places;
  return Math.round(x * k) / k || 0;
};

/** The function's three components and alpha, comma or space syntax. */
function parts(body) {
  const slash = body.split('/');
  if (slash.length > 2) return null;
  let main = slash[0].trim();
  let alpha = slash[1]?.trim() ?? null;
  let list;
  if (main.includes(',')) {
    if (alpha !== null) return null;
    list = main.split(',').map((p) => p.trim());
    if (list.length === 4) alpha = list.pop();
  } else list = main.split(/\s+/u);
  if (list.length !== 3) return null;
  const values = [...list, ...(alpha === null ? [] : [alpha])].map((p) => {
    const m = VALUE.exec(p);
    return m ? { n: Number(m[1]), unit: (m[2] ?? '').toLowerCase() } : null;
  });
  if (values.includes(null) || values.some((v) => !Number.isFinite(v.n))) return null;
  const a = values[3];
  if (a && a.unit && a.unit !== '%') return null;
  return { list: values.slice(0, 3), alpha: a ? clamp(a.unit ? a.n / 100 : a.n) : 1 };
}

function degrees({ n, unit }) {
  const turns = { '': 360, deg: 360, turn: 1, rad: 2 * Math.PI, grad: 400 }[unit];
  return turns ? (((n / turns) % 1) + 1) % 1 * 360 : null;
}

export function hslToRgb(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

export function rgbToHsl([r, g, b]) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (d === 0) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = max === r ? (g - b) / d : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return [h, s, l];
}

const toLinear = (c) => (Math.abs(c) <= 0.04045 ? c / 12.92 : Math.sign(c) * ((Math.abs(c) + 0.055) / 1.055) ** 2.4);
const fromLinear = (c) =>
  Math.abs(c) <= 0.0031308 ? c * 12.92 : Math.sign(c) * (1.055 * Math.abs(c) ** (1 / 2.4) - 0.055);

export function rgbToOklch(rgb) {
  const [r, g, b] = rgb.map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  const C = Math.hypot(A, B);
  // A grey has no hue: the rounding noise in A and B must not invent one.
  const h = C < 0.0002 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
  return [L, C < 0.0002 ? 0 : C, h];
}

export function oklchToRgb([L, C, h]) {
  const A = C * Math.cos((h * Math.PI) / 180);
  const B = C * Math.sin((h * Math.PI) / 180);
  const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
  const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
  const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map(fromLinear);
}

// Half an 8-bit step: what rounding would not show is not out of gamut.
const inGamut = (rgb) => rgb.every((c) => c >= -0.002 && c <= 1.002);

function fitted([L, C, h]) {
  let lo = 0;
  let hi = C;
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) / 2;
    if (inGamut(oklchToRgb([L, mid, h]))) lo = mid;
    else hi = mid;
  }
  return oklchToRgb([L, lo, h]).map((c) => clamp(c));
}

/**
 * `{ rgb, alpha, outOfGamut, original }` when `text` is exactly one colour,
 * else null. `rgb` is what sRGB can show (the fallback when out of gamut).
 */
export function parseColor(text) {
  const original = String(text ?? '').trim();
  if (original.length > 80) return null;
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.exec(original)?.[1];
  if (hex) {
    const full = hex.length < 6 ? [...hex].map((c) => c + c).join('') : hex;
    const at = (i) => parseInt(full.slice(i, i + 2), 16) / 255;
    return { rgb: [at(0), at(2), at(4)], alpha: full.length === 8 ? at(6) : 1, outOfGamut: false, original };
  }
  const fn = /^(rgba?|hsla?|oklch)\(([^()]*)\)$/iu.exec(original);
  if (!fn) return null;
  const name = fn[1].toLowerCase();
  const parsed = parts(fn[2]);
  if (!parsed) return null;
  const [x, y, z] = parsed.list;
  const base = { alpha: parsed.alpha, outOfGamut: false, original };
  if (name.startsWith('rgb')) {
    if ([x, y, z].some((v) => v.unit && v.unit !== '%')) return null;
    return { ...base, rgb: [x, y, z].map((v) => clamp(v.unit ? v.n / 100 : v.n / 255)) };
  }
  if (name.startsWith('hsl')) {
    const h = degrees(x);
    if (h === null || [y, z].some((v) => v.unit && v.unit !== '%')) return null;
    return { ...base, rgb: hslToRgb(h, clamp(y.n / 100), clamp(z.n / 100)).map((c) => clamp(c)) };
  }
  const h = degrees(z);
  if (h === null || (x.unit && x.unit !== '%') || (y.unit && y.unit !== '%')) return null;
  const lch = [clamp(x.unit ? x.n / 100 : x.n), Math.max(0, y.unit ? (y.n / 100) * 0.4 : y.n), h];
  const raw = oklchToRgb(lch);
  if (inGamut(raw)) return { ...base, rgb: raw.map((c) => clamp(c)) };
  return { ...base, rgb: fitted(lch), outOfGamut: true, oklch: lch };
}

const bytes = (rgb) => rgb.map((c) => Math.round(clamp(c) * 255));
const hex2 = (n) => n.toString(16).padStart(2, '0').toUpperCase();
const slash = (alpha) => (alpha < 1 ? ` / ${round(alpha, 3)}` : '');

export function formatHex({ rgb, alpha }) {
  return `#${bytes(rgb).map(hex2).join('')}${alpha < 1 ? hex2(Math.round(alpha * 255)) : ''}`;
}
export function formatRgb({ rgb, alpha }) {
  return `rgb(${bytes(rgb).join(' ')}${slash(alpha)})`;
}
export function formatHsl({ rgb, alpha }) {
  const [h, s, l] = rgbToHsl(rgb);
  return `hsl(${round(h, 1)} ${round(s * 100, 1)}% ${round(l * 100, 1)}%${slash(alpha)})`;
}
export function formatOklch(color) {
  // Out of gamut: the colour's own numbers, not the fallback's.
  const [L, C, h] = color.outOfGamut ? color.oklch : rgbToOklch(color.rgb);
  return `oklch(${round(L, 4)} ${round(C, 4)} ${round(h, 2)}${slash(color.alpha)})`;
}

export const FORMATS = Object.freeze([
  ['HEX', formatHex],
  ['RGB', formatRgb],
  ['HSL', formatHsl],
  ['OKLCH', formatOklch],
]);
