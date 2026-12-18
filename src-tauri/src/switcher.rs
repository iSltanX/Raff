//! «مبدّل الرفوف» (م-ر٤، المرحلة ١٣، §٧.٢): ⌘Tab for the racks. ⌃⌥V held
//! for 250 ms opens it in the middle of the screen; so does a tap whose
//! chord ran out with no digit (`chord.rs`).
//!
//! - **Nothing chosen at first** (قرار سلطان): in ت-٣ a release that pasted
//!   surprised him into the wrong rack. So it opens with no rack chosen, the
//!   first V chooses the first rack that holds something, and a release with
//!   nothing chosen pastes nothing. «V للتنقّل» is written on it.
//! - **Held or left open.** Held, letting go of ⌃⌥ pastes the rack chosen,
//!   as plain text with ⇧. Opened by the chord's guard, the keys are already
//!   up: a digit or V chooses, Return pastes, Esc closes.
//! - It skips the empty racks, does nothing on a key's repeat, says what it
//!   shows to VoiceOver on opening and on every change, and dims nothing.
//! - A non-activating panel that takes the key, like the panel: the app in
//!   front keeps its window active, and is the one pasted into.

/// Held: ⌃⌥ are still down, and letting go pastes. Sticky: opened after the
/// chord's guard, with the keys up.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    Held,
    Sticky,
}

/// One rack as the switcher weighs it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Card {
    pub n: u8,
    /// What the rack is called (3.2): «2 · الردود», or its number.
    pub label: String,
    pub filled: bool,
    /// What VoiceOver says of its content (40 characters, `GLIMPSE`).
    pub glimpse: String,
}

/// What a key did, for the window and VoiceOver.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Said, with nothing chosen: the opening, or an empty rack's digit.
    Say(String),
    /// Rack `n` chosen, and what VoiceOver says of it.
    Chosen(u8, String),
    /// Closed to paste rack `n`.
    Paste {
        n: u8,
        plain: bool,
    },
    /// Closed with nothing pasted.
    Closed(String),
    Nothing,
}

#[derive(Clone, Debug)]
struct Open {
    mode: Mode,
    cards: Vec<Card>,
    chosen: Option<u8>,
    name_only: bool,
}

/// The switcher's state, apart from its window.
#[derive(Clone, Debug, Default)]
pub struct Machine {
    open: Option<Open>,
}

impl Open {
    fn filled(&self) -> Vec<u8> {
        self.cards
            .iter()
            .filter(|c| c.filled)
            .map(|c| c.n)
            .collect()
    }

    /// «الرفّ ٢، أول المحتوى، ١ من ٣», as the prototype said it.
    fn line(&self, n: u8) -> String {
        use crate::i18n::tf;
        let filled = self.filled();
        let place = filled.iter().position(|m| *m == n).unwrap_or(0) + 1;
        let position = tf(
            "switcher.position",
            &[("place", &place), ("total", &filled.len())],
        );
        let card = self.cards.iter().find(|c| c.n == n);
        let glimpse = card.map(|c| c.glimpse.as_str()).unwrap_or("");
        let label = card.map_or_else(|| n.to_string(), |c| c.label.clone());
        if self.name_only || glimpse.is_empty() {
            tf("switcher.line", &[("n", &label), ("position", &position)])
        } else {
            tf(
                "switcher.line_glimpse",
                &[
                    ("n", &label),
                    ("glimpse", &glimpse),
                    ("position", &position),
                ],
            )
        }
    }

    fn choose(&mut self, n: u8) -> Outcome {
        self.chosen = Some(n);
        Outcome::Chosen(n, self.line(n))
    }

    /// The filled rack `step` places from the one chosen, round again; the
    /// first (or last) when none is chosen yet.
    fn step(&mut self, forward: bool) -> Outcome {
        let filled = self.filled();
        if filled.is_empty() {
            return Outcome::Nothing;
        }
        let len = filled.len();
        let at = match self
            .chosen
            .and_then(|n| filled.iter().position(|m| *m == n))
        {
            None if forward => 0,
            None => len - 1,
            Some(i) if forward => (i + 1) % len,
            Some(i) => (i + len - 1) % len,
        };
        self.choose(filled[at])
    }
}

/// What a switcher dismissed without a paste says.
fn closed() -> String {
    crate::i18n::t("switcher.cancelled").into()
}

impl Machine {
    /// Opens on `cards`, nothing chosen. `Nothing` when no rack holds
    /// anything: there is nothing to switch between.
    pub fn open(&mut self, mode: Mode, cards: Vec<Card>, name_only: bool) -> Outcome {
        if !cards.iter().any(|c| c.filled) {
            self.open = None;
            return Outcome::Nothing;
        }
        self.open = Some(Open {
            mode,
            cards,
            chosen: None,
            name_only,
        });
        Outcome::Say(
            crate::i18n::t(match mode {
                Mode::Held => "switcher.open.held",
                Mode::Sticky => "switcher.open.sticky",
            })
            .into(),
        )
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn is_open(&self) -> bool {
        self.open.is_some()
    }

    pub fn mode(&self) -> Option<Mode> {
        self.open.as_ref().map(|o| o.mode)
    }

    pub fn chosen(&self) -> Option<u8> {
        self.open.as_ref().and_then(|o| o.chosen)
    }

    /// V: the first rack that holds something, then the next, round again.
    pub fn next(&mut self) -> Outcome {
        self.open
            .as_mut()
            .map_or(Outcome::Nothing, |o| o.step(true))
    }

    /// Back one: the arrow away from V's way.
    pub fn previous(&mut self) -> Outcome {
        self.open
            .as_mut()
            .map_or(Outcome::Nothing, |o| o.step(false))
    }

    /// A rack's digit: chosen if it holds something.
    pub fn pick(&mut self, n: u8) -> Outcome {
        let Some(open) = self.open.as_mut() else {
            return Outcome::Nothing;
        };
        match open.cards.iter().find(|c| c.n == n) {
            Some(card) if card.filled => open.choose(n),
            Some(card) => Outcome::Say(crate::i18n::tf(
                "switcher.empty_rack",
                &[("n", &card.label)],
            )),
            None => Outcome::Nothing,
        }
    }

    /// ⌃⌥ let go, held: the rack chosen is pasted, or nothing.
    pub fn release(&mut self, plain: bool) -> Outcome {
        if self.mode() != Some(Mode::Held) {
            return Outcome::Nothing;
        }
        match self.open.take().and_then(|o| o.chosen) {
            Some(n) => Outcome::Paste { n, plain },
            None => Outcome::Closed(closed()),
        }
    }

    /// Return: the rack chosen is pasted; with none chosen, nothing yet.
    pub fn confirm(&mut self, plain: bool) -> Outcome {
        match self.chosen() {
            Some(n) => {
                self.open = None;
                Outcome::Paste { n, plain }
            }
            None => Outcome::Nothing,
        }
    }

    /// Esc, or the key gone elsewhere.
    pub fn cancel(&mut self) -> Outcome {
        match self.open.take() {
            Some(_) => Outcome::Closed(closed()),
            None => Outcome::Nothing,
        }
    }
}

// ─── In the app ──────────────────────────────────────────────────────────────

use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock};
use std::time::Duration;

use objc2::msg_send;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_nspanel::{panel_delegate, ManagerExt, WebviewWindowExt};

use crate::macos::FrontApp;
use crate::racks::{RackItemView, RackView};

pub const SWITCHER_LABEL: &str = "switcher";
/// A card, as in the prototype (REPORT-2: 144 × 89 held three lines and the
/// source no more).
pub const CARD_WIDTH: f64 = 172.0;
pub const CARD_HEIGHT: f64 = 112.0;
const GAP: f64 = 12.0;
const PADDING: f64 = 16.0;
/// The line of keys under the cards.
const HINT: f64 = 36.0;
const PER_ROW: usize = 5;
/// NSWindowStyleMaskNonActivatingPanel: the key without the app's activation.
const NON_ACTIVATING: i32 = 1 << 7;
/// With the HUD, above the panel (25).
const LEVEL: i32 = 26;
/// A key the page has no name for: a page and this file out of step.
const UNKNOWN_KEY: &str = "raff/switcher-key";
/// How often a held switcher looks whether ⌃⌥ were let go.
const POLL: Duration = Duration::from_millis(10);
/// Left open with no key pressed this long, it closes: a switcher that never
/// got the key would otherwise wait with no way to Esc (review ٦).
pub const STICKY_IDLE: Duration = Duration::from_secs(30);

static APP: OnceLock<AppHandle> = OnceLock::new();
static MACHINE: Mutex<Machine> = Mutex::new(Machine { open: None });
/// Read by the shortcuts' handler and the key guard, from any thread.
static OPEN: AtomicBool = AtomicBool::new(false);
/// The switcher's own NSWindow: the one RawNSPanel besides the panel that
/// may take the key, and only while open (`panel::guard_key_status`).
static WINDOW: AtomicPtr<AnyObject> = AtomicPtr::new(std::ptr::null_mut());
/// Each opening's number: a release watch from an earlier one stops.
static TURN: AtomicU64 = AtomicU64::new(0);
/// Keys answered since it opened: the idle watch of one left open.
static ACTIVITY: AtomicU64 = AtomicU64::new(0);
/// The app in front when it opened: the one pasted into.
static TARGET: Mutex<Option<FrontApp>> = Mutex::new(None);

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn on_main(work: impl FnOnce() + Send + 'static) {
    if crate::macos::is_main_thread() {
        work();
    } else {
        crate::macos::dispatch_to_main(work);
    }
}

pub fn is_open() -> bool {
    OPEN.load(Ordering::SeqCst)
}

/// Whether `window` is the switcher's, and it is open: it may take the key.
pub fn takes_key(window: &AnyObject) -> bool {
    is_open() && std::ptr::eq(window, WINDOW.load(Ordering::Acquire))
}

/// What the page draws.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Shown {
    open: bool,
    mode: &'static str,
    chosen: Option<u8>,
    racks: Vec<RackView>,
}

/// To the switcher's window alone: what the racks hold reaches no other.
fn send(app: &AppHandle, shown: Shown) {
    if let Ok(payload) = serde_json::to_value(shown) {
        let _ = app.emit_to(SWITCHER_LABEL, "raff://switcher", payload);
    }
}

fn mode_name(mode: Mode) -> &'static str {
    match mode {
        Mode::Held => "held",
        Mode::Sticky => "sticky",
    }
}

/// The switcher's frame for `count` racks, centred on `screen` (points,
/// bottom-left origin): five cards to a row.
pub fn frame_for(count: usize, screen: NSRect) -> NSRect {
    let cols = count.clamp(1, PER_ROW);
    let rows = count.max(1).div_ceil(PER_ROW);
    let (cols, rows) = (cols as f64, rows as f64);
    let width = cols * CARD_WIDTH + (cols - 1.0) * GAP + 2.0 * PADDING;
    let height = rows * CARD_HEIGHT + (rows - 1.0) * GAP + 2.0 * PADDING + HINT;
    let x = screen.origin.x + (screen.size.width - width) / 2.0;
    let y = screen.origin.y + (screen.size.height - height) / 2.0;
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

/// What VoiceOver says of a card: the first 40 characters on one line, or
/// that it is a picture.
fn glimpse(item: &RackItemView) -> String {
    if item.has_image {
        return crate::i18n::t("hud.image").into();
    }
    let line: String = item.text.split_whitespace().collect::<Vec<_>>().join(" ");
    let max = crate::rack_session::GLIMPSE;
    let mut out: String = line.chars().take(max).collect();
    if line.chars().count() > max {
        out.push('…');
    }
    out
}

fn card(view: &RackView) -> Card {
    let locked = view.kind == crate::storage::RackKind::Locked;
    Card {
        n: view.n,
        label: crate::rack_queue::label_text(view.n, view.name.as_deref(), view.symbol.as_deref()),
        filled: view.item.is_some(),
        // A locked rack is said as one, never by what it holds.
        glimpse: match &view.item {
            Some(_) if locked => crate::racks::locked_said().into(),
            Some(item) => glimpse(item),
            None => String::new(),
        },
    }
}

/// The card VoiceOver is told about: while presenting (5.1) the rack is its
/// number and its content is not said. A locked one holds nothing to hide.
fn card_for(view: &RackView, presenting: bool) -> Card {
    let mut card = card(view);
    if presenting {
        card.label = view.n.to_string();
        if view.kind != crate::storage::RackKind::Locked {
            card.glimpse = crate::presentation::redact(&card.glimpse);
        }
    }
    card
}

/// The racks in use now, the count, and «اسم الرفّ وحده».
fn racks_now(app: &AppHandle) -> Option<(Vec<RackView>, u8, bool)> {
    let state = app.state::<crate::AppState>();
    let (enabled, count, name_only) = {
        let store = crate::lock_store(&state.store);
        let racks = &store.settings.racks;
        (racks.enabled, racks.count, racks.announce_name_only)
    };
    enabled.then(|| (state.racks.views(count), count, name_only))
}

/// Makes the switcher's window, hidden, once at launch.
pub fn init(app: &AppHandle) {
    let _ = APP.set(app.clone());
    let size = frame_for(
        3,
        NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(0.0, 0.0)),
    )
    .size;
    let built =
        WebviewWindowBuilder::new(app, SWITCHER_LABEL, WebviewUrl::App("switcher.html".into()))
            .title(crate::i18n::window_title(SWITCHER_LABEL))
            .inner_size(size.width, size.height)
            .resizable(false)
            .maximizable(false)
            .minimizable(false)
            .closable(false)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .visible(false)
            .focused(false)
            .always_on_top(true)
            .skip_taskbar(true)
            .build();
    let window = match built {
        Ok(window) => window,
        Err(err) => {
            eprintln!("raff: the racks' switcher could not be made: {err}");
            return;
        }
    };
    let panel = match window.to_panel() {
        Ok(panel) => panel,
        Err(err) => {
            eprintln!("raff: the racks' switcher could not become a panel: {err}");
            return;
        }
    };
    panel.set_level(LEVEL);
    panel.set_style_mask(NON_ACTIVATING);
    if let Ok(ns) = window.ns_window() {
        WINDOW.store(ns as *mut AnyObject, Ordering::Release);
        use objc2_app_kit::NSWindowCollectionBehavior as Behaviour;
        let behaviour = Behaviour::CanJoinAllSpaces
            | Behaviour::FullScreenAuxiliary
            | Behaviour::Stationary
            | Behaviour::IgnoresCycle;
        // SAFETY: the switcher's live NSWindow, on the main thread (`setup`).
        unsafe {
            let _: () = msg_send![&*(ns as *mut AnyObject), setCollectionBehavior: behaviour];
        }
    }
    panel.set_hides_on_deactivate(false);
    watch_resign(app, &panel);
    panel.set_ignore_mouse_events(true);
    panel.set_alpha_value(0.0);
    panel.order_front_regardless();
}

/// The key gone elsewhere — a click in another app — closes it unpasted.
/// The delegate macro is tauri-nspanel's, written for the deprecated
/// `cocoa` and `objc` crates: their warnings are its, as at the panel's own
/// (`panel.rs`).
#[allow(deprecated, unexpected_cfgs)]
fn watch_resign(app: &AppHandle, panel: &tauri_nspanel::raw_nspanel::RawNSPanel) {
    let delegate = panel_delegate!(RaffSwitcherDelegate {
        window_did_resign_key
    });
    let handle = app.clone();
    delegate.set_listener(Box::new(move |name: String| {
        if name == "window_did_resign_key" && is_open() {
            let outcome = lock(&MACHINE).cancel();
            act(&handle, outcome);
        }
    }));
    panel.set_delegate(delegate);
}

/// Opens the switcher over the app in front. Main thread. With every rack
/// empty it does not open, and the HUD says how to fill one.
pub fn open(app: &AppHandle, mode: Mode) {
    let Some((views, count, name_only)) = racks_now(app) else {
        return;
    };
    let presenting = crate::presentation::active();
    let cards = views
        .iter()
        .map(|view| card_for(view, presenting))
        .collect();
    let Outcome::Say(text) = lock(&MACHINE).open(mode, cards, name_only) else {
        crate::hud::racks_empty(app);
        return;
    };
    *lock(&TARGET) = Some(crate::macos::frontmost_app());
    OPEN.store(true, Ordering::SeqCst);
    let turn = TURN.fetch_add(1, Ordering::SeqCst) + 1;
    send(
        app,
        Shown {
            open: true,
            mode: mode_name(mode),
            chosen: None,
            racks: views,
        },
    );
    present(app, usize::from(count));
    crate::macos::announce(&text, false);
    let watched = match mode {
        Mode::Held => watch_release(turn),
        Mode::Sticky => watch_idle(turn),
    };
    if !watched {
        // No thread to watch it: closed, not left waiting.
        let outcome = lock(&MACHINE).cancel();
        act(app, outcome);
    }
}

/// Held: a look every 10 ms whether ⌃ or ⌥ was let go, then the release,
/// with ⇧ as it is at that moment.
fn watch_release(turn: u64) -> bool {
    std::thread::Builder::new()
        .name("rack-switcher".into())
        .spawn(move || loop {
            std::thread::sleep(POLL);
            if TURN.load(Ordering::SeqCst) != turn || !is_open() {
                return;
            }
            let (held, shift) = crate::chord::modifiers();
            if !held {
                crate::macos::dispatch_to_main(move || {
                    if TURN.load(Ordering::SeqCst) == turn {
                        let outcome = lock(&MACHINE).release(shift);
                        if let Some(app) = APP.get() {
                            act(app, outcome);
                        }
                    }
                });
                return;
            }
        })
        .is_ok()
}

/// Left open: closed once `STICKY_IDLE` passes with no key answered.
fn watch_idle(turn: u64) -> bool {
    std::thread::Builder::new()
        .name("rack-switcher-idle".into())
        .spawn(move || {
            let mut seen = ACTIVITY.load(Ordering::SeqCst);
            loop {
                std::thread::sleep(STICKY_IDLE);
                if TURN.load(Ordering::SeqCst) != turn || !is_open() {
                    return;
                }
                let now = ACTIVITY.load(Ordering::SeqCst);
                if now == seen {
                    crate::macos::dispatch_to_main(move || {
                        if TURN.load(Ordering::SeqCst) == turn {
                            let outcome = lock(&MACHINE).cancel();
                            if let Some(app) = APP.get() {
                                act(app, outcome);
                            }
                        }
                    });
                    return;
                }
                seen = now;
            }
        })
        .is_ok()
}

/// V, from ⌃⌥V pressed again while it is open.
pub fn next() {
    on_main(|| {
        let outcome = lock(&MACHINE).next();
        if let Some(app) = APP.get() {
            act(app, outcome);
        }
    });
}

/// A rack's digit, from its own shortcut while it is open.
pub fn pick(n: u8) {
    on_main(move || {
        let outcome = lock(&MACHINE).pick(n);
        if let Some(app) = APP.get() {
            act(app, outcome);
        }
    });
}

/// A key pressed in the switcher's page: `next`, `previous`, `pick` (with
/// `n`), `confirm` (⇧ for plain text) or `cancel`.
#[tauri::command]
pub fn switcher_key(
    window: tauri::WebviewWindow,
    app: AppHandle,
    key: String,
    n: Option<u8>,
    shift: bool,
) -> Result<(), String> {
    crate::access::require(&window, "switcher_key")?;
    let outcome = {
        let mut machine = lock(&MACHINE);
        match key.as_str() {
            "next" => machine.next(),
            "previous" => machine.previous(),
            "pick" => machine.pick(n.unwrap_or(0)),
            "confirm" => machine.confirm(shift),
            "cancel" => machine.cancel(),
            _ => return Err(UNKNOWN_KEY.into()),
        }
    };
    on_main(move || act(&app, outcome));
    Ok(())
}

/// What an outcome does: the page told, VoiceOver told, the window closed,
/// the paste handed to the engine.
fn act(app: &AppHandle, outcome: Outcome) {
    ACTIVITY.fetch_add(1, Ordering::SeqCst);
    match outcome {
        Outcome::Say(text) => crate::macos::announce(&text, false),
        Outcome::Chosen(n, text) => {
            let mode = lock(&MACHINE).mode().unwrap_or(Mode::Held);
            if let Some((views, _, _)) = racks_now(app) {
                send(
                    app,
                    Shown {
                        open: true,
                        mode: mode_name(mode),
                        chosen: Some(n),
                        racks: views,
                    },
                );
            }
            crate::macos::announce(&text, false);
        }
        Outcome::Paste { n, plain } => {
            close(app);
            if let Some(front) = lock(&TARGET).take() {
                crate::rack_session::paste_from_switcher(n, plain, front);
            }
        }
        Outcome::Closed(text) => {
            close(app);
            crate::macos::announce(&text, false);
        }
        Outcome::Nothing => {}
    }
}

/// Whether `point` is inside `frame` (screen points), its far edges out.
pub fn contains(frame: NSRect, point: NSPoint) -> bool {
    point.x >= frame.origin.x
        && point.x < frame.origin.x + frame.size.width
        && point.y >= frame.origin.y
        && point.y < frame.origin.y + frame.size.height
}

/// Centred on the screen the pointer is on — where the user is looking with
/// more than one screen (review ٦) — at the size its racks take, then shown
/// and given the key. Main thread.
fn present(app: &AppHandle, count: usize) {
    let Ok(panel) = app.get_webview_panel(SWITCHER_LABEL) else {
        return;
    };
    let ns = WINDOW.load(Ordering::Acquire);
    if !ns.is_null() {
        // SAFETY: the switcher's live NSWindow and the main screen, used on
        // the main thread.
        unsafe {
            let mouse: NSPoint = msg_send![objc2::class!(NSEvent), mouseLocation];
            let screens: *mut AnyObject = msg_send![objc2::class!(NSScreen), screens];
            let mut screen: *mut AnyObject = std::ptr::null_mut();
            if !screens.is_null() {
                let total: usize = msg_send![&*screens, count];
                for i in 0..total {
                    let candidate: *mut AnyObject = msg_send![&*screens, objectAtIndex: i];
                    if candidate.is_null() {
                        continue;
                    }
                    let frame: NSRect = msg_send![&*candidate, frame];
                    if contains(frame, mouse) {
                        screen = candidate;
                        break;
                    }
                }
            }
            if screen.is_null() {
                screen = msg_send![objc2::class!(NSScreen), mainScreen];
            }
            if !screen.is_null() {
                let visible: NSRect = msg_send![&*screen, visibleFrame];
                let frame = frame_for(count, visible);
                let _: () = msg_send![&*ns, setFrame: frame, display: true];
            }
        }
    }
    panel.set_ignore_mouse_events(false);
    panel.set_alpha_value(1.0);
    panel.show();
}

/// Hidden and no longer key, and its page emptied: what the racks hold does
/// not wait in a hidden window. Ordered straight back in, so WebKit never
/// suspends it (as the panel and the HUD).
fn close(app: &AppHandle) {
    OPEN.store(false, Ordering::SeqCst);
    TURN.fetch_add(1, Ordering::SeqCst);
    if let Ok(panel) = app.get_webview_panel(SWITCHER_LABEL) {
        panel.set_alpha_value(0.0);
        panel.set_ignore_mouse_events(true);
        panel.order_out(None);
        panel.order_front_regardless();
    }
    send(
        app,
        Shown {
            open: false,
            mode: "held",
            chosen: None,
            racks: Vec::new(),
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A locked card is said as «رفّ مقفل», never by what it holds.
    #[test]
    fn a_locked_card_is_said_as_a_locked_rack() {
        let view = RackView {
            n: 2,
            kind: crate::storage::RackKind::Locked,
            queued: 1,
            expires_at: None,
            seal_state: Some("ok"),
            name: None,
            symbol: None,
            looping: false,
            position: None,
            can_restore: false,
            item: Some(RackItemView {
                kind: crate::storage::ItemKind::Text,
                text: crate::racks::LOCKED_GLIMPSE.into(),
                source_app: String::new(),
                placed_at: 1,
                has_image: false,
            }),
        };
        assert_eq!(card(&view).glimpse, crate::racks::locked_said());
        assert!(card(&view).filled);
    }

    /// Every announcement: neither what a rack holds nor what it is called
    /// while presenting (5.1); both with the mode off.
    #[test]
    fn presentation_mode_keeps_content_out_of_the_announcements() {
        let view = |n: u8, held: Option<&str>| RackView {
            n,
            kind: crate::storage::RackKind::Normal,
            queued: 1,
            expires_at: None,
            seal_state: None,
            name: Some("عملاء سرّيون".into()),
            symbol: None,
            looping: false,
            position: None,
            can_restore: false,
            item: held.map(|text| RackItemView {
                kind: crate::storage::ItemKind::Text,
                text: text.into(),
                source_app: String::new(),
                placed_at: 1,
                has_image: false,
            }),
        };
        let views = [view(1, Some("رمز الدخول 4821")), view(2, None)];
        let said = |presenting: bool| {
            let mut m = Machine::default();
            let cards = views.iter().map(|v| card_for(v, presenting)).collect();
            m.open(Mode::Sticky, cards, false);
            [m.next(), m.pick(1), m.pick(2)]
                .into_iter()
                .map(|outcome| match outcome {
                    Outcome::Chosen(_, text) | Outcome::Say(text) => text,
                    other => panic!("nothing said: {other:?}"),
                })
                .collect::<Vec<_>>()
        };

        let hidden = said(true);
        for line in &hidden {
            assert!(!line.contains("4821"), "{line}");
            assert!(!line.contains("عملاء"), "{line}");
        }
        assert!(hidden[0].contains(crate::i18n::t("presentation.hud_hidden")));
        assert_eq!(hidden[2], "الرفّ 2 فارغ.", "the number stays");

        let shown = said(false);
        assert!(shown[0].contains("4821"), "{}", shown[0]);
        assert!(shown.iter().all(|line| line.contains("عملاء")), "{shown:?}");
    }

    fn cards(filled: &[bool]) -> Vec<Card> {
        filled
            .iter()
            .enumerate()
            .map(|(i, f)| Card {
                n: i as u8 + 1,
                label: (i + 1).to_string(),
                filled: *f,
                glimpse: if *f {
                    format!("محتوى {}", i + 1)
                } else {
                    String::new()
                },
            })
            .collect()
    }

    fn opened(mode: Mode, filled: &[bool]) -> Machine {
        let mut m = Machine::default();
        assert!(matches!(
            m.open(mode, cards(filled), false),
            Outcome::Say(_)
        ));
        m
    }

    #[test]
    fn it_opens_with_nothing_chosen_and_says_how_it_works() {
        let mut m = Machine::default();
        assert_eq!(
            m.open(Mode::Held, cards(&[true, false, true]), false),
            Outcome::Say("مبدّل الرفوف. اضغط V للتنقّل، ثم أفلت المفاتيح للّصق.".into())
        );
        assert!(m.is_open());
        assert_eq!(m.mode(), Some(Mode::Held));
        assert_eq!(m.chosen(), None);
        let mut m = Machine::default();
        assert_eq!(
            m.open(Mode::Sticky, cards(&[true]), false),
            Outcome::Say("مبدّل الرفوف. اضغط رقم الرفّ أو V، ثم Return للّصق.".into())
        );
    }

    #[test]
    fn with_every_rack_empty_it_does_not_open() {
        let mut m = Machine::default();
        assert_eq!(
            m.open(Mode::Held, cards(&[false, false, false]), false),
            Outcome::Nothing
        );
        assert!(!m.is_open());
    }

    /// قرار سلطان: a release with nothing chosen pastes nothing.
    #[test]
    fn letting_go_with_nothing_chosen_pastes_nothing() {
        let mut m = opened(Mode::Held, &[true, true, true]);
        assert_eq!(m.release(false), Outcome::Closed("أُلغي المبدّل.".into()));
        assert!(!m.is_open());
    }

    #[test]
    fn v_chooses_the_first_rack_that_holds_something_then_the_next() {
        let mut m = opened(Mode::Held, &[false, true, false, true, true]);
        assert_eq!(
            m.next(),
            Outcome::Chosen(2, "الرفّ 2، محتوى 2، 1 من 3".into())
        );
        assert_eq!(
            m.next(),
            Outcome::Chosen(4, "الرفّ 4، محتوى 4، 2 من 3".into())
        );
        assert!(matches!(m.next(), Outcome::Chosen(5, _)));
        assert!(matches!(m.next(), Outcome::Chosen(2, _)), "round again");
        assert!(matches!(m.previous(), Outcome::Chosen(5, _)), "and back");
    }

    #[test]
    fn letting_go_pastes_the_rack_chosen_plain_with_shift() {
        let mut m = opened(Mode::Held, &[true, true]);
        m.next();
        m.next();
        assert_eq!(m.release(true), Outcome::Paste { n: 2, plain: true });
        assert!(!m.is_open());
        assert_eq!(m.release(false), Outcome::Nothing, "once");
    }

    #[test]
    fn a_digit_chooses_its_rack_and_an_empty_one_says_so() {
        let mut m = opened(Mode::Sticky, &[true, false, true]);
        assert_eq!(
            m.pick(3),
            Outcome::Chosen(3, "الرفّ 3، محتوى 3، 2 من 2".into())
        );
        assert_eq!(m.pick(2), Outcome::Say("الرفّ 2 فارغ.".into()));
        assert_eq!(m.chosen(), Some(3), "an empty rack is not chosen");
        assert_eq!(m.pick(7), Outcome::Nothing, "no rack 7");
        assert_eq!(m.pick(0), Outcome::Nothing);
    }

    #[test]
    fn left_open_it_waits_for_return_and_esc_closes_it() {
        let mut m = opened(Mode::Sticky, &[true, true]);
        assert_eq!(m.confirm(false), Outcome::Nothing, "nothing chosen yet");
        assert!(m.is_open());
        m.pick(2);
        assert_eq!(m.confirm(false), Outcome::Paste { n: 2, plain: false });
        let mut m = opened(Mode::Sticky, &[true]);
        m.next();
        assert_eq!(m.cancel(), Outcome::Closed("أُلغي المبدّل.".into()));
        assert_eq!(m.cancel(), Outcome::Nothing);
    }

    /// Opened by the guard, the keys are already up: a release means
    /// nothing there.
    #[test]
    fn left_open_a_release_does_nothing() {
        let mut m = opened(Mode::Sticky, &[true]);
        m.next();
        assert_eq!(m.release(false), Outcome::Nothing);
        assert!(m.is_open());
    }

    #[test]
    fn closed_it_answers_nothing() {
        let mut m = Machine::default();
        for outcome in [
            m.next(),
            m.previous(),
            m.pick(1),
            m.confirm(true),
            m.cancel(),
        ] {
            assert_eq!(outcome, Outcome::Nothing);
        }
    }

    #[test]
    fn its_cards_are_172_by_112_five_to_a_row_and_centred() {
        let screen = NSRect::new(NSPoint::new(0.0, 25.0), NSSize::new(1440.0, 875.0));
        let three = frame_for(3, screen);
        assert_eq!(three.size.width, 3.0 * 172.0 + 2.0 * 12.0 + 32.0);
        assert_eq!(three.size.height, 112.0 + 32.0 + 36.0);
        assert_eq!(three.origin.x, (1440.0 - three.size.width) / 2.0);
        assert_eq!(three.origin.y, 25.0 + (875.0 - three.size.height) / 2.0);
        let nine = frame_for(9, screen);
        assert_eq!(
            nine.size.width,
            5.0 * 172.0 + 4.0 * 12.0 + 32.0,
            "five to a row"
        );
        assert_eq!(nine.size.height, 2.0 * 112.0 + 12.0 + 32.0 + 36.0);
    }

    #[test]
    fn it_opens_on_the_screen_with_the_pointer_and_left_open_it_waits_thirty_seconds() {
        let left = NSRect::new(NSPoint::new(-1920.0, 0.0), NSSize::new(1920.0, 1080.0));
        let main = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1440.0, 900.0));
        assert!(contains(left, NSPoint::new(-10.0, 500.0)));
        assert!(!contains(main, NSPoint::new(-10.0, 500.0)));
        assert!(contains(main, NSPoint::new(0.0, 0.0)));
        assert!(
            !contains(main, NSPoint::new(1440.0, 10.0)),
            "the far edge is the next screen's"
        );
        assert_eq!(STICKY_IDLE, Duration::from_secs(30));
    }

    /// «يقول VoiceOver اسم الرفّ وحده» (المرحلة ١١) holds here too.
    #[test]
    fn the_name_alone_when_asked() {
        let mut m = Machine::default();
        m.open(Mode::Held, cards(&[true, true]), true);
        assert_eq!(m.next(), Outcome::Chosen(1, "الرفّ 1، 1 من 2".into()));
    }
}
