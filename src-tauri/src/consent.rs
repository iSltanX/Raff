//! Nothing is kept before the user says yes.
//!
//! A new install starts with capture off: `Settings::default` says so, and a
//! `settings.json` whose welcome is still unanswered is read the same way. The
//! welcome's «ابدأ الحفظ» is the yes, and so is any other turn of capture from
//! off to on (Settings, the menu bar, the panel). Capture then starts with the
//! first copy made after it: the monitor has been looking all along, and
//! keeping nothing.
//!
//! A file that already answered keeps its answer, on or off.

use std::fs;
use std::path::Path;

use tauri::{AppHandle, Emitter, State};

use crate::monitor::OwnWrites;
use crate::storage::Settings;
use crate::AppState;

/// What a `settings.json` without the field means: it was written by a رفّ
/// that captured unless told otherwise, so that is the choice it recorded.
pub fn capture_when_absent() -> bool {
    true
}

/// Holds capture off for a file whose welcome was never answered: it says
/// `"firstRunShown": false` itself. A file with no such field is an older one
/// and not a new install, so its own choice stands.
pub fn hold_until_answered(settings: &mut Settings, file: &Path) {
    if settings.first_run_shown {
        return;
    }
    let unanswered = fs::read_to_string(file)
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| value.get("firstRunShown").and_then(|v| v.as_bool()))
        == Some(false);
    if unanswered {
        settings.capture_enabled = false;
    }
}

/// Turning capture on answers the welcome's question, wherever it was done.
/// Written down with the change, so the next launch does not hold it off.
pub fn note_explicit_consent(old: &Settings, new: &mut Settings) {
    if new.capture_enabled && !old.capture_enabled {
        new.first_run_shown = true;
    }
}

/// A copy made a moment before the yes, and not yet polled, was never agreed
/// to: the pasteboard's count now is recorded as seen, so the next poll reads
/// nothing of it. Only tried, never waited for — with capture off no look
/// holds the gate over a read.
pub(crate) fn pass_over(own: &OwnWrites, count: isize) {
    if let Some(mut seen) = own.try_hold() {
        *seen = Some(count);
    }
}

/// «ابدأ الحفظ» (`start`) and «لاحقًا» (not `start`), from the welcome.
#[tauri::command]
pub fn answer_capture_consent(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<AppState>,
    start: bool,
) -> Result<(), String> {
    crate::access::require(&window, "answer_capture_consent")?;
    let was_on = crate::lock_store(&state.store).settings.capture_enabled;
    if start && !was_on {
        pass_over(&state.own_writes, crate::macos::change_count());
    }
    {
        let mut store = crate::lock_store(&state.store);
        let mut next = store.settings.clone();
        next.capture_enabled = start;
        store
            .update_settings_persisted(next)
            .map_err(|err| crate::commands::save_failed_code(&err))?;
    }
    crate::tray::note_capture_enabled(start);
    let _ = app.emit("raff://changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{Store, SETTINGS_FILE};

    struct Dir(std::path::PathBuf);

    impl Dir {
        fn new() -> Self {
            let dir = std::env::temp_dir().join(format!("raff-consent-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn with_settings(json: &str) -> Self {
            let dir = Self::new();
            fs::write(dir.0.join(SETTINGS_FILE), json).unwrap();
            dir
        }

        fn load(&self) -> Store {
            Store::load(self.0.clone())
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn a_new_install_captures_nothing_until_asked() {
        let dir = Dir::new();
        let mut store = dir.load();
        assert!(!store.settings.capture_enabled);
        assert!(!store.settings.first_run_shown);

        // Closing the welcome without a yes keeps it off, across launches.
        store.mark_first_run_shown_persisted().unwrap();
        assert!(!dir.load().settings.capture_enabled);
    }

    #[test]
    fn the_yes_outlives_a_quit_before_the_welcome_was_finished() {
        let dir = Dir::new();
        let mut store = dir.load();
        let mut next = store.settings.clone();
        next.capture_enabled = true;
        store.update_settings_persisted(next).unwrap();

        let after = dir.load();
        assert!(after.settings.capture_enabled);
        assert!(after.settings.first_run_shown);
    }

    #[test]
    fn an_unanswered_welcome_is_a_new_install() {
        let dir = Dir::with_settings(r#"{ "captureEnabled": true, "firstRunShown": false }"#);
        assert!(!dir.load().settings.capture_enabled);
    }

    #[test]
    fn an_update_keeps_the_choice_already_made() {
        for on in [true, false] {
            let dir = Dir::with_settings(&format!(
                r#"{{ "captureEnabled": {on}, "firstRunShown": true }}"#
            ));
            assert_eq!(dir.load().settings.capture_enabled, on);
        }
    }

    /// A field an old file lacks is not a new install.
    #[test]
    fn an_older_file_keeps_its_choice() {
        let dir = Dir::with_settings(r#"{ "captureEnabled": true, "historyLimit": 200 }"#);
        assert!(dir.load().settings.capture_enabled);
        let dir = Dir::with_settings(r#"{ "captureEnabled": false }"#);
        assert!(!dir.load().settings.capture_enabled);
        let dir = Dir::with_settings(r#"{ "firstRunShown": true }"#);
        assert!(dir.load().settings.capture_enabled);
    }
}
