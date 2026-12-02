//! The bird's geometry in CoreGraphics: `bird()` and `overlay()` of
//! scripts/bird-geometry.mjs, line for line, with its construction `P`
//! (W 20, k 2.6, stroke 1.9, gap 3.2, plank 18 × 2 rounded, tilt 12, bottom 15).
//!
//! It draws in the SVG's own coordinates: the axis is flipped once
//! (`translate(0, H)` then `scale(s, -s)`), then the transforms compose in the
//! order of the SVG `transform` attribute. Numbers pass through `f()` (three
//! decimals) wherever the source passes them, so paths, clips and pivots are
//! what resvg reads from the text.
//!
//! Order: the plank, then the shadda (cup, then teeth 1, 2, 3) inside a
//! transparency layer when `alpha < 1`; then the two masks (slash, badge) as
//! `DestinationOut` erasures — equal to the SVG masks here because the canvas
//! is clear under the body — and the slash and badge on top.

use core::ffi::c_void;
use std::sync::OnceLock;

use objc2_core_foundation::{CFRetained, CGAffineTransform, CGFloat, CGPoint, CGRect, CGSize};
use objc2_core_graphics::{
    CGBitmapContextCreate, CGBitmapContextCreateImage, CGBlendMode, CGColorSpace, CGContext,
    CGImage, CGImageAlphaInfo, CGImageByteOrderInfo, CGLineCap,
};

/// The frame's width in points.
pub const WIDTH_PT: usize = 20;
/// The frame's height in points.
pub const HEIGHT_PT: usize = 16;

// P in scripts/bird-geometry.mjs.
const P_W: f64 = 20.0;
const P_K: f64 = 2.6;
const P_SW: f64 = 1.9;
const P_PLANK_H: f64 = 2.0;
const P_PLANK_L: f64 = 18.0;
const P_ROUND: bool = true;
const P_BOTTOM: f64 = 15.0;

/// `BADGE`: a circle with «!» cut out, itself cut out of the bird at `cut`.
const BADGE_CX: f64 = 16.75;
const BADGE_CY: f64 = 4.0;
const BADGE_R: f64 = 3.25;
const BADGE_CUT: f64 = 4.8;

/// The slash's two ends in `overlay()`.
const SLASH: [f64; 4] = [19.3, 0.9, 0.7, 15.1];

/// The bird in one frame, with the fields of the generator's poses.
///
/// `hi`: the tooth left at full strength alone (a copy); `lo`: the tooth
/// dimmed alone (a paste without motion). Zero is «none». Teeth: 1 right,
/// 2 middle, 3 left. `dim` is the alpha of whatever dims.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Pose {
    pub gap: f64,
    pub tilt: f64,
    pub dx: f64,
    pub rot: f64,
    pub alpha: f64,
    pub dim: f64,
    pub slash: f64,
    pub badge: f64,
    pub hi: u8,
    pub lo: u8,
}

impl Pose {
    /// Hovering: capture is on.
    pub const RUN: Pose = Pose {
        gap: 3.2,
        tilt: 12.0,
        dx: 0.0,
        rot: 0.0,
        alpha: 1.0,
        dim: 1.0,
        slash: 0.0,
        badge: 0.0,
        hi: 0,
        lo: 0,
    };
    /// Landed, wings folded: paused.
    pub const PAUSED: Pose = Pose {
        gap: 0.6,
        tilt: 0.0,
        ..Pose::RUN
    };
    /// Landed, faded to 42 %, slashed: turned off.
    pub const OFF: Pose = Pose {
        alpha: 0.42,
        slash: 1.0,
        ..Pose::PAUSED
    };
    /// Landed askew (−16°) with «!»: the capture loop failed.
    pub const FAULT: Pose = Pose {
        gap: 0.9,
        rot: -16.0,
        badge: 1.0,
        ..Pose::PAUSED
    };
}

/// A frame's pixels: 8-bit RGBA, premultiplied, top row first.
#[cfg(test)]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Bitmap {
    pub width: usize,
    pub height: usize,
    pub rgba: Vec<u8>,
}

/// Draws the pose black on clear at `scale` (20 × 16 pt × scale) into pixels.
#[cfg(test)]
pub fn render_rgba(pose: &Pose, scale: usize) -> Bitmap {
    let (w, h) = dims(scale);
    let mut rgba = vec![0u8; w * h * 4];
    {
        // The context writes straight into the buffer and is dropped first.
        let ctx = bitmap_context(rgba.as_mut_ptr().cast(), w, h).expect("bitmap context");
        draw(&ctx, pose, scale as f64);
    }
    Bitmap {
        width: w,
        height: h,
        rgba,
    }
}

/// Draws the pose as an image for a template `NSImage` (black on clear,
/// 20 × 16 pt × scale). `None` only if CoreGraphics refuses a context.
pub fn render_image(pose: &Pose, scale: usize) -> Option<CFRetained<CGImage>> {
    let (w, h) = dims(scale);
    let ctx = bitmap_context(core::ptr::null_mut(), w, h)?;
    draw(&ctx, pose, scale as f64);
    CGBitmapContextCreateImage(Some(&ctx))
}

fn dims(scale: usize) -> (usize, usize) {
    let scale = scale.max(1);
    (WIDTH_PT * scale, HEIGHT_PT * scale)
}

fn bitmap_context(data: *mut c_void, w: usize, h: usize) -> Option<CFRetained<CGContext>> {
    let space = CGColorSpace::new_device_rgb()?;
    let info = CGImageAlphaInfo::PremultipliedLast.0 | CGImageByteOrderInfo::Order32Big.0;
    // SAFETY: `data` is null (CoreGraphics allocates) or a w * h * 4 buffer
    // that outlives the context.
    unsafe { CGBitmapContextCreate(data, w, h, 8, w * 4, Some(&space), info) }
}

// ───────────────────────── numbers and paths ─────────────────────────

/// `f()` in bird-geometry.mjs: `toFixed(3)`, half away from zero.
fn f(v: f64) -> f64 {
    let r = (v * 1000.0).round() / 1000.0;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

#[derive(Clone, Copy, Debug)]
enum Cmd {
    M(f64, f64),
    L(f64, f64),
    C(f64, f64, f64, f64, f64, f64),
    Z,
}

#[derive(Default)]
struct PathBuilder {
    cmds: Vec<Cmd>,
    cur: (f64, f64),
    start: (f64, f64),
}

impl PathBuilder {
    fn m(&mut self, x: f64, y: f64) {
        self.cmds.push(Cmd::M(x, y));
        self.cur = (x, y);
        self.start = (x, y);
    }
    fn l(&mut self, x: f64, y: f64) {
        self.cmds.push(Cmd::L(x, y));
        self.cur = (x, y);
    }
    fn z(&mut self) {
        self.cmds.push(Cmd::Z);
        self.cur = self.start;
    }
    /// SVG's `A`, as cubic Béziers: endpoint to centre parameterisation (SVG
    /// 1.1, appendix F.6.5), radii scaled up when too short (F.6.6), and at
    /// most a quarter turn per curve.
    #[allow(clippy::too_many_arguments)]
    fn arc(&mut self, rx: f64, ry: f64, phi_deg: f64, large: bool, sweep: bool, x2: f64, y2: f64) {
        let (x1, y1) = self.cur;
        if x1 == x2 && y1 == y2 {
            return;
        }
        let (mut rx, mut ry) = (rx.abs(), ry.abs());
        if rx == 0.0 || ry == 0.0 {
            self.l(x2, y2);
            return;
        }
        let (sin, cos) = phi_deg.to_radians().sin_cos();
        let (hx, hy) = ((x1 - x2) / 2.0, (y1 - y2) / 2.0);
        let x1p = cos * hx + sin * hy;
        let y1p = -sin * hx + cos * hy;
        let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
        if lambda > 1.0 {
            let s = lambda.sqrt();
            rx *= s;
            ry *= s;
        }
        let (rx2, ry2) = (rx * rx, ry * ry);
        let num = rx2 * ry2 - rx2 * y1p * y1p - ry2 * x1p * x1p;
        let den = rx2 * y1p * y1p + ry2 * x1p * x1p;
        let mut coef = (num / den).max(0.0).sqrt();
        if large == sweep {
            coef = -coef;
        }
        let cxp = coef * rx * y1p / ry;
        let cyp = -coef * ry * x1p / rx;
        let cx = cos * cxp - sin * cyp + (x1 + x2) / 2.0;
        let cy = sin * cxp + cos * cyp + (y1 + y2) / 2.0;
        let ang = |ux: f64, uy: f64, vx: f64, vy: f64| (ux * vy - uy * vx).atan2(ux * vx + uy * vy);
        let (ux, uy) = ((x1p - cxp) / rx, (y1p - cyp) / ry);
        let (vx, vy) = ((-x1p - cxp) / rx, (-y1p - cyp) / ry);
        let theta1 = ang(1.0, 0.0, ux, uy);
        let mut dtheta = ang(ux, uy, vx, vy);
        if !sweep && dtheta > 0.0 {
            dtheta -= std::f64::consts::TAU;
        } else if sweep && dtheta < 0.0 {
            dtheta += std::f64::consts::TAU;
        }
        let n = (dtheta.abs() / std::f64::consts::FRAC_PI_2 - 1e-9)
            .ceil()
            .max(1.0) as usize;
        let delta = dtheta / n as f64;
        let t = 4.0 / 3.0 * (delta / 4.0).tan();
        let map = |ux: f64, uy: f64| {
            (
                cx + rx * cos * ux - ry * sin * uy,
                cy + rx * sin * ux + ry * cos * uy,
            )
        };
        for i in 0..n {
            let a1 = theta1 + delta * i as f64;
            let a2 = a1 + delta;
            let (s1, c1) = a1.sin_cos();
            let (s2, c2) = a2.sin_cos();
            let p1 = map(c1 - t * s1, s1 + t * c1);
            let p2 = map(c2 + t * s2, s2 - t * c2);
            let end = if i + 1 == n { (x2, y2) } else { map(c2, s2) };
            self.cmds.push(Cmd::C(p1.0, p1.1, p2.0, p2.1, end.0, end.1));
        }
        self.cur = (x2, y2);
    }
}

/// A rectangle with `f()` values, as `R()` writes it.
#[derive(Clone, Copy, Debug)]
struct Rect {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

impl Rect {
    fn cg(self) -> CGRect {
        CGRect::new(CGPoint::new(self.x, self.y), CGSize::new(self.w, self.h))
    }
}

/// A tooth: its clip (reaching 0.25 below its base) and its lean's pivot
/// (the base of the unextended rectangle).
#[derive(Clone, Copy, Debug)]
struct Tooth {
    clip: Rect,
    bx: f64,
    by: f64,
}

/// What no pose changes, built once.
struct Geometry {
    shadda: Vec<Cmd>,
    cup: Rect,
    teeth: [Tooth; 3],
    plank: Vec<Cmd>,
    badge: Vec<Cmd>,
}

fn geometry() -> &'static Geometry {
    static G: OnceLock<Geometry> = OnceLock::new();
    G.get_or_init(build_geometry)
}

/// `shaddaD(w)`: the shadda of «المدّ» (5 × 3) in its own units, y downwards.
fn shadda_d(w: f64) -> (Vec<Cmd>, f64) {
    const TOP: f64 = 3.0;
    let pt = |x: f64, y: f64| (f(x), f(TOP - y));
    let c1 = (2.5 + w / 2.0) / 2.0;
    let ro = c1;
    let ri = c1 - w;
    let c2 = 5.0 - c1;
    let yi = ro - (ro * ro - (2.5 - c1).powi(2)).max(0.0).sqrt();
    let mut p = PathBuilder::default();
    let mv = |p: &mut PathBuilder, x: f64, y: f64| {
        let (x, y) = pt(x, y);
        p.m(x, y)
    };
    let ln = |p: &mut PathBuilder, x: f64, y: f64| {
        let (x, y) = pt(x, y);
        p.l(x, y)
    };
    // A(r, x, y, ccw): `A r r 0 0 (ccw ? 0 : 1) x y`.
    let ac = |p: &mut PathBuilder, r: f64, x: f64, y: f64, ccw: bool| {
        let (x, y) = pt(x, y);
        p.arc(f(r), f(r), 0.0, false, !ccw, x, y)
    };
    mv(&mut p, 0.0, 3.0);
    ln(&mut p, 0.0, ro);
    ac(&mut p, ro, 2.5, yi, true);
    ac(&mut p, ro, 5.0, ro, true);
    ln(&mut p, 5.0, 3.0);
    ln(&mut p, 5.0 - w, 3.0);
    ln(&mut p, 5.0 - w, ro);
    ac(&mut p, ri, c2 - ri, ro, false);
    ln(&mut p, 2.5 + w / 2.0, 2.5);
    ln(&mut p, 2.5 - w / 2.0, 2.5);
    ln(&mut p, 2.5 - w / 2.0, ro);
    ac(&mut p, ri, w, ro, false);
    ln(&mut p, w, 3.0);
    p.z();
    (p.cmds, ro)
}

/// SVG's `rect` with `rx`, by the specification's algorithm: rx and ry are
/// capped at half the side.
fn rounded_rect(x: f64, y: f64, w: f64, h: f64, rx: f64) -> Vec<Cmd> {
    let rx = rx.min(w / 2.0);
    let ry = rx.min(h / 2.0);
    let mut p = PathBuilder::default();
    if rx <= 0.0 {
        p.m(x, y);
        p.l(x + w, y);
        p.l(x + w, y + h);
        p.l(x, y + h);
        p.z();
        return p.cmds;
    }
    p.m(x + rx, y);
    p.l(x + w - rx, y);
    p.arc(rx, ry, 0.0, false, true, x + w, y + ry);
    p.l(x + w, y + h - ry);
    p.arc(rx, ry, 0.0, false, true, x + w - rx, y + h);
    p.l(x + rx, y + h);
    p.arc(rx, ry, 0.0, false, true, x, y + h - ry);
    p.l(x, y + ry);
    p.arc(rx, ry, 0.0, false, true, x + rx, y);
    p.z();
    p.cmds
}

fn build_geometry() -> Geometry {
    let k = P_K;
    let w = P_SW / k;
    let (shadda, ro) = shadda_d(w);
    let cup_top = 3.0 - ro;
    // T in bird(): [x, y, width, height] in the shadda's own units.
    let t_b = [-0.4, cup_top, 5.8, ro + 0.5];
    let t_teeth = [
        [5.0 - w - 0.05, -0.8, w + 0.1, cup_top + 0.81],
        [2.5 - w / 2.0 - 0.05, -0.8, w + 0.1, cup_top + 0.81],
        [-0.05, -0.8, w + 0.1, cup_top + 0.81],
    ];
    let rect = |r: [f64; 4], extra: f64| Rect {
        x: f(r[0]),
        y: f(r[1]),
        w: f(r[2]),
        h: f(r[3] + extra),
    };
    let teeth = t_teeth.map(|r| Tooth {
        // Each tooth reaches 0.25 below its base into the cup (no hairline);
        // its lean pivots on its own base.
        clip: rect(r, 0.25),
        bx: f(r[0] + r[2] / 2.0),
        by: f(r[1] + r[3]),
    });
    let plank_top = P_BOTTOM - P_PLANK_H;
    let px0 = (P_W - P_PLANK_L) / 2.0;
    let r = P_PLANK_H / 2.0;
    let plank = rounded_rect(
        f(px0),
        f(plank_top),
        f(P_PLANK_L),
        f(P_PLANK_H),
        f(if P_ROUND { r } else { 0.0 }),
    );
    // badgeD(): a circle of two relative arcs, then the bar of «!» and its
    // dot, filled even-odd.
    let mut b = PathBuilder::default();
    b.m(f(BADGE_CX - BADGE_R), BADGE_CY);
    let (x, y) = b.cur;
    b.arc(BADGE_R, BADGE_R, 0.0, true, false, x + f(2.0 * BADGE_R), y);
    let (x, y) = b.cur;
    b.arc(BADGE_R, BADGE_R, 0.0, true, false, x + f(-2.0 * BADGE_R), y);
    b.z();
    for (x0, y0, hh) in [(16.0, 1.5, 3.0), (16.0, 5.5, 1.5)] {
        b.m(x0, y0);
        b.l(x0 + 1.5, y0);
        b.l(x0 + 1.5, y0 + hh);
        b.l(x0, y0 + hh);
        b.z();
    }
    Geometry {
        shadda,
        cup: rect(t_b, 0.0),
        teeth,
        plank,
        badge: b.cmds,
    }
}

// ───────────────────────── drawing ─────────────────────────

fn add_cmds(c: Option<&CGContext>, cmds: &[Cmd]) {
    CGContext::begin_path(c);
    for cmd in cmds {
        match *cmd {
            Cmd::M(x, y) => CGContext::move_to_point(c, x, y),
            Cmd::L(x, y) => CGContext::add_line_to_point(c, x, y),
            Cmd::C(x1, y1, x2, y2, x, y) => CGContext::add_curve_to_point(c, x1, y1, x2, y2, x, y),
            Cmd::Z => CGContext::close_path(c),
        }
    }
}

fn concat(c: Option<&CGContext>, a: f64, b: f64, cc: f64, d: f64, tx: f64, ty: f64) {
    CGContext::concat_ctm(
        c,
        CGAffineTransform {
            a,
            b,
            c: cc,
            d,
            tx,
            ty,
        },
    );
}

fn translate(c: Option<&CGContext>, x: f64, y: f64) {
    concat(c, 1.0, 0.0, 0.0, 1.0, x, y);
}

fn set_black(c: Option<&CGContext>, alpha: CGFloat) {
    CGContext::set_rgb_fill_color(c, 0.0, 0.0, 0.0, alpha);
}

fn draw(ctx: &CGContext, v: &Pose, scale: f64) {
    let c = Some(ctx);
    let g = geometry();
    // SVG coordinates: origin top left, y downwards, one point = `scale` px.
    CGContext::translate_ctm(c, 0.0, HEIGHT_PT as f64 * scale);
    CGContext::scale_ctm(c, scale, -scale);
    CGContext::set_rgb_stroke_color(c, 0.0, 0.0, 0.0, 1.0);
    set_black(c, 1.0);

    // ── the body: bird() ──
    let group = v.alpha < 1.0;
    if group {
        // The overall alpha is the group's, not each piece's (`<g opacity>`).
        CGContext::save_g_state(c);
        CGContext::set_alpha(c, f(v.alpha));
        // SAFETY: no auxiliary dictionary.
        unsafe { CGContext::begin_transparency_layer(c, None) };
    }
    // The plank: its relative alpha is always 1 (no plankAlpha in a frame).
    add_cmds(c, &g.plank);
    CGContext::fill_path(c);

    let k = P_K;
    let plank_top = P_BOTTOM - P_PLANK_H;
    let sx = (P_W - 5.0 * k) / 2.0 + v.dx;
    let sy = plank_top - v.gap - 3.0 * k;
    CGContext::save_g_state(c);
    // translate(sx sy) scale(k) rotate(rot 2.5 3)
    translate(c, f(sx), f(sy));
    concat(c, f(k), 0.0, 0.0, f(k), 0.0, 0.0);
    if v.rot != 0.0 {
        let (s, co) = f(v.rot).to_radians().sin_cos();
        translate(c, 2.5, 3.0);
        concat(c, co, s, -s, co, 0.0, 0.0);
        translate(c, -2.5, -3.0);
    }
    // The cup, at full strength.
    part(c, &g.shadda, g.cup, 1.0);
    // op(n): `hi` keeps its tooth alone at full strength, `lo` dims its own.
    let op = |n: u8| {
        if (v.hi != 0 && n != v.hi) || (v.lo != 0 && n == v.lo) {
            v.dim
        } else {
            1.0
        }
    };
    for (i, tooth) in g.teeth.iter().enumerate() {
        let n = i as u8 + 1;
        let t = match n {
            2 => 0.0,
            1 => v.tilt,
            _ => -v.tilt,
        };
        CGContext::save_g_state(c);
        if t != 0.0 {
            // A lean by shearing about the base:
            // translate(bx by) skewX(-t) translate(-bx -by).
            translate(c, tooth.bx, tooth.by);
            concat(c, 1.0, 0.0, f(-t).to_radians().tan(), 1.0, 0.0, 0.0);
            translate(c, -tooth.bx, -tooth.by);
        }
        part(c, &g.shadda, tooth.clip, op(n));
        CGContext::restore_g_state(c);
    }
    CGContext::restore_g_state(c);
    if group {
        CGContext::end_transparency_layer(c);
        CGContext::restore_g_state(c);
    }

    // ── overlay(): the two masks, then what lies over them ──
    let slash = (v.slash > 0.01).then(|| {
        let [x0, y0, x1, y1] = SLASH;
        (
            x0,
            y0,
            f(x0 + (x1 - x0) * v.slash),
            f(y0 + (y1 - y0) * v.slash),
        )
    });
    let badge = v.badge > 0.01;
    if slash.is_some() || badge {
        CGContext::save_g_state(c);
        // An SVG mask (white minus a black shape) = erasing the body under the
        // shape, since the canvas below it is clear.
        CGContext::set_blend_mode(c, CGBlendMode::DestinationOut);
        if let Some((x0, y0, xe, ye)) = slash {
            line(c, x0, y0, xe, ye, 3.6);
        }
        if badge {
            let r = f(BADGE_CUT * v.badge);
            let rect = CGRect::new(
                CGPoint::new(BADGE_CX - r, BADGE_CY - r),
                CGSize::new(2.0 * r, 2.0 * r),
            );
            CGContext::begin_path(c);
            CGContext::add_ellipse_in_rect(c, rect);
            CGContext::fill_path(c);
        }
        CGContext::restore_g_state(c);
    }
    if let Some((x0, y0, xe, ye)) = slash {
        line(c, x0, y0, xe, ye, 1.5);
    }
    if badge {
        // The badge grows whole about its centre.
        CGContext::save_g_state(c);
        if v.badge < 1.0 {
            let b = f(v.badge);
            translate(c, BADGE_CX, BADGE_CY);
            concat(c, b, 0.0, 0.0, b, 0.0, 0.0);
            translate(c, -BADGE_CX, -BADGE_CY);
        }
        add_cmds(c, &g.badge);
        CGContext::eo_fill_path(c);
        CGContext::restore_g_state(c);
    }
}

/// `part(c, a)`: the shadda clipped to the piece's rectangle, at fill alpha
/// `a` (`fill-opacity` when `a < 1`).
fn part(c: Option<&CGContext>, shadda: &[Cmd], clip: Rect, a: f64) {
    CGContext::save_g_state(c);
    CGContext::clip_to_rect(c, clip.cg());
    set_black(c, if a < 1.0 { f(a) } else { 1.0 });
    add_cmds(c, shadda);
    CGContext::fill_path(c);
    CGContext::restore_g_state(c);
}

fn line(c: Option<&CGContext>, x0: f64, y0: f64, x1: f64, y1: f64, width: f64) {
    CGContext::set_line_width(c, width);
    CGContext::set_line_cap(c, CGLineCap::Round);
    CGContext::begin_path(c);
    CGContext::move_to_point(c, x0, y0);
    CGContext::add_line_to_point(c, x1, y1);
    CGContext::stroke_path(c);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::bird::refdata;

    /// The alpha channel of a pose at 2× against resvg's reference: (mean
    /// absolute difference, share of pixels off by more than 64, largest).
    fn compare(name: &str, pose: &Pose) -> (f64, f64, u8) {
        let cg = render_rgba(pose, 2);
        let reference = refdata::read_alpha(name);
        assert_eq!(cg.rgba.len() / 4, reference.len(), "{name}: size");
        let (mut sum, mut over, mut max) = (0u64, 0usize, 0u8);
        for (i, want) in reference.iter().enumerate() {
            let d = cg.rgba[i * 4 + 3].abs_diff(*want);
            sum += d as u64;
            max = max.max(d);
            if d > 64 {
                over += 1;
            }
        }
        let px = reference.len() as f64;
        (sum as f64 / px, over as f64 / px, max)
    }

    // The thresholds (1280 px a frame), from the lab's measurement:
    // - The whole difference is antialiasing: CoreGraphics gives analytic
    //   coverage, resvg rounds it to quarter pixels. The worst of 26 poses:
    //   mean 1.21, largest 45, no pixel over 64.
    // - The lightest break tried (teeth clipped without the 0.25, i.e. the
    //   hairline) gives mean 1.69 and two pixels over 64; a pivot 0.25 off,
    //   2.69 and 1.25 %; the lean reversed, 12.2 and 5.3 %.
    const MAX_MEAN: f64 = 1.5;
    const MAX_OVER64: f64 = 1.0 / 1280.0;

    #[test]
    fn every_reference_pose_matches_the_generator_drawing() {
        let poses = refdata::poses();
        assert_eq!(poses.len(), 26, "poses.json");
        let mut failed = Vec::new();
        for (name, pose) in &poses {
            let (mean, over, max) = compare(name, pose);
            if mean > MAX_MEAN || over > MAX_OVER64 {
                failed.push(format!(
                    "{name}: mean {mean:.3}, {:.2}% over 64, largest {max}",
                    over * 100.0
                ));
            }
        }
        assert!(
            failed.is_empty(),
            "differs from resvg:\n{}",
            failed.join("\n")
        );
    }

    #[test]
    fn the_frame_is_black_premultiplied_at_its_pixel_size() {
        let bmp = render_rgba(&Pose::OFF, 2);
        assert_eq!(
            (bmp.width, bmp.height, bmp.rgba.len()),
            (40, 32, 40 * 32 * 4)
        );
        assert!(bmp
            .rgba
            .chunks(4)
            .all(|p| p[0] == 0 && p[1] == 0 && p[2] == 0));
        assert!(
            bmp.rgba.chunks(4).any(|p| p[3] == 255),
            "the slash is opaque"
        );
        let img = render_image(&Pose::RUN, 2).expect("image");
        assert_eq!(
            (CGImage::width(Some(&img)), CGImage::height(Some(&img))),
            (40, 32)
        );
    }

    /// A frame's cost: `cargo test -- --ignored --nocapture frame_cost`.
    #[test]
    #[ignore]
    fn frame_cost() {
        let busy = Pose {
            slash: 0.5,
            badge: 0.5,
            alpha: 0.42,
            hi: 2,
            dim: 0.32,
            ..Pose::RUN
        };
        for p in [Pose::RUN, busy] {
            let _ = render_image(&p, 2);
            let n = 1000;
            let t = std::time::Instant::now();
            for _ in 0..n {
                std::hint::black_box(render_image(std::hint::black_box(&p), 2));
            }
            let per = t.elapsed().as_secs_f64() / n as f64 * 1e6;
            println!("2× frame (mean of {n}): {per:.1} µs — {p:?}");
        }
    }
}
