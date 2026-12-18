//! «وضع العرض» (5.1، الميزة ١٩): the screen is being shared, so no surface of
//! رفّ shows content.
//!
//! The switch lives here, in memory: the menu bar turns it (tray.rs), the
//! windows hear it (`raff://presentation`) and hide what they draw, and what
//! Rust writes itself — the HUD's words and what VoiceOver says of them — is
//! redacted before it is sent (hud.rs). It changes nothing that is kept or
//! pasted: capture goes on (pausing it is its own command), a locked rack
//! still asks before it opens, and what is pasted arrives as it is.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, Emitter};

use crate::i18n::t;

/// `{ "active": bool }`, to every window.
pub const CHANGED_EVENT: &str = "raff://presentation";

static ACTIVE: AtomicBool = AtomicBool::new(false);

pub fn active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

/// Turns the mode on or off. Main thread (the menu's action).
pub fn set(app: &AppHandle, on: bool) {
    if ACTIVE.swap(on, Ordering::SeqCst) == on {
        return;
    }
    // A message already on the glass may hold content: it goes now.
    if on {
        crate::hud::clear(app);
    }
    let _ = app.emit(CHANGED_EVENT, serde_json::json!({ "active": on }));
    crate::tray::note_presentation();
    crate::macos::announce(
        t(if on {
            "presentation.on"
        } else {
            "presentation.off"
        }),
        false,
    );
}

pub fn toggle(app: &AppHandle) {
    set(app, !active());
}

/// How the switch stands, for a window loaded after it turned.
#[tauri::command]
pub fn presentation_state(window: tauri::WebviewWindow) -> Result<bool, String> {
    crate::access::require(&window, "presentation_state")?;
    Ok(active())
}

/// A HUD line while presenting: words that hold no content stay — none, the
/// word for a picture, a locked rack's dots — and anything else is replaced.
pub fn redact(detail: &str) -> String {
    if detail.is_empty() || detail == t("hud.image") || detail == crate::racks::LOCKED_GLIMPSE {
        detail.into()
    } else {
        t("presentation.hud_hidden").into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hud::{message_for, Named};
    use crate::rack_session::Event;

    const SECRET: &str = "رمز الدخول التجريبي 4821";

    fn named() -> Named {
        Named {
            label: "2 · عملاء سرّيون".into(),
            round: None,
        }
    }

    #[test]
    fn content_is_replaced_and_words_that_hold_none_stay() {
        assert_eq!(redact(SECRET), t("presentation.hud_hidden"));
        assert_eq!(redact(""), "");
        assert_eq!(redact(t("hud.image")), t("hud.image"));
        assert_eq!(
            redact(crate::racks::LOCKED_GLIMPSE),
            crate::racks::LOCKED_GLIMPSE
        );
    }

    /// The HUD and VoiceOver: the rack by its number, the content not at all.
    #[test]
    fn a_rack_event_says_neither_its_content_nor_its_racks_name() {
        for event in [
            Event::Copied {
                n: 2,
                glimpse: SECRET.into(),
                left: None,
            },
            Event::Pasted {
                n: 2,
                glimpse: SECRET.into(),
                left: Some(1),
            },
        ] {
            let message = message_for(&event, named(), true).unwrap();
            let said = [
                message.title.clone(),
                message.detail.clone(),
                message.spoken(false),
            ]
            .join(" ");
            assert!(!said.contains("4821"), "{said}");
            assert!(!said.contains("عملاء"), "{said}");
            assert!(message.title.contains('2'), "the number stays: {said}");
            assert_eq!(message.detail, t("presentation.hud_hidden"));
        }
    }

    #[test]
    fn with_the_mode_off_the_hud_says_what_it_always_did() {
        let event = Event::Copied {
            n: 2,
            glimpse: SECRET.into(),
            left: None,
        };
        let message = message_for(&event, named(), false).unwrap();
        assert_eq!(message.detail, SECRET);
        assert!(message.title.contains("عملاء"));
    }

    /// Source contract: what goes out passes through the redaction, the
    /// menu bar drops rack names, and the windows are told.
    #[test]
    fn every_outlet_asks_whether_it_is_presenting() {
        let hud = include_str!("hud.rs");
        assert!(hud.contains("message_for(&event, named, crate::presentation::active())"));
        let switcher = include_str!("switcher.rs");
        assert!(switcher.contains("card_for(view, presenting)"));
        let tray = include_str!("tray.rs");
        assert!(tray.contains("sel!(togglePresentation:)"));
        assert!(tray.contains("crate::presentation::active()"));
    }
}
