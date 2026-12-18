// رفّ — brand tools: the shared library (no dependencies, Node ≥ 24).
//
// A tiny XML reader, an SVG path reader that flattens curves, exact scanline
// runs (even-odd), the colour maths (OKLCH ⇄ sRGB, WCAG contrast) and the
// measurements every decision on the board is drawn from. build.mjs writes
// the assets from these numbers; measure.mjs re-reads every file and checks it.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const BRAND_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const at = (...p) => path.join(BRAND_DIR, ...p);
export const read = (...p) => readFileSync(at(...p), 'utf8');

export const round = (v, n = 2) => {
  const f = 10 ** n;
  const r = Math.round(v * f) / f;
  return Object.is(r, -0) ? 0 : r;
};
export const fmt = (v, n = 4) => {
  const s = round(v, n).toFixed(n).replace(/\.?0+$/u, '');
  return s === '' || s === '-0' ? '0' : s;
};

/* ───────────────────────── XML ───────────────────────── */

/** Parses a small XML document into a tree; throws on anything malformed. */
export function parseXml(text) {
  const root = { name: '#root', attrs: {}, children: [], parent: null };
  let cur = root;
  let i = 0;
  const err = (m) => {
    throw new Error(`XML: ${m} at ${i}`);
  };
  while (i < text.length) {
    const lt = text.indexOf('<', i);
    if (lt < 0) {
      if (text.slice(i).trim()) cur.children.push({ text: text.slice(i) });
      break;
    }
    if (lt > i) cur.children.push({ text: text.slice(i, lt) });
    i = lt;
    if (text.startsWith('<?', i)) {
      const e = text.indexOf('?>', i);
      if (e < 0) err('unclosed <?');
      i = e + 2;
    } else if (text.startsWith('<!--', i)) {
      const e = text.indexOf('-->', i);
      if (e < 0) err('unclosed comment');
      i = e + 3;
    } else if (text.startsWith('</', i)) {
      const e = text.indexOf('>', i);
      const name = text.slice(i + 2, e).trim();
      if (name !== cur.name) err(`</${name}> closes <${cur.name}>`);
      cur = cur.parent;
      i = e + 1;
    } else {
      const m = /^<([A-Za-z_][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>/u.exec(text.slice(i));
      if (!m) err('bad tag');
      const attrs = {};
      for (const a of m[2].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
        if (a[1] in attrs) err(`duplicate attribute ${a[1]}`);
        attrs[a[1]] = a[2] ?? a[3];
      }
      const node = { name: m[1], attrs, children: [], parent: cur };
      cur.children.push(node);
      if (!m[3]) cur = node;
      i += m[0].length;
    }
  }
  if (cur !== root) err(`<${cur.name}> never closed`);
  const elements = root.children.filter((c) => c.name);
  if (elements.length !== 1) err('expected one root element');
  return elements[0];
}

export function* walk(node) {
  yield node;
  for (const c of node.children ?? []) if (c.name) yield* walk(c);
}

/* ───────────────────────── transforms ───────────────────────── */

// [a, b, c, d, e, f] as in SVG: x' = a x + c y + e, y' = b x + d y + f.
export const IDENTITY = [1, 0, 0, 1, 0, 0];
export const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

export function parseTransform(s = '') {
  let m = IDENTITY;
  const re = /(\w+)\s*\(([^)]*)\)/gu;
  let used = 0;
  for (const [all, fn, args] of s.matchAll(re)) {
    used += all.length;
    const v = args.split(/[\s,]+/u).filter(Boolean).map(Number);
    let t;
    if (fn === 'translate') t = [1, 0, 0, 1, v[0], v[1] ?? 0];
    else if (fn === 'scale') t = [v[0], 0, 0, v[1] ?? v[0], 0, 0];
    else if (fn === 'matrix') t = v;
    else if (fn === 'rotate') {
      const r = (v[0] * Math.PI) / 180;
      t = [Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0];
      if (v.length === 3) t = mul(mul([1, 0, 0, 1, v[1], v[2]], t), [1, 0, 0, 1, -v[1], -v[2]]);
    } else if (fn === 'skewX') t = [1, 0, Math.tan((v[0] * Math.PI) / 180), 1, 0, 0];
    else if (fn === 'skewY') t = [1, Math.tan((v[0] * Math.PI) / 180), 0, 1, 0, 0];
    else throw new Error(`unknown transform ${fn}`);
    if (t.some((x) => !Number.isFinite(x))) throw new Error(`bad transform ${all}`);
    m = mul(m, t);
  }
  if (s.replace(re, '').replace(/[\s,]/gu, '') || (s.trim() && used === 0)) throw new Error(`bad transform "${s}"`);
  return m;
}

/** The composed transform from a node up to the root. */
export function ctm(node) {
  const chain = [];
  for (let n = node; n && n.name; n = n.parent) chain.unshift(n.attrs.transform);
  return chain.reduce((m, t) => (t ? mul(m, parseTransform(t)) : m), IDENTITY);
}

/** Uniform positive scale and a translation, nothing else (no flip, skew or turn). */
export function isScaleAndShift(m, eps = 1e-9) {
  return Math.abs(m[1]) < eps && Math.abs(m[2]) < eps && m[0] > 0 && Math.abs(m[0] - m[3]) < eps * Math.max(1, m[0]);
}

/* ───────────────────────── paths ───────────────────────── */

const SEG = 48; // segments per curve when flattening

/** Points along an SVG elliptical arc (endpoint form, SVG 1.1 F.6.5). */
function arcPoints(x1, y1, rx, ry, rotDeg, large, sweep, x2, y2) {
  if (!rx || !ry) return [[x2, y2]];
  rx = Math.abs(rx);
  ry = Math.abs(ry);
  const phi = (rotDeg * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (x1 - x2) / 2;
  const dy = (y1 - y2) / 2;
  const xp = cos * dx + sin * dy;
  const yp = -sin * dx + cos * dy;
  const lam = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (lam > 1) {
    rx *= Math.sqrt(lam);
    ry *= Math.sqrt(lam);
  }
  const num_ = rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp;
  let co = Math.sqrt(Math.max(0, num_ / (rx * rx * yp * yp + ry * ry * xp * xp)));
  if (Boolean(large) === Boolean(sweep)) co = -co;
  const cxp = (co * rx * yp) / ry;
  const cyp = (-co * ry * xp) / rx;
  const cx = cos * cxp - sin * cyp + (x1 + x2) / 2;
  const cy = sin * cxp + cos * cyp + (y1 + y2) / 2;
  const ang = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const t1 = ang(1, 0, (xp - cxp) / rx, (yp - cyp) / ry);
  let dt = ang((xp - cxp) / rx, (yp - cyp) / ry, (-xp - cxp) / rx, (-yp - cyp) / ry);
  if (!sweep && dt > 0) dt -= 2 * Math.PI;
  if (sweep && dt < 0) dt += 2 * Math.PI;
  const pts = [];
  for (let k = 1; k <= SEG; k++) {
    const t = t1 + (dt * k) / SEG;
    pts.push([cx + rx * Math.cos(t) * cos - ry * Math.sin(t) * sin, cy + rx * Math.cos(t) * sin + ry * Math.sin(t) * cos]);
  }
  return pts;
}

/** Reads a path into flattened closed polygons (arrays of [x, y]). */
export function flatten(d, m = IDENTITY) {
  const tokens = d.match(/[MmLlHhVvCcQqAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gu) ?? [];
  const rest = d.replace(/[MmLlHhVvCcQqAaZz]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?|[\s,]/gu, '');
  if (rest) throw new Error(`path: unsupported "${rest.slice(0, 10)}"`);
  const polys = [];
  let poly = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = null;
  let i = 0;
  const num = () => {
    const v = Number(tokens[i++]);
    if (!Number.isFinite(v)) throw new Error('path: number expected');
    return v;
  };
  const push = (px, py) => poly.push([px, py]);
  while (i < tokens.length) {
    if (/[A-Za-z]/u.test(tokens[i])) cmd = tokens[i++];
    else if (!cmd) throw new Error('path: starts without a command');
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? x : 0;
    const oy = rel ? y : 0;
    switch (cmd.toUpperCase()) {
      case 'M':
        x = ox + num();
        y = oy + num();
        poly = [[x, y]];
        polys.push(poly);
        [sx, sy] = [x, y];
        cmd = rel ? 'l' : 'L';
        break;
      case 'L':
        x = ox + num();
        y = oy + num();
        push(x, y);
        break;
      case 'H':
        x = (rel ? x : 0) + num();
        push(x, y);
        break;
      case 'V':
        y = (rel ? y : 0) + num();
        push(x, y);
        break;
      case 'C': {
        const [x1, y1, x2, y2, x3, y3] = [ox + num(), oy + num(), ox + num(), oy + num(), ox + num(), oy + num()];
        for (let k = 1; k <= SEG; k++) {
          const t = k / SEG;
          const u = 1 - t;
          push(
            u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
            u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
          );
        }
        [x, y] = [x3, y3];
        break;
      }
      case 'Q': {
        const [x1, y1, x2, y2] = [ox + num(), oy + num(), ox + num(), oy + num()];
        for (let k = 1; k <= SEG; k++) {
          const t = k / SEG;
          const u = 1 - t;
          push(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2);
        }
        [x, y] = [x2, y2];
        break;
      }
      case 'A': {
        const [rx0, ry0, rot, large, sweep, x2, y2] = [num(), num(), num(), num(), num(), ox + num(), oy + num()];
        for (const [px, py] of arcPoints(x, y, rx0, ry0, rot, large, sweep, x2, y2)) push(px, py);
        [x, y] = [x2, y2];
        break;
      }
      case 'Z':
        [x, y] = [sx, sy];
        cmd = null;
        break;
      default:
        throw new Error(`path: ${cmd}`);
    }
  }
  return polys.map((p) => p.map(([px, py]) => [m[0] * px + m[2] * py + m[4], m[1] * px + m[3] * py + m[5]]));
}

export function bbox(polys) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of polys)
    for (const [x, y] of p) {
      x0 = Math.min(x0, x);
      y0 = Math.min(y0, y);
      x1 = Math.max(x1, x);
      y1 = Math.max(y1, y);
    }
  return { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 };
}

/** Even-odd ink runs [x0, x1] along the horizontal line at y. */
export function runsAt(polys, y) {
  const xs = [];
  for (const p of polys)
    for (let k = 0; k < p.length; k++) {
      const [ax, ay] = p[k];
      const [bx, by] = p[(k + 1) % p.length];
      if (ay === by) continue;
      if ((y >= ay && y < by) || (y >= by && y < ay)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
  xs.sort((a, b) => a - b);
  const runs = [];
  for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > 1e-9) runs.push([xs[k], xs[k + 1]]);
  return runs;
}

export const transpose = (polys) => polys.map((p) => p.map(([x, y]) => [y, x]));

/** Ink area by integration of the runs (step in user units). */
export function inkArea(polys, step = 0.05) {
  const b = bbox(polys);
  let a = 0;
  for (let y = b.y0 + step / 2; y < b.y1; y += step) for (const [x0, x1] of runsAt(polys, y)) a += (x1 - x0) * step;
  return a;
}

/**
 * The dominant stroke: the most frequent run length across the shape, read
 * along one axis (horizontal runs measure vertical stems). Each scanline
 * votes once per run; the winning bin is then refined to its mean.
 */
export function dominantRun(polys, { axis = 'x', step = 0.1, bin = 0.1, min = 4 } = {}) {
  const P = axis === 'x' ? polys : transpose(polys);
  const b = bbox(P);
  const votes = new Map();
  for (let y = b.y0 + step / 2; y < b.y1; y += step)
    for (const [x0, x1] of runsAt(P, y)) {
      const len = x1 - x0;
      if (len < min) continue;
      const k = Math.round(len / bin);
      const v = votes.get(k) ?? { n: 0, sum: 0 };
      v.n += 1;
      v.sum += len;
      votes.set(k, v);
    }
  let best = null;
  for (const [k, v] of votes) {
    // a bin and its two neighbours, so a stem split across bins still wins
    const n = v.n + (votes.get(k - 1)?.n ?? 0) + (votes.get(k + 1)?.n ?? 0);
    if (!best || n > best.n) best = { k, n };
  }
  if (!best) return null;
  let n = 0;
  let sum = 0;
  for (const j of [best.k - 1, best.k, best.k + 1]) {
    const v = votes.get(j);
    if (v) {
      n += v.n;
      sum += v.sum;
    }
  }
  return { length: sum / n, share: n / [...votes.values()].reduce((s, v) => s + v.n, 0) };
}

/** Width of the ink at one height (sum of runs), and the runs themselves. */
export function runsAcross(polys, y) {
  return runsAt(polys, y).map(([a, b]) => [round(a, 2), round(b, 2), round(b - a, 2)]);
}

/* ───────────────────────── SVG files ───────────────────────── */

export function readSvg(text) {
  const root = parseXml(text);
  if (root.name !== 'svg') throw new Error('root is not <svg>');
  if (root.attrs.xmlns !== 'http://www.w3.org/2000/svg') throw new Error('missing SVG namespace');
  const vb = (root.attrs.viewBox ?? '').split(/[\s,]+/u).map(Number);
  if (vb.length !== 4 || vb.some((v) => !Number.isFinite(v)) || vb[2] <= 0 || vb[3] <= 0)
    throw new Error(`bad viewBox "${root.attrs.viewBox}"`);
  const paths = [];
  for (const n of walk(root))
    if (n.name === 'path') {
      if (!n.attrs.d) throw new Error('path without d');
      const m = ctm(n);
      paths.push({ node: n, d: n.attrs.d, id: n.attrs.id, src: n.attrs['data-src'], m, polys: flatten(n.attrs.d, m) });
    }
  return { root, viewBox: vb, paths };
}

/** The source logos, by path id. */
export function sources() {
  const out = {};
  for (const [key, file] of [
    ['ar', 'Raff-AR.svg'],
    ['en', 'Raff-EN.svg'],
  ]) {
    const svg = readSvg(read('source', file));
    const byId = Object.fromEntries(svg.paths.map((p) => [p.id, p]));
    out[key] = { file, svg, byId, ids: svg.paths.map((p) => p.id), polys: svg.paths.flatMap((p) => p.polys) };
  }
  return out;
}

/* ───────────────────────── colour ───────────────────────── */

const toLin = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGam = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function oklchToRgb(L, C, H) {
  const h = (H * Math.PI) / 180;
  const a = C * Math.cos(h);
  const b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

export function inGamut(L, C, H) {
  return oklchToRgb(L, C, H).every((v) => v >= -1e-4 && v <= 1 + 1e-4);
}

export function oklchToHex(L, C, H) {
  return `#${oklchToRgb(L, C, H)
    .map((v) => Math.round(Math.min(1, Math.max(0, toGam(Math.min(1, Math.max(0, v))))) * 255))
    .map((v) => v.toString(16).padStart(2, '0'))
    .join('')}`;
}

export function hexToOklch(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLin(v / 255));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  let H = (Math.atan2(B, A) * 180) / Math.PI;
  if (H < 0) H += 360;
  return { L, C: Math.hypot(A, B), H };
}

export function luminance(hex) {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => toLin(v / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a, b) {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
}

/** WCAG 2.x minimums by use. */
export const MIN_RATIO = Object.freeze({ text: 4.5, large: 3, 'non-text': 3, decorative: 1 });

/* ───────────────────────── measurements ───────────────────────── */

/** Every number the balance and the rules are built on, read from the sources. */
export function measure(src = sources()) {
  const part = (p) => {
    const b = bbox(p.polys);
    const v = dominantRun(p.polys, { axis: 'x' });
    const h = dominantRun(p.polys, { axis: 'y' });
    return {
      bbox: { x0: round(b.x0), y0: round(b.y0), x1: round(b.x1), y1: round(b.y1), w: round(b.w), h: round(b.h) },
      stemV: round(v.length),
      stemVShare: round(v.share, 2),
      strokeH: round(h.length),
      strokeHShare: round(h.share, 2),
      area: round(inkArea(p.polys), 1),
    };
  };
  const ar = src.ar;
  const en = src.en;
  const A = Object.fromEntries(ar.ids.map((id) => [id, part(ar.byId[id])]));
  const E = Object.fromEntries(en.ids.map((id) => [id, part(en.byId[id])]));
  const arBox = bbox(ar.polys);
  const enBox = bbox(en.polys);

  // Arabic: the baseline is the foot of the faa's plank, the body top the top
  // of its head, the stem the letters' strokes (the shadda is a finer pen).
  const arBaseline = A.faa.bbox.y1;
  const arBodyTop = A.faa.bbox.y0;
  const arStem = (A.raa.stemV + A.faa.stemV) / 2;
  const arHorizontal = A.faa.strokeH;
  // English: the baseline is the foot of R's stem; cap height R's top, x-height
  // the flat top of a's stem (Q at 58.65), the stem the vertical strokes.
  const enBaseline = E.R.bbox.y1;
  const enCapTop = E.R.bbox.y0;
  const enXTop = 58.65; // a's stem top, flat (the bowl overshoots to 55.9)
  const enStem = (E.R.stemV + E['f-1'].stemV + E['f-2'].stemV + E.a.stemV) / 4;
  const enHorizontal = E.R.strokeH;

  const arInk = Object.values(A).reduce((s, p) => s + p.area, 0);
  const enInk = Object.values(E).reduce((s, p) => s + p.area, 0);

  const ar_ = {
    viewBox: ar.svg.viewBox,
    bbox: { x0: round(arBox.x0), y0: round(arBox.y0), x1: round(arBox.x1), y1: round(arBox.y1), w: round(arBox.w), h: round(arBox.h) },
    baseline: round(arBaseline),
    bodyTop: round(arBodyTop),
    bodyHeight: round(arBaseline - arBodyTop),
    ascent: round(arBaseline - arBox.y0), // to the dot's top
    descent: round(arBox.y1 - arBaseline), // the tail of «ر»
    stem: round(arStem),
    horizontal: round(arHorizontal),
    dot: { w: A.dot.bbox.w, h: A.dot.bbox.h },
    shaddaStroke: A.shadda.stemV,
    shaddaBox: A.shadda.bbox,
    ink: round(arInk, 1),
    inkRatio: round(arInk / (arBox.w * arBox.h), 3),
    parts: A,
  };
  const en_ = {
    viewBox: en.svg.viewBox,
    bbox: { x0: round(enBox.x0), y0: round(enBox.y0), x1: round(enBox.x1), y1: round(enBox.y1), w: round(enBox.w), h: round(enBox.h) },
    baseline: round(enBaseline),
    capHeight: round(enBaseline - enCapTop),
    xHeight: round(enBaseline - enXTop),
    overshoot: round(enBox.y1 - enBaseline),
    stem: round(enStem),
    horizontal: round(enHorizontal),
    ink: round(enInk, 1),
    inkRatio: round(enInk / (enBox.w * enBox.h), 3),
    parts: E,
  };
  return { ar: ar_, en: en_ };
}

/**
 * The two ways to set the English beside the Arabic, both by scale and shift
 * only. A: the same pen (equal vertical stems). B: the same mass (equal ink
 * area, so neither word outweighs the other; the widths then agree too).
 */
export function balances(M) {
  const A = M.ar.stem / M.en.stem;
  const B = Math.sqrt(M.ar.ink / M.en.ink);
  const describe = (key, s, label) => ({
    key,
    label,
    scale: round(s, 4),
    enStem: round(M.en.stem * s, 2),
    stemRatio: round((M.en.stem * s) / M.ar.stem, 3),
    enCap: round(M.en.capHeight * s, 2),
    enX: round(M.en.xHeight * s, 2),
    capToBody: round((M.en.capHeight * s) / M.ar.bodyHeight, 3),
    capToAscent: round((M.en.capHeight * s) / M.ar.ascent, 3),
    enWidth: round(M.en.bbox.w * s, 2),
    widthRatio: round((M.en.bbox.w * s) / M.ar.bbox.w, 3),
    inkRatio: round((M.en.ink * s * s) / M.ar.ink, 3),
  });
  return [
    describe('A', A, { ar: 'أ — قلم واحد: جذعا اللغتين بسماكة واحدة', en: 'A — one pen: equal stems' }),
    describe('B', B, { ar: 'ب — كتلة واحدة: حبر الكلمتين بمساحة واحدة', en: 'B — one mass: equal ink area' }),
  ];
}

/** The unit every clearance is counted in: the nuqta, the dot of the faa. */
export const unitOf = (M) => round((M.ar.dot.w + M.ar.dot.h) / 2, 2);

/* ───────────────────────── lockups and rules ───────────────────────── */

/** The approved balance (Sultan, 18 December 2026); the board still shows both. */
export const RECOMMENDED = 'B';

/**
 * Where each word sits in a lockup, as scale-and-shift transforms in Arabic
 * units, with the lockup's tight box. Horizontal: the Arabic first (on the
 * right, as it is read), the English on the left, one baseline, a gap of two
 * nuqat. Vertical: the Arabic above, the English centred under it, one nuqta
 * below the tail of «ر».
 */
export function lockup(M, s, kind) {
  const N = unitOf(M);
  const ar = { s: 1, tx: 0, ty: 0 };
  let en;
  if (kind === 'horizontal') {
    const gap = 2 * N;
    en = { s, tx: M.ar.bbox.x0 - gap - s * M.en.bbox.x1, ty: M.ar.baseline - s * M.en.baseline };
  } else if (kind === 'vertical') {
    const gap = N;
    const cx = (M.ar.bbox.x0 + M.ar.bbox.x1) / 2;
    en = { s, tx: cx - (s * (M.en.bbox.x0 + M.en.bbox.x1)) / 2, ty: M.ar.bbox.y1 + gap - s * (M.en.baseline - M.en.capHeight) };
  } else throw new Error(kind);
  const box = (b, t) => ({ x0: t.s * b.x0 + t.tx, y0: t.s * b.y0 + t.ty, x1: t.s * b.x1 + t.tx, y1: t.s * b.y1 + t.ty });
  const a = box(M.ar.bbox, ar);
  const e = box(M.en.bbox, en);
  const x0 = Math.min(a.x0, e.x0);
  const y0 = Math.min(a.y0, e.y0);
  const x1 = Math.max(a.x1, e.x1);
  const y1 = Math.max(a.y1, e.y1);
  return { ar, en, box: { x0, y0, x1, y1, w: x1 - x0, h: y1 - y0 }, arBox: a, enBox: e };
}

export const PHI = (1 + Math.sqrt(5)) / 2;

/**
 * Clearances and minimum sizes, each derived from a stroke of the mark.
 * Screen: a stem of 2 px and a shadda stroke of 1 px at 1×. Print: a stem of
 * 0.5 mm and a shadda stroke of 0.25 mm. Menu bar: no stroke under 1.5 pt and
 * no glyph taller than 16 pt.
 */
export function rules(M, s) {
  const N = unitOf(M);
  const H = lockup(M, s, 'horizontal').box;
  const V = lockup(M, s, 'vertical').box;
  const arH = M.ar.bbox.h;
  const arW = M.ar.bbox.w;
  const sh = M.ar.shaddaStroke;
  const shW = M.ar.shaddaBox.w;
  const shH = M.ar.shaddaBox.h;
  const arScreen = Math.max(2 / M.ar.stem, 1 / sh); // px per unit
  const arPrint = Math.max(0.5 / M.ar.stem, 0.25 / sh); // mm per unit
  const enScreen = 2 / M.en.stem;
  const enPrint = 0.5 / M.en.stem;
  const ceil = (v) => Math.ceil(v - 1e-9);
  const ceil1 = (v) => Math.ceil(v * 10 - 1e-9) / 10;
  const mk = (name, w, h, kScreen, kPrint) => ({
    name,
    ratio: round(w / h, 3),
    screenHeightPx: ceil(h * kScreen),
    screenWidthPx: ceil(w * kScreen),
    printHeightMm: ceil1(h * kPrint),
    printWidthMm: ceil1(w * kPrint),
  });
  const menuShadda = 16; // pt, the width it is drawn at in the menu bar
  return {
    unit: N,
    clearance: { lockup: 2, shadda: 0.5 }, // in nuqat, on every side
    compact: { plateToWord: round(PHI, 4), padding: round((arW * PHI - arW) / 2 / N, 2) },
    sizes: [
      mk('ar', arW, arH, arScreen, arPrint),
      mk('en', M.en.bbox.w, M.en.bbox.h, enScreen, enPrint),
      mk('horizontal', H.w, H.h, arScreen, arPrint),
      mk('vertical', V.w, V.h, arScreen, arPrint),
      mk('shadda', shW, shH, 1.5 / sh, 0.25 / sh),
    ],
    menuBar: {
      shaddaWidthPt: menuShadda,
      shaddaHeightPt: round((menuShadda * shH) / shW, 2),
      shaddaStrokePt: round((menuShadda * sh) / shW, 2),
      wordAt16ptShaddaStrokePt: round((16 * sh) / arH, 2),
      wordMinHeightPt: ceil((1.5 * arH) / sh),
    },
  };
}
