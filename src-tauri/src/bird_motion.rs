//! The bird's motion language: `timeline()` and its steps from
//! scripts/bird-motion.mjs, with the rules the lab's prototype settled (a
//! paste dips towards its rack; a landed bird does not fly), as approved in
//! Raff-lab/evidence/t3/NOTES-t3.md («لغة الحركة»).
//!
//! | event | steps (motion + hold) | length |
//! |---|---|---|
//! | copy to a rack | 140+60, 240+120, 180 | 740 ms |
//! | paste from a rack | 140+40, 260+160, 180 | 780 ms |
//! | pause / resume | 280 / 360 | 280 / 360 ms |
//! | off / fault | 240, 160, 180 / 200, 240, 140 | 580 ms |
//! | back from off or fault | 160, 360 | 520 ms |
//! | `glow` / `take` (landed, or Reduce Motion) | 50, 120+420, 160 | 750 ms (ت٩٨) |
//! | `snap` (modes under Reduce Motion) | 50, 0, 50 | the change at 50 ms |
//!
//! **Interruption:** `plan()` always starts from the pose on screen, as the
//! generator's `chain()` does, so nothing jumps (ت٩٧).

use super::geom::Pose;

/// The pose the bird rests in.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Mode {
    /// Capturing: hovering.
    Run,
    /// Paused: landed.
    Paused,
    /// Turned off: landed, faded, slashed.
    Off,
    /// The capture loop failed: landed askew, with «!».
    Fault,
}

impl Mode {
    /// Where entering this mode comes to rest.
    pub const fn rest(self) -> Pose {
        match self {
            Mode::Run => Pose::RUN,
            Mode::Paused => Pose::PAUSED,
            Mode::Off => Pose::OFF,
            Mode::Fault => Pose::FAULT,
        }
    }
}

/// What moves the bird. The number is the rack's, i.e. its tooth: 1 right,
/// 2 middle, 3 left.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Cue {
    Mode(Mode),
    /// A copy to rack n (`hud::on_rack_event`).
    Copy(u8),
    /// A paste from rack n (`hud::on_rack_event`).
    Paste(u8),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Ease {
    In,
    Out,
    InOut,
}

impl Ease {
    fn apply(self, t: f64) -> f64 {
        match self {
            Ease::Out => 1.0 - (1.0 - t).powi(3),
            Ease::In => t.powi(3),
            Ease::InOut => {
                if t < 0.5 {
                    4.0 * t.powi(3)
                } else {
                    1.0 - (-2.0 * t + 2.0).powi(3) / 2.0
                }
            }
        }
    }
}

/// A step's `to`: what it leaves out keeps its value (`{ ...cur, ...s.to }`).
#[derive(Clone, Copy, Debug, Default)]
struct Patch {
    gap: Option<f64>,
    tilt: Option<f64>,
    dx: Option<f64>,
    rot: Option<f64>,
    alpha: Option<f64>,
    dim: Option<f64>,
    slash: Option<f64>,
    badge: Option<f64>,
    hi: Option<u8>,
    lo: Option<u8>,
}

impl Patch {
    fn all(p: Pose) -> Patch {
        Patch {
            gap: Some(p.gap),
            tilt: Some(p.tilt),
            dx: Some(p.dx),
            rot: Some(p.rot),
            alpha: Some(p.alpha),
            dim: Some(p.dim),
            slash: Some(p.slash),
            badge: Some(p.badge),
            hi: Some(p.hi),
            lo: Some(p.lo),
        }
    }
    fn over(self, p: Pose) -> Pose {
        Pose {
            gap: self.gap.unwrap_or(p.gap),
            tilt: self.tilt.unwrap_or(p.tilt),
            dx: self.dx.unwrap_or(p.dx),
            rot: self.rot.unwrap_or(p.rot),
            alpha: self.alpha.unwrap_or(p.alpha),
            dim: self.dim.unwrap_or(p.dim),
            slash: self.slash.unwrap_or(p.slash),
            badge: self.badge.unwrap_or(p.badge),
            hi: self.hi.unwrap_or(p.hi),
            lo: self.lo.unwrap_or(p.lo),
        }
    }
}

macro_rules! setters {
    ($($name:ident: $t:ty),*) => {
        impl Patch { $(fn $name(mut self, v: $t) -> Self { self.$name = Some(v); self })* }
    };
}
setters!(gap: f64, tilt: f64, dx: f64, rot: f64, alpha: f64, dim: f64, slash: f64, badge: f64, hi: u8, lo: u8);

#[derive(Clone, Copy, Debug)]
struct Step {
    to: Patch,
    d: f64,
    e: Ease,
    hold: f64,
}

/// A step with the default `out` curve and no hold.
fn step(to: Patch, d: f64) -> Step {
    Step {
        to,
        d,
        e: Ease::Out,
        hold: 0.0,
    }
}

impl Step {
    fn ease(mut self, e: Ease) -> Self {
        self.e = e;
        self
    }
    fn hold(mut self, ms: f64) -> Self {
        self.hold = ms;
        self
    }
}

#[derive(Clone, Copy, Debug)]
struct Seg {
    t0: f64,
    d: f64,
    from: Pose,
    to: Pose,
    e: Ease,
}

/// A run of motion: `at(ms)` is the pose at any moment from 0 to
/// `total_ms()`, and its end ever after.
#[derive(Clone, Debug)]
pub struct Timeline {
    start: Pose,
    segs: Vec<Seg>,
    total: f64,
}

impl Timeline {
    fn new(start: Pose, steps: &[Step]) -> Timeline {
        let (mut segs, mut cur, mut t) = (Vec::with_capacity(steps.len()), start, 0.0);
        for s in steps {
            let to = s.to.over(cur);
            segs.push(Seg {
                t0: t,
                d: s.d,
                from: cur,
                to,
                e: s.e,
            });
            t += s.d + s.hold;
            cur = to;
        }
        Timeline {
            start,
            segs,
            total: t,
        }
    }

    /// The whole length in milliseconds, holds included.
    pub fn total_ms(&self) -> f64 {
        self.total
    }

    /// The pose at its end.
    pub fn end(&self) -> Pose {
        self.at(self.total)
    }

    /// The pose at `ms`. A step that releases `hi` or `lo` (to zero) keeps
    /// the tooth singled out until it completes, so `dim` fades back to 1
    /// while the tooth is still the one that differs.
    pub fn at(&self, ms: f64) -> Pose {
        let mut st = self.start;
        for g in &self.segs {
            if ms < g.t0 {
                break;
            }
            let k = if g.d != 0.0 {
                ((ms - g.t0) / g.d).min(1.0)
            } else {
                1.0
            };
            st = mix(&g.from, &g.to, g.e.apply(k), k);
        }
        st
    }
}

fn mix(a: &Pose, b: &Pose, e: f64, k: f64) -> Pose {
    // `a + (b - a) * e`, as the generator computes it; e = 1 gives b itself.
    let l = |x: f64, y: f64| if e == 1.0 { y } else { x + (y - x) * e };
    Pose {
        gap: l(a.gap, b.gap),
        tilt: l(a.tilt, b.tilt),
        dx: l(a.dx, b.dx),
        rot: l(a.rot, b.rot),
        alpha: l(a.alpha, b.alpha),
        dim: l(a.dim, b.dim),
        slash: l(a.slash, b.slash),
        badge: l(a.badge, b.badge),
        hi: if k < 1.0 && b.hi == 0 { a.hi } else { b.hi },
        lo: if k < 1.0 && b.lo == 0 { a.lo } else { b.lo },
    }
}

// ───────────────────────── the steps (bird-motion.mjs) ─────────────────────────

fn p() -> Patch {
    Patch::default()
}

/// `dipX(n)`: the dip leans towards the rack's place.
fn dip_x(n: u8) -> f64 {
    match n {
        1 => 2.5,
        3 => -2.5,
        _ => 0.0,
    }
}

/// `copySteps(n, back)`: dip towards the rack with its tooth lit, return,
/// then release the other two.
fn copy_steps(n: u8, back: Pose) -> Vec<Step> {
    vec![
        step(p().hi(n).dim(0.32).gap(0.5).tilt(4.0).dx(dip_x(n)), 140.0)
            .ease(Ease::In)
            .hold(60.0),
        step(Patch::all(back).hi(n).dim(0.32), 240.0).hold(120.0),
        step(p().dim(1.0).hi(0), 180.0),
    ]
}

/// A paste: the generator's `paste-2` with the dip of its rack (unlit down,
/// lit up). For n = 2 it is `paste-2` exactly, since dipX(2) = 0.
fn paste_steps(n: u8, back: Pose) -> Vec<Step> {
    vec![
        step(p().gap(0.5).tilt(4.0).dx(dip_x(n)), 140.0)
            .ease(Ease::In)
            .hold(40.0),
        step(Patch::all(back).hi(n).dim(0.32), 260.0).hold(160.0),
        step(p().dim(1.0).hi(0), 180.0),
    ]
}

/// `glow(n)`: no motion in space; the rack's tooth alone at full strength.
fn glow(n: u8, rest: Pose, reduce_motion: bool) -> Vec<Step> {
    at_rest_then(rest, reduce_motion, |q| q.hi(n), p().hi(0))
}

/// `take(n)`: a paste without motion; the tooth it was taken from dims alone.
fn take(n: u8, rest: Pose, reduce_motion: bool) -> Vec<Step> {
    at_rest_then(rest, reduce_motion, |q| q.lo(n), p().lo(0))
}

/// The tooth `on` singles out for 120 + 420 ms, then `off` over 160 ms — the
/// bird come to rest in its mode first: over those 120 ms, or at once at 50
/// ms under Reduce Motion. From rest nothing moves in space; from a landing
/// the cue cut short, the landing ends (RA-006).
fn at_rest_then(
    rest: Pose,
    reduce_motion: bool,
    on: impl Fn(Patch) -> Patch,
    off: Patch,
) -> Vec<Step> {
    let mut steps = vec![step(p(), 50.0)];
    if reduce_motion {
        steps.push(step(Patch::all(rest), 0.0));
        steps.push(step(on(p()).dim(0.32), 120.0).hold(420.0));
    } else {
        steps.push(step(on(Patch::all(rest)).dim(0.32), 120.0).hold(420.0));
    }
    steps.push(step(off.dim(1.0), 160.0));
    steps
}

/// `snap(to)`: the change at once, at 50 ms.
fn snap(to: Pose) -> Vec<Step> {
    vec![step(p(), 50.0), step(Patch::all(to), 0.0), step(p(), 50.0)]
}

/// Entering a mode from one without ornament (hovering or landed).
fn enter(target: Mode) -> Vec<Step> {
    match target {
        // Resume: straight take-off.
        Mode::Run => vec![step(Patch::all(Pose::RUN), 360.0)],
        // Pause: land and fold the wings.
        Mode::Paused => vec![step(Patch::all(Pose::PAUSED), 280.0)],
        // Off: land, fade to 42 %, slash.
        Mode::Off => vec![
            step(Patch::all(Pose::PAUSED), 240.0),
            step(p().alpha(0.42), 160.0),
            step(p().slash(1.0), 180.0),
        ],
        // Fault: land, tilt −16°, badge. The generator's first step is
        // `{gap: .6, tilt: 0}` from hovering; landing whole is the same from
        // `Pose::RUN`, and from an interrupted pose also brings dx, dim and
        // hi home.
        Mode::Fault => vec![
            step(Patch::all(Pose::PAUSED), 200.0),
            step(p().rot(-16.0).gap(0.9), 240.0).ease(Ease::InOut),
            step(p().badge(1.0), 140.0),
        ],
    }
}

/// The first of `resetSteps`: take off the slash, the badge, the fade and the tilt.
fn strip() -> Step {
    step(p().slash(0.0).badge(0.0).alpha(1.0).rot(0.0), 160.0)
}

/// From `base` to `target`.
///
/// The described pairs: pause (Run→Paused), resume (Paused→Run), off
/// (Run→Off), fault (Run→Fault) and `resetSteps` (Off or Fault → Run). The
/// rest by one rule:
/// 1. Leaving Off or Fault always starts by taking its ornament off
///    (`strip`, 160 ms), as `resetSteps` does.
/// 2. Then the target's entry as it is; a landed bird glides through the
///    landing step from where it is. So Paused→Off and Paused→Fault take
///    580 ms, Off/Fault→Paused 440 ms, Off↔Fault 740 ms.
/// 3. The same mode: nothing at rest, else a 280 ms settle onto it.
/// 4. Reduce Motion: `snap` to the target's rest, whatever the pair.
fn mode_steps(from: &Pose, base: Mode, target: Mode, reduce_motion: bool) -> Vec<Step> {
    let end = target.rest();
    if base == target && *from == end {
        return Vec::new();
    }
    if reduce_motion {
        return snap(end);
    }
    if base == target {
        return vec![step(Patch::all(end), 280.0)];
    }
    let mut steps = Vec::with_capacity(4);
    if matches!(base, Mode::Off | Mode::Fault) {
        steps.push(strip());
    }
    steps.extend(enter(target));
    steps
}

/// Plans the motion for `cue` from the pose on screen `from`, the bird being
/// in mode `base`. Returns the run and the mode it leaves the bird in.
///
/// - A copy or a paste while hovering: `copySteps(n)` / the paste's dip,
///   back to `Pose::RUN`.
/// - A landed bird (paused, off, fault) does not fly: a copy glows, a paste
///   takes.
/// - Reduce Motion: a copy glows and a paste takes whatever the mode, and
///   modes snap.
///
/// From rest, `glow` and `take` touch neither gap, tilt, dx nor rot; from a
/// pose a landing left halfway they bring the bird to rest in its mode, over
/// the glow's 120 ms or at once under Reduce Motion (RA-006). `n` is a tooth
/// from 1 to 3; any other number singles none out.
pub fn plan(from: &Pose, base: Mode, cue: Cue, reduce_motion: bool) -> (Timeline, Mode) {
    let flying = base == Mode::Run && !reduce_motion;
    match cue {
        Cue::Copy(n) => {
            let steps = if flying {
                copy_steps(n, Pose::RUN)
            } else {
                glow(n, base.rest(), reduce_motion)
            };
            (Timeline::new(*from, &steps), base)
        }
        Cue::Paste(n) => {
            let steps = if flying {
                paste_steps(n, Pose::RUN)
            } else {
                take(n, base.rest(), reduce_motion)
            };
            (Timeline::new(*from, &steps), base)
        }
        Cue::Mode(target) => (
            Timeline::new(*from, &mode_steps(from, base, target, reduce_motion)),
            target,
        ),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bird::geom::render_rgba;
    use crate::bird::refdata;

    const FRAME: f64 = 1000.0 / 60.0;
    const MODES: [Mode; 4] = [Mode::Run, Mode::Paused, Mode::Off, Mode::Fault];

    fn spatial(p: &Pose) -> [f64; 4] {
        [p.gap, p.tilt, p.dx, p.rot]
    }
    fn keys(p: &Pose) -> [f64; 8] {
        [p.gap, p.tilt, p.dx, p.rot, p.alpha, p.dim, p.slash, p.badge]
    }
    fn dist(a: &Pose, b: &Pose) -> f64 {
        keys(a)
            .iter()
            .zip(keys(b))
            .map(|(x, y)| (x - y).abs())
            .fold(0.0, f64::max)
    }
    fn approx(a: &Pose, b: &Pose) -> bool {
        dist(a, b) < 1e-9 && a.hi == b.hi && a.lo == b.lo
    }
    fn run(cue: Cue) -> Timeline {
        plan(&Pose::RUN, Mode::Run, cue, false).0
    }
    /// `chain(A, at, …)`: the new cue at `at` starts from `A.at(at)`.
    fn chained(a: Timeline, at: f64, base: Mode, cue: Cue) -> impl Fn(f64) -> Pose {
        let b = plan(&a.at(at), base, cue, false).0;
        move |ms: f64| if ms < at { a.at(ms) } else { b.at(ms - at) }
    }

    #[test]
    fn every_transition_has_its_approved_length() {
        for n in 1..=3 {
            assert_eq!(run(Cue::Copy(n)).total_ms(), 740.0);
            assert_eq!(run(Cue::Paste(n)).total_ms(), 780.0);
        }
        let pair = |base: Mode, target: Mode| {
            plan(&base.rest(), base, Cue::Mode(target), false)
                .0
                .total_ms()
        };
        assert_eq!(pair(Mode::Run, Mode::Paused), 280.0);
        assert_eq!(pair(Mode::Paused, Mode::Run), 360.0);
        assert_eq!(pair(Mode::Run, Mode::Off), 580.0);
        assert_eq!(pair(Mode::Run, Mode::Fault), 580.0);
        assert_eq!(pair(Mode::Off, Mode::Run), 520.0);
        assert_eq!(pair(Mode::Fault, Mode::Run), 520.0);
        // The pairs by rule: strip 160 when leaving Off/Fault, then the entry.
        assert_eq!(pair(Mode::Paused, Mode::Off), 580.0);
        assert_eq!(pair(Mode::Paused, Mode::Fault), 580.0);
        assert_eq!(pair(Mode::Off, Mode::Paused), 440.0);
        assert_eq!(pair(Mode::Fault, Mode::Paused), 440.0);
        assert_eq!(pair(Mode::Off, Mode::Fault), 740.0);
        assert_eq!(pair(Mode::Fault, Mode::Off), 740.0);
        // glow/take: 50 + 120 + 420 + 160 (ت٩٨).
        for (base, reduce) in [(Mode::Paused, false), (Mode::Run, true)] {
            for cue in [Cue::Copy(2), Cue::Paste(2)] {
                assert_eq!(plan(&base.rest(), base, cue, reduce).0.total_ms(), 750.0);
            }
        }
        assert_eq!(
            plan(&Pose::RUN, Mode::Run, Cue::Mode(Mode::Off), true)
                .0
                .total_ms(),
            100.0
        );
        // The same mode: nothing at rest, a 280 ms settle from mid-motion.
        let mid = run(Cue::Copy(1)).at(100.0);
        for m in MODES {
            assert_eq!(pair(m, m), 0.0);
            assert_eq!(plan(&mid, m, Cue::Mode(m), false).0.total_ms(), 280.0);
        }
    }

    /// Every pair, every cue, from rest and from mid-motion: starts at
    /// `from`, ends where it should.
    #[test]
    fn every_run_starts_where_the_bird_is_and_ends_at_its_rest() {
        let mid = run(Cue::Copy(1)).at(100.0);
        let mid_off = run(Cue::Mode(Mode::Off)).at(450.0);
        for reduce in [false, true] {
            for base in MODES {
                for from in [base.rest(), mid, mid_off] {
                    let mut cues: Vec<Cue> = MODES.iter().map(|m| Cue::Mode(*m)).collect();
                    for n in 1..=3 {
                        cues.extend([Cue::Copy(n), Cue::Paste(n)]);
                    }
                    for cue in cues {
                        let (tl, mode) = plan(&from, base, cue, reduce);
                        let a0 = tl.at(0.0);
                        // At 0 the continuous fields are unchanged; hi/lo may
                        // switch, which draws nothing new while dim = 1.
                        assert_eq!(keys(&a0), keys(&from), "{cue:?} from {base:?}");
                        if (a0.hi, a0.lo) != (from.hi, from.lo) && from.dim == 1.0 {
                            assert_eq!(render_rgba(&a0, 2), render_rgba(&from, 2));
                        }
                        // A copy or a paste ends at rest in the mode, from
                        // a pose a motion left halfway too (RA-006).
                        let expect = match cue {
                            Cue::Mode(m) => m.rest(),
                            _ => base.rest(),
                        };
                        assert!(
                            approx(&tl.end(), &expect),
                            "{cue:?} from {base:?}: {:?} ≠ {expect:?}",
                            tl.end()
                        );
                        assert_eq!(mode, if let Cue::Mode(m) = cue { m } else { base });
                    }
                }
            }
        }
    }

    /// The generator's own motion: every frame of all 19 timelines at 60 fps
    /// (icons/bird-ref/timelines.json).
    #[test]
    fn every_frame_matches_the_generator_motion() {
        let samples = refdata::timeline_samples();
        assert!(samples.len() > 500, "timelines.json: {}", samples.len());
        let tl = |name: &str| -> Box<dyn Fn(f64) -> Pose> {
            let at = |base: Mode, cue: Cue, reduce: bool| -> Box<dyn Fn(f64) -> Pose> {
                let t = plan(&base.rest(), base, cue, reduce).0;
                Box::new(move |ms| t.at(ms))
            };
            match name {
                "pause" => at(Mode::Run, Cue::Mode(Mode::Paused), false),
                "resume" => at(Mode::Paused, Cue::Mode(Mode::Run), false),
                "copy-1" => at(Mode::Run, Cue::Copy(1), false),
                "copy-2" => at(Mode::Run, Cue::Copy(2), false),
                "copy-3" => at(Mode::Run, Cue::Copy(3), false),
                "paste-2" => at(Mode::Run, Cue::Paste(2), false),
                "off" => at(Mode::Run, Cue::Mode(Mode::Off), false),
                "fault" => at(Mode::Run, Cue::Mode(Mode::Fault), false),
                "int-copy-1-3" => {
                    Box::new(chained(run(Cue::Copy(1)), 100.0, Mode::Run, Cue::Copy(3)))
                }
                "int-copy-pause" => Box::new(chained(
                    run(Cue::Copy(2)),
                    250.0,
                    Mode::Run,
                    Cue::Mode(Mode::Paused),
                )),
                "paste-2-paused" => at(Mode::Paused, Cue::Paste(2), false),
                "reset-fault" => at(Mode::Fault, Cue::Mode(Mode::Run), false),
                "reset-off" => at(Mode::Off, Cue::Mode(Mode::Run), false),
                "rm-copy-1" => at(Mode::Run, Cue::Copy(1), true),
                "rm-copy-3" => at(Mode::Run, Cue::Copy(3), true),
                "rm-paste-2" => at(Mode::Run, Cue::Paste(2), true),
                "rm-pause" => at(Mode::Run, Cue::Mode(Mode::Paused), true),
                "rm-off" => at(Mode::Run, Cue::Mode(Mode::Off), true),
                "rm-fault" => at(Mode::Run, Cue::Mode(Mode::Fault), true),
                other => panic!("unknown timeline {other}"),
            }
        };
        let mut names = std::collections::BTreeSet::new();
        for (name, ms, want) in &samples {
            let got = tl(name)(*ms);
            assert!(
                approx(&got, want),
                "{name} at {ms:.3} ms: {got:?} ≠ {want:?}"
            );
            names.insert(name.clone());
        }
        assert_eq!(names.len(), 19, "{names:?}");
    }

    /// No jump on interruption: the new run starts at the last frame before
    /// it exactly, and its first frame is no further than the motion's own
    /// largest frame step — where starting from rest (the bug the lab fixed)
    /// would jump more than half a unit, a pixel at 2×.
    #[test]
    fn an_interruption_starts_from_the_pose_on_screen() {
        for (first, at, base, second) in [
            (Cue::Copy(1), 100.0, Mode::Run, Cue::Copy(3)),
            (Cue::Copy(2), 250.0, Mode::Run, Cue::Mode(Mode::Paused)),
            (Cue::Paste(3), 300.0, Mode::Run, Cue::Copy(1)),
            (Cue::Mode(Mode::Off), 300.0, Mode::Off, Cue::Mode(Mode::Run)),
            (
                Cue::Mode(Mode::Paused),
                140.0,
                Mode::Paused,
                Cue::Mode(Mode::Run),
            ),
        ] {
            let a = run(first);
            let b = plan(&a.at(at), base, second, false).0;
            let mut max_step = 0.0f64;
            let mut t = 0.0;
            while t + FRAME <= a.total_ms() {
                max_step = max_step.max(dist(&a.at(t), &a.at(t + FRAME)));
                t += FRAME;
            }
            let naive = dist(
                &a.at(at),
                &plan(&base.rest(), base, second, false).0.at(0.0),
            );
            assert_eq!(dist(&a.at(at), &b.at(0.0)), 0.0, "{first:?}→{second:?}");
            assert!(dist(&a.at(at), &b.at(FRAME)) <= max_step + 1e-9);
            assert!(naive > 0.5, "the case does not tell rest from the pose");
        }
    }

    /// RA-006 (MO-1): a copy or a paste that cuts a landing short — to
    /// paused, off or fault — leaves the bird at rest in its mode, its slash
    /// or its «!» shown; and so does one that comes in the 50 ms before a
    /// mode's snap under Reduce Motion.
    #[test]
    fn a_copy_or_paste_mid_landing_still_ends_at_rest_in_the_mode() {
        for target in [Mode::Paused, Mode::Off, Mode::Fault] {
            let (landing, base) = plan(&Pose::RUN, Mode::Run, Cue::Mode(target), false);
            assert_eq!(base, target);
            for at in [30.0, 100.0, 250.0] {
                let from = landing.at(at);
                for cue in [Cue::Copy(2), Cue::Paste(2)] {
                    for reduce in [false, true] {
                        let (tl, mode) = plan(&from, base, cue, reduce);
                        assert_eq!(mode, target);
                        assert!(
                            approx(&tl.end(), &target.rest()),
                            "{cue:?} {at} ms into {target:?} (reduce {reduce}): {:?}",
                            tl.end()
                        );
                    }
                }
            }
            let (snapping, base) = plan(&Pose::RUN, Mode::Run, Cue::Mode(target), true);
            let (tl, _) = plan(&snapping.at(20.0), base, Cue::Copy(1), true);
            assert!(approx(&tl.end(), &target.rest()), "{target:?} snapping");
        }
    }

    /// Reduce Motion, and a landed bird: a copy or a paste moves nothing in
    /// space, and modes change at once at 50 ms. A pose a motion left
    /// halfway comes to rest at once at 50 ms under Reduce Motion (RA-006):
    /// a change, never a motion.
    #[test]
    fn nothing_moves_in_space_when_reduced_or_landed() {
        let mid = run(Cue::Copy(3)).at(170.0);
        for (from, base, reduce) in [
            (Pose::RUN, Mode::Run, true),
            (mid, Mode::Run, true),
            (Pose::PAUSED, Mode::Paused, false),
            (Pose::OFF, Mode::Off, false),
            (Pose::FAULT, Mode::Fault, false),
            (Pose::FAULT, Mode::Fault, true),
        ] {
            for n in 1..=3 {
                for cue in [Cue::Copy(n), Cue::Paste(n)] {
                    let (tl, _) = plan(&from, base, cue, reduce);
                    let mut ms = 0.0;
                    let mut singled = false;
                    while ms <= tl.total_ms() {
                        let v = tl.at(ms);
                        let at = if ms < 50.0 { from } else { base.rest() };
                        assert_eq!(spatial(&v), spatial(&at), "{cue:?} from {base:?} at {ms}");
                        assert_eq!((v.alpha, v.slash, v.badge), (at.alpha, at.slash, at.badge));
                        match cue {
                            Cue::Copy(_) => assert_eq!(v.lo, at.lo),
                            _ => assert_eq!(v.hi, at.hi),
                        }
                        singled |= v.dim < 0.5 && (v.hi == n || v.lo == n);
                        ms += 1.0;
                    }
                    assert!(singled, "{cue:?} from {base:?}: the tooth never showed");
                }
            }
        }
        for target in MODES {
            let (tl, _) = plan(&Pose::RUN, Mode::Run, Cue::Mode(target), true);
            assert!(
                approx(&tl.at(49.9), &Pose::RUN) && approx(&tl.at(50.0), &target.rest()),
                "{target:?}"
            );
        }
    }
}
