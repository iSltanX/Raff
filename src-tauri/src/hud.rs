//! The racks' feedback (§٧.٢، م-ر٢): a HUD under the menu-bar glyph, the same
//! words to VoiceOver, the rack's tooth in the glyph, and the windows told.
//!
//! - **The HUD** is a non-activating panel that never takes the mouse or the
//!   key, 300 × 56 under the glyph, so it covers no text and the app pasted
//!   into keeps its window active. Flat, on `--bg-inverse`: the rack's tooth,
//!   «على الرفّ ٢» and 40 characters of the content, for 1.2 s; a failure
//!   stays 4 s in the danger tone with its reason and its step, a state the
//!   user chose (a pause) in the warning tone. Like the panel it stays
//!   ordered in, transparent and click-through, so WebKit never suspends it.
//! - **VoiceOver** does not read a non-activating panel, so the same text is
//!   announced: one text, high priority for a failure. A secret never enters
//!   a rack as text, and a locked rack's is never said: the HUD shows «••••»
//!   and VoiceOver hears «رفّ مقفل».
//! - Content crosses only to the HUD's own window (`emit_to`), never to the
//!   others, and is gone from it when the next message comes.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use objc2::msg_send;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_nspanel::{ManagerExt, WebviewWindowExt};

use crate::i18n::{t, tf};
use crate::macos;
use crate::rack_session::{Event, Why};
use crate::tray::Cue;

pub const HUD_LABEL: &str = "hud";
const WIDTH: f64 = 300.0;
const HEIGHT: f64 = 56.0;
/// Between the menu bar and the HUD's top edge.
const GAP: f64 = 6.0;
/// How long a success stays, and a failure or a warning.
const SHOWN_OK: Duration = Duration::from_millis(1200);
const SHOWN_LONG: Duration = Duration::from_millis(4000);
/// NSWindowStyleMaskNonActivatingPanel.
const NON_ACTIVATING: i32 = 1 << 7;
/// Above the panel (25): a HUD may come while it is open.
const LEVEL: i32 = 26;

/// The message now on show: a later one replaces it, and the timer of an
/// earlier one finds another number and leaves it be.
static SHOWING: AtomicU64 = AtomicU64::new(0);

/// What the HUD page shows.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HudMessage {
    /// `ok`, `warning` or `danger`.
    pub tone: &'static str,
    /// `copy` or `paste`.
    pub action: &'static str,
    pub rack: u8,
    pub title: String,
    pub detail: String,
}

impl HudMessage {
    fn duration(&self) -> Duration {
        if self.tone == "ok" {
            SHOWN_OK
        } else {
            SHOWN_LONG
        }
    }

    /// What VoiceOver says: the title, then the content when there is one
    /// — unless asked for the rack's name alone (`announce_name_only`). A
    /// locked rack's «••••» is said as «رفّ مقفل».
    pub fn spoken(&self, name_only: bool) -> String {
        if name_only || self.detail.is_empty() {
            self.title.clone()
        } else if self.detail == crate::racks::LOCKED_GLIMPSE {
            format!("{}: {}", self.title, crate::racks::locked_said())
        } else {
            format!("{}: {}", self.title, self.detail)
        }
    }
}

/// The HUD's words for a rack event, or `None` for one it does not show.
pub fn message(event: &Event) -> Option<HudMessage> {
    message_as(event, &Named::default())
}

/// What the HUD knows of a rack beyond the event (3.2): what it is called,
/// and a repeating queue's place after the paste.
#[derive(Default)]
pub struct Named {
    /// «2 · الردود»; the number alone when empty.
    pub label: String,
    /// «1 من 3»: the value just pasted, and how many the queue repeats.
    pub round: Option<(usize, usize)>,
}

/// `message`, with the rack called by its name.
pub fn message_as(event: &Event, named: &Named) -> Option<HudMessage> {
    let label = |n: &u8| {
        if named.label.is_empty() {
            n.to_string()
        } else {
            named.label.clone()
        }
    };
    match event {
        Event::Copied { n, glimpse, left } => Some(HudMessage {
            tone: "ok",
            action: "copy",
            rack: *n,
            title: match left {
                Some(count) => tf("hud.copied_count", &[("n", &label(n)), ("count", count)]),
                None => tf("hud.copied", &[("n", &label(n))]),
            },
            detail: glimpse.clone(),
        }),
        Event::Pasted { n, glimpse, left } => Some(HudMessage {
            tone: "ok",
            action: "paste",
            rack: *n,
            title: match (named.round, left) {
                // A repeating queue: its place and its mark, never «بقي».
                (Some((place, total)), _) => tf(
                    "racks.loop.pasted",
                    &[("n", &label(n)), ("place", &place), ("total", &total)],
                ),
                (None, Some(count)) => {
                    tf("hud.pasted_count", &[("n", &label(n)), ("count", count)])
                }
                (None, None) => tf("hud.pasted", &[("n", &label(n))]),
            },
            detail: glimpse.clone(),
        }),
        Event::Failed { paste, n, why } => Some(HudMessage {
            tone: if why.is_warning() {
                "warning"
            } else {
                "danger"
            },
            action: if *paste { "paste" } else { "copy" },
            rack: *n,
            title: why.say_as(&|m| if m == *n { label(&m) } else { m.to_string() }),
            detail: String::new(),
        }),
        Event::PanelKey { .. } => None,
    }
}

/// What goes to the HUD and VoiceOver: while presenting (5.1) the rack is its
/// number, and the content is not sent at all.
pub(crate) fn message_for(event: &Event, named: Named, presenting: bool) -> Option<HudMessage> {
    let named = Named {
        label: if presenting {
            String::new()
        } else {
            named.label
        },
        round: named.round,
    };
    let mut message = message_as(event, &named)?;
    if presenting {
        message.detail = crate::presentation::redact(&message.detail);
    }
    Some(message)
}

/// Where a rack event goes: the HUD and VoiceOver, the glyph's tooth, and the
/// windows — or, with the panel shown, the panel alone.
pub fn on_rack_event(app: &AppHandle, event: Event) {
    match &event {
        Event::Copied { n, .. } => {
            crate::tray::rack_cue(Cue::Copy(*n));
            // Settings and the panel show what the racks hold.
            let _ = app.emit("raff://changed", ());
        }
        Event::Pasted { n, left, .. } => {
            crate::tray::rack_cue(Cue::Paste(*n));
            // A queue gave up an item: what the windows show has changed.
            if left.is_some() {
                let _ = app.emit("raff://changed", ());
            }
        }
        Event::Failed {
            why: Why::NoAccessibility,
            ..
        } => crate::tray::note_permission(false),
        Event::Failed { .. } => {}
        Event::PanelKey { paste, n } => {
            // The panel answers it (المرحلة ١٢): the selected row onto rack n.
            let kind = if *paste { "paste" } else { "copy" };
            let _ = app.emit_to(
                crate::panel::PANEL_LABEL,
                "raff://rack-shortcut",
                serde_json::json!({ "kind": kind, "n": n }),
            );
            return;
        }
    }
    let named = {
        let state = app.state::<crate::AppState>();
        let n = match &event {
            Event::Copied { n, .. } | Event::Pasted { n, .. } | Event::Failed { n, .. } => *n,
            Event::PanelKey { n, .. } => *n,
        };
        // A repeating queue's place has moved on: the value just pasted is
        // the one before it.
        let round = matches!(event, Event::Pasted { .. })
            .then(|| state.racks.loop_place(n))
            .flatten()
            .map(|(next, total)| ((next + total - 2) % total + 1, total));
        Named {
            label: state.racks.label(n),
            round,
        }
    };
    if let Some(message) = message_for(&event, named, crate::presentation::active()) {
        let name_only = {
            let state = app.state::<crate::AppState>();
            let on = crate::lock_store(&state.store)
                .settings
                .racks
                .announce_name_only;
            on
        };
        macos::announce(&message.spoken(name_only), message.tone != "ok");
        show(app, message);
    }
}

/// Makes the HUD's window, hidden, once at launch.
pub fn init(app: &AppHandle) {
    let built = WebviewWindowBuilder::new(app, HUD_LABEL, WebviewUrl::App("hud.html".into()))
        .title(crate::i18n::window_title(HUD_LABEL))
        .inner_size(WIDTH, HEIGHT)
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
            eprintln!("raff: the racks' HUD could not be made: {err}");
            return;
        }
    };
    let panel = match window.to_panel() {
        Ok(panel) => panel,
        Err(err) => {
            eprintln!("raff: the racks' HUD could not become a panel: {err}");
            return;
        }
    };
    panel.set_level(LEVEL);
    panel.set_style_mask(NON_ACTIVATING);
    if let Ok(ns) = window.ns_window() {
        use objc2_app_kit::NSWindowCollectionBehavior as Behaviour;
        let behaviour = Behaviour::CanJoinAllSpaces
            | Behaviour::FullScreenAuxiliary
            | Behaviour::Stationary
            | Behaviour::IgnoresCycle;
        // SAFETY: the HUD's live NSWindow, on the main thread (`setup`).
        unsafe {
            let _: () = msg_send![&*(ns as *mut AnyObject), setCollectionBehavior: behaviour];
        }
    }
    panel.set_hides_on_deactivate(false);
    panel.set_ignore_mouse_events(true);
    panel.set_alpha_value(0.0);
    panel.order_front_regardless();
}

/// Shows `message` under the glyph for its time.
fn show(app: &AppHandle, message: HudMessage) {
    let duration = message.duration();
    show_for(app, message, duration);
}

/// Shows `message` for `duration`: its number, or `None` when it could not
/// be timed and so was not shown.
fn show_for(app: &AppHandle, message: HudMessage, duration: Duration) -> Option<u64> {
    let id = SHOWING.fetch_add(1, Ordering::SeqCst) + 1;
    // The timer first: a HUD with no way to go is not shown at all.
    let handle = app.clone();
    let timer = std::thread::Builder::new()
        .name("rack-hud".into())
        .spawn(move || {
            std::thread::sleep(duration);
            macos::dispatch_to_main(move || conceal(&handle, id));
        });
    if timer.is_err() {
        eprintln!("raff: no thread to time the racks' HUD; not shown");
        return None;
    }
    // The words go to the HUD's window alone; it is shown on the next turn
    // of the main queue, once the page has them.
    let _ = app.emit_to(HUD_LABEL, "raff://hud", &message);
    let handle = app.clone();
    macos::dispatch_to_main(move || present(&handle));
    Some(id)
}

// ─── The chord and the switcher (المرحلة ١٣) ─────────────────────────────────

/// The chord's prompt on show, by its number; 0 for none.
static PROMPT: AtomicU64 = AtomicU64::new(0);

/// What the HUD says while a chord waits for its rack's digit.
pub fn chord_prompt_message(paste: bool) -> HudMessage {
    HudMessage {
        tone: "ok",
        action: if paste { "paste" } else { "copy" },
        rack: 0,
        title: t(if paste {
            "hud.chord.paste"
        } else {
            "hud.chord.copy"
        })
        .into(),
        detail: t("hud.chord.hint").into(),
    }
}

/// A chord waits for its digit: its prompt, for as long as the guard.
pub fn chord_prompt(app: &AppHandle, paste: bool) {
    let message = chord_prompt_message(paste);
    // Two sentences, not «title: detail» — the title has its own colon.
    macos::announce(&format!("{}. {}", message.title, message.detail), false);
    if let Some(id) = show_for(app, message, crate::chord::GUARD) {
        PROMPT.store(id, Ordering::SeqCst);
    }
}

/// The digit came, or Esc, or the guard: the prompt goes now. Main thread.
pub fn chord_prompt_done(app: &AppHandle) {
    let id = PROMPT.swap(0, Ordering::SeqCst);
    if id != 0 {
        conceal(app, id);
    }
}

/// The chord's keys would not register: said, and nothing is left taken.
pub fn chord_failed(app: &AppHandle) {
    let message = HudMessage {
        tone: "danger",
        action: "paste",
        rack: 0,
        title: t("hud.chord.failed").into(),
        detail: String::new(),
    };
    macos::announce(&message.title, true);
    show(app, message);
}

/// The switcher has nothing to switch between.
pub fn racks_empty(app: &AppHandle) {
    let message = HudMessage {
        tone: "warning",
        action: "paste",
        rack: 0,
        title: t("hud.racks_empty").into(),
        detail: String::new(),
    };
    macos::announce(&message.title, false);
    show(app, message);
}

fn present(app: &AppHandle) {
    let Ok(panel) = app.get_webview_panel(HUD_LABEL) else {
        return;
    };
    if let Some(window) = app.get_webview_window(HUD_LABEL) {
        if let (Ok(ns), Some(anchor)) = (window.ns_window(), crate::tray::anchor()) {
            place(ns as *mut AnyObject, anchor);
        }
    }
    panel.set_alpha_value(1.0);
    panel.order_front_regardless();
}

/// Takes down whatever is on show (presentation mode turned on). Main thread.
pub fn clear(app: &AppHandle) {
    conceal(app, SHOWING.load(Ordering::SeqCst));
}

/// Hides message `id`, on the main thread — unless a newer one came since —
/// and empties the page: a rack's content does not wait in a hidden window
/// for the next message, nor show for a frame under it (review ١٠).
fn conceal(app: &AppHandle, id: u64) {
    if SHOWING.load(Ordering::SeqCst) != id {
        return;
    }
    if let Ok(panel) = app.get_webview_panel(HUD_LABEL) {
        panel.set_alpha_value(0.0);
    }
    let _ = app.emit_to(
        HUD_LABEL,
        "raff://hud",
        &HudMessage {
            tone: "ok",
            action: "copy",
            rack: 0,
            title: String::new(),
            detail: String::new(),
        },
    );
}

/// The HUD's frame for the glyph's `anchor` (screen points, bottom-left
/// origin) on a screen whose visible frame is `screen`: centred under the
/// glyph, `GAP` below the menu bar, and kept on the screen.
pub fn frame_under(anchor: NSRect, screen: NSRect) -> NSRect {
    let centre = anchor.origin.x + anchor.size.width / 2.0;
    let min_x = screen.origin.x + 8.0;
    let max_x = (screen.origin.x + screen.size.width - WIDTH - 8.0).max(min_x);
    let x = (centre - WIDTH / 2.0).clamp(min_x, max_x);
    let y = anchor.origin.y - GAP - HEIGHT;
    NSRect::new(NSPoint::new(x, y), NSSize::new(WIDTH, HEIGHT))
}

/// Moves the HUD's window under `anchor`. Main thread.
fn place(ns: *mut AnyObject, anchor: NSRect) {
    if ns.is_null() {
        return;
    }
    // SAFETY: `ns` is the HUD's live NSWindow, used on the main thread.
    unsafe {
        let screen: *mut AnyObject = msg_send![&*ns, screen];
        let visible: NSRect = if screen.is_null() {
            anchor
        } else {
            msg_send![&*screen, visibleFrame]
        };
        let frame = frame_under(anchor, visible);
        let _: () = msg_send![&*ns, setFrame: frame, display: true];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// المرحلة ١٣: the chord's prompt says what it waits for and how to
    /// leave it; all three teeth, since no rack is chosen yet.
    #[test]
    fn the_chord_prompt_asks_for_the_racks_digit() {
        let paste = chord_prompt_message(true);
        assert_eq!(paste.title, "الصق من رفّ: اختر رقمه");
        assert_eq!(paste.detail, "اضغط رقم الرفّ، أو Esc للإلغاء.");
        assert_eq!((paste.tone, paste.action, paste.rack), ("ok", "paste", 0));
        let copy = chord_prompt_message(false);
        assert_eq!(copy.title, "انسخ إلى رفّ: اختر رقمه");
        assert_eq!(copy.action, "copy");
    }

    #[test]
    fn a_copy_says_its_rack_and_its_content_for_a_moment() {
        let m = message(&Event::Copied {
            n: 2,
            glimpse: "مرحبًا".into(),
            left: None,
        })
        .unwrap();
        assert_eq!(m.title, "على الرفّ 2");
        assert_eq!(m.detail, "مرحبًا");
        assert_eq!(m.tone, "ok");
        assert_eq!(m.duration(), SHOWN_OK);
        assert_eq!(m.spoken(false), "على الرفّ 2: مرحبًا");
        assert_eq!(m.spoken(true), "على الرفّ 2", "the name alone, when asked");
        let p = message(&Event::Pasted {
            n: 3,
            glimpse: "x".into(),
            left: None,
        })
        .unwrap();
        assert_eq!(p.title, "من الرفّ 3");
        assert_eq!(p.action, "paste");
    }

    /// A locked rack shows «••••» and is said as «رفّ مقفل»: VoiceOver
    /// never reads out the dots, nor anything of what it holds.
    #[test]
    fn a_locked_rack_is_said_as_one_and_never_by_its_content() {
        let m = message(&Event::Pasted {
            n: 1,
            glimpse: crate::racks::LOCKED_GLIMPSE.into(),
            left: None,
        })
        .unwrap();
        assert_eq!(m.detail, "••••");
        assert_eq!(m.spoken(false), "من الرفّ 1: رفّ مقفل");
        assert_eq!(m.spoken(true), "من الرفّ 1");
    }

    #[test]
    fn a_failure_stays_longer_with_its_reason_and_a_chosen_state_is_a_warning() {
        let m = message(&Event::Failed {
            paste: true,
            n: 2,
            why: Why::Empty(2),
        })
        .unwrap();
        assert_eq!(m.tone, "danger");
        assert_eq!(m.title, "الرفّ 2 فارغ.");
        assert_eq!(m.duration(), SHOWN_LONG);
        assert_eq!(m.spoken(false), "الرفّ 2 فارغ.", "the reason alone");
        let w = message(&Event::Failed {
            paste: false,
            n: 1,
            why: Why::Paused,
        })
        .unwrap();
        assert_eq!(w.tone, "warning");
        assert_eq!(w.duration(), SHOWN_LONG);
        assert!(message(&Event::PanelKey { paste: false, n: 1 }).is_none());
    }

    #[test]
    fn the_hud_sits_under_the_glyph_and_stays_on_the_screen() {
        let screen = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1440.0, 875.0));
        let glyph = NSRect::new(NSPoint::new(1000.0, 875.0), NSSize::new(36.0, 24.0));
        let f = frame_under(glyph, screen);
        assert_eq!(f.origin.x, 1018.0 - WIDTH / 2.0, "centred under it");
        assert_eq!(f.origin.y, 875.0 - GAP - HEIGHT, "just below the menu bar");
        assert_eq!((f.size.width, f.size.height), (WIDTH, HEIGHT));
        // A glyph at the screen's edge: the HUD stays whole on the screen.
        let edge = NSRect::new(NSPoint::new(1420.0, 875.0), NSSize::new(20.0, 24.0));
        let f = frame_under(edge, screen);
        assert_eq!(f.origin.x + WIDTH, 1440.0 - 8.0);
    }

    /// Source contract: the content goes to the HUD's window alone, and the
    /// HUD never takes the mouse or the key.
    #[test]
    fn content_goes_to_the_hud_alone_and_the_hud_takes_nothing() {
        let src = include_str!("hud.rs");
        let production = src.split("\n#[cfg(test)]\nmod tests").next().unwrap();
        assert!(production.contains("app.emit_to(HUD_LABEL, \"raff://hud\""));
        assert!(!production.contains("app.emit(\"raff://hud\""));
        assert!(production.contains("set_ignore_mouse_events(true)"));
        assert!(production.contains("set_style_mask(NON_ACTIVATING)"));
        assert!(!production.contains("make_key"));
        assert!(!production.contains(".show()"));
    }

    /// A rack is called by its name (3.2), and a repeating queue says its
    /// place and its mark, never how many are left.
    #[test]
    fn a_named_rack_and_a_repeating_queue_are_said_as_such() {
        let named = Named {
            label: "2 · الردود".into(),
            round: Some((1, 3)),
        };
        let pasted = message_as(
            &Event::Pasted {
                n: 2,
                glimpse: "x".into(),
                left: Some(3),
            },
            &named,
        )
        .unwrap();
        assert!(pasted.title.contains("2 · الردود"), "{}", pasted.title);
        assert!(pasted.title.contains('↻'), "{}", pasted.title);
        let failed = message_as(
            &Event::Failed {
                paste: true,
                n: 2,
                why: Why::Empty(2),
            },
            &Named {
                label: "2 · الردود".into(),
                round: None,
            },
        )
        .unwrap();
        assert!(failed.title.contains("2 · الردود"), "{}", failed.title);
        // Without a name: the number, as before.
        let plain = message(&Event::Copied {
            n: 4,
            glimpse: String::new(),
            left: None,
        })
        .unwrap();
        assert!(plain.title.contains('4'));
    }
}
