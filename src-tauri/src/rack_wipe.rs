//! The temporary rack is emptied when the screen locks, when the Mac goes to
//! sleep and when the user switches to another account (المرحلة ١٣، ت١٢٥).
//! The timer that ends it after `temporaryMinutes` is `racks::start_expiry`.
//!
//! Three notifications, one observer, one answer: `RackStore::wipe_temporary`,
//! and `raff://changed` when something went.

use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{define_class, msg_send, sel, AnyThread};
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceSessionDidResignActiveNotification, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{
    NSDistributedNotificationCenter, NSNotification, NSObject, NSObjectProtocol, NSString,
};
use tauri::{AppHandle, Emitter, Manager};

/// The distributed notification the system posts when the screen locks.
const SCREEN_LOCKED: &str = "com.apple.screenIsLocked";

static APP: OnceLock<AppHandle> = OnceLock::new();

/// Empties the temporary racks and tells the windows if any held something.
fn wipe(app: &AppHandle) {
    let state = app.state::<crate::AppState>();
    if state.racks.wipe_temporary() {
        let _ = app.emit("raff://changed", ());
    }
}

define_class!(
    // SAFETY:
    // - The superclass NSObject has no subclassing requirements.
    // - `WipeObserver` does not implement `Drop`.
    #[unsafe(super(NSObject))]
    #[name = "RaffTemporaryRackObserver"]
    struct WipeObserver;

    impl WipeObserver {
        #[unsafe(method(raffWipeTemporary:))]
        fn raff_wipe_temporary(&self, _notification: &NSNotification) {
            if let Some(app) = APP.get() {
                wipe(app);
            }
        }
    }

    unsafe impl NSObjectProtocol for WipeObserver {}
);

impl WipeObserver {
    fn new() -> Retained<Self> {
        let this = Self::alloc().set_ivars(());
        unsafe { msg_send![super(this), init] }
    }
}

/// Once, at launch: registers the three notifications. Registration is
/// main-thread work, so it hops there.
pub fn start(app: &AppHandle) {
    if APP.set(app.clone()).is_err() {
        return;
    }
    crate::macos::dispatch_to_main(|| {
        let observer = WipeObserver::new();
        let observer_ref: &AnyObject = observer.as_ref();
        let workspace = NSWorkspace::sharedWorkspace().notificationCenter();
        // SAFETY: the observer answers `raffWipeTemporary:` with the
        // (self, NSNotification *) signature the centres post; the names are
        // AppKit constants or a string; the observer is leaked below, since
        // the centres hold it unowned.
        unsafe {
            workspace.addObserver_selector_name_object(
                observer_ref,
                sel!(raffWipeTemporary:),
                Some(NSWorkspaceWillSleepNotification),
                None,
            );
            workspace.addObserver_selector_name_object(
                observer_ref,
                sel!(raffWipeTemporary:),
                Some(NSWorkspaceSessionDidResignActiveNotification),
                None,
            );
            let name = NSString::from_str(SCREEN_LOCKED);
            NSDistributedNotificationCenter::defaultCenter().addObserver_selector_name_object(
                observer_ref,
                sel!(raffWipeTemporary:),
                Some(&name),
                None,
            );
        }
        std::mem::forget(observer);
    });
}

#[cfg(test)]
mod tests {
    /// The three moments, by their names, and the one answer.
    #[test]
    fn the_three_notifications_all_wipe_the_temporary_racks() {
        let src = include_str!("rack_wipe.rs");
        let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
        for name in [
            "com.apple.screenIsLocked",
            "NSWorkspaceWillSleepNotification",
            "NSWorkspaceSessionDidResignActiveNotification",
        ] {
            assert!(production.contains(name), "{name}");
        }
        assert_eq!(production.matches("sel!(raffWipeTemporary:)").count(), 3);
        assert!(production.contains("wipe_temporary()"));
        assert!(production.contains("raff://changed"));
    }
}
