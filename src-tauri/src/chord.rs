//! «الوتر» (م-ر٤، المرحلة ١٣): ⌃⌥C or ⌃⌥V, then a rack's digit, copies to
//! that rack or pastes from it, nothing shown in between but the HUD's
//! prompt. Up to nine racks with two shortcuts in all.
//!
//! - **Through Carbon, not the plugin** (§٨.٤): ⌃⌥C and ⌃⌥V are the plugin's
//!   like every other shortcut, but the digits and Esc are registered by
//!   `RegisterEventHotKey` directly, from the main queue once the plugin's
//!   handler has returned — the plugin holds its lock while its handler runs,
//!   and registering through it from there would freeze the main thread.
//! - **No digit stays taken.** The layer (1–9 and Esc, bare) goes whole on
//!   the first digit, on Esc, on a rack's own shortcut, on the switcher, and
//!   at the latest when the guard fires, 1500 ms after it came (REPORT-2:
//!   the guard stays, and is tested). A key that will not let go is tried
//!   again until it does.
//! - **A tap and a hold** (قرار سلطان، المرحلة ١٣): ⌃⌥V held for 250 ms opens
//!   the switcher instead; a tap leaves the chord waiting for its digit, and
//!   if none comes the guard opens the switcher in its place, so a tap that
//!   meant the switcher still reaches it. ⌃⌥C's guard ends with nothing.

use std::time::Duration;

use crate::hotkeys::{chord_layer, Action, Backend, Registry};

/// How long the digits stay registered with none pressed (REPORT-2 §٤: kept
/// at 1500 ms; in ت-٤ it took them back in 3 of 23 chords).
pub const GUARD: Duration = Duration::from_millis(1500);
/// How long ⌃⌥V is held before the switcher opens (§٧.٢).
pub const HOLD: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Copy,
    Paste,
}

/// The chord's layer and what it waits for. Generic over where the digits
/// are registered: Carbon in the app, a fake in the tests.
pub struct Chord<B: Backend> {
    pub(crate) layer: Registry<B>,
    /// The kind waiting for its digit, and its number: a guard set for an
    /// earlier chord finds another number and leaves this one be.
    pending: Option<(Kind, u64)>,
    gen: u64,
}

impl<B: Backend> Chord<B> {
    pub fn new(backend: B) -> Self {
        Self {
            layer: Registry::new(backend),
            pending: None,
            gen: 0,
        }
    }

    /// Takes the digits and Esc and waits for one. `None` when the layer
    /// would not register: then nothing of it is left taken.
    pub fn begin(&mut self, kind: Kind) -> Option<u64> {
        self.gen += 1;
        // Already taken for a chord before it: nothing is registered twice.
        if self.layer.apply(&chord_layer()).is_err() {
            // The registry let go of what it had just taken; whatever was
            // left from before goes too.
            self.pending = None;
            let _ = self.layer.apply(&[]);
            return None;
        }
        self.pending = Some((kind, self.gen));
        Some(self.gen)
    }

    /// A digit: the layer goes first, and the kind it was waiting with is
    /// returned — `None` if no chord was waiting.
    pub fn digit(&mut self) -> Option<Kind> {
        self.end()
    }

    /// Esc, a rack's own shortcut, or the switcher: the chord ends with
    /// nothing done.
    pub fn end(&mut self) -> Option<Kind> {
        let kind = self.pending.take().map(|(kind, _)| kind);
        // Unregistering only: it cannot be refused. A key that will not let
        // go stays an orphan, counted by `taken`, and is tried again.
        let _ = self.layer.apply(&[]);
        kind
    }

    /// The guard of chord `gen`: ends it if it is still the one waiting.
    pub fn expire(&mut self, gen: u64) -> Option<Kind> {
        if self.is_current(gen) {
            self.end()
        } else {
            None
        }
    }

    pub fn pending(&self) -> Option<Kind> {
        self.pending.map(|(kind, _)| kind)
    }

    /// Whether chord `gen` is the one waiting.
    pub fn is_current(&self, gen: u64) -> bool {
        self.pending.is_some_and(|(_, current)| current == gen)
    }

    /// Bare keys still taken from every app: none outside a chord, unless
    /// one would not let go — and then it is tried again (`retry`).
    pub fn taken(&self) -> usize {
        self.layer.live().len() + self.layer.orphans().len()
    }

    /// Another try at letting go what would not go.
    pub fn retry(&mut self) {
        let wanted = if self.pending.is_some() {
            chord_layer()
        } else {
            Vec::new()
        };
        let _ = self.layer.apply(&wanted);
    }
}

/// Whether ⌃⌥V still held at `HOLD` means the switcher: ⌃, ⌥ and V all
/// still down. A tap whose ⌃⌥ come up a little late stays a chord.
pub fn wants_switcher(ctrl_opt: bool, v: bool) -> bool {
    ctrl_opt && v
}

// ─── From a shortcut to what it does ─────────────────────────────────────────

/// Where a press of one of رفّ's shortcuts goes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Route {
    Panel,
    Rack {
        paste: bool,
        n: u8,
    },
    Start(Kind),
    /// The switcher is open: a rack's shortcut picks its card.
    Pick(u8),
    /// The switcher is open: ⌃⌥V again is «V for the next».
    Next,
    Ignore,
}

/// What a press of `action` does: with the switcher open, a rack's shortcut
/// picks its card and ⌃⌥V moves on; a held key's repeat does nothing.
pub fn route(action: Action, switcher_open: bool, repeat: bool) -> Route {
    match action {
        Action::Panel => Route::Panel,
        Action::Paste(n) | Action::Copy(n) if switcher_open => Route::Pick(n),
        Action::Paste(n) => Route::Rack { paste: true, n },
        Action::Copy(n) => Route::Rack { paste: false, n },
        Action::ChordPaste if repeat => Route::Ignore,
        Action::ChordPaste if switcher_open => Route::Next,
        Action::ChordPaste => Route::Start(Kind::Paste),
        Action::ChordCopy if repeat || switcher_open => Route::Ignore,
        Action::ChordCopy => Route::Start(Kind::Copy),
        Action::ChordDigit(_) | Action::ChordCancel => Route::Ignore,
    }
}

// ─── In the app ──────────────────────────────────────────────────────────────

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;

use crate::hotkeys::Layer;

static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
/// ⌃⌥V's key is down: a press before its release is the key's repeat.
static V_DOWN: AtomicBool = AtomicBool::new(false);
/// Whether Carbon took the layer's handler: asked again until it does.
static HANDLER: AtomicBool = AtomicBool::new(false);

thread_local! {
    /// On the main thread alone, where Carbon registers and calls back.
    static CHORD: RefCell<Chord<Layer>> = RefCell::new(Chord::new(Layer::default()));
}

/// The chord, if it is not in use further up this same call.
fn with_chord<T>(f: impl FnOnce(&mut Chord<Layer>) -> T) -> Option<T> {
    CHORD.with(|chord| chord.try_borrow_mut().ok().map(|mut chord| f(&mut chord)))
}

/// Once, at launch.
pub fn init(app: &tauri::AppHandle) {
    let _ = APP.set(app.clone());
}

/// ⌃⌥V pressed (`true`) or let go: whether this press is the key's repeat.
pub fn note_v(pressed: bool) -> bool {
    if pressed {
        V_DOWN.swap(true, Ordering::SeqCst)
    } else {
        V_DOWN.store(false, Ordering::SeqCst);
        false
    }
}

/// Whether V itself is still down (its virtual key, 9).
fn v_held() -> bool {
    use objc2_core_graphics::{CGEventSource, CGEventSourceStateID};
    CGEventSource::key_state(CGEventSourceStateID::HIDSystemState, crate::macos::KEY_V)
}

/// Whether ⌃ and ⌥ are both still down, and whether ⇧ is.
pub fn modifiers() -> (bool, bool) {
    use objc2_core_graphics::{CGEventFlags, CGEventSource, CGEventSourceStateID};
    let flags = CGEventSource::flags_state(CGEventSourceStateID::HIDSystemState);
    (
        flags.contains(CGEventFlags::MaskControl) && flags.contains(CGEventFlags::MaskAlternate),
        flags.contains(CGEventFlags::MaskShift),
    )
}

/// `work` on the main queue after `delay`, or `false` with no thread to
/// time it.
fn after(delay: Duration, work: impl FnOnce() + Send + 'static) -> bool {
    std::thread::Builder::new()
        .name("rack-chord".into())
        .spawn(move || {
            std::thread::sleep(delay);
            crate::macos::dispatch_to_main(work);
        })
        .is_ok()
}

/// ⌃⌥C or ⌃⌥V pressed (from the plugin's handler, inside its lock): the
/// layer is registered on the next turn of the main queue.
pub fn start(kind: Kind) {
    crate::macos::dispatch_to_main(move || begin_now(kind));
}

fn begin_now(kind: Kind) {
    let Some(app) = APP.get() else {
        return;
    };
    // After the plugin's own: Carbon asks the last one installed first.
    if !HANDLER.load(Ordering::SeqCst) && crate::hotkeys::install_layer_handler(on_layer_key) {
        HANDLER.store(true, Ordering::SeqCst);
    }
    let began = if HANDLER.load(Ordering::SeqCst) {
        with_chord(|chord| chord.begin(kind)).flatten()
    } else {
        None
    };
    let Some(gen) = began else {
        // The digits could not be taken. ⌃⌥V still reaches the racks: the
        // switcher reads its keys itself (review ٥).
        if kind == Kind::Paste {
            crate::switcher::open(app, crate::switcher::Mode::Sticky);
        } else {
            crate::hud::chord_failed(app);
        }
        return;
    };
    // No guard, no chord: the digits are never taken without one.
    if !after(GUARD, move || on_guard(gen)) {
        with_chord(|chord| chord.end());
        settle(0);
        return;
    }
    crate::hud::chord_prompt(app, kind == Kind::Paste);
    if kind == Kind::Paste {
        after(HOLD, move || on_hold(gen));
    }
}

/// One of the layer's keys, from Carbon on the main thread.
fn on_layer_key(id: u32) {
    let Some(app) = APP.get() else {
        return;
    };
    let action = with_chord(|chord| chord.layer.backend.combo_for(id))
        .flatten()
        .and_then(|combo| {
            chord_layer()
                .into_iter()
                .find(|(_, key)| *key == combo)
                .map(|(action, _)| action)
        });
    match action {
        Some(Action::ChordDigit(n)) => {
            // The layer goes before the engine is handed the work.
            if let Some(Some(kind)) = with_chord(|chord| chord.digit()) {
                settle(0);
                crate::hud::chord_prompt_done(app);
                let key = crate::hotkeys::key_code_of(&n.to_string());
                crate::rack_session::start(kind == Kind::Paste, n, key);
            }
        }
        Some(Action::ChordCancel) => {
            if let Some(Some(_)) = with_chord(|chord| chord.end()) {
                settle(0);
                crate::hud::chord_prompt_done(app);
                crate::macos::announce(crate::i18n::t("hud.chord.cancelled"), false);
            }
        }
        _ => {}
    }
}

/// The guard: the digits go back. A tap of ⌃⌥V that chose no rack opens
/// the switcher in its place (قرار سلطان، المرحلة ١٣).
fn on_guard(gen: u64) {
    let Some(app) = APP.get() else {
        return;
    };
    if let Some(Some(kind)) = with_chord(|chord| chord.expire(gen)) {
        settle(0);
        crate::hud::chord_prompt_done(app);
        if kind == Kind::Paste {
            crate::switcher::open(app, crate::switcher::Mode::Sticky);
        }
    }
}

/// ⌃⌥V still held a quarter of a second on: the switcher, not the chord.
fn on_hold(gen: u64) {
    let Some(app) = APP.get() else {
        return;
    };
    let waiting = with_chord(|chord| chord.is_current(gen) && chord.pending() == Some(Kind::Paste))
        .unwrap_or(false);
    if waiting && wants_switcher(modifiers().0, v_held()) {
        with_chord(|chord| chord.end());
        settle(0);
        crate::hud::chord_prompt_done(app);
        crate::switcher::open(app, crate::switcher::Mode::Held);
    }
}

/// A rack's own shortcut while a chord waits: the chord ends first.
pub fn interrupt() {
    crate::macos::dispatch_to_main(|| {
        if let Some(Some(_)) = with_chord(|chord| chord.end()) {
            settle(0);
            if let Some(app) = APP.get() {
                crate::hud::chord_prompt_done(app);
            }
        }
    });
}

/// A key that would not let go is tried again every 100 ms, a few seconds
/// at most; the log says if one is still taken after that.
fn settle(tries: u32) {
    // A chord begun since holds the layer on purpose; its own end settles
    // again (review ٨).
    if with_chord(|chord| chord.pending().is_some()).unwrap_or(true) {
        return;
    }
    let taken = with_chord(|chord| {
        chord.retry();
        chord.taken()
    })
    .unwrap_or(0);
    if taken == 0 {
        return;
    }
    if tries >= 30 {
        eprintln!("raff: {taken} of the chord's keys would not let go");
        return;
    }
    after(Duration::from_millis(100), move || settle(tries + 1));
}

/// At quit: nothing of the layer is left. Main thread.
pub fn release_all() {
    with_chord(|chord| chord.end());
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hotkeys::{Combo, Mods};

    #[derive(Default)]
    struct Fake {
        held: Vec<Combo>,
        fail: Vec<Combo>,
        stuck: Vec<Combo>,
    }

    impl Backend for Fake {
        fn register(&mut self, combo: &Combo) -> Result<(), String> {
            if self.fail.contains(combo) || self.held.contains(combo) {
                return Err("taken".into());
            }
            self.held.push(combo.clone());
            Ok(())
        }
        fn unregister(&mut self, combo: &Combo) -> Result<(), String> {
            if self.stuck.contains(combo) {
                return Err("busy".into());
            }
            self.held.retain(|c| c != combo);
            Ok(())
        }
        fn trial(&mut self, _: &Combo) -> Result<(), i32> {
            Ok(())
        }
    }

    fn bare(key: &str) -> Combo {
        Combo::new(Mods::NONE, key)
    }

    #[test]
    fn the_guard_is_a_second_and_a_half_and_the_hold_a_quarter() {
        assert_eq!(GUARD, Duration::from_millis(1500));
        assert_eq!(HOLD, Duration::from_millis(250));
    }

    #[test]
    fn a_digit_takes_the_layer_away_before_anything_runs() {
        let mut chord = Chord::new(Fake::default());
        assert!(chord.begin(Kind::Paste).is_some());
        assert_eq!(chord.taken(), 10, "1–9 and Esc");
        for key in ["1", "5", "9", "escape"] {
            assert!(chord.layer.backend.held.contains(&bare(key)), "{key}");
        }
        assert_eq!(chord.digit(), Some(Kind::Paste));
        assert_eq!(chord.taken(), 0);
        assert!(chord.layer.backend.held.is_empty(), "no digit stays taken");
        assert_eq!(chord.digit(), None, "the chord is over");
    }

    #[test]
    fn esc_ends_it_with_nothing_done() {
        let mut chord = Chord::new(Fake::default());
        chord.begin(Kind::Copy).unwrap();
        assert_eq!(chord.pending(), Some(Kind::Copy));
        assert_eq!(chord.end(), Some(Kind::Copy));
        assert_eq!(chord.pending(), None);
        assert!(chord.layer.backend.held.is_empty());
        assert_eq!(chord.end(), None);
    }

    /// A guard set for an earlier chord finds another number: a second
    /// ⌃⌥V within the first's second and a half gets a whole guard of its
    /// own.
    #[test]
    fn the_guard_ends_only_its_own_chord() {
        let mut chord = Chord::new(Fake::default());
        let first = chord.begin(Kind::Paste).unwrap();
        let second = chord.begin(Kind::Copy).unwrap();
        assert_ne!(first, second);
        assert_eq!(chord.taken(), 10, "the layer is not taken twice");
        assert_eq!(chord.expire(first), None);
        assert!(chord.is_current(second));
        assert!(!chord.is_current(first));
        assert_eq!(chord.pending(), Some(Kind::Copy));
        assert_eq!(chord.expire(second), Some(Kind::Copy));
        assert_eq!(chord.taken(), 0);
        assert_eq!(chord.expire(second), None, "once");
    }

    #[test]
    fn a_layer_that_will_not_register_leaves_nothing_taken() {
        let mut chord = Chord::new(Fake {
            fail: vec![bare("5")],
            ..Fake::default()
        });
        assert_eq!(chord.begin(Kind::Paste), None);
        assert_eq!(chord.pending(), None);
        assert_eq!(chord.taken(), 0);
        assert!(chord.layer.backend.held.is_empty(), "1–4 let go again");
    }

    /// A key that will not let go is still counted, and goes on the next
    /// try — the guard of «no digit stays taken».
    #[test]
    fn a_key_that_will_not_let_go_is_tried_again() {
        let mut chord = Chord::new(Fake::default());
        chord.begin(Kind::Paste).unwrap();
        chord.layer.backend.stuck.push(bare("3"));
        chord.digit();
        assert_eq!(chord.taken(), 1, "3 is still held");
        chord.retry();
        assert_eq!(chord.taken(), 1, "still stuck");
        chord.layer.backend.stuck.clear();
        chord.retry();
        assert_eq!(chord.taken(), 0);
        assert!(chord.layer.backend.held.is_empty());
    }

    /// Whatever the order of presses, guards and Esc, no bare key is left
    /// taken once no chord waits.
    #[test]
    fn no_digit_stays_taken_whatever_the_order() {
        let mut chord = Chord::new(Fake::default());
        let mut seed = 0x2545_f491_u64;
        let mut gens = Vec::new();
        for _ in 0..2000 {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            match seed % 5 {
                0 => gens.extend(chord.begin(Kind::Paste)),
                1 => gens.extend(chord.begin(Kind::Copy)),
                2 => {
                    chord.digit();
                }
                3 => {
                    chord.end();
                }
                _ => {
                    if let Some(gen) = gens.get((seed as usize / 5) % gens.len().max(1)) {
                        chord.expire(*gen);
                    }
                }
            }
            if chord.pending().is_none() {
                assert_eq!(chord.taken(), 0);
                assert!(chord.layer.backend.held.is_empty());
            } else {
                assert_eq!(chord.taken(), 10);
            }
        }
    }

    /// Review ١: the hold is of ⌃⌥V, not of ⌃⌥ alone — a tap whose ⌃⌥ come
    /// up late is still a chord, and its digit still reaches the chord.
    #[test]
    fn the_switcher_wants_all_three_keys_still_down() {
        assert!(wants_switcher(true, true));
        assert!(!wants_switcher(true, false), "V let go: a chord");
        assert!(!wants_switcher(false, true));
        assert!(!wants_switcher(false, false));
    }

    #[test]
    fn a_press_goes_where_the_switcher_says() {
        use Route::*;
        // The switcher closed.
        assert_eq!(route(Action::Panel, false, false), Panel);
        assert_eq!(
            route(Action::Paste(2), false, false),
            Rack { paste: true, n: 2 }
        );
        assert_eq!(
            route(Action::Copy(3), false, false),
            Rack { paste: false, n: 3 }
        );
        assert_eq!(route(Action::ChordPaste, false, false), Start(Kind::Paste));
        assert_eq!(route(Action::ChordCopy, false, false), Start(Kind::Copy));
        // A key held down: its repeat does nothing.
        assert_eq!(route(Action::ChordPaste, false, true), Ignore);
        assert_eq!(route(Action::ChordPaste, true, true), Ignore);
        // The switcher open: a rack's shortcut picks, ⌃⌥V moves on.
        assert_eq!(route(Action::Paste(2), true, false), Pick(2));
        assert_eq!(route(Action::Copy(2), true, false), Pick(2));
        assert_eq!(route(Action::ChordPaste, true, false), Next);
        assert_eq!(route(Action::ChordCopy, true, false), Ignore);
        assert_eq!(route(Action::Panel, true, false), Panel);
        // The layer's keys come through Carbon, never through here.
        assert_eq!(route(Action::ChordDigit(1), false, false), Ignore);
        assert_eq!(route(Action::ChordCancel, true, false), Ignore);
    }
}
