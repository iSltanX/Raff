//! «التجميع أثناء النسخ» (feature 06, 4.1): once the user starts collecting,
//! every copy رفّ is allowed to capture is also noted here, in order — the
//! same text twice included, so «أ، ب، أ» stays three pieces whatever the
//! history makes of it by merging its duplicates.
//!
//! A copy reaches here only from the capture's own decision (`monitor`),
//! after the excluded apps, the policies, the pause, a marked-secret copy
//! and «لا تحفظ ما يشبه مفتاحًا سريًا» have had their say: capture turned off
//! collects nothing, and an excluded app stays out. Text alone: a picture is
//! not a piece of a pasted whole.
//!
//! Memory alone: nothing here is ever written. Cancelling empties the
//! collection and nothing else; the history keeps to its own settings. The
//! screen locking ends it as it ends the temporary racks (`rack_wipe`).

use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::storage::ItemKind;

/// The most pieces one collection holds; a copy past it is not noted.
pub const MAX_COLLECTED: usize = 100;

/// One collected copy.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Collected {
    pub text: String,
    #[serde(rename = "type")]
    pub kind: ItemKind,
    pub source_app: String,
    /// From an app kept in memory alone (4.1): a temporary queue alone takes it.
    pub memory: bool,
}

/// What the panel and the menu bar show of a collection.
#[derive(Serialize, Clone, Copy, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollectState {
    pub active: bool,
    pub count: usize,
    pub full: bool,
}

/// A collection, or none.
#[derive(Default)]
pub struct Collection(Mutex<Option<Vec<Collected>>>);

impl Collection {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    fn held(&self) -> std::sync::MutexGuard<'_, Option<Vec<Collected>>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Starts one. False when one is already under way: it goes on.
    pub fn start(&self) -> bool {
        let mut held = self.held();
        if held.is_some() {
            return false;
        }
        *held = Some(Vec::new());
        true
    }

    /// Notes a copy the capture allowed. The count after it, while
    /// collecting; `None` when not.
    pub fn offer(
        &self,
        text: &str,
        kind: ItemKind,
        source_app: &str,
        memory: bool,
    ) -> Option<usize> {
        let mut held = self.held();
        let pieces = held.as_mut()?;
        if kind != ItemKind::Image && !text.trim().is_empty() && pieces.len() < MAX_COLLECTED {
            pieces.push(Collected {
                text: text.to_string(),
                kind,
                source_app: source_app.to_string(),
                memory,
            });
        }
        Some(pieces.len())
    }

    /// Ends it with nothing kept. True when there was one.
    pub fn cancel(&self) -> bool {
        self.held().take().is_some()
    }

    /// Ends it, handing over what it holds, in order.
    pub fn finish(&self) -> Option<Vec<Collected>> {
        self.held().take()
    }

    pub fn state(&self) -> CollectState {
        let held = self.held();
        CollectState {
            active: held.is_some(),
            count: held.as_ref().map_or(0, Vec::len),
            full: held.as_ref().is_some_and(|p| p.len() >= MAX_COLLECTED),
        }
    }
}

/// The one collection رفّ has.
pub static COLLECTION: Collection = Collection::new();

/// The menu bar and the panel told how it stands.
fn tell(app: &AppHandle) {
    let state = COLLECTION.state();
    crate::tray::note_collecting(state.active.then_some(state.count));
    let _ = app.emit("raff://collect", state);
}

/// A copy the capture kept (`monitor`), noted while collecting.
pub fn note_copy(app: &AppHandle, text: &str, kind: ItemKind, source_app: &str, memory: bool) {
    if COLLECTION.offer(text, kind, source_app, memory).is_some() {
        tell(app);
    }
}

/// The screen locked: a collection under way ends with nothing kept, and
/// the panel forgets the pieces it holds from an earlier one.
pub fn end_at_lock(app: &AppHandle) {
    if COLLECTION.cancel() {
        tell(app);
    }
    let _ = app.emit("raff://collect-ended", ());
}

/// «ابدأ التجميع».
#[tauri::command]
pub fn collect_start(window: tauri::WebviewWindow, app: AppHandle) -> Result<CollectState, String> {
    crate::access::require(&window, "collect_start")?;
    COLLECTION.start();
    tell(&app);
    Ok(COLLECTION.state())
}

/// Whether a collection is under way, and how many pieces it holds.
#[tauri::command]
pub fn collect_state(window: tauri::WebviewWindow) -> Result<CollectState, String> {
    crate::access::require(&window, "collect_state")?;
    Ok(COLLECTION.state())
}

/// «ألغِ التجميع»: the collection alone goes; history is untouched.
#[tauri::command]
pub fn collect_cancel(window: tauri::WebviewWindow, app: AppHandle) -> Result<bool, String> {
    crate::access::require(&window, "collect_cancel")?;
    let had = COLLECTION.cancel();
    tell(&app);
    Ok(had)
}

/// «أنهِ التجميع»: what was collected, in order, for the review.
#[tauri::command]
pub fn collect_finish(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<Vec<Collected>, String> {
    crate::access::require(&window, "collect_finish")?;
    let pieces = COLLECTION.finish().unwrap_or_default();
    tell(&app);
    Ok(pieces)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_b_a_stays_three_pieces_in_order() {
        let c = Collection::new();
        assert_eq!(
            c.offer("أ", ItemKind::Text, "Safari", false),
            None,
            "not collecting"
        );
        assert!(c.start());
        assert!(!c.start(), "one at a time");
        for (text, app) in [("أ", "Safari"), ("ب", "Notes"), ("أ", "Safari")] {
            c.offer(text, ItemKind::Text, app, false);
        }
        assert_eq!(c.state().count, 3);
        let pieces = c.finish().unwrap();
        let texts: Vec<_> = pieces.iter().map(|p| p.text.as_str()).collect();
        assert_eq!(texts, ["أ", "ب", "أ"]);
        assert!(!c.state().active);
    }

    #[test]
    fn pictures_and_blanks_are_left_out_and_a_cancel_keeps_nothing() {
        let c = Collection::new();
        c.start();
        c.offer("صورة 10×10", ItemKind::Image, "Preview", false);
        c.offer("   ", ItemKind::Text, "Notes", false);
        c.offer("https://example.com", ItemKind::Link, "Safari", false);
        assert_eq!(c.state().count, 1);
        assert!(c.cancel());
        assert_eq!(c.finish(), None);
    }

    /// The lock ends it, and tells the panel to forget the pieces it holds.
    #[test]
    fn the_lock_tells_the_panel() {
        let src = include_str!("collect.rs");
        let end = &src[src.find("pub fn end_at_lock").unwrap()..];
        let end = &end[..end.find("\n}\n").unwrap()];
        assert!(end.contains("COLLECTION.cancel()"));
        assert!(end.contains("\"raff://collect-ended\""));
    }

    #[test]
    fn it_stops_at_its_limit() {
        let c = Collection::new();
        c.start();
        for n in 0..MAX_COLLECTED + 5 {
            c.offer(&n.to_string(), ItemKind::Text, "Notes", false);
        }
        let state = c.state();
        assert_eq!(state.count, MAX_COLLECTED);
        assert!(state.full);
    }
}
