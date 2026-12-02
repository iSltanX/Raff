// «الطائر الحائم» — the menu-bar glyph's geometry (canvas «الطائر الحائم», ر٢).
//
// Moved here from Raff-lab/identity/bird-lib.mjs, the drawing the lab measured
// in the real menu bar (phase 2) and src-tauri/src/bird_geom.rs follows line
// for line. Every number passes through f() (three decimals), so the SVG text
// is the geometry the Rust renderer reproduces.
//
// One unit is a point; the frame is 20 × 16. The bird is the shadda of «المدّ»
// (5 × 3, scaled by k) hovering over a plank; its three teeth are the three
// racks, 1 on the right, 2 in the middle, 3 on the left.
//
//   npm run icons   writes the template states and src-tauri/icons/bird-ref/

export const f = (v) => {
  const s = (+v).toFixed(3).replace(/\.?0+$/u, '');
  return s === '-0' || s === '' ? '0' : s;
};

/** The frame and the bird's construction (P in the lab's motion.mjs). */
export const P = { W: 20, k: 2.6, sw: 1.9, gap: 3.2, plankH: 2, plankL: 18, tilt: 12, round: true, bottom: 15 };
export const WIDTH = 20;
export const HEIGHT = 16;

/** The four resting poses (REST, OFF_END and FAULT_END in motion.mjs). */
export const RUN = { gap: 3.2, tilt: 12, dx: 0, rot: 0, alpha: 1, dim: 1, hi: 0, lo: 0, slash: 0, badge: 0 };
export const PAUSED = { ...RUN, gap: 0.6, tilt: 0 };
export const OFF = { ...PAUSED, alpha: 0.42, slash: 1 };
export const FAULT = { ...PAUSED, gap: 0.9, rot: -16, badge: 1 };

/** The shadda's outline, 5 × 3 in its own units, y downwards. */
export function shaddaD(w) {
  const d = [];
  const TOP = 3;
  const pt = (x, y) => `${f(x)} ${f(TOP - y)}`;
  const M = (x, y) => d.push(`M${pt(x, y)}`);
  const L = (x, y) => d.push(`L${pt(x, y)}`);
  const A = (r, x, y, ccw) => d.push(`A${f(r)} ${f(r)} 0 0 ${ccw ? 0 : 1} ${pt(x, y)}`);
  const c1 = (2.5 + w / 2) / 2, ro = c1, ri = c1 - w, c2 = 5 - c1;
  const yi = ro - Math.sqrt(Math.max(0, ro ** 2 - (2.5 - c1) ** 2));
  M(0, 3); L(0, ro); A(ro, 2.5, yi, true); A(ro, 5, ro, true); L(5, 3); L(5 - w, 3); L(5 - w, ro);
  A(ri, c2 - ri, ro, false); L(2.5 + w / 2, 2.5); L(2.5 - w / 2, 2.5); L(2.5 - w / 2, ro); A(ri, w, ro, false); L(w, 3);
  d.push('Z');
  return { d: d.join(''), ro };
}

/**
 * The bird in one pose. `p` is the construction (P); `s` the frame's values,
 * each overriding p: gap (the hover), tilt (the outer teeth's lean, degrees),
 * dx, rot, alpha (the whole group), hi (that tooth alone at full strength, a
 * copy), lo (that tooth alone dimmed, a paste) and dim (what dims).
 */
export function bird(p, s = {}, idp = 'b') {
  const k = p.k, w = p.sw / k, W = p.W;
  const gap = s.gap ?? p.gap, tilt = s.tilt ?? p.tilt, dx = s.dx ?? 0, hi = s.hi ?? null, lo = s.lo || null;
  const alpha = s.alpha ?? 1, plankAlpha = s.plankAlpha ?? alpha, rot = s.rot ?? 0, dim = s.dim ?? 0.32;
  const plankTop = p.bottom - p.plankH;
  const sx = (W - 5 * k) / 2 + dx, sy = plankTop - gap - 3 * k;
  const { d, ro } = shaddaD(w);
  const cupTop = 3 - ro;
  const R = (x, y, ww, hh) => `x="${f(x)}" y="${f(y)}" width="${f(ww)}" height="${f(hh)}"`;
  const T = {
    b: [-0.4, cupTop, 5.8, ro + 0.5],
    1: [5 - w - 0.05, -0.8, w + 0.1, cupTop + 0.81],
    2: [2.5 - w / 2 - 0.05, -0.8, w + 0.1, cupTop + 0.81],
    3: [-0.05, -0.8, w + 0.1, cupTop + 0.81],
  };
  let defs = '';
  // Each tooth reaches 0.25 below its base into the opaque cup, so no light
  // hairline is left between the pieces.
  for (const [kk, r] of Object.entries(T)) defs += `<clipPath id="${idp}${kk}"><rect ${R(r[0], r[1], r[2], r[3] + (kk === 'b' ? 0 : 0.25))}/></clipPath>`;
  // The overall alpha applies to the group, not to each piece; only the teeth's
  // dimming is relative.
  const op = (n) => ((hi != null && n !== hi) || (lo != null && n === lo) ? dim : 1);
  const part = (c, a) => `<path d="${d}" clip-path="url(#${idp}${c})"${a < 1 ? ` fill-opacity="${f(a)}"` : ''}/>`;
  const tooth = (n) => {
    const r = T[n];
    const t = n === 2 ? 0 : (n === 1 ? tilt : -tilt);
    const el = part(n, op(n));
    // A lean by shearing about the base: the base stays on the cup's rim and
    // only the tip moves.
    const bx = f(r[0] + r[2] / 2), by = f(r[1] + r[3]);
    return t ? `<g transform="translate(${bx} ${by}) skewX(${f(-t)}) translate(${-bx} ${-by})">${el}</g>` : el;
  };
  const cx = 2.5, cy = 3;
  const sh = `<g transform="translate(${f(sx)} ${f(sy)}) scale(${f(k)})${rot ? ` rotate(${f(rot)} ${cx} ${cy})` : ''}">${part('b', 1)}${tooth(1)}${tooth(2)}${tooth(3)}</g>`;
  const px0 = (W - p.plankL) / 2, h = p.plankH, r = h / 2;
  const pa = alpha > 0 ? plankAlpha / alpha : 1;
  const plank = `<rect x="${f(px0)}" y="${f(plankTop)}" width="${f(p.plankL)}" height="${f(h)}" rx="${f(p.round ? r : 0)}"${pa < 1 ? ` fill-opacity="${f(pa)}"` : ''}/>`;
  const body = alpha < 1 ? `<g opacity="${f(alpha)}">${plank}${sh}</g>` : plank + sh;
  return { defs, body, sx, sy, plankTop };
}

// The badge: a circle with «!» cut out, its edges on half points so they fall
// on whole pixels at 2×.
export const BADGE = { cx: 16.75, cy: 4, r: 3.25, cut: 4.8 };
const badgeD = () => {
  const { cx, cy, r } = BADGE;
  return `M${f(cx - r)} ${cy}a${r} ${r} 0 1 0 ${f(2 * r)} 0a${r} ${r} 0 1 0 ${f(-2 * r)} 0Z`
    + 'M16 1.5h1.5v3h-1.5ZM16 5.5h1.5v1.5h-1.5Z';
};

/**
 * Lays the slash (off) and the badge (fault) over the bird and colours it all.
 * v.slash and v.badge run 0–1; the badge grows whole about its centre, so its
 * dot never leaves the circle while it appears.
 */
export function overlay(v, id, body, col) {
  let defs = '', over = '';
  if (v.slash > 0.01) {
    const L = v.slash, x0 = 19.3, y0 = 0.9, x1 = 0.7, y1 = 15.1, xe = x0 + (x1 - x0) * L, ye = y0 + (y1 - y0) * L;
    defs += `<mask id="${id}s"><rect x="-4" y="-4" width="28" height="24" fill="#fff"/><line x1="${x0}" y1="${y0}" x2="${f(xe)}" y2="${f(ye)}" stroke="#000" stroke-width="3.6" stroke-linecap="round"/></mask>`;
    body = `<g mask="url(#${id}s)">${body}</g>`;
    over += `<line x1="${x0}" y1="${y0}" x2="${f(xe)}" y2="${f(ye)}" stroke="${col}" stroke-width="1.5" stroke-linecap="round"/>`;
  }
  if (v.badge > 0.01) {
    const { cx, cy, cut } = BADGE, b = v.badge;
    defs += `<mask id="${id}m"><rect x="-4" y="-4" width="28" height="24" fill="#fff"/><circle cx="${cx}" cy="${cy}" r="${f(cut * b)}" fill="#000"/></mask>`;
    body = `<g mask="url(#${id}m)">${body}</g>`;
    const tf = b < 1 ? ` transform="translate(${cx} ${cy}) scale(${f(b)}) translate(${-cx} ${-cy})"` : '';
    over += `<path fill-rule="evenodd"${tf} d="${badgeD()}"/>`;
  }
  return { defs, body: `<g fill="${col}">${body}${over}</g>` };
}

/**
 * One frame as a template SVG (black on clear, 20 × 16 pt drawn at `scale`),
 * the same text the lab's motion.mjs wrote for every frame.
 */
export function birdSvg(v, { id = 'm0', colour = '#000', scale = 2 } = {}) {
  const b = bird(P, { gap: v.gap, tilt: v.tilt, dx: v.dx, rot: v.rot, alpha: v.alpha, hi: v.hi || null, lo: v.lo || 0, dim: v.dim }, id);
  const o = overlay(v, id, b.body, colour);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH * scale}" height="${HEIGHT * scale}" viewBox="0 0 ${WIDTH} ${HEIGHT}"><defs>${b.defs}${o.defs}</defs>${o.body}</svg>`;
}

/** The four states in the menu bar, their SVGs and the PNGs tray.rs bundles. */
export const STATES = {
  capturing: { pose: RUN, svg: 'menubar.svg', png: 'tray.png' },
  paused: { pose: PAUSED, svg: 'menubar-paused.svg', png: 'tray-paused.png' },
  off: { pose: OFF, svg: 'menubar-off.svg', png: 'tray-off.png' },
  fault: { pose: FAULT, svg: 'menubar-fault.svg', png: 'tray-fault.png' },
};

/**
 * The poses the native renderer is compared with (src-tauri/src/bird_geom.rs):
 * the four rests, the middle of each motion, and frames that combine several
 * transforms or masks — the lab's 26.
 */
export const REF_POSES = {
  rest: RUN,
  paused: PAUSED,
  off_end: OFF,
  fault_end: FAULT,
  dip1_mid: { ...RUN, gap: 1.85, tilt: 8, dx: 1.25, hi: 1, dim: 0.66 },
  dip3_mid: { ...RUN, gap: 1.85, tilt: 8, dx: -1.25, hi: 3, dim: 0.66 },
  dip1_low: { ...RUN, gap: 0.5, tilt: 4, dx: 2.5, hi: 1, dim: 0.32 },
  dip3_low: { ...RUN, gap: 0.5, tilt: 4, dx: -2.5, hi: 3, dim: 0.32 },
  paste_low: { ...RUN, gap: 0.5, tilt: 4 },
  glow2: { ...RUN, hi: 2, dim: 0.32 },
  take2: { ...RUN, lo: 2, dim: 0.32 },
  take2_paused: { ...PAUSED, lo: 2, dim: 0.32 },
  glow1_paused: { ...PAUSED, hi: 1, dim: 0.32 },
  slash_half: { ...PAUSED, alpha: 0.42, slash: 0.5 },
  slash_tiny: { ...PAUSED, alpha: 0.42, slash: 0.05 },
  badge_half: { ...PAUSED, gap: 0.9, rot: -16, badge: 0.5 },
  badge_small: { ...PAUSED, gap: 0.9, rot: -16, badge: 0.15 },
  rot_m16: { ...PAUSED, gap: 0.9, rot: -16 },
  rot_mid: { ...PAUSED, gap: 0.75, rot: -8 },
  rot_run: { ...RUN, rot: 10 },
  alpha_slash: { ...RUN, alpha: 0.42, slash: 1 },
  alpha_half: { ...PAUSED, alpha: 0.7 },
  alpha_hi: { ...RUN, alpha: 0.42, hi: 1, dim: 0.32 },
  resume_mid: { ...RUN, gap: 1.9, tilt: 6 },
  slash_badge: { ...FAULT, alpha: 0.42, slash: 1 },
  subpixel: { ...RUN, gap: 2.37, tilt: 10.3, dx: 0.33 },
};

export const POSE_KEYS = ['gap', 'tilt', 'dx', 'rot', 'alpha', 'dim', 'slash', 'badge', 'hi', 'lo'];

/** REF_POSES as the flat JSON the Rust tests read, one pose a line. */
export function posesJson() {
  const lines = Object.entries(REF_POSES).map(
    ([name, v]) => `{"name":"${name}",${POSE_KEYS.map((k) => `"${k}":${v[k]}`).join(',')}}`,
  );
  return `[\n${lines.join(',\n')}\n]\n`;
}
