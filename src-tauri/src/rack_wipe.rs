//! The session's end (ت١٢٥ وت١٢٩): when the screen locks, the Mac goes to
//! sleep, another user switches in or the user logs out, the temporary racks
//! are emptied and the locked racks' session ends — a dialog asking for the
//! owner closes, and the next paste from a locked rack asks again.
//!
//! One watcher for both (المرحلة ١٣ب): the locked rack's
//! (`locked_rack::bridge::watch_system_lock`), whose screen-lock notice is
//! delivered at once even while رفّ is in the background. The timer that
//! ends a temporary rack after `temporaryMinutes` is `racks::start_expiry`.

use std::sync::OnceLock;

use tauri::{AppHandle, Emitter, Manager};

use crate::locked_rack::LockEvent;

static APP: OnceLock<AppHandle> = OnceLock::new();

/// The locked racks first, so a dialog up closes before anything else; then
/// what waits to be wiped off the clipboard (RA-015); then the history rows
/// kept until the lock and the temporary racks, and the windows told if any
/// held something; then a collection under way.
fn on_lock(app: &AppHandle, event: LockEvent) {
    let state = app.state::<crate::AppState>();
    state.racks.end_locked_session();
    crate::rack_session::session_ended();
    let ended = crate::lock_store(&state.store).end_at_lock();
    if state.racks.wipe_temporary() || ended {
        let _ = app.emit("raff://changed", ());
    }
    // What an app's policy keeps until the lock (4.1), and a collection
    // under way (06), end with the session too.
    crate::collect::end_at_lock(app);
    crate::startup_trace::mark_with(|| format!("RACK session ended: {event:?}"));
}

/// Once, at launch: the watcher, registered on the main thread.
pub fn start(app: &AppHandle) {
    if APP.set(app.clone()).is_err() {
        return;
    }
    crate::macos::dispatch_to_main(|| {
        let watched = crate::locked_rack::bridge::watch_system_lock(|event| {
            if let Some(app) = APP.get() {
                on_lock(app, event);
            }
        });
        if let Err(err) = watched {
            eprintln!("raff: the screen lock is not watched: {err}");
        }
    });
}

#[cfg(test)]
mod tests {
    /// One watcher (المرحلة ١٣ب): the locked rack's, whose screen-lock notice
    /// reaches رفّ in the background, ends the temporary racks and the
    /// locked racks' session alike. No second watcher of this file's own.
    #[test]
    fn one_watcher_ends_the_temporary_racks_and_the_locked_session() {
        let src = include_str!("rack_wipe.rs");
        let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
        assert!(production.contains("watch_system_lock("));
        assert!(production.contains("end_locked_session()"));
        assert!(
            production.contains("rack_session::session_ended()"),
            "RA-015"
        );
        assert!(production.contains("wipe_temporary()"));
        assert!(
            production.contains("end_at_lock()"),
            "4.1: rows kept until the lock"
        );
        assert!(
            production.contains("collect::end_at_lock(app)"),
            "4.1: the collection"
        );
        assert!(production.contains("raff://changed"));
        assert!(
            !production.contains("addObserver"),
            "no second watcher of its own"
        );
        let swift = include_str!("../swift/LockedRack.swift");
        let watch = swift.split("@_cdecl(\"lr_watch_lock\")").nth(1).unwrap();
        for name in [
            "com.apple.screenIsLocked",
            "deliverImmediately",
            "willSleepNotification",
            "sessionDidResignActiveNotification",
            "willPowerOffNotification",
        ] {
            assert!(watch.contains(name), "{name}");
        }
    }
}
