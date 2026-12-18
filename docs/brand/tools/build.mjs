// رفّ — brand tools: writes the assets, tokens.json and board.html.
//
//   node docs/brand/tools/build.mjs
//
// Every logo here is a source path copied verbatim (docs/brand/source) inside
// a group that only scales (uniformly) and shifts it; measure.mjs proves it.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as L from './lib.mjs';
import { menubarSvg, squirclePath } from '../../../scripts/brand-geometry.mjs';

const { at, fmt, round } = L;
const SRC = L.sources();
const M = L.measure(SRC);
const BAL = L.balances(M);
const REC = BAL.find((b) => b.key === L.RECOMMENDED);
const ALT = BAL.find((b) => b.key !== L.RECOMMENDED);
const N = L.unitOf(M);
const R = L.rules(M, REC.scale);

/* ───────────────────────── colour ───────────────────────── */

// «المدّ», as src/tokens.css has it, with the steps it lacks filled in on the
// same hue (200) and chroma. A hex is a step taken from tokens.css as it is;
// a triple is a new step, or an old one by the OKLCH it was defined with.
const TOKENS_CSS = readFileSync(at('..', '..', 'src', 'tokens.css'), 'utf8').toLowerCase();
const GEOMETRY = readFileSync(at('..', '..', 'scripts', 'brand-geometry.mjs'), 'utf8').toLowerCase();
const originOf = (h) => (TOKENS_CSS.includes(h) ? 'src/tokens.css' : GEOMETRY.includes(h) ? 'scripts/brand-geometry.mjs' : 'new');
const RAMPS = {
  teal: {
    50: '#edfafa',
    75: '#e2f6f7',
    100: '#d8f3f4',
    200: [0.895, 0.05, 200],
    300: '#90d8db',
    400: [0.75, 0.089, 200],
    500: [0.65, 0.089, 200],
    600: [0.55, 0.089, 200],
    700: '#04666b',
    800: [0.385, 0.064, 200],
    900: '#00383b',
    950: [0.25, 0.04, 200],
  },
  neutral: {
    0: '#ffffff',
    50: '#f8fafa',
    100: '#eff3f3',
    150: '#e2e7e8',
    200: '#ced5d5',
    300: '#acb4b5',
    400: [0.705, 0.01, 200],
    500: '#879090',
    550: '#767f80',
    600: '#666f70',
    700: '#4d5656',
    800: [0.38, 0.012, 200],
    850: '#2a3333',
    900: '#1f2828',
    925: '#182021',
    950: '#111919',
  },
};

function step(spec) {
  if (typeof spec === 'string') {
    const o = L.hexToOklch(spec);
    for (const n of [4, 5, 6]) {
      const v = { L: round(o.L, n), C: round(o.C, n), H: round(o.C < 1e-4 ? 0 : o.H, 1) };
      if (L.oklchToHex(v.L, v.C, v.H) === spec) return { ...v, hex: spec };
    }
    throw new Error(`no OKLCH round-trip for ${spec}`);
  }
  const [l, c, h] = spec;
  if (!L.inGamut(l, c, h)) throw new Error(`oklch(${l} ${c} ${h}) is out of sRGB`);
  return { L: l, C: c, H: h, hex: L.oklchToHex(l, c, h) };
}

const ramps = {};
for (const [name, steps] of Object.entries(RAMPS)) {
  ramps[name] = {};
  for (const [k, spec] of Object.entries(steps)) {
    const s = step(spec);
    ramps[name][k] = {
      oklch: `oklch(${fmt(s.L)} ${fmt(s.C)} ${fmt(s.H, 1)})`,
      L: s.L,
      C: s.C,
      H: s.H,
      hex: s.hex,
      origin: originOf(s.hex),
    };
  }
}
const hex = (ref) => {
  const [r, k] = ref.split('.');
  const v = ramps[r]?.[k];
  if (!v) throw new Error(`no colour ${ref}`);
  return v.hex;
};

// Roles: what the brand paints with, in each appearance.
const ROLES = {
  light: {
    canvas: 'neutral.100',
    window: 'neutral.50',
    raised: 'neutral.0',
    ink: 'neutral.950',
    ink2: 'neutral.700',
    ink3: 'neutral.600',
    line: 'neutral.150',
    accent: 'teal.600',
    accentInk: 'teal.700',
    accentSoft: 'teal.100',
    onAccent: 'neutral.0',
    logoInk: 'neutral.950',
    logoAccent: 'teal.600',
    plate: 'teal.50',
    watermark: 'neutral.100',
  },
  dark: {
    canvas: 'neutral.950',
    window: 'neutral.925',
    raised: 'neutral.900',
    ink: 'neutral.50',
    ink2: 'neutral.200',
    ink3: 'neutral.300',
    line: 'neutral.850',
    accent: 'teal.400',
    accentInk: 'teal.400',
    accentSoft: 'teal.900',
    onAccent: 'neutral.950',
    logoInk: 'neutral.50',
    logoAccent: 'teal.400',
    plate: 'teal.50',
    watermark: 'neutral.900',
  },
};

// Every pair the board proposes, with what it is used for. text 4.5:1;
// large (≥ 24 px, or 18.66 px bold) 3:1; non-text (a mark, an icon) 3:1;
// decorative has no minimum, but a watermark must stay faint (max).
const PAIRS = [
  ['light', 'body text on the window', 'neutral.950', 'neutral.50', 'text'],
  ['light', 'body text on a raised card', 'neutral.950', 'neutral.0', 'text'],
  ['light', 'body text on the canvas', 'neutral.950', 'neutral.100', 'text'],
  ['light', 'secondary text on the window', 'neutral.700', 'neutral.50', 'text'],
  ['light', 'tertiary text on the window', 'neutral.600', 'neutral.50', 'text'],
  ['light', 'tertiary text on the canvas', 'neutral.600', 'neutral.100', 'text'],
  ['light', 'link / accent text on the window', 'teal.700', 'neutral.50', 'text'],
  ['light', 'button label on teal', 'neutral.0', 'teal.600', 'text'],
  ['light', 'text on the soft accent', 'neutral.950', 'teal.100', 'text'],
  ['light', 'word of the mark on the window', 'neutral.950', 'neutral.50', 'non-text'],
  ['light', 'shadda on the window', 'teal.600', 'neutral.50', 'non-text'],
  ['light', 'shadda on a raised card', 'teal.600', 'neutral.0', 'non-text'],
  ['light', 'word on the icon plate', 'neutral.950', 'teal.50', 'non-text'],
  ['light', 'shadda on the icon plate', 'teal.600', 'teal.50', 'non-text'],
  ['light', 'installer caption on its ground', 'neutral.700', 'neutral.200', 'text'],
  ['light', 'installer word on its ground', 'neutral.300', 'neutral.200', 'decorative', 1.6],
  ['light', 'shadda watermark on the window', 'neutral.100', 'neutral.50', 'decorative', 1.25],
  ['light', 'menu-bar template on a light bar', 'neutral.950', 'neutral.100', 'non-text'],
  ['dark', 'body text on the window', 'neutral.50', 'neutral.925', 'text'],
  ['dark', 'body text on a raised card', 'neutral.50', 'neutral.900', 'text'],
  ['dark', 'body text on the canvas', 'neutral.50', 'neutral.950', 'text'],
  ['dark', 'secondary text on the window', 'neutral.200', 'neutral.925', 'text'],
  ['dark', 'tertiary text on the window', 'neutral.300', 'neutral.925', 'text'],
  ['dark', 'tertiary text on a raised card', 'neutral.300', 'neutral.900', 'text'],
  ['dark', 'link / accent text on the window', 'teal.400', 'neutral.925', 'text'],
  ['dark', 'button label on teal', 'neutral.950', 'teal.400', 'text'],
  ['dark', 'text on the soft accent', 'neutral.50', 'teal.900', 'text'],
  ['dark', 'word of the mark on the window', 'neutral.50', 'neutral.925', 'non-text'],
  ['dark', 'shadda on the window', 'teal.400', 'neutral.925', 'non-text'],
  ['dark', 'shadda on a raised card', 'teal.400', 'neutral.900', 'non-text'],
  ['dark', 'shadda watermark on the window', 'neutral.900', 'neutral.925', 'decorative', 1.25],
  ['dark', 'menu-bar template on a dark bar', 'neutral.50', 'neutral.900', 'non-text'],
  ['fixed', 'social card: title on ink', 'neutral.50', 'neutral.950', 'text'],
  ['fixed', 'social card: tagline on ink', 'neutral.300', 'neutral.950', 'text'],
  ['fixed', 'social card: shadda on ink', 'teal.400', 'neutral.950', 'non-text'],
  ['fixed', 'social card: watermark on ink', 'neutral.900', 'neutral.950', 'decorative', 1.25],
  ['fixed', 'mono-light mark on deep teal', 'neutral.50', 'teal.700', 'non-text'],
];

const pairs = PAIRS.map(([appearance, use, fg, bg, kind, max]) => {
  const ratio = round(L.contrast(hex(fg), hex(bg)), 2);
  return { appearance, use, fg, bg, fgHex: hex(fg), bgHex: hex(bg), kind, min: L.MIN_RATIO[kind], ...(max ? { max } : {}), ratio };
});

const tokens = {
  name: 'رفّ — «المدّ»',
  note: 'Generated by docs/brand/tools/build.mjs; checked by measure.mjs. Steps marked src/tokens.css reproduce that file exactly.',
  space: 'OKLCH (CSS Color 4), gamut sRGB; hex rounded per channel',
  ramps,
  roles: ROLES,
  contrast: { standard: 'WCAG 2.2 (1.4.3 text 4.5:1, large 3:1; 1.4.11 non-text 3:1)', pairs },
};

/* ───────────────────────── logos ───────────────────────── */

const VERSIONS = {
  color: { word: 'neutral.950', shadda: 'teal.600', en: 'neutral.950', ground: 'neutral.50' },
  'mono-dark': { word: 'neutral.950', shadda: 'neutral.950', en: 'neutral.950', ground: 'neutral.50' },
  'mono-light': { word: 'neutral.50', shadda: 'neutral.50', en: 'neutral.50', ground: 'teal.700' },
  inverse: { word: 'neutral.50', shadda: 'teal.400', en: 'neutral.50', ground: 'neutral.950' },
};
const ADAPTIVE = { word: 'var(--logo-ink)', shadda: 'var(--logo-accent)', en: 'var(--logo-ink)' };
const fills = (v) => (v === 'adaptive' ? ADAPTIVE : Object.fromEntries(Object.entries(VERSIONS[v]).map(([k, r]) => [k, hex(r)])));

const g = (t, body) => `<g transform="translate(${fmt(t.tx)} ${fmt(t.ty)}) scale(${fmt(t.s, 6)})">${body}</g>`;

/** A word's paths, verbatim, in its colours. */
function paths(lang, f, only) {
  const src = SRC[lang];
  return src.ids
    .filter((id) => !only || only.includes(id))
    .map((id) => {
      const fill = lang === 'en' ? f.en : id === 'shadda' ? f.shadda : f.word;
      return `<path data-src="${lang}:${id}" d="${src.byId[id].d}" fill="${fill}"/>`;
    })
    .join('');
}

const up2 = (v) => Math.ceil(v * 100 - 1e-9) / 100;

/** An SVG document whose viewBox is the given box (in content units). */
function doc(box, body, label, extra = '') {
  const w = up2(box.w);
  const h = up2(box.h);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${fmt(w, 2)}" height="${fmt(h, 2)}" viewBox="0 0 ${fmt(w, 2)} ${fmt(h, 2)}" fill-rule="evenodd" role="img" aria-label="${label}"${extra}>` +
    `<title>${label}</title>` +
    `<g transform="translate(${fmt(-box.x0)} ${fmt(-box.y0)})">${body}</g></svg>`
  );
}

const ONE = { s: 1, tx: 0, ty: 0 };
const arWord = (f) => g(ONE, paths('ar', f));
const enWord = (f, t = ONE) => g(t, paths('en', f));

const logos = {
  ar: (v) => doc(M.ar.bbox, arWord(fills(v)), 'رفّ'),
  en: (v) => doc(M.en.bbox, enWord(fills(v)), 'Raff'),
  horizontal: (v, s = REC.scale) => {
    const Lk = L.lockup(M, s, 'horizontal');
    return doc(Lk.box, arWord(fills(v)) + enWord(fills(v), Lk.en), 'رفّ Raff');
  },
  vertical: (v, s = REC.scale) => {
    const Lk = L.lockup(M, s, 'vertical');
    return doc(Lk.box, arWord(fills(v)) + enWord(fills(v), Lk.en), 'رفّ Raff');
  },
  shadda: (v) => doc(M.ar.shaddaBox, g(ONE, paths('ar', fills(v), ['shadda'])), 'الشدة — shadda'),
};

/** The compact mark: the Arabic word on a plate whose side is its width × φ. */
function compact({ plate, f }) {
  const P = M.ar.bbox.w * L.PHI;
  const r = (P * 185.4) / 824;
  const t = { s: 1, tx: P / 2 - (M.ar.bbox.x0 + M.ar.bbox.x1) / 2, ty: P / 2 - (M.ar.bbox.y0 + M.ar.bbox.y1) / 2 };
  const body = `<path d="${squirclePath(0, 0, P, r)}" fill="${plate}"/>` + g(t, paths('ar', f));
  return doc({ x0: 0, y0: 0, w: P, h: P }, body, 'رفّ');
}

/** The 1024 app icon: the 824 plate at 100, the word 824 / φ wide, centred. */
function appIcon({ plate, f }) {
  const k = 824 / L.PHI / M.ar.bbox.w;
  const t = { s: k, tx: 512 - (k * (M.ar.bbox.x0 + M.ar.bbox.x1)) / 2, ty: 512 - (k * (M.ar.bbox.y0 + M.ar.bbox.y1)) / 2 };
  const body = `<path d="${squirclePath(100, 100, 824, 185.4)}" fill="${plate}"/>` + g(t, paths('ar', f));
  return doc({ x0: 0, y0: 0, w: 1024, h: 1024 }, body, 'رفّ');
}

const assets = {};
for (const v of Object.keys(VERSIONS)) {
  assets[`ar-${v}.svg`] = logos.ar(v);
  assets[`en-${v}.svg`] = logos.en(v);
  assets[`lockup-horizontal-${v}.svg`] = logos.horizontal(v);
  assets[`lockup-vertical-${v}.svg`] = logos.vertical(v);
  assets[`shadda-${v}.svg`] = logos.shadda(v);
}
for (const b of BAL) assets[`balance-${b.key}.svg`] = logos.horizontal('color', b.scale);
assets['compact-light.svg'] = compact({ plate: hex('teal.50'), f: fills('color') });
assets['compact-dark.svg'] = compact({ plate: hex('neutral.900'), f: fills('inverse') });
assets['app-icon.svg'] = appIcon({ plate: hex('teal.50'), f: fills('color') });

/* ───────────────────────── board pieces ───────────────────────── */

const inline = (svg, cls = 'logo') => svg.replace('<svg ', `<svg class="${cls}" `);
// Numbers with their units (8 px, 1.25:1, 824 × 1024) read left to right inside Arabic.
const ltrRuns = (t) =>
  t.replace(/(?<![\w#.-])((?:×\s?)?\d+(?:\.\d+)?(?:\s?[×–]\s?\d+(?:\.\d+)?)*(?:\s?(?:px|pt|mm|:1|%))?)(?![\w"])/gu, '<bdi dir="ltr">$1</bdi>');
const bi = (ar, en) => `<span class="ar">${ltrRuns(ar)}</span><span class="en" lang="en" dir="ltr">${en}</span>`;
const n2 = (v, d = 2) => fmt(v, d);
const pct = (v) => `${fmt(v * 100, 1)}%`;

/** A logo with guide lines (for the balance figures), in Arabic units. */
function guided(s, key) {
  const Lk = L.lockup(M, s, 'horizontal');
  const pad = N;
  const box = { x0: Lk.box.x0 - pad, y0: Lk.box.y0 - pad, w: Lk.box.w + 2 * pad, h: Lk.box.h + 2 * pad };
  const capTop = M.ar.baseline - M.en.capHeight * s;
  const xTop = M.ar.baseline - M.en.xHeight * s;
  const line = (y, cls, label) =>
    `<line class="${cls}" x1="${fmt(box.x0)}" x2="${fmt(box.x0 + box.w)}" y1="${fmt(y)}" y2="${fmt(y)}"/>` +
    `<text class="gl" x="${fmt(box.x0 + 6)}" y="${fmt(y - 6)}">${label}</text>`;
  const guides =
    line(M.ar.baseline, 'g-base', 'baseline 200.78') +
    line(M.ar.bodyTop, 'g-ar', `AR body ${n2(M.ar.bodyHeight)}`) +
    line(M.ar.bbox.y0, 'g-ar', `AR dot ${n2(M.ar.ascent)}`) +
    line(capTop, 'g-en', `EN cap ${n2(M.en.capHeight * s)}`) +
    line(xTop, 'g-en', `EN x ${n2(M.en.xHeight * s)}`);
  const body = `<g class="guides">${guides}</g>` + arWord(ADAPTIVE) + enWord(ADAPTIVE, Lk.en);
  return doc(box, body, `balance ${key}`);
}

/** A logo inside its clear space: the box, and a nuqta at each corner. */
function clearSpace(kind) {
  const Lk = kind === 'ar' || kind === 'shadda' ? null : L.lockup(M, REC.scale, kind);
  const b = kind === 'ar' ? M.ar.bbox : kind === 'shadda' ? M.ar.shaddaBox : Lk.box;
  const c = (kind === 'shadda' ? R.clearance.shadda : R.clearance.lockup) * N;
  const box = { x0: b.x0 - c, y0: b.y0 - c, w: b.x1 - b.x0 + 2 * c, h: b.y1 - b.y0 + 2 * c };
  const q = (x, y) => `<rect class="nq" x="${fmt(x)}" y="${fmt(y)}" width="${fmt(N)}" height="${fmt(N)}"/>`;
  const marks =
    `<rect class="cs" x="${fmt(box.x0)}" y="${fmt(box.y0)}" width="${fmt(box.w)}" height="${fmt(box.h)}"/>` +
    `<rect class="ib" x="${fmt(b.x0)}" y="${fmt(b.y0)}" width="${fmt(b.x1 - b.x0)}" height="${fmt(b.y1 - b.y0)}"/>` +
    (kind === 'shadda'
      ? ''
      : q(box.x0, box.y0) + q(box.x0 + N, box.y0) + q(box.x0 + box.w - N, box.y0 + box.h - N) + q(box.x0 + box.w - N, box.y0 + box.h - 2 * N));
  let body;
  if (kind === 'ar') body = arWord(ADAPTIVE);
  else if (kind === 'shadda') body = g(ONE, paths('ar', ADAPTIVE, ['shadda']));
  else body = arWord(ADAPTIVE) + enWord(ADAPTIVE, Lk.en);
  return doc(box, `<g class="guides">${marks}</g>` + body, `clear space ${kind}`);
}

const adaptive = {
  ar: doc(M.ar.bbox, arWord(ADAPTIVE), 'رفّ'),
  en: doc(M.en.bbox, enWord(ADAPTIVE), 'Raff'),
  h: logos.horizontal('adaptive'),
  v: logos.vertical('adaptive'),
  shadda: logos.shadda('adaptive'),
};

const sz = Object.fromEntries(R.sizes.map((x) => [x.name, x]));

/* ───────────────────────── sections ───────────────────────── */

const measureRows = [
  ['viewBox', M.ar.viewBox.join(' '), M.en.viewBox.join(' ')],
  ['ink box w × h', `${n2(M.ar.bbox.w)} × ${n2(M.ar.bbox.h)}`, `${n2(M.en.bbox.w)} × ${n2(M.en.bbox.h)}`],
  ['baseline', n2(M.ar.baseline), n2(M.en.baseline)],
  ['body / cap height', `${n2(M.ar.bodyHeight)} (body)`, `${n2(M.en.capHeight)} (cap)`],
  ['x-height', '—', n2(M.en.xHeight)],
  ['above baseline (max)', `${n2(M.ar.ascent)} (dot)`, n2(M.en.capHeight)],
  ['below baseline', `${n2(M.ar.descent)} (tail of «ر»)`, `${n2(M.en.overshoot)} (overshoot of a)`],
  [
    'vertical stem',
    `${n2(M.ar.stem)} (ر ${n2(M.ar.parts.raa.stemV)}, ف ${n2(M.ar.parts.faa.stemV)})`,
    `${n2(M.en.stem)} (R ${n2(M.en.parts.R.stemV)}, a ${n2(M.en.parts.a.stemV)}, f ${n2(M.en.parts['f-1'].stemV)})`,
  ],
  ['horizontal stroke', n2(M.ar.horizontal), `${n2(M.en.horizontal)} (R)`],
  ['shadda stroke', n2(M.ar.shaddaStroke), '—'],
  ['dot (nuqta)', `${n2(M.ar.dot.w)} × ${n2(M.ar.dot.h)}`, '—'],
  ['ink area', n2(M.ar.ink, 0), n2(M.en.ink, 0)],
  ['ink ratio (ink ÷ box)', n2(M.ar.inkRatio, 3), n2(M.en.inkRatio, 3)],
];

const table = (head, rows, cls = '') =>
  `<table class="${cls}"><thead><tr>${head.map((h) => `<th>${h}</th>`).join('')}</tr></thead><tbody>` +
  rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('') +
  '</tbody></table>';

const balanceRows = [
  ['scale (EN ÷ AR units)', n2(ALT.scale, 4), n2(REC.scale, 4)],
  ['EN stem ÷ AR stem', n2(ALT.stemRatio, 3), n2(REC.stemRatio, 3)],
  ['EN cap ÷ AR body', n2(ALT.capToBody, 3), n2(REC.capToBody, 3)],
  ['EN cap ÷ AR height above baseline', n2(ALT.capToAscent, 3), n2(REC.capToAscent, 3)],
  ['EN width ÷ AR width', n2(ALT.widthRatio, 3), n2(REC.widthRatio, 3)],
  ['EN ink ÷ AR ink', n2(ALT.inkRatio, 3), n2(REC.inkRatio, 3)],
];

const swatches = (name) =>
  `<div class="ramp">${Object.entries(ramps[name])
    .map(
      ([k, v]) =>
        `<figure class="sw${v.origin === 'new' ? ' new' : ''}"><div class="chip" style="background:${v.hex}"></div><figcaption><b>${name} ${k}</b><code>${v.oklch}</code><code>${v.hex}</code><small>${v.origin === 'new' ? 'جديدة · new' : `قائمة · ${v.origin.split('/').pop()}`}</small></figcaption></figure>`,
    )
    .join('')}</div>`;

const contrastRows = pairs.map((p) => {
  const ok = p.ratio >= p.min && (!p.max || p.ratio <= p.max);
  const need = p.max ? `≤ ${p.max}` : `≥ ${p.min}`;
  return [
    p.appearance,
    p.use,
    `<span class="dot" style="background:${p.fgHex}"></span>${p.fg}`,
    `<span class="dot" style="background:${p.bgHex}"></span>${p.bg}`,
    p.kind,
    `${p.ratio.toFixed(2)}:1`,
    need,
    ok ? '<span class="ok">✓</span>' : '<span class="bad">✗</span>',
  ];
});

const sizeRows = R.sizes.map((x) => [
  {
    ar: 'العربي «رفّ» · Arabic',
    en: 'الإنجليزي · English',
    horizontal: 'أفقي · horizontal',
    vertical: 'عمودي · vertical',
    shadda: 'الشدة وحدها · shadda alone',
  }[x.name],
  x.ratio,
  `${x.screenWidthPx} × ${x.screenHeightPx} px`,
  `${x.printWidthMm} × ${x.printHeightMm} mm`,
]);

const appIconSvg = assets['app-icon.svg'];
const iconLadder = [256, 128, 64, 32, 16]
  .map((p) => `<figure class="ic"><div style="width:${p}px;height:${p}px">${inline(appIconSvg, 'icon')}</div><figcaption>${p}</figcaption></figure>`)
  .join('');
const shaddaLadder = [8, 12, 16, 24, 32, 48]
  .map(
    (p) =>
      `<figure class="ic"><div class="sh-l" style="width:${p}px">${inline(adaptive.shadda)}</div><figcaption>${p} px<br><small>${n2((p * M.ar.shaddaStroke) / M.ar.shaddaBox.w, 1)} px stroke</small></figcaption></figure>`,
  )
  .join('');

const tagline = {
  ar: 'مدير حافظة شخصي لماك، يُدار بلوحة المفاتيح، وما تنسخه يبقى على جهازك.',
  en: 'A personal, keyboard-first clipboard manager for macOS. Your clipboard stays on your Mac.',
};

const win = (title, dir, body, cls = '') =>
  `<div class="win ${cls}" dir="${dir}"><div class="tb" dir="ltr"><i></i><i></i><i></i><span>${title}</span></div><div class="wb">${body}</div></div>`;

const about = (lang) =>
  win(
    lang === 'ar' ? 'حول رفّ' : 'About Raff',
    lang === 'ar' ? 'rtl' : 'ltr',
    `<div class="about"><div class="ab-icon">${inline(appIconSvg, 'icon')}</div>
      ${lang === 'ar' ? '' : `<div class="ab-word">${inline(adaptive.en)}</div>`}
      <p class="ver">${lang === 'ar' ? 'الإصدار <span class="num">8.0.0</span>' : 'Version <span class="num">8.0.0</span>'}</p>
      <p class="tag">${tagline[lang]}</p>
      <p class="fine">${lang === 'ar' ? 'حافظتك على جهازك، لا تغادره.' : 'Nothing you copy leaves your Mac.'}</p></div>`,
    'w-about',
  );

const welcome = (lang) => {
  const ar = lang === 'ar';
  const steps = ar
    ? ['انسخ كعادتك، فيحفظ رفّ ما تنسخه على جهازك.', 'افتح الرف من شريط القوائم أو باختصارك.', 'اختر ما تريد، فيُلصق حيث كنت.']
    : ['Copy as you always do; Raff keeps it on your Mac.', 'Open the shelf from the menu bar or your shortcut.', 'Pick what you need; it pastes where you were.'];
  return win(
    ar ? 'أهلًا بك' : 'Welcome',
    ar ? 'rtl' : 'ltr',
    `<div class="welcome"><div class="wl-mark">${inline(ar ? adaptive.ar : adaptive.en)}</div>
      <h4>${ar ? 'أهلًا بك في رفّ' : 'Welcome to Raff'}</h4>
      <ul>${steps.map((s) => `<li><span class="bullet">${inline(adaptive.shadda)}</span>${s}</li>`).join('')}</ul>
      <div class="actions"><button class="primary">${ar ? 'ابدأ' : 'Get started'}</button></div></div>`,
    'w-welcome',
  );
};

const menubar = (theme) =>
  `<div class="mb mb-${theme}"><div class="mb-l"><span class="apple"></span><b>Finder</b><span>File</span><span>Edit</span><span>View</span></div>` +
  `<div class="mb-r"><span class="mb-item sel" title="«المستندة», 18 pt">${glyphImg(theme)}</span><span class="mb-item alt" title="word, 16 pt">${inline(adaptive.ar, 'mbw')}</span><span class="clock">Thu 9:41</span></div></div>`;
// The menu-bar glyph (ج٣) is a template, not a logo: an image here, coloured
// as AppKit would for the bar, so measure.mjs keeps to the logos.
const glyphImg = (theme) =>
  `<img class="mbi" alt="" src="data:image/svg+xml,${encodeURIComponent(menubarSvg().replaceAll('#000', hex(theme === 'light' ? 'neutral.950' : 'neutral.50')))}">`;

const readmeHeader = (lang) =>
  `<div class="frame-wrap"><div class="frame readme" dir="${lang === 'ar' ? 'rtl' : 'ltr'}"><div class="rh-lock">${inline(adaptive.h)}</div><p class="rh-tag">${tagline[lang]}</p></div></div>`;

const social = `<div class="frame-wrap"><div class="frame social"><div class="so-wm">${inline(logos.shadda('color').replace(/fill="#[0-9a-f]{6}"/u, `fill="${hex('neutral.900')}"`))}</div><div class="so-lock">${inline(logos.vertical('inverse'))}</div><p class="so-ar">${tagline.ar}</p><p class="so-en" lang="en" dir="ltr">${tagline.en}</p></div></div>`;

const dmg = `<div class="frame-wrap"><div class="frame dmg">
  <div class="dmg-app"><div class="dmg-icon">${inline(appIconSvg, 'icon')}</div><span>Raff</span></div>
  <div class="dmg-arrow"></div>
  <div class="dmg-apps"><div class="folder"></div><span>Applications</span></div>
  <p class="dmg-cap" dir="rtl">اسحب رفّ إلى «التطبيقات» · <span lang="en" dir="ltr">Drag Raff to Applications</span></p></div></div>`;

/* ───────────────────────── page ───────────────────────── */

const v = (r) => `var(--${r})`;
const themeVars = (t) =>
  Object.entries(ROLES[t])
    .map(([k, ref]) => `--${k.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`)}:${hex(ref)};`)
    .join('');

const css = `
@font-face{font-family:Cairo;src:url('../../src/fonts/Cairo-Bold.ttf');font-weight:700}
@font-face{font-family:Cairo;src:url('../../src/fonts/Cairo-SemiBold.ttf');font-weight:600}
@font-face{font-family:Almarai;src:url('../../src/fonts/Almarai-Regular.ttf');font-weight:400}
@font-face{font-family:Almarai;src:url('../../src/fonts/Almarai-Bold.ttf');font-weight:700}
@font-face{font-family:Inter;src:url('../../src/fonts/Inter-Regular.ttf');font-weight:400}
@font-face{font-family:Inter;src:url('../../src/fonts/Inter-SemiBold.ttf');font-weight:600}
@font-face{font-family:'JetBrains Mono';src:url('../../src/fonts/JetBrainsMono-Regular.ttf');font-weight:400}
:root{${themeVars('light')}color-scheme:light;--ff-h:Cairo,system-ui,sans-serif;--ff-ui:Almarai,Cairo,system-ui,sans-serif;--ff-lat:Inter,Almarai,system-ui,sans-serif;--ff-mono:'JetBrains Mono',ui-monospace,monospace;--guide-ar:${hex('teal.500')};--guide-en:#b46a00;--nq:${hex('teal.100')}}
:root[data-theme=dark]{${themeVars('dark')}color-scheme:dark;--nq:${hex('teal.900')};--guide-en:#e9b271}
*{box-sizing:border-box}
html{background:${v('canvas')};color:${v('ink')};font:400 14px/1.6 var(--ff-ui)}
body{margin:0}
.en,[lang=en]{font-family:var(--ff-lat)}
.ar+.en{display:block;color:${v('ink3')};font-size:.92em;text-align:right}
[dir=ltr] .ar+.en{text-align:left}
svg.icon{width:100%;height:100%;display:block}
h1,h2,h3,h4{font-family:var(--ff-h);font-weight:700;margin:0;line-height:1.35}
h1{font-size:34px}h2{font-size:24px}h3{font-size:16px}
code,.num{font-family:var(--ff-mono);font-size:12px;direction:ltr;unicode-bidi:isolate}
bdi{unicode-bidi:isolate}
.num{font-family:var(--ff-lat);font-size:inherit}
header.top{background:${v('window')};border-block-end:1px solid ${v('line')};padding:28px 40px 20px}
.top-row{display:flex;gap:24px;align-items:center;justify-content:space-between;flex-wrap:wrap}
.top-mark{display:flex;align-items:center;gap:20px}.top-mark .logo{height:56px;width:auto}
.status{display:inline-block;background:${v('accent-soft')};color:${v('ink')};border-radius:999px;padding:2px 12px;font-size:12px;margin-block-start:6px}
.theme{display:flex;gap:4px;background:${v('canvas')};border:1px solid ${v('line')};border-radius:10px;padding:3px}
.theme button{font:inherit;font-size:12px;border:0;background:none;color:${v('ink2')};padding:4px 12px;border-radius:7px;cursor:pointer}
.theme button[aria-pressed=true]{background:${v('raised')};color:${v('ink')};box-shadow:inset 0 0 0 1px ${v('line')}}
nav.toc{display:flex;flex-wrap:wrap;gap:4px 16px;margin-block-start:14px;font-size:12px}
nav.toc a{color:${v('accent-ink')};text-decoration:none}
main{max-width:1320px;margin:0 auto;padding:32px 40px 80px;display:grid;gap:28px}
section{background:${v('window')};border:1px solid ${v('line')};border-radius:16px;padding:28px 32px}
section>header{display:flex;gap:16px;align-items:baseline;margin-block-end:18px;flex-wrap:wrap}
section>header .k{font-family:var(--ff-lat);color:${v('accent-ink')};font-weight:600}
p{margin:.4em 0;max-width:80ch}
.lead{color:${v('ink2')}}
.grid{display:grid;gap:16px}.g2{grid-template-columns:repeat(2,minmax(0,1fr))}.g3{grid-template-columns:repeat(3,minmax(0,1fr))}.g4{grid-template-columns:repeat(4,minmax(0,1fr))}
.card{background:${v('raised')};border:1px solid ${v('line')};border-radius:12px;padding:20px}
.card .cap{font-size:12px;color:${v('ink2')};margin-block-start:12px}
.card .cap b{color:${v('ink')}}
.stage{display:flex;align-items:center;justify-content:center;min-height:160px;padding:16px}
.stage .logo{max-width:100%;height:auto;max-height:200px}
.stage.tall .logo{max-height:260px}
.src-stage{background:#fff;border-radius:8px}
table{border-collapse:collapse;width:100%;font-size:12.5px;margin-block-start:14px}
th,td{text-align:start;padding:7px 10px;border-block-end:1px solid ${v('line')};vertical-align:top}
th{font-family:var(--ff-h);font-weight:600;color:${v('ink2')};font-size:12px}
td:not(:first-child){font-family:var(--ff-lat)}
table.ltr{direction:ltr}table.ltr th,table.ltr td{text-align:left}
.rec{outline:2px solid ${v('accent')};outline-offset:-2px}
.badge{display:inline-block;background:${v('accent')};color:${v('on-accent')};font-size:11px;border-radius:999px;padding:1px 10px;margin-inline-start:8px;font-family:var(--ff-ui)}
.guides line{stroke-width:1.2;vector-effect:non-scaling-stroke}
.g-base{stroke:${v('ink3')};stroke-dasharray:6 4}.g-ar{stroke:var(--guide-ar)}.g-en{stroke:var(--guide-en);stroke-dasharray:3 3}
.gl{font:600 20px var(--ff-lat);fill:${v('ink3')}}
.cs{fill:none;stroke:var(--guide-ar);stroke-dasharray:6 4;stroke-width:1.2;vector-effect:non-scaling-stroke}
.ib{fill:none;stroke:${v('ink3')};stroke-width:.8;vector-effect:non-scaling-stroke;opacity:.6}
.nq{fill:var(--nq)}
.versions .stage{border-radius:10px;min-height:150px}
.versions .logo{max-height:96px}
.ramp{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:10px;margin-block:10px 20px}
.sw{margin:0;background:${v('raised')};border:1px solid ${v('line')};border-radius:10px;overflow:hidden}
.sw .chip{height:56px;border-block-end:1px solid ${v('line')}}
.sw figcaption{padding:8px 10px;display:grid;gap:1px;font-size:11px}
.sw b{font-family:var(--ff-lat)}.sw code{font-size:10.5px;color:${v('ink2')}}.sw small{color:${v('ink3')}}
.sw.new{border-style:dashed}
.dot{display:inline-block;width:10px;height:10px;border-radius:3px;margin-inline-end:6px;vertical-align:-1px;box-shadow:0 0 0 1px ${v('line')}}
.ok{color:${hex('teal.600')};font-weight:700}:root[data-theme=dark] .ok{color:${hex('teal.400')}}.bad{color:#b71824;font-weight:700}
.ladder{display:flex;gap:24px;align-items:flex-end;flex-wrap:wrap}
.ic{direction:ltr;margin:0;display:grid;justify-items:center;gap:6px;font:11px var(--ff-lat);color:${v('ink3')};text-align:center}
.ic .icon{width:100%;height:100%;display:block}
.sh-l .logo{width:100%;height:auto;display:block}
ul.rules{margin:.4em 0;padding-inline-start:1.2em}ul.rules li{margin:.25em 0}
.wm-demo{position:relative;height:200px;border-radius:12px;background:${v('window')};border:1px solid ${v('line')};overflow:hidden;display:flex;align-items:center;justify-content:center}
.wm-demo .wm{position:absolute;inset-inline-end:-40px;inset-block-end:-30px;width:300px;--logo-accent:${v('watermark')}}
.wm-demo .wm .logo{width:100%;height:auto}
.wm-demo p{position:relative;font-family:var(--ff-h);font-size:18px}
.ind{display:flex;flex-direction:column;gap:10px}
.ind-row{display:flex;align-items:center;gap:10px;background:${v('window')};border:1px solid ${v('line')};border-radius:8px;padding:8px 12px;font-size:13px}
.ind-row .bullet{width:12px;flex:none;display:flex}.ind-row .bullet .logo{width:100%;height:auto}
.ind-row.sel{background:${v('accent-soft')}}
/* mockups */
.win{background:${v('window')};border:1px solid ${v('line')};border-radius:14px;overflow:hidden;box-shadow:0 0 0 1px rgba(0,0,0,.04)}
.tb{display:flex;align-items:center;gap:8px;height:30px;padding:0 12px;border-block-end:1px solid ${v('line')};font:12px var(--ff-ui);color:${v('ink2')}}
.tb i{width:12px;height:12px;border-radius:50%;background:#ff5f57}.tb i:nth-child(2){background:#febc2e}.tb i:nth-child(3){background:#28c840}
.tb span{flex:1;text-align:center;margin-inline-end:52px}
.wb{padding:24px}
.about{display:grid;justify-items:center;text-align:center;gap:8px}
.ab-icon{width:112px;height:112px}.ab-word .logo{height:24px;width:auto}
.ver{color:${v('ink2')};font-size:12px;margin:0}.tag{font-size:13px;max-width:34ch}.fine{color:${v('ink3')};font-size:12px}
.welcome{display:grid;gap:14px}.wl-mark .logo{height:44px;width:auto}
.welcome h4{font-size:22px}
.welcome ul{list-style:none;margin:0;padding:0;display:grid;gap:10px}
.welcome li{display:flex;gap:12px;align-items:center;font-size:14px}
.welcome .bullet{width:16px;flex:none;display:flex}.welcome .bullet .logo{width:100%;height:auto}
.actions{display:flex;justify-content:flex-end}
button.primary{font:700 13px var(--ff-ui);background:${v('accent')};color:${v('on-accent')};border:0;border-radius:8px;padding:8px 22px}
[dir=ltr] .welcome,[dir=ltr] .about{font-family:var(--ff-lat)}
[dir=ltr] button.primary{font-family:var(--ff-lat);font-weight:600}
.mb{direction:ltr;display:flex;justify-content:space-between;align-items:center;height:24px;padding:0 10px;font:13px -apple-system,var(--ff-lat);border-radius:8px}
.mb-light{background:${hex('neutral.100')};color:${hex('neutral.950')};--logo-ink:${hex('neutral.950')};--logo-accent:${hex('neutral.950')}}
.mb-dark{background:${hex('neutral.900')};color:${hex('neutral.50')};--logo-ink:${hex('neutral.50')};--logo-accent:${hex('neutral.50')}}
.mb-l,.mb-r{display:flex;align-items:center;gap:16px}
.apple{width:12px;height:14px;border-radius:3px;background:currentColor;opacity:.85}
.mb-item{display:flex;align-items:center;height:22px;padding:0 6px;border-radius:5px}
.mb-item.sel{box-shadow:inset 0 0 0 1px currentColor}
.mbi{width:18px;height:18px;display:block}
.mbw{height:16px;width:auto;display:block}
.mb-note{font-size:12px;color:${v('ink2')};margin-block-start:6px}
.frame-wrap{width:fit-content;max-width:100%;overflow:hidden;border-radius:12px;border:1px solid ${v('line')}}
.frame{zoom:var(--z,.5)}
.readme{width:1280px;height:320px;background:${v('window')};display:flex;flex-direction:column;align-items:center;justify-content:center;gap:26px}
.readme .rh-lock .logo{height:150px;width:auto}
.rh-tag{font-size:26px;color:${v('ink2')};max-width:none;margin:0}
.readme[dir=ltr] .rh-tag{font-family:var(--ff-lat);font-size:24px}
.social{width:1280px;height:640px;background:${hex('neutral.950')};position:relative;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;overflow:hidden}
.so-wm{position:absolute;left:-110px;bottom:-150px;width:560px}.so-wm .logo{width:100%;height:auto}
.so-lock{position:relative}.so-lock .logo{height:250px;width:auto}
.so-ar{position:relative;color:${hex('neutral.300')};font-size:28px;margin:10px 0 0;max-width:none}
.so-en{position:relative;color:${hex('neutral.300')};font:22px var(--ff-lat);margin:0;max-width:none}
.dmg{width:660px;height:400px;background:${hex('neutral.200')};position:relative;font-family:var(--ff-lat);color:${hex('neutral.950')}}
.dmg-word{position:absolute;top:34px;left:50%;transform:translateX(-50%)}.dmg-word .logo{height:54px;width:auto}
.dmg-app,.dmg-apps{position:absolute;top:108px;width:128px;display:grid;justify-items:center;gap:8px;font-size:13px}
.dmg-app{left:110px}.dmg-apps{right:110px}
.dmg-icon{width:128px;height:128px}
.folder{width:112px;height:92px;margin-block:18px;border-radius:12px;background:${hex('neutral.300')}}
.dmg-arrow{position:absolute;top:172px;left:268px;width:124px;height:2px;background:${hex('neutral.300')}}
.dmg-arrow:after{content:'';position:absolute;right:-2px;top:-6px;border:7px solid transparent;border-left:10px solid ${hex('neutral.300')}}
.dmg-cap{position:absolute;bottom:30px;left:0;right:0;text-align:center;color:${hex('neutral.700')};font:13px var(--ff-ui);max-width:none}
.dmg-cap span{font-family:var(--ff-lat)}
.decisions ol{margin:.4em 0;padding-inline-start:1.4em}.decisions li{margin:.6em 0}
.note{font-size:12px;color:${v('ink3')}}
footer{text-align:center;color:${v('ink3')};font-size:12px;padding-block:20px}
@media (max-width:900px){.g2,.g3,.g4{grid-template-columns:1fr}main{padding:16px}}
`;

const H = (k, ar, en) => `<header><span class="k">${k}</span><h2>${ar}</h2><h2 class="en" lang="en" style="color:${v('ink3')};font-size:18px">${en}</h2></header>`;

const sec = {
  sources: `<section id="sources">${H('01', 'الأصلان', 'The sources')}
    <p class="lead">${bi('الشعاران كما وصلا (<code>docs/brand/source/</code>)، بلا تعديل. كل رقم في هذه اللوحة مقيس منهما آليًا بـ<code>tools/measure.mjs</code>، بوحدات الملف نفسه.', 'Both wordmarks as delivered, untouched. Every number on this board is measured from them by tools/measure.mjs, in each file’s own units.')}</p>
    <div class="grid g2">
      <div class="card"><div class="stage src-stage">${inline(read('source/Raff-AR.svg'))}</div><div class="cap"><b>Raff-AR.svg</b> · 456 × 286 · raa, faa, dot, shadda</div></div>
      <div class="card"><div class="stage src-stage">${inline(read('source/Raff-EN.svg'))}</div><div class="cap"><b>Raff-EN.svg</b> · 482 × 176 · R, a, f-1, f-2</div></div>
    </div>
    ${table(['', 'رفّ (AR)', 'Raff (EN)'], measureRows, 'ltr')}
    <p class="note">${bi('السماكة هي أكثر طول تقاطع تكرارًا على خطوط المسح (وحدات المسار)؛ ونسبة الحبر مساحة الحبر على صندوقه.', 'A stem is the most frequent run length across scanlines; ink ratio is ink area over its box.')}</p>
  </section>`,

  balance: `<section id="balance">${H('02', 'الموازنة', 'Balance')}
    <p class="lead">${bi('الحروف لا تُمسّ: الإنجليزي يُحجَّم ويُزاح فقط، على قاعدة العربي نفسها. بديلان:', 'The letters are never redrawn: the English is only scaled and shifted, onto the Arabic baseline. Two ways:')}</p>
    <div class="grid g2">
      <div class="card"><h3>${ALT.label.ar}</h3><p class="en" lang="en">${ALT.label.en}</p><div class="stage">${inline(guided(ALT.scale, 'A'))}</div><div class="cap">${bi(`الإنجليزي ×${n2(ALT.scale, 4)}: الجذعان ${n2(M.ar.stem)}، لكنه أعرض ${pct(ALT.widthRatio - 1)} وأثقل حبرًا ${pct(ALT.inkRatio - 1)}.`, `English ×${n2(ALT.scale, 4)}: equal stems, but ${pct(ALT.widthRatio - 1)} wider and ${pct(ALT.inkRatio - 1)} more ink.`)}</div></div>
      <div class="card rec"><h3>${REC.label.ar}<span class="badge">معتمد · approved</span></h3><p class="en" lang="en">${REC.label.en}</p><div class="stage">${inline(guided(REC.scale, 'B'))}</div><div class="cap">${bi(`الإنجليزي ×${n2(REC.scale, 4)}: حبر متساوٍ (${n2(REC.inkRatio, 3)})، وعرض متساوٍ تقريبًا (${n2(REC.widthRatio, 3)})، وجذع أخف ${pct(1 - REC.stemRatio)} فقط.`, `English ×${n2(REC.scale, 4)}: equal ink (${n2(REC.inkRatio, 3)}), near-equal width (${n2(REC.widthRatio, 3)}), stem only ${pct(1 - REC.stemRatio)} lighter.`)}</div></div>
    </div>
    ${table(['', ALT.label.en, `${REC.label.en} ✓`], balanceRows, 'ltr')}
    <h3 style="margin-top:18px">${bi('لماذا (ب)؟ (المعتمدة)', 'Why B? (approved)')}</h3>
    <ul class="rules">
      <li>${bi(`الإنجليزي أكثف حبرًا بطبعه (نسبة حبره ${n2(M.en.inkRatio, 3)} مقابل ${n2(M.ar.inkRatio, 3)} للعربي)، فتسوية الجذع وحدها (أ) تجعله يسبق العربي في العين.`, `The English is denser by nature (ink ratio ${n2(M.en.inkRatio, 3)} vs ${n2(M.ar.inkRatio, 3)}), so equal stems alone (A) let it outweigh the Arabic.`)}</li>
      <li>${bi(`في (ب) يتساوى الحبر والعرض معًا، فيصلح المقياس نفسه للتكوين الأفقي والعمودي، وكلاهما كتلة واحدة.`, `In B, ink and width agree at once, so one scale serves both the horizontal and the vertical lockup.`)}</li>
      <li>${bi(`الثمن: جذع الإنجليزي ${n2(M.en.stem * REC.scale)} مقابل ${n2(M.ar.stem)} للعربي، أي أخف ${pct(1 - REC.stemRatio)}. وفي (أ) يُدفع الثمن بالكتلة: ${pct(ALT.inkRatio - 1)} حبرًا زائدًا.`, `The cost: the English stem is ${n2(M.en.stem * REC.scale)} against the Arabic ${n2(M.ar.stem)}, ${pct(1 - REC.stemRatio)} lighter. A pays in mass instead: ${pct(ALT.inkRatio - 1)} more ink.`)}</li>
      <li>${bi(`المحاذاة على القاعدة: قدم لوح الفاء على قاعدة Raff. وارتفاع الكبير (${n2(M.en.capHeight * REC.scale)}) بين جسم العربي (${n2(M.ar.bodyHeight)}) وقمة نقطته (${n2(M.ar.ascent)}).`, `Baseline alignment: the faa’s plank stands on Raff’s baseline. Cap height (${n2(M.en.capHeight * REC.scale)}) falls between the Arabic body (${n2(M.ar.bodyHeight)}) and its dot (${n2(M.ar.ascent)}).`)}</li>
    </ul>
  </section>`,

  lockups: `<section id="lockups">${H('03', 'التكوينات', 'Lockups')}
    <p class="lead">${bi(`كلها بالموازنة (ب). الأفقي: العربي أولًا على اليمين كما يُقرأ، والفراغ بينهما نقطتان (${n2(2 * N)}). العمودي: الإنجليزي في الوسط تحت ذيل الراء بنقطة واحدة.`, `All at balance B. Horizontal: Arabic first, on the right, as it is read; a gap of two nuqat (${n2(2 * N)}). Vertical: English centred, one nuqta under the tail of «ر».`)}</p>
    <div class="grid g2">
      <div class="card"><div class="stage">${inline(adaptive.h)}</div><div class="cap">${bi('أفقي', 'Horizontal')} · <span class="num">${sz.horizontal.ratio} : 1</span> · <code>lockup-horizontal-*.svg</code></div></div>
      <div class="card"><div class="stage tall">${inline(adaptive.v)}</div><div class="cap">${bi('عمودي', 'Vertical')} · <span class="num">${sz.vertical.ratio} : 1</span> · <code>lockup-vertical-*.svg</code></div></div>
    </div>
    <div class="grid g3" style="margin-top:16px">
      <div class="card"><div class="stage">${inline(adaptive.ar)}</div><div class="cap">${bi('العربي منفردًا', 'Arabic alone')} · <span class="num">${sz.ar.ratio} : 1</span> · <code>ar-*.svg</code></div></div>
      <div class="card"><div class="stage">${inline(adaptive.en)}</div><div class="cap">${bi('الإنجليزي منفردًا', 'English alone')} · <span class="num">${sz.en.ratio} : 1</span> · <code>en-*.svg</code></div></div>
      <div class="card"><div class="stage"><div style="display:flex;gap:16px">${inline(assets['compact-light.svg'], 'logo cmp')}${inline(assets['compact-dark.svg'], 'logo cmp')}</div></div><div class="cap">${bi(`العلامة المختصرة: الكلمة على لوح ضلعه عرضها × φ (حشوة ${R.compact.padding} نقطة)`, `Compact: the word on a plate its width × φ (padding ${R.compact.padding} nuqat)`)} · <code>compact-*.svg</code></div></div>
    </div>
  </section>`,

  versions: `<section id="versions" class="versions">${H('04', 'النسخ', 'Versions')}
    <div class="grid g4">
      ${Object.entries(VERSIONS)
        .map(([k, vv]) => {
          const desc = {
            color: ['ملونة: الأصل. الحبر والشدة فيروزية.', 'Colour: the default. Ink, with a teal shadda.'],
            'mono-dark': ['أحادية داكنة: طباعة بلون واحد، وحفر، وختم.', 'Mono dark: one-colour print, engraving, stamps.'],
            'mono-light': ['أحادية فاتحة: على أرض ملونة أو صورة لا تحفظ الفيروزي 3:1.', 'Mono light: on colour or photos where teal can’t hold 3:1.'],
            inverse: ['معكوسة: على الداكن؛ الشدة فيروزي 400.', 'Inverse: on dark grounds; the shadda in teal 400.'],
          }[k];
          return `<div class="card"><div class="stage" style="background:${hex(vv.ground)}">${inline(assets[`lockup-horizontal-${k}.svg`])}</div><div class="cap"><b>${k}</b> · ${bi(desc[0], desc[1])}<br><code>${vv.word} / ${vv.shadda} on ${vv.ground}</code></div></div>`;
        })
        .join('')}
    </div>
    <div class="grid g4" style="margin-top:12px">
      ${Object.entries(VERSIONS)
        .map(([k, vv]) => `<div class="card"><div class="stage" style="background:${hex(vv.ground)};min-height:120px">${inline(assets[`ar-${k}.svg`])}</div></div>`)
        .join('')}
    </div>
    <p class="note">${bi('الإنجليزي بالحبر وحده في كل النسخ: الشدة عنصر العربي، ولا تُستعار لحرف لاتيني.', 'The English is ink only in every version: the shadda belongs to the Arabic and is never lent to a Latin letter.')}</p>
  </section>`,

  shadda: `<section id="shadda">${H('05', 'الشدة', 'The shadda')}
    <p class="lead">${bi('الشدة عنصر العلامة المميز، وتعمل وحدها بثلاثة أدوار. تؤخذ من الأصل كما هي.', 'The shadda is the mark’s signature and works alone in three roles, taken from the source as it is.')}</p>
    <div class="grid g3">
      <div class="card"><h3>${bi('أيقونة صغيرة', 'Small icon')}</h3><div class="ladder" style="margin-top:14px">${shaddaLadder}</div>
        <ul class="rules"><li>${bi(`أدنى عرض ${sz.shadda.screenWidthPx} px (خط 1.5 px)، و${sz.shadda.printWidthMm} mm طباعة.`, `Min width ${sz.shadda.screenWidthPx} px (1.5 px stroke); ${sz.shadda.printWidthMm} mm in print.`)}</li>
        <li>${bi(`شريط القوائم: بعرض ${R.menuBar.shaddaWidthPt} pt (ارتفاع ${R.menuBar.shaddaHeightPt}، خط ${R.menuBar.shaddaStrokePt} pt).`, `Menu bar: ${R.menuBar.shaddaWidthPt} pt wide (${R.menuBar.shaddaHeightPt} pt tall, ${R.menuBar.shaddaStrokePt} pt stroke).`)}</li></ul></div>
      <div class="card"><h3>${bi('مؤشر', 'Indicator')}</h3><div class="ind" style="margin-top:14px">
        <div class="ind-row sel"><span class="bullet">${inline(adaptive.shadda)}</span>${bi('نُسخ إلى الرف', 'Copied to the shelf')}</div>
        <div class="ind-row"><span class="bullet">${inline(adaptive.shadda)}</span>${bi('مثبّت', 'Pinned')}</div></div>
        <ul class="rules"><li>${bi('بين 8 و16 px، بالفيروزي وحده (600 فاتح، 400 داكن).', '8–16 px, teal only (600 light, 400 dark).')}</li><li>${bi('مؤشر واحد في المشهد؛ لا يحل محل نص.', 'One per view; never replaces a label.')}</li></ul></div>
      <div class="card"><h3>${bi('علامة مائية', 'Watermark')}</h3><div class="wm-demo" style="margin-top:14px"><div class="wm">${inline(adaptive.shadda)}</div><p>${bi('رفّ', 'Raff')}</p></div>
        <ul class="rules"><li>${bi(`لا تقل عن خُمس الضلع الأقصر، ويُقص طرفها عند الحافة.`, 'At least a fifth of the shorter side; may bleed off an edge.')}</li>
        <li>${bi(`تباينها مع أرضها ≤ 1.25:1 (الفاتح ${pairs.find((p) => p.use.startsWith('shadda watermark') && p.appearance === 'light').ratio}، الداكن ${pairs.find((p) => p.use.startsWith('shadda watermark') && p.appearance === 'dark').ratio}).`, `Contrast with its ground ≤ 1.25:1 (light ${pairs.find((p) => p.use.startsWith('shadda watermark') && p.appearance === 'light').ratio}, dark ${pairs.find((p) => p.use.startsWith('shadda watermark') && p.appearance === 'dark').ratio}).`)}</li></ul></div>
    </div>
    <ul class="rules" style="margin-top:14px">
      <li>${bi(`مساحتها الآمنة نصف نقطة (${n2(R.clearance.shadda * N)})، وهي سماكة خطها نفسها تقريبًا (${n2(M.ar.shaddaStroke)}).`, `Clear space: half a nuqta (${n2(R.clearance.shadda * N)}), about its own stroke (${n2(M.ar.shaddaStroke)}).`)}</li>
      <li>${bi('لا تُدار، ولا تُمط، ولا تُحدَّد بخط، ولا تُوضع على حرف لاتيني، ولا تُلوَّن بغير الفيروزي أو لون الحبر.', 'Never rotated, stretched, outlined, set on a Latin letter, or coloured other than teal or the ink.')}</li>
    </ul>
  </section>`,

  colour: `<section id="colour">${H('06', 'الألوان', 'Colour')}
    <p class="lead">${bi('«المدّ» كما في <code>src/tokens.css</code>: الفيروزي على صبغة 200 وصفاء 0.089، والمحايدات على الصبغة نفسها بصفاء ≤ 0.013. الخانات المتقطعة درجات جديدة تسد الفراغات على المنحنى نفسه.', '«Al-Madd» as in src/tokens.css: teal at hue 200, chroma 0.089; neutrals on the same hue at chroma ≤ 0.013. Dashed chips are new steps on the same curve.')}</p>
    <h3>Teal</h3>${swatches('teal')}
    <h3>Neutral</h3>${swatches('neutral')}
    <h3>${bi('أزواج التباين (WCAG 2.2)', 'Contrast pairs (WCAG 2.2)')}</h3>
    ${table(['', 'use', 'fg', 'bg', 'kind', 'ratio', 'need', ''], contrastRows, 'ltr')}
    <p class="note">${bi('text ‏4.5:1، وlarge ‏3:1، وnon-text ‏3:1 (1.4.11)، وdecorative بلا حد أدنى لكن بحد أعلى للعلامة المائية. المصدر: <code>tokens.json</code>.', 'text 4.5:1, large 3:1, non-text 3:1 (1.4.11); decorative has no floor but a ceiling for watermarks. Source: tokens.json.')}</p>
  </section>`,

  space: `<section id="space">${H('07', 'المساحة الآمنة والأحجام الدنيا', 'Clear space & minimum sizes')}
    <p class="lead">${bi(`الوحدة <b>نقطة</b> الفاء: ${n2(M.ar.dot.w)} × ${n2(M.ar.dot.h)} = ${n2(N)}، وهي سماكة الجذع نفسها (${n2(M.ar.stem)}). المساحة الآمنة نقطتان من كل جهة حول التكوينات والكلمتين.`, `The unit is the faa’s <b>nuqta</b>: ${n2(M.ar.dot.w)} × ${n2(M.ar.dot.h)} = ${n2(N)}, the stem itself (${n2(M.ar.stem)}). Clear space: two nuqat on every side of a lockup or a word.`)}</p>
    <div class="grid g3">
      <div class="card"><div class="stage">${inline(clearSpace('horizontal'))}</div><div class="cap">${bi('أفقي + نقطتان', 'Horizontal + 2 nuqat')}</div></div>
      <div class="card"><div class="stage">${inline(clearSpace('ar'))}</div><div class="cap">${bi('العربي + نقطتان', 'Arabic + 2 nuqat')}</div></div>
      <div class="card"><div class="stage">${inline(clearSpace('shadda'))}</div><div class="cap">${bi('الشدة + نصف نقطة', 'Shadda + ½ nuqta')}</div></div>
    </div>
    ${table(['', 'ratio', 'screen @1×', 'print'], sizeRows, 'ltr')}
    <ul class="rules">
      <li>${bi(`الشاشة: جذع ≥ 2 px وخط الشدة ≥ 1 px، فأدنى ارتفاع للعربي ${sz.ar.screenHeightPx} px. والطباعة: جذع ≥ 0.5 mm وخط الشدة ≥ 0.25 mm، فأدنى ارتفاع ${sz.ar.printHeightMm} mm.`, `Screen: stem ≥ 2 px and shadda stroke ≥ 1 px, so the Arabic is at least ${sz.ar.screenHeightPx} px tall. Print: stem ≥ 0.5 mm and shadda stroke ≥ 0.25 mm, so at least ${sz.ar.printHeightMm} mm.`)}</li>
      <li>${bi(`شريط القوائم (أقصى ارتفاع 16 pt): الكلمة لا تصلح، فخط شدتها عند 16 pt يصير ${R.menuBar.wordAt16ptShaddaStrokePt} pt ويلزمها ${R.menuBar.wordMinHeightPt} pt لتبلغ 1.5 pt. فالشدة وحدها هي أيقونة الشريط.`, `Menu bar (16 pt tall at most): the word does not fit; its shadda stroke at 16 pt is ${R.menuBar.wordAt16ptShaddaStrokePt} pt and needs ${R.menuBar.wordMinHeightPt} pt to reach 1.5 pt. So the shadda alone is the menu-bar icon.`)}</li>
    </ul>
  </section>`,

  mockups: `<section id="mockups">${H('08', 'نماذج التطبيق', 'Applications')}
    <h3>${bi('أيقونة التطبيق', 'App icon')}</h3>
    <p class="note">${bi('اللوح 824 على لوحة 1024، والكلمة بعرض اللوح ÷ φ كما في الأيقونة الحالية، وفاتحة في كل مظهر (ت٦٨).', 'An 824 plate on the 1024 canvas, the word plate ÷ φ wide as today, light in every appearance (ت٦٨).')}</p>
    <div class="ladder" style="margin-block:14px 26px">${iconLadder}</div>
    <h3>${bi('شريط القوائم', 'Menu bar')}</h3>
    <div class="grid g2" style="margin-block:12px 6px">${menubar('light')}${menubar('dark')}</div>
    <p class="mb-note">${bi(`المحدد: «المستندة» (ج٣، معتمد 18/12/2026)، قالب 18 × 18 pt: لوح الفاء بطرفه الصاعد مسندًا، والنقطة المربعة، وبطاقة تستند إليه. وإلى جانبه الكلمة بارتفاع 16 pt للمقارنة: شدتها ${R.menuBar.wordAt16ptShaddaStrokePt} pt فتذوب.`, `Outlined: «al-Mustanida» (ج٣, approved 18/12/2026), an 18 × 18 pt template: the faa's plank with its end rising into a bookend, the square nuqta, and a card leaning on it. Beside it the word at 16 pt for comparison: its shadda is ${R.menuBar.wordAt16ptShaddaStrokePt} pt and dissolves.`)}</p>
    <div class="grid g2" style="margin-top:22px">
      <div><h3 style="margin-bottom:10px">${bi('نافذة «حول»', 'About')}</h3><div class="grid g2">${about('ar')}${about('en')}</div></div>
      <div><h3 style="margin-bottom:10px">${bi('نافذة الترحيب', 'Welcome')}</h3><div class="grid" style="gap:12px">${welcome('ar')}${welcome('en')}</div></div>
    </div>
    <div class="grid g2" style="margin-top:22px;align-items:start">
      <div><h3 style="margin-bottom:10px">${bi('خلفية DMG (660 × 400، فاتحة دائمًا)', 'DMG background (660 × 400, always light)')}</h3><div style="--z:.86">${dmg}</div><p class="note">${bi('الأرض محايد 200، ولا كلمة بجوار الأيقونة (§8)، والتعليق محايد 700.', 'Ground neutral 200, no word beside the icon (§8), the caption neutral 700.')}</p></div>
      <div><h3 style="margin-bottom:10px">${bi('صورة المشاركة (1280 × 640)', 'Social preview (1280 × 640)')}</h3><div style="--z:.47">${social}</div></div>
    </div>
    <h3 style="margin-block:22px 10px">${bi('رأس README (1280 × 320)', 'README header (1280 × 320)')}</h3>
    <div class="grid g2" style="--z:.47">${readmeHeader('ar')}${readmeHeader('en')}</div>
    <p class="note">${bi('رأسان لكل لغة: فاتح وداكن، عبر <code>&lt;picture&gt;</code> و<code>prefers-color-scheme</code>. بدّل المظهر أعلاه لرؤية الآخر.', 'Two per language, light and dark, through &lt;picture&gt; and prefers-color-scheme. Switch the appearance above to see the other.')}</p>
  </section>`,

  decisions: `<section id="decisions" class="decisions">${H('09', 'القرارات المعتمدة', 'Approved decisions')}
    <p class="lead">${bi('اعتمدها سلطان في 18 ديسمبر 2026.', 'Approved by Sultan on 18 December 2026.')}</p>
    <ol>
      <li>${bi(`الموازنة (ب) كتلة واحدة: الإنجليزي ×${n2(REC.scale, 4)}.`, `Balance B, one mass: the English at ×${n2(REC.scale, 4)}.`)}</li>
      <li>${bi('أيقونة شريط القوائم: «المستندة» (ج٣) بدل «الطائر الحائم»، وقد حلّت محل قرار الشدة وحدها (18/12/2026).', 'Menu-bar icon: «al-Mustanida» (ج٣) replacing the «hovering bird»; it supersedes the shadda-alone decision (18/12/2026).')}</li>
      <li>${bi('الإنجليزي بالحبر وحده في النسخة الملونة، بلا لمسة فيروزية.', 'The English in ink only in the colour version, with no teal touch.')}</li>
      <li>${bi('الدرجات الست الجديدة (فيروزي 200 و500 و800 و950، ومحايد 400 و800) تُضاف إلى src/tokens.css في المرحلة 3.3، لا الآن.', 'The six new steps (teal 200, 500, 800, 950; neutral 400, 800) join src/tokens.css in phase 3.3, not now.')}</li>
    </ol>
  </section>`,
};

const html = `<!DOCTYPE html>
<html lang="ar" dir="rtl" data-theme="light">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>هوية رفّ — لوحة المراجعة · Raff identity — review board</title>
<!-- Generated by docs/brand/tools/build.mjs. Do not edit by hand. -->
<style>${css}</style>
<script>
(function(){var q=new URLSearchParams(location.search).get('theme'),h=q||location.hash.slice(1),m=window.matchMedia&&matchMedia('(prefers-color-scheme: dark)').matches;
var t=h==='dark'||h==='light'?h:(localStorage.getItem('raff-board-theme')||(m?'dark':'light'));document.documentElement.dataset.theme=t;})();
</script>
</head>
<body>
<header class="top">
  <div class="top-row">
    <div class="top-mark">${inline(adaptive.h)}<div><h1>${bi('هوية رفّ — لوحة المراجعة', 'Raff identity — review board')}</h1><span class="status">معتمد · <span lang="en">approved</span> — 18/12/2026</span></div></div>
    <div class="theme" role="group" aria-label="appearance"><button data-t="light">فاتح · Light</button><button data-t="dark">داكن · Dark</button></div>
  </div>
  <nav class="toc">${[
    ['sources', 'الأصلان'],
    ['balance', 'الموازنة'],
    ['lockups', 'التكوينات'],
    ['versions', 'النسخ'],
    ['shadda', 'الشدة'],
    ['colour', 'الألوان'],
    ['space', 'المساحة والأحجام'],
    ['mockups', 'النماذج'],
    ['decisions', 'القرارات المعتمدة'],
  ]
    .map(([id, t]) => `<a href="#${id}">${t}</a>`)
    .join('')}</nav>
</header>
<main>
${Object.values(sec).join('\n')}
</main>
<footer>${bi('مُولَّدة من <code>docs/brand/tools/build.mjs</code>، ومُتحقَّق منها بـ<code>measure.mjs</code>. القواعد في <code>BRAND.md</code>.', 'Generated by docs/brand/tools/build.mjs and checked by measure.mjs. Rules in BRAND.md.')}</footer>
<script>
(function(){var r=document.documentElement,b=document.querySelectorAll('.theme button');
function sync(){b.forEach(function(x){x.setAttribute('aria-pressed',String(x.dataset.t===r.dataset.theme))})}
b.forEach(function(x){x.addEventListener('click',function(){r.dataset.theme=x.dataset.t;try{localStorage.setItem('raff-board-theme',x.dataset.t)}catch(e){}sync()})});sync();})();
</script>
</body>
</html>
`;

/* ───────────────────────── write ───────────────────────── */

function read(p) {
  return readFileSync(at(p), 'utf8').replace(/<\?xml[^>]*>\s*/u, '');
}

rmSync(at('assets'), { recursive: true, force: true });
mkdirSync(at('assets'), { recursive: true });
for (const [name, svg] of Object.entries(assets)) writeFileSync(at('assets', name), `${svg}\n`);
writeFileSync(at('tokens.json'), `${JSON.stringify(tokens, null, 2)}\n`);
writeFileSync(at('board.html'), html);
console.log(`build: ${Object.keys(assets).length} assets, tokens.json (${pairs.length} pairs), board.html (${round(html.length / 1024, 0)} KiB)`);
