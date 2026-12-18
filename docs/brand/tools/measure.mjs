// رفّ — brand tools: measures the two wordmarks and checks everything built
// from them. Writes docs/brand/measurements.md; exits 1 on any failure.
//
//   node docs/brand/tools/measure.mjs
//
// Checks:
//   1. every SVG (sources, assets, and each <svg> inlined in board.html) is
//      well-formed, has a valid viewBox, and every path reads and lies inside it;
//   2. every logo path is a source path, byte for byte, under a transform that
//      is a uniform positive scale and a shift only (the letters are unchanged);
//   3. the lockups use the approved balance (B);
//   4. every colour step in tokens.json is the hex its OKLCH gives, inside sRGB,
//      and the steps said to come from src/tokens.css are there;
//   5. every proposed text/ground pair meets its WCAG minimum (and a watermark
//      its maximum).

import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as L from './lib.mjs';

const { at, read, round, fmt } = L;
const failures = [];
const fail = (where, msg) => failures.push(`${where}: ${msg}`);
const n2 = (v, d = 2) => fmt(v, d);

/* ───────────── measure ───────────── */

const SRC = L.sources();
const M = L.measure(SRC);
const BAL = L.balances(M);
const REC = BAL.find((b) => b.key === L.RECOMMENDED);
const N = L.unitOf(M);
const R = L.rules(M, REC.scale);

// Source paths by "lang:id" and by bare id (the sources inlined as they are).
const SOURCE_D = new Map();
for (const lang of ['ar', 'en']) for (const id of SRC[lang].ids) SOURCE_D.set(`${lang}:${id}`, SRC[lang].byId[id].d);
const EXPECTED = { ar: ['raa', 'faa', 'dot', 'shadda'], en: ['R', 'a', 'f-1', 'f-2'] };

/* ───────────── 1 + 2: SVG checks ───────────── */

/**
 * Checks one SVG document. Returns the scales its source paths are drawn at,
 * by language, so the lockups can be checked against the balance.
 */
function checkSvg(where, text) {
  let svg;
  try {
    svg = L.readSvg(text);
  } catch (e) {
    fail(where, e.message);
    return null;
  }
  const [vx, vy, vw, vh] = svg.viewBox;
  const tol = 0.02;
  const scales = { ar: new Set(), en: new Set() };
  let sourcePaths = 0;
  for (const p of svg.paths) {
    const b = L.bbox(p.polys);
    if (!Number.isFinite(b.w) || b.w <= 0 || b.h <= 0) fail(where, `empty path ${p.src ?? p.id ?? ''}`);
    if (b.x0 < vx - tol || b.y0 < vy - tol || b.x1 > vx + vw + tol || b.y1 > vy + vh + tol)
      fail(where, `path ${p.src ?? p.id ?? ''} falls outside the viewBox (${n2(b.x0)},${n2(b.y0)})–(${n2(b.x1)},${n2(b.y1)})`);
    const key = p.src ?? (p.id && [...SOURCE_D.keys()].find((k) => k.endsWith(`:${p.id}`)));
    if (!key) continue; // a plate, not a letter
    sourcePaths += 1;
    const d = SOURCE_D.get(key);
    if (d === undefined) fail(where, `unknown source path ${key}`);
    else if (p.d !== d) fail(where, `path ${key} differs from the source`);
    if (!L.isScaleAndShift(p.m)) fail(where, `path ${key} is not only scaled and shifted: matrix(${p.m.map((v) => n2(v, 4)).join(' ')})`);
    scales[key.split(':')[0]].add(round(p.m[0], 6));
  }
  if (!sourcePaths) fail(where, 'no source path');
  return { scales, paths: svg.paths.length, sourcePaths };
}

// Sources: their own ids, nothing missing.
for (const [lang, file] of [
  ['ar', 'Raff-AR.svg'],
  ['en', 'Raff-EN.svg'],
]) {
  checkSvg(`source/${file}`, read('source', file));
  const ids = SRC[lang].ids;
  if (ids.join() !== EXPECTED[lang].join()) fail(`source/${file}`, `paths ${ids.join()} (expected ${EXPECTED[lang].join()})`);
}

// Assets.
const assetFiles = readdirSync(at('assets')).filter((f) => f.endsWith('.svg')).sort();
const assetReport = [];
for (const f of assetFiles) {
  const r = checkSvg(`assets/${f}`, read('assets', f));
  if (!r) continue;
  const ar = [...r.scales.ar];
  const en = [...r.scales.en];
  if (ar.length > 1 || en.length > 1) fail(`assets/${f}`, 'a word is drawn at more than one scale');
  // 3: a lockup's English sits at the balance's scale relative to its Arabic.
  const want = f.startsWith('lockup-') ? REC.scale : f.startsWith('balance-') ? BAL.find((b) => f === `balance-${b.key}.svg`)?.scale : null;
  if (want != null) {
    const got = en[0] / ar[0];
    if (Math.abs(got - want) > 5e-5) fail(`assets/${f}`, `English at ×${n2(got, 4)}, expected ×${n2(want, 4)}`);
  }
  assetReport.push([f, r.sourcePaths, ar.length ? n2(ar[0], 4) : '—', en.length ? n2(en[0], 4) : '—']);
}
if (assetFiles.length === 0) fail('assets', 'none found (run build.mjs)');

// The board: each inlined <svg> on its own.
const board = read('board.html');
const inlined = board.match(/<svg[\s\S]*?<\/svg>/gu) ?? [];
let boardSourcePaths = 0;
inlined.forEach((s, i) => {
  const r = checkSvg(`board.html <svg> #${i + 1}`, s);
  if (r) boardSourcePaths += r.sourcePaths;
});
if (!/<html[^>]*data-theme/u.test(board) || !board.includes("prefers-color-scheme: dark")) fail('board.html', 'no light/dark appearance');
if (/(?:src|href)="(?:https?:)?\/\//u.test(board)) fail('board.html', 'loads something from the network; it must work from the file');

/* ───────────── 4 + 5: colour ───────────── */

const tokens = JSON.parse(read('tokens.json'));
const TOKENS_CSS = readFileSync(at('..', '..', 'src', 'tokens.css'), 'utf8').toLowerCase();
let steps = 0;
for (const [ramp, ss] of Object.entries(tokens.ramps))
  for (const [k, s] of Object.entries(ss)) {
    steps += 1;
    const where = `tokens.json ${ramp}.${k}`;
    if (!L.inGamut(s.L, s.C, s.H)) fail(where, `${s.oklch} is outside sRGB`);
    if (L.oklchToHex(s.L, s.C, s.H) !== s.hex) fail(where, `${s.oklch} gives ${L.oklchToHex(s.L, s.C, s.H)}, not ${s.hex}`);
    if (s.origin === 'src/tokens.css' && !TOKENS_CSS.includes(s.hex)) fail(where, `${s.hex} is not in src/tokens.css`);
  }
const hexOf = (ref) => {
  const [r, k] = ref.split('.');
  return tokens.ramps[r]?.[k]?.hex;
};
for (const [appearance, roles] of Object.entries(tokens.roles))
  for (const [role, ref] of Object.entries(roles)) if (!hexOf(ref)) fail(`tokens.json roles.${appearance}.${role}`, `unknown ${ref}`);

const contrastRows = [];
for (const p of tokens.contrast.pairs) {
  const where = `contrast ${p.appearance} «${p.use}»`;
  const fg = hexOf(p.fg);
  const bg = hexOf(p.bg);
  if (fg !== p.fgHex || bg !== p.bgHex) fail(where, 'hex does not match its step');
  const ratio = L.contrast(fg, bg);
  const min = L.MIN_RATIO[p.kind];
  if (min === undefined) fail(where, `unknown kind ${p.kind}`);
  if (Math.abs(ratio - p.ratio) > 0.006) fail(where, `stored ${p.ratio}, measured ${n2(ratio)}`);
  const ok = ratio >= min && (p.max === undefined || ratio <= p.max);
  if (!ok) fail(where, `${n2(ratio)}:1 against ${p.max ? `≤ ${p.max}` : `≥ ${min}`}`);
  contrastRows.push([p.appearance, p.use, `${p.fg} \`${fg}\``, `${p.bg} \`${bg}\``, p.kind, `${ratio.toFixed(2)}:1`, p.max ? `≤ ${p.max}` : `≥ ${min}`, ok ? '✓' : '✗']);
}

/* ───────────── write the table ───────────── */

const md = (head, rows) =>
  [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');
const ALT = BAL.find((b) => b !== REC);
const pct = (v) => `${fmt(v * 100, 1)}%`;

const out = `# رفّ — القياسات · Measurements

> مولَّد بـ\`node docs/brand/tools/measure.mjs\`، فلا يُحرَّر يدويًا. الوحدات وحدات كل ملف مصدري. · Generated; units are each source file's own.

## 1. الشعاران · The wordmarks

| | رفّ (Raff-AR.svg) | Raff (Raff-EN.svg) |
| --- | --- | --- |
| viewBox | ${M.ar.viewBox.join(' ')} | ${M.en.viewBox.join(' ')} |
| ink box (w × h) | ${n2(M.ar.bbox.w)} × ${n2(M.ar.bbox.h)} | ${n2(M.en.bbox.w)} × ${n2(M.en.bbox.h)} |
| baseline (y) | ${n2(M.ar.baseline)} — foot of the faa's plank | ${n2(M.en.baseline)} — foot of R |
| body / cap height | ${n2(M.ar.bodyHeight)} (head of faa → baseline) | ${n2(M.en.capHeight)} |
| x-height | — | ${n2(M.en.xHeight)} (flat top of a's stem) |
| highest point above baseline | ${n2(M.ar.ascent)} (the dot) | ${n2(M.en.capHeight)} |
| below baseline | ${n2(M.ar.descent)} (tail of «ر») | ${n2(M.en.overshoot)} (overshoot of a) |
| vertical stem | **${n2(M.ar.stem)}** (ر ${n2(M.ar.parts.raa.stemV)}, ف ${n2(M.ar.parts.faa.stemV)}) | **${n2(M.en.stem)}** (R ${n2(M.en.parts.R.stemV)}, a ${n2(M.en.parts.a.stemV)}, f ${n2(M.en.parts['f-1'].stemV)}) |
| horizontal stroke | ${n2(M.ar.horizontal)} | ${n2(M.en.horizontal)} (R) |
| shadda stroke | ${n2(M.ar.shaddaStroke)} (½ stem) | — |
| dot (nuqta) | ${n2(M.ar.dot.w)} × ${n2(M.ar.dot.h)} | — |
| ink area | ${n2(M.ar.ink, 0)} | ${n2(M.en.ink, 0)} |
| ink ratio (ink ÷ box) | ${n2(M.ar.inkRatio, 3)} | ${n2(M.en.inkRatio, 3)} |

Method: paths are flattened (48 segments a curve) and cut by scanlines every 0.1 unit with the even-odd rule. A stem is the most frequent run length across one axis (the winning bin and its neighbours, averaged); ink area is the integral of the runs.

### By path

${md(
  ['path', 'box (x0, y0 → x1, y1)', 'vertical stem', 'horizontal stroke', 'ink area'],
  [
    ...Object.entries(M.ar.parts).map(([id, p]) => [`ar:${id}`, `${p.bbox.x0}, ${p.bbox.y0} → ${p.bbox.x1}, ${p.bbox.y1}`, `${p.stemV} (${pct(p.stemVShare)} of runs)`, `${p.strokeH} (${pct(p.strokeHShare)})`, n2(p.area, 0)]),
    ...Object.entries(M.en.parts).map(([id, p]) => [`en:${id}`, `${p.bbox.x0}, ${p.bbox.y0} → ${p.bbox.x1}, ${p.bbox.y1}`, `${p.stemV} (${pct(p.stemVShare)} of runs)`, `${p.strokeH} (${pct(p.strokeHShare)})`, n2(p.area, 0)]),
  ],
)}

## 2. الموازنة · Balance

The English is set beside the Arabic by a uniform scale and a shift only, on the Arabic baseline.

${md(
  ['', `A — ${ALT.key === 'A' ? 'one pen (equal stems)' : 'one mass (equal ink)'}`, `B — one mass (equal ink) ✓`],
  [
    ['scale (EN units → AR units)', n2(ALT.scale, 4), n2(REC.scale, 4)],
    ['EN stem ÷ AR stem', n2(ALT.stemRatio, 3), n2(REC.stemRatio, 3)],
    ['EN cap ÷ AR body', n2(ALT.capToBody, 3), n2(REC.capToBody, 3)],
    ['EN cap ÷ AR highest point', n2(ALT.capToAscent, 3), n2(REC.capToAscent, 3)],
    ['EN width ÷ AR width', n2(ALT.widthRatio, 3), n2(REC.widthRatio, 3)],
    ['EN ink ÷ AR ink', n2(ALT.inkRatio, 3), n2(REC.inkRatio, 3)],
  ],
)}

- **A** makes the stems equal (×${n2(ALT.scale, 4)} = ${n2(M.ar.stem)} ÷ ${n2(M.en.stem)}). Because the English is denser (ink ratio ${n2(M.en.inkRatio, 3)} against ${n2(M.ar.inkRatio, 3)}), it then carries ${pct(ALT.inkRatio - 1)} more ink and is ${pct(ALT.widthRatio - 1)} wider: it outweighs the Arabic.
- **B** makes the ink equal (×${n2(REC.scale, 4)} = √(${n2(M.ar.ink, 0)} ÷ ${n2(M.en.ink, 0)})). The widths then agree to ${pct(Math.abs(REC.widthRatio - 1))}, so one scale serves the horizontal and the vertical lockup. The cost: the English stem is ${n2(M.en.stem * REC.scale)} against ${n2(M.ar.stem)}, ${pct(1 - REC.stemRatio)} lighter.
- **Approved: B** (Sultan, 18 December 2026). Alignment by baseline: the faa's plank stands on Raff's baseline; the cap height (${n2(M.en.capHeight * REC.scale)}) falls between the Arabic body (${n2(M.ar.bodyHeight)}) and the dot (${n2(M.ar.ascent)}).

## 3. التكوينات والمساحة والأحجام · Lockups, clear space, sizes

- Unit: the **nuqta** (the faa's dot), ${n2(M.ar.dot.w)} × ${n2(M.ar.dot.h)} → N = ${n2(N)} (the stem is ${n2(M.ar.stem)}).
- Horizontal: Arabic on the right, English on the left, one baseline, gap 2N = ${n2(2 * N)}.
- Vertical: Arabic above, English centred under it, N = ${n2(N)} below the tail of «ر».
- Compact: the Arabic word on a plate of its width × φ (padding ${R.compact.padding} N).
- Clear space: ${R.clearance.lockup} N around a lockup or a word; ${R.clearance.shadda} N around the shadda alone.

Minimums. Screen (1×): stem ≥ 2 px and shadda stroke ≥ 1 px (English: stem ≥ 2 px; shadda alone: stroke ≥ 1.5 px). Print: stem ≥ 0.5 mm and shadda stroke ≥ 0.25 mm.

${md(
  ['form', 'ratio (w : h)', 'screen @1× (w × h)', 'print (w × h)'],
  R.sizes.map((x) => [x.name, x.ratio, `${x.screenWidthPx} × ${x.screenHeightPx} px`, `${x.printWidthMm} × ${x.printHeightMm} mm`]),
)}

Menu bar (glyph ≤ 16 pt, stroke ≥ 1.5 pt): the word at 16 pt has a shadda stroke of ${R.menuBar.wordAt16ptShaddaStrokePt} pt and needs ${R.menuBar.wordMinHeightPt} pt, so it does not fit; the shadda alone at ${R.menuBar.shaddaWidthPt} pt wide is ${R.menuBar.shaddaHeightPt} pt tall with a ${R.menuBar.shaddaStrokePt} pt stroke.

## 4. الأصول · Assets (shape check)

Each path below is the source path byte for byte, under a uniform positive scale and a shift (no rotation, skew, flip or stretch).

${md(['file', 'source paths', 'AR scale', 'EN scale'], assetReport)}

board.html: ${inlined.length} inline SVGs, ${boardSourcePaths} source paths, all checked the same way.

## 5. التباين · Contrast (WCAG 2.2)

${md(['appearance', 'use', 'fg', 'bg', 'kind', 'ratio', 'need', ''], contrastRows)}

## النتيجة · Result

${failures.length ? failures.map((f) => `- ✗ ${f}`).join('\n') : `✓ All checks pass: ${2 + assetFiles.length + inlined.length} SVGs, ${steps} colour steps, ${contrastRows.length} pairs.`}
`;

writeFileSync(at('measurements.md'), out);

console.log(`measure: AR stem ${n2(M.ar.stem)} · EN stem ${n2(M.en.stem)} · shadda ${n2(M.ar.shaddaStroke)} · nuqta ${n2(N)}`);
console.log(`balance: A ×${n2(BAL[0].scale, 4)} (ink ${BAL[0].inkRatio}) · B ×${n2(BAL[1].scale, 4)} (ink ${BAL[1].inkRatio}, width ${BAL[1].widthRatio}) · approved ${REC.key}`);
console.log(`svg: 2 sources, ${assetFiles.length} assets, ${inlined.length} inline in board.html — viewBox, paths, scale-and-shift only`);
console.log(`colour: ${steps} steps round-trip · ${contrastRows.length} pairs, min ${n2(Math.min(...tokens.contrast.pairs.filter((p) => p.kind !== 'decorative').map((p) => p.ratio)))}:1 (non-decorative)`);
if (failures.length) {
  console.error(`FAIL (${failures.length}):\n  ${failures.slice(0, 30).join('\n  ')}`);
  process.exit(1);
}
console.log('OK — wrote docs/brand/measurements.md');
