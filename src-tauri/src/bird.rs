//! «الطائر الحائم» — the menu-bar glyph and its motion, drawn at run time
//! (ت٩٧) from the geometry and motion of scripts/bird-geometry.mjs and
//! scripts/bird-motion.mjs, which the lab measured in the real menu bar.
//!
//! - `geom` (bird_geom.rs): `Pose` and its drawing (`render_image`, a template image).
//! - `motion` (bird_motion.rs): `plan()` builds a `Timeline` for each `Cue` from the pose on
//!   screen, and `at(ms)` gives the frame.
//!
//! In the frame loop (tray.rs): on each event `let (tl, mode) = plan(&now,
//! mode, cue, reduce)`, then every frame `now = tl.at(elapsed)` and
//! `render_image(&now, 2)`, until `elapsed >= tl.total_ms()`. An
//! interruption does not jump, because the new event starts from `now`.
//!
//! Both are checked against the generator's own output in
//! src-tauri/icons/bird-ref/ (`npm run icons` writes it).

#[path = "bird_geom.rs"]
pub mod geom;
#[path = "bird_motion.rs"]
pub mod motion;

pub use geom::{render_image, Pose};
pub use motion::{plan, Cue, Mode, Timeline};

/// Reads src-tauri/icons/bird-ref/: flat JSON objects, and resvg's renders.
#[cfg(test)]
pub(crate) mod refdata {
    use super::Pose;
    use std::path::PathBuf;

    fn dir() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("icons/bird-ref")
    }

    /// The alpha channel of a reference pose, 40 × 32, top row first.
    pub fn read_alpha(name: &str) -> Vec<u8> {
        let bytes = std::fs::read(dir().join(format!("{name}.png")))
            .unwrap_or_else(|e| panic!("{name}.png: {e}"));
        image::load_from_memory(&bytes)
            .unwrap_or_else(|e| panic!("{name}.png: {e}"))
            .to_rgba8()
            .pixels()
            .map(|p| p.0[3])
            .collect()
    }

    /// Every `{...}` in the text, as (key, value) pairs.
    fn objects(text: &str) -> Vec<Vec<(String, String)>> {
        let mut out = Vec::new();
        let mut rest = text;
        while let Some(open) = rest.find('{') {
            let close = open + rest[open..].find('}').expect("an object is closed");
            let fields = rest[open + 1..close]
                .split(',')
                .filter(|kv| !kv.trim().is_empty())
                .map(|kv| {
                    let (k, v) = kv.split_once(':').expect("a field has a value");
                    (
                        k.trim().trim_matches('"').to_string(),
                        v.trim().trim_matches('"').to_string(),
                    )
                })
                .collect();
            out.push(fields);
            rest = &rest[close + 1..];
        }
        out
    }

    fn field<'a>(fields: &'a [(String, String)], k: &str) -> &'a str {
        &fields
            .iter()
            .find(|(kk, _)| kk == k)
            .unwrap_or_else(|| panic!("no field {k}"))
            .1
    }

    fn pose(fields: &[(String, String)]) -> Pose {
        let num = |k: &str| -> f64 {
            let v = field(fields, k);
            v.parse().unwrap_or_else(|_| panic!("{k} = {v}"))
        };
        Pose {
            gap: num("gap"),
            tilt: num("tilt"),
            dx: num("dx"),
            rot: num("rot"),
            alpha: num("alpha"),
            dim: num("dim"),
            slash: num("slash"),
            badge: num("badge"),
            hi: num("hi") as u8,
            lo: num("lo") as u8,
        }
    }

    /// `poses.json`: each reference pose by name.
    pub fn poses() -> Vec<(String, Pose)> {
        let text = std::fs::read_to_string(dir().join("poses.json")).expect("poses.json");
        objects(&text)
            .iter()
            .map(|o| (field(o, "name").to_string(), pose(o)))
            .collect()
    }

    /// `timelines.json`: (timeline, ms, pose), every frame at 60 fps.
    pub fn timeline_samples() -> Vec<(String, f64, Pose)> {
        let text = std::fs::read_to_string(dir().join("timelines.json")).expect("timelines.json");
        objects(&text)
            .iter()
            .map(|o| {
                (
                    field(o, "tl").to_string(),
                    field(o, "ms").parse().expect("ms"),
                    pose(o),
                )
            })
            .collect()
    }
}
