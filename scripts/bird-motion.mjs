// «الطائر الحائم» — its motion language, as approved in the lab
// (Raff-lab/evidence/t3/NOTES-t3.md, «لغة الحركة») and moved here from
// Raff-lab/identity/motion.mjs without the frame writing, so importing it has
// no side effects.
//
// These timelines are the reference src-tauri/src/bird_motion.rs is tested
// against: gen-icons.mjs samples every one at 60 fps into
// src-tauri/icons/bird-ref/timelines.json.
//
// | transition                       | length | steps                       |
// |----------------------------------|--------|-----------------------------|
// | pause / resume                   | 280 / 360 ms | one step              |
// | off / fault                      | 580 ms | land, then dim + slash / tilt + badge |
// | back from off or fault           | 520 ms | strip 160, take off 360     |
// | copy to rack n (wired in phase 11) | 740 ms | dip, return, release      |
// | paste from rack n (phase 11)     | 780 ms | dip unlit, rise lit, release |
// | glow / take (landed, or reduced) | 50 ms delay, then 700 ms visible (ت٩٨) |
// | snap (modes under Reduce Motion) | at 50 ms |                          |
//
// No loop runs: hovering is a still pose. An interrupted transition starts
// from the pose on screen (chain), never from rest (ت٩٧).
import { FAULT, OFF, PAUSED, POSE_KEYS, RUN } from './bird-geometry.mjs';

export const REST = { run: RUN, paused: PAUSED };
export const ease = {
  out: (t) => 1 - (1 - t) ** 3,
  in: (t) => t ** 3,
  inOut: (t) => (t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2),
};
const KEYS = ['gap', 'tilt', 'dx', 'rot', 'alpha', 'dim', 'slash', 'badge'];

/** A run of steps from `start`: at(ms) → pose, and its total length. */
export function timeline(start, steps) {
  const segs = [];
  let cur = { ...start }, t = 0;
  for (const s of steps) {
    const to = { ...cur, ...s.to };
    segs.push({ t0: t, d: s.d, from: cur, to, e: ease[s.e || 'out'] });
    t += s.d + (s.hold || 0);
    cur = to;
  }
  return {
    total: t,
    at(ms) {
      let st = { ...start };
      for (const g of segs) {
        if (ms < g.t0) break;
        const k = g.d ? Math.min(1, (ms - g.t0) / g.d) : 1;
        const e = g.e(k);
        st = { ...g.to };
        for (const key of KEYS) st[key] = g.from[key] + (g.to[key] - g.from[key]) * e;
        // A tooth stays singled out until the step that releases it is done.
        st.hi = k < 1 && g.to.hi === 0 ? g.from.hi : g.to.hi;
        st.lo = k < 1 && g.to.lo === 0 ? g.from.lo : g.to.lo;
      }
      return st;
    },
  };
}

/** An interruption: the new steps start at `atMs` from where `A` was. */
export function chain(A, atMs, steps) {
  const B = timeline(A.at(atMs), steps);
  return { total: atMs + B.total, at: (ms) => (ms < atMs ? A.at(ms) : B.at(ms - atMs)) };
}

const dipX = (n) => (n === 1 ? 2.5 : n === 3 ? -2.5 : 0);
export const copySteps = (n, back = REST.run) => [
  { to: { hi: n, dim: 0.32, gap: 0.5, tilt: 4, dx: dipX(n) }, d: 140, e: 'in', hold: 60 },
  { to: { ...back, hi: n, dim: 0.32 }, d: 240, e: 'out', hold: 120 },
  { to: { dim: 1, hi: 0 }, d: 180 },
];
export const glow = (n) => [{ to: {}, d: 50 }, { to: { hi: n, dim: 0.32 }, d: 120, hold: 420 }, { to: { dim: 1, hi: 0 }, d: 160 }];
// A paste without motion (approved 2026-12-02): only the tooth it was taken from dims.
export const take = (n) => [{ to: {}, d: 50 }, { to: { lo: n, dim: 0.32 }, d: 120, hold: 420 }, { to: { dim: 1, lo: 0 }, d: 160 }];
export const snap = (to) => [{ to: {}, d: 50 }, { to, d: 0 }, { to: {}, d: 50 }];
export const resetSteps = [{ to: { slash: 0, badge: 0, alpha: 1, rot: 0 }, d: 160 }, { to: REST.run, d: 360, e: 'out' }];

/** The lab's transitions (T), its edge cases (EDGE) and Reduce Motion (RM). */
export const TIMELINES = {
  'pause': timeline(REST.run, [{ to: REST.paused, d: 280, e: 'out' }]),
  'resume': timeline(REST.paused, [{ to: REST.run, d: 360, e: 'out' }]),
  'copy-1': timeline(REST.run, copySteps(1)),
  'copy-2': timeline(REST.run, copySteps(2)),
  'copy-3': timeline(REST.run, copySteps(3)),
  'paste-2': timeline(REST.run, [{ to: { gap: 0.5, tilt: 4 }, d: 140, e: 'in', hold: 40 }, { to: { ...REST.run, hi: 2, dim: 0.32 }, d: 260, e: 'out', hold: 160 }, { to: { dim: 1, hi: 0 }, d: 180 }]),
  'off': timeline(REST.run, [{ to: REST.paused, d: 240 }, { to: { alpha: 0.42 }, d: 160 }, { to: { slash: 1 }, d: 180 }]),
  'fault': timeline(REST.run, [{ to: { gap: 0.6, tilt: 0 }, d: 200 }, { to: { rot: -16, gap: 0.9 }, d: 240, e: 'inOut' }, { to: { badge: 1 }, d: 140 }]),
  'int-copy-1-3': chain(timeline(REST.run, copySteps(1)), 100, copySteps(3)),
  'int-copy-pause': chain(timeline(REST.run, copySteps(2)), 250, [{ to: REST.paused, d: 280, e: 'out' }]),
  'paste-2-paused': timeline(REST.paused, take(2)),
  'reset-fault': timeline(FAULT, resetSteps),
  'reset-off': timeline(OFF, resetSteps),
  'rm-copy-1': timeline(REST.run, glow(1)),
  'rm-copy-3': timeline(REST.run, glow(3)),
  'rm-paste-2': timeline(REST.run, take(2)),
  'rm-pause': timeline(REST.run, snap(REST.paused)),
  'rm-off': timeline(REST.run, snap(OFF)),
  'rm-fault': timeline(REST.run, snap(FAULT)),
};

export const FPS = 60;

/** Every frame of every timeline at 60 fps, as the reference rows. */
export function samples() {
  const step = 1000 / FPS, rows = [];
  for (const [name, tl] of Object.entries(TIMELINES)) {
    const count = Math.ceil(tl.total / step) + 1;
    for (let i = 0; i < count; i++) {
      const ms = Math.min(tl.total, i * step);
      rows.push({ tl: name, ms, ...tl.at(ms) });
    }
  }
  return rows;
}

/** samples() as the flat JSON the Rust tests read, one frame a line. */
export function timelinesJson() {
  const lines = samples().map(
    (v) => `{"tl":"${v.tl}","ms":${v.ms},${POSE_KEYS.map((k) => `"${k}":${v[k]}`).join(',')}}`,
  );
  return `[\n${lines.join(',\n')}\n]\n`;
}
