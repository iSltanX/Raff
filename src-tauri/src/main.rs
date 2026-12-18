// رفّ (Raff) — personal, keyboard-first clipboard manager for macOS.
// Background menu-bar app: no Dock icon, one global hotkey. Clipboard content
// never leaves the machine; the network is used only for update checks and
// for a problem report the user previews and confirms.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod access;
mod backup;
mod backup_crypto;
mod capture_policy;
mod chord;
mod collect;
mod commands;
mod consent;
mod diagnostics;
mod hotkeys;
mod hud;
mod i18n;
mod locked_rack;
mod login_item;
mod macos;
mod monitor;
mod ocr;
mod panel;
mod paste;
mod pb_snapshot;
mod presentation;
mod rack_disk;
mod rack_locked;
mod rack_queue;
mod rack_session;
mod rack_wipe;
mod racks;
mod report;
mod report_image;
mod secrets;
mod snippet;
mod startup_trace;
mod storage;
mod switcher;
mod templates;
mod transforms_store;
mod tray;
mod updater;
mod usage;

use std::sync::atomic::AtomicBool;
use std::sync::{Mutex, MutexGuard};
use std::time::{Duration, SystemTime};

use tauri::Manager;
use tauri_plugin_autostart::MacosLauncher;

pub struct AppState {
    pub store: Mutex<storage::Store>,
    /// رفّ's own pasteboard writes, which the monitor skips, and the gate a
    /// write and a poll both pass through.
    pub own_writes: monitor::OwnWrites,
    /// pid of the app that was frontmost when the panel opened (focus restore).
    pub previous_app: Mutex<Option<i32>>,
    /// False once the capture loop has given up. `capture_enabled` is a
    /// setting — what the user asked for — and cannot answer whether capture
    /// is actually running, which is why a silent death used to look exactly
    /// like a healthy app.
    pub capture_alive: AtomicBool,
    /// Capture held off on purpose.
    pub pause: Mutex<Pause>,
    /// «الرفوف», on disk apart from the history (ت١٢٥), under a lock of their own.
    pub racks: racks::RackStore,
}

/// Capture deliberately held off — the answer to «نسختُ سرًّا للتو» in the
/// second it happens.
///
/// Not a setting: it must not survive a restart, and it must never look like
/// the user turned capture off for good. Nothing about a change skipped this
/// way is recorded anywhere — not its text, not its source, not its length.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Pause {
    #[default]
    Off,
    /// Skip the next clipboard change, then clear.
    SkipNext,
    /// Skip everything until this time of day; `None` means until Raff
    /// restarts.
    ///
    /// Wall-clock time, not `Instant`: on macOS `Instant` is
    /// `CLOCK_UPTIME_RAW`, which stops while the Mac sleeps, so «١٥ دقيقة»
    /// followed by a closed lid used to come back still paused for whatever
    /// was left. The price is that moving the clock by hand moves the end too.
    Until(Option<SystemTime>),
}

/// What is left of a pause that ends at `until`, or zero once it has passed.
pub fn pause_left(until: SystemTime) -> Duration {
    until
        .duration_since(SystemTime::now())
        .unwrap_or(Duration::ZERO)
}

impl Pause {
    /// Starts a pause of `minutes`, or until restart when `None`.
    pub fn for_minutes(minutes: Option<u64>) -> Self {
        Pause::Until(minutes.map(|m| SystemTime::now() + Duration::from_secs(m * 60)))
    }

    /// Whether the change being looked at must be skipped, advancing the
    /// state: a one-shot skip is spent here, and an elapsed pause ends here.
    pub fn consume(&mut self) -> bool {
        match *self {
            Pause::Off => false,
            Pause::SkipNext => {
                *self = Pause::Off;
                true
            }
            Pause::Until(None) => true,
            Pause::Until(Some(until)) => {
                if !pause_left(until).is_zero() {
                    true
                } else {
                    *self = Pause::Off;
                    false
                }
            }
        }
    }

    pub fn is_active(&self) -> bool {
        *self != Pause::Off
    }

    /// Whether this pause holds capture back now, read without advancing it:
    /// a one-shot skip is for the next copy alone, and a timed pause that ran
    /// out holds nothing. A copy to a rack is held back by the same rule
    /// (ت١٠٧), and so is a read that answered late (`monitor`).
    pub fn holds_capture(&self) -> bool {
        match *self {
            Pause::Off | Pause::SkipNext => false,
            Pause::Until(None) => true,
            Pause::Until(Some(until)) => !pause_left(until).is_zero(),
        }
    }

    /// What the interface may say about the pause: its kind and, for a timed
    /// one, the whole minutes left. A timed pause that has run out is off,
    /// even before the next copy or the expiry timer clears it.
    pub fn view(&self) -> PauseView {
        match *self {
            Pause::Off => PauseView::default(),
            Pause::SkipNext => PauseView {
                kind: "skipNext",
                ..PauseView::default()
            },
            Pause::Until(None) => PauseView {
                kind: "untilRestart",
                ..PauseView::default()
            },
            Pause::Until(Some(until)) => {
                let left = pause_left(until);
                if left.is_zero() {
                    return PauseView::default();
                }
                PauseView {
                    kind: "timed",
                    minutes_left: Some(left.as_secs().div_ceil(60).max(1)),
                }
            }
        }
    }
}

/// A pause as the panel, Settings and the menu describe it. Nothing about
/// what was skipped — only that, and until when.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseView {
    /// "off" | "skipNext" | "timed" | "untilRestart"
    pub kind: &'static str,
    pub minutes_left: Option<u64>,
}

impl Default for PauseView {
    fn default() -> Self {
        Self {
            kind: "off",
            minutes_left: None,
        }
    }
}

/// Whether to open the welcome on launch. Only whether it was ever shown
/// matters: the capture question has nothing to do with the paste
/// permission, so a permission already granted (a reinstall, say) must not
/// skip it.
pub fn should_open_welcome(first_run_shown: bool) -> bool {
    !first_run_shown
}

/// The store guard, recovering a poisoned lock instead of propagating the panic.
///
/// One panic anywhere that holds this lock would otherwise turn every later
/// `lock().unwrap()` into a second panic — ending the capture thread for the
/// rest of the session, with the menu-bar icon and the settings toggle both
/// still saying everything is fine. The durable JSON files are the reference
/// either way, so the model in memory stays usable and recovering is strictly
/// better than spreading the failure.
pub fn lock_pause(pause: &Mutex<Pause>) -> MutexGuard<'_, Pause> {
    pause
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

pub fn lock_store(store: &Mutex<storage::Store>) -> MutexGuard<'_, storage::Store> {
    store
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// The remembered front app, under the same policy: a panic while it was held
/// must not cost every later panel open and paste a panic of its own.
pub fn lock_previous_app(previous_app: &Mutex<Option<i32>>) -> MutexGuard<'_, Option<i32>> {
    previous_app
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Starts رفّ again — the one path every restart takes: the update window,
/// «إعادة تشغيل رفّ» in the panel and Settings, and the menu item.
///
/// Not `AppHandle::restart`: that spawns the new process *before* this one
/// exits, so the new process meets the still-held single-instance socket,
/// forwards its argv and exits — and then this one exits too, leaving nothing
/// running. The detached relauncher (`macos::spawn_relauncher`) waits for this
/// pid to be gone first. `reopen_settings` brings Settings back in the new
/// process.
pub fn relaunch(app: &tauri::AppHandle, reopen_settings: bool) -> Result<(), String> {
    let handle = app.clone();
    let Some(bundle) = macos::app_bundle_path() else {
        // Dev mode has no packaged bundle for LaunchServices.
        return app
            .run_on_main_thread(move || handle.restart())
            .map_err(|err| relaunch_failed(&err));
    };
    // Do not exit unless the detached relauncher really exists.
    macos::spawn_relauncher(&bundle, std::process::id(), reopen_settings)?;
    app.run_on_main_thread(move || handle.exit(0))
        .map_err(|err| relaunch_failed(&err))
}

/// What a restart that could not be arranged says.
pub fn relaunch_failed(err: &dyn std::fmt::Display) -> String {
    i18n::tf("system.relaunch_failed", &[("error", err)])
}

/// Debug builds only: `RAFF_DATA_DIR` points the store somewhere else, so a
/// development run never reads or writes the installed رفّ's history.
fn dev_data_dir() -> Option<std::path::PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("RAFF_DATA_DIR").filter(|d| !d.is_empty()) {
        return Some(std::path::PathBuf::from(dir));
    }
    None
}

/// Debug builds only: `RAFF_DEV_ISOLATED=1` runs beside the installed رفّ
/// instead of handing the launch over to it (same bundle identifier).
fn dev_isolated() -> bool {
    cfg!(debug_assertions) && std::env::var("RAFF_DEV_ISOLATED").is_ok_and(|v| v == "1")
}

fn main() {
    startup_trace::init();
    // Before anything can reach the pasteboard (ت٤٨).
    let inert_clipboard = macos::decide_clipboard() == macos::Clipboard::Inert;
    if inert_clipboard {
        startup_trace::mark("CLIPBOARD_INERT");
        eprintln!("raff: a test run — the clipboard is never read, written or pasted");
    }
    let mut builder = tauri::Builder::default();
    if inert_clipboard {
        // The pages too: WebKit's own copy, cut and paste, in every window.
        builder = builder.plugin(
            tauri::plugin::Builder::<tauri::Wry>::new("raff-inert-clipboard")
                .js_init_script(include_str!("inert_clipboard.js").to_string())
                .build(),
        );
    }
    if !dev_isolated() {
        // Must be the first plugin: a second launch exits immediately and this
        // callback runs in the surviving instance instead (no duplicate tray,
        // no second monitor thread writing the same JSON files).
        // `raff --settings` surfaces the settings window; any other relaunch
        // surfaces the panel.
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            // The arguments are not logged: nothing a launch was handed belongs
            // in a log that ships in the release build.
            eprintln!("raff: relaunch forwarded");
            startup_trace::mark("SINGLE_INSTANCE_FORWARD");
            if argv.iter().any(|a| a == "--settings") {
                commands::open_settings_window(app);
            } else {
                panel::show(app);
            }
        }));
    }
    let mut app = builder
        .plugin(tauri_nspanel::init())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        // The LaunchAgent is opening at login on macOS 12 only; 13 and later
        // use the login item (`login_item`), which never asks this plugin.
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            None,
        ))
        // Official Tauri 2 auto-updater. Registered here so `app.updater()` is
        // available to the app's own audited update commands (added later);
        // the webview never talks to the plugin directly, so no `updater`
        // capability is granted — the update flow stays Rust-side.
        .plugin(tauri_plugin_updater::Builder::new().build())
        .invoke_handler(tauri::generate_handler![
            commands::get_state,
            commands::get_settings,
            commands::search_items,
            commands::find_in_item,
            commands::paste_item,
            commands::copy_item,
            commands::get_item_text,
            commands::paste_text,
            commands::copy_text,
            transforms_store::list_transforms,
            transforms_store::save_transforms,
            templates::list_templates,
            templates::save_template,
            templates::remove_template,
            templates::template_sources,
            presentation::presentation_state,
            usage::get_usage,
            usage::set_usage_section,
            usage::dismiss_suggestion,
            ocr::ocr_item,
            commands::toggle_pin,
            commands::reorder_pinned,
            commands::set_label,
            commands::delete_item,
            commands::undo_delete,
            commands::commit_delete,
            commands::clear_history,
            backup::export_backup,
            backup::import_backup,
            backup::inspect_backup,
            backup::unlock_backup,
            backup::discard_backup,
            commands::clear_learning,
            commands::learning_summary,
            commands::update_settings,
            commands::get_image,
            commands::hide_panel,
            commands::panel_preview_side,
            commands::set_panel_preview,
            commands::show_panel,
            commands::open_settings,
            commands::open_about,
            commands::open_repository,
            commands::open_privacy_policy,
            commands::ax_status,
            commands::request_accessibility,
            commands::open_accessibility_settings,
            commands::firstrun_done,
            consent::answer_capture_consent,
            commands::list_running_apps,
            commands::resume_capture,
            commands::restart_app,
            commands::open_report,
            report::report_prepare,
            report::report_send,
            report::report_copy,
            report::report_copy_number,
            report::report_pick_image,
            report::report_paste_image,
            report::report_remove_image,
            report::diagnostics_copy,
            updater::check_for_update,
            updater::download_and_install_update,
            updater::restart_to_update,
            updater::consume_update_intent,
            updater::open_updates,
            racks::get_racks,
            racks::put_on_rack,
            racks::clear_rack,
            racks::seal_onto_rack,
            racks::set_locked_confirm,
            rack_session::paste_from_rack,
            rack_queue::get_queue,
            rack_queue::get_queue_text,
            rack_queue::edit_queue,
            rack_queue::add_to_queue,
            capture_policy::saved_from_app,
            capture_policy::forget_from_app,
            capture_policy::exclude_app,
            capture_policy::undo_exclude_app,
            collect::collect_start,
            collect::collect_state,
            collect::collect_cancel,
            collect::collect_finish,
            hotkeys::check_hotkey,
            switcher::switcher_key,
        ])
        .on_window_event(|window, event| {
            // Any رفّ window but the panel leaving the screen: closed, or the
            // update window hidden in its place (ت٤٧).
            let leaves = window.label() != panel::PANEL_LABEL
                && (matches!(event, tauri::WindowEvent::Destroyed)
                    || (window.label() == "update"
                        && matches!(event, tauri::WindowEvent::CloseRequested { .. })));
            match event {
                tauri::WindowEvent::Moved(_) if window.label() == panel::PANEL_LABEL => {
                    panel::remember_position(window.app_handle());
                }
                // The update window is a singleton the tray reopens repeatedly —
                // hide instead of destroy so its in-progress state (or a staged
                // "restart" prompt) survives being closed and reshown, exactly
                // like the requirement to show the current operation on reopen.
                tauri::WindowEvent::CloseRequested { api, .. } if window.label() == "update" => {
                    api.prevent_close();
                    let _ = window.hide();
                }
                // A report is forgotten with its window: the frozen payload, its
                // key and the image never outlive what the user was looking at.
                tauri::WindowEvent::Destroyed if window.label() == "report" => report::reset(),
                // An opened backup goes, wiped, with the Settings that showed it (5.3).
                tauri::WindowEvent::Destroyed if window.label() == "settings" => {
                    backup::forget_pending()
                }
                // Closing the welcome is an answer too: it does not come back on
                // every launch. «تم» marks it the same way, before closing.
                tauri::WindowEvent::Destroyed if window.label() == "firstrun" => {
                    let state = window.state::<AppState>();
                    let mut store = lock_store(&state.store);
                    if !store.settings.first_run_shown {
                        if let Err(err) = store.mark_first_run_shown_persisted() {
                            eprintln!("raff: could not record the welcome as shown: {err}");
                        }
                    }
                }
                _ => {}
            }
            if leaves {
                panel::after_window_closed();
            }
        })
        .setup(|app| {
            startup_trace::mark("setup_enter");
            diagnostics::init();
            report::warm();
            let data_dir = match dev_data_dir() {
                Some(dir) => dir,
                None => app.path().app_data_dir()?,
            };
            startup_trace::set_dir(&data_dir);
            startup_trace::mark("app_data_dir_resolved");
            let store = storage::Store::load(data_dir.clone());
            // The racks' own folder beside the history's (المرحلة ١٣).
            // Defaults standing in for an unreadable `settings.json`, or for
            // its `racks` alone, do not cut the racks' folder to their count
            // (review ٣، RA-002).
            // The locked racks' vault (المرحلة ١٣ب): their keys come back
            // from `racks/locked/` untouched, and nothing reaches the Secure
            // Enclave until a locked rack is used.
            let racks = racks::RackStore::open_full(
                &data_dir,
                &store.settings.racks,
                store.racks_held_at_launch(),
                Some(rack_locked::system()),
            );
            startup_trace::mark("storage_loaded");
            // Before the menu bar, a window or a notice says anything.
            i18n::set_lang(store.settings.language);
            let shortcuts = hotkeys::wanted(&store.settings);
            let open_welcome = should_open_welcome(store.settings.first_run_shown);
            let capture_enabled = store.settings.capture_enabled;
            let racks_enabled = store.settings.racks.enabled;
            // Applied directly on `App` (not a cloned AppHandle): at this point
            // in `setup`, `App::set_theme` takes the synchronous runtime path
            // and sets NSApp.appearance immediately, before any window below
            // is created. Going through AppHandle here would instead queue the
            // change onto the event loop, racing the panel/first-run windows'
            // creation and risking a system-appearance flash on cold launch.
            app.set_theme(commands::theme_for(&store.settings));
            startup_trace::mark("theme_applied");
            app.manage(AppState {
                store: Mutex::new(store),
                own_writes: monitor::OwnWrites::new(),
                previous_app: Mutex::new(None),
                capture_alive: AtomicBool::new(true),
                pause: Mutex::new(Pause::default()),
                racks,
            });
            app.manage(updater::UpdaterState::new());
            // The custom transforms (3.5), in a file of their own.
            app.manage(transforms_store::TransformsState::open(&data_dir));
            // Templates and «الأكثر استخدامًا» (4.2), each in a file of its own.
            app.manage(templates::TemplatesState::open(&data_dir));
            app.manage(usage::UsageState::open(&data_dir));
            startup_trace::mark("state_managed");

            let handle = app.handle().clone();
            // This launch is the replacement an update installed, so its
            // rollback copy has served; and the switch is made to say what
            // the next login does, an earlier LaunchAgent moved over first.
            updater::sweep_rollback();
            login_item::at_launch(&handle);
            startup_trace::mark("login_item_checked");
            panel::init(&handle)?;
            // The panel is declared in tauri.conf.json, titled in Arabic.
            i18n::retitle_windows(&handle);
            startup_trace::mark("panel_init_done");
            // So the icon is truthful from the first frame, not from whenever
            // something first happens to ask: the glyph starts in the state
            // known at launch.
            tray::note_permission(macos::ax_trusted());
            tray::note_capture_enabled(capture_enabled);
            tray::note_racks_enabled(racks_enabled);
            tray::create(&handle)?;
            startup_trace::mark("tray_created_ICON_NOW_VISIBLE");
            // The rack engine and its HUD, before any shortcut can reach them.
            rack_session::init(&handle);
            hud::init(&handle);
            // The chord and the switcher (المرحلة ١٣), before ⌃⌥C and ⌃⌥V
            // are registered.
            chord::init(&handle);
            switcher::init(&handle);
            startup_trace::mark("rack_engine_ready");
            // The temporary racks: emptied when they time out, and when the
            // screen locks, the Mac sleeps or the user switches (ت١٢٥); the
            // locked racks' session ends at the same moments (ت١٢٩).
            racks::start_expiry(&handle);
            rack_wipe::start(&handle);
            hotkeys::init(&handle);
            hotkeys::register_at_launch(&shortcuts);
            startup_trace::mark("hotkey_registered");
            monitor::start(handle.clone());
            ocr::start(handle.clone());
            startup_trace::mark("monitor_started");

            if open_welcome {
                commands::open_firstrun_window(&handle);
            }
            startup_trace::mark("firstrun_checked");
            // A relaunch carrying --settings (for example after an update)
            // returns the user to the window they were in.
            if std::env::args().any(|a| a == "--settings") {
                commands::open_settings_window(&handle);
            }
            startup_trace::start_stall_detector();
            startup_trace::mark("setup_exit");
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Raff");
    startup_trace::mark("build_returned");

    // Set the Accessory (menu-bar) activation policy on the *built* App, before
    // the run loop starts. At this point `App::set_activation_policy` writes
    // tao's launch-time activation policy, so `applicationDidFinishLaunching`
    // applies Accessory directly instead of tao's default Regular. The app is a
    // menu-bar agent from the first frame — no Dock icon, no ⌘Tab entry, and it
    // is never recorded in the Dock's "Recent Applications". Setting this inside
    // `setup` (which runs after didFinishLaunching) is too late: tao has already
    // applied Regular and activated the app, so the launch is logged in the Dock
    // before the app flips to Accessory. Reinforces the bundle's LSUIElement.
    app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    startup_trace::mark("activation_policy_set__entering_run_loop");

    app.run(|_app_handle, event| match event {
        tauri::RunEvent::Ready => {
            startup_trace::mark("run_loop_READY__events_now_processed");
        }
        // Quitting mid-paste must not leave a rack's content, or a restored
        // password waiting to be cleared, on the user's clipboard.
        // Nor a chord's digits taken from every app.
        tauri::RunEvent::Exit => {
            chord::release_all();
            rack_session::flush();
        }
        _ => {}
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn skip_next_spends_itself_on_exactly_one_change() {
        let mut pause = Pause::SkipNext;
        assert!(pause.consume(), "the copy the user is worried about");
        assert!(
            !pause.consume(),
            "and the one after it is captured normally"
        );
        assert_eq!(pause, Pause::Off);
    }

    #[test]
    fn a_pause_until_restart_never_lets_anything_through() {
        let mut pause = Pause::Until(None);
        for _ in 0..5 {
            assert!(pause.consume());
        }
        assert!(pause.is_active());
    }

    #[test]
    fn a_timed_pause_holds_until_it_elapses_and_then_clears_itself() {
        let mut pause = Pause::for_minutes(Some(15));
        assert!(pause.consume());

        let mut elapsed = Pause::Until(Some(SystemTime::now() - Duration::from_secs(1)));
        assert!(!elapsed.consume(), "an elapsed pause stops skipping");
        assert!(!elapsed.is_active(), "and stops calling itself a pause");
    }

    /// RA-021: what holds capture back holds a copy to a rack back too
    /// (ت١٠٧), and a late read: one rule for both, read without advancing
    /// the pause. A one-shot skip is for the next copy alone.
    #[test]
    fn a_pause_holds_capture_back_until_it_ends() {
        let ahead = SystemTime::now() + Duration::from_secs(600);
        let past = SystemTime::now() - Duration::from_secs(1);
        for (pause, holds) in [
            (Pause::Off, false),
            (Pause::SkipNext, false),
            (Pause::Until(None), true),
            (Pause::Until(Some(ahead)), true),
            (Pause::Until(Some(past)), false),
        ] {
            assert_eq!(pause.holds_capture(), holds, "{pause:?}");
        }
        let skip = Pause::SkipNext;
        let _ = skip.holds_capture();
        assert_eq!(skip, Pause::SkipNext, "not spent by a look");
    }

    #[test]
    fn the_welcome_opens_until_it_was_shown_whatever_the_permission() {
        assert!(should_open_welcome(false));
        assert!(!should_open_welcome(true));
    }

    #[test]
    fn a_pause_is_described_without_anything_it_skipped() {
        assert_eq!(Pause::Off.view().kind, "off");
        assert_eq!(Pause::SkipNext.view().kind, "skipNext");
        assert_eq!(Pause::Until(None).view().kind, "untilRestart");
        let timed = Pause::for_minutes(Some(15)).view();
        assert_eq!(timed.kind, "timed");
        assert_eq!(timed.minutes_left, Some(15));
        let json = serde_json::to_value(Pause::for_minutes(Some(60)).view()).unwrap();
        let mut keys: Vec<_> = json.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["kind", "minutesLeft"]);
    }

    #[test]
    fn a_timed_pause_that_ran_out_reads_as_off_before_anything_clears_it() {
        let elapsed = Pause::Until(Some(SystemTime::now() - Duration::from_secs(1)));
        assert_eq!(elapsed.view(), PauseView::default());
    }

    /// H10: the end of a timed pause is a time of day, so hours the Mac spent
    /// asleep count towards it. `Instant` (`CLOCK_UPTIME_RAW` on macOS) would
    /// not have moved through them. The sleep itself cannot happen in a unit
    /// test; scenario 10 of the manual checklist covers it on a real Mac.
    #[test]
    fn a_timed_pause_ends_at_a_time_of_day() {
        let before = SystemTime::now();
        let Pause::Until(Some(until)) = Pause::for_minutes(Some(15)) else {
            panic!("a timed pause has an end");
        };
        let after = SystemTime::now();
        assert!(until >= before + Duration::from_secs(15 * 60));
        assert!(until <= after + Duration::from_secs(15 * 60));

        // A Mac that slept through the end finds it over, on the first look.
        let mut slept_through = Pause::Until(Some(before - Duration::from_secs(2 * 60 * 60)));
        assert_eq!(slept_through.view(), PauseView::default());
        assert!(!slept_through.consume());
        assert_eq!(slept_through, Pause::Off);
    }

    #[test]
    fn a_poisoned_store_lock_still_yields_a_usable_guard() {
        let store = Mutex::new(storage::Store::load(
            std::env::temp_dir().join(format!("raff-poison-test-{}", uuid::Uuid::new_v4())),
        ));

        // Poison it exactly the way a panic in any command handler would.
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = store.lock().unwrap();
            panic!("a command handler panicked while holding the store");
        }));
        assert!(store.is_poisoned(), "the lock really is poisoned");
        assert!(
            store.lock().is_err(),
            "so the old `lock().unwrap()` would have panicked here"
        );

        // The durable JSON files are the reference either way, so the model in
        // memory stays usable and capture must not die with the panic.
        let guard = lock_store(&store);
        assert!(guard.history.is_empty());
    }

    /// The policy above, held in every module rather than only for the store
    /// (RAFF-AUD-004): production code never unwraps a lock it takes. Every
    /// `.rs` file in `src/` is read, so a module added later is held to it
    /// too; a file only a test declares (`#[cfg(test)]` and `#[path]`) is not
    /// production code.
    #[test]
    fn no_production_code_unwraps_a_lock() {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
        let sources: Vec<(String, String)> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.extension().is_some_and(|ext| ext == "rs"))
            .map(|path| {
                let name = path.file_name().unwrap().to_string_lossy().into_owned();
                (name, std::fs::read_to_string(&path).unwrap())
            })
            .collect();
        let test_only: Vec<String> = sources
            .iter()
            .flat_map(|(_, source)| source.split("#[cfg(test)]\n#[path = \"").skip(1))
            .filter_map(|rest| rest.split('"').next().map(str::to_owned))
            .collect();
        assert!(test_only.iter().any(|name| name == "locked_rack_fake.rs"));
        let mut read = 0;
        for (name, source) in sources.iter().filter(|(name, _)| !test_only.contains(name)) {
            // Up to the first test module — not the first `#[cfg(test)]`, which
            // may be a one-line test hook inside production code.
            let production = source.split("\n#[cfg(test)]\nmod ").next().unwrap();
            let compact: String = production.chars().filter(|c| !c.is_whitespace()).collect();
            for raw in [".lock().unwrap()", ".lock().expect("] {
                assert!(
                    !compact.contains(raw),
                    "{name} still takes a lock with `{raw}`"
                );
            }
            read += 1;
        }
        assert!(read >= 30, "only {read} modules read in {}", dir.display());
    }

    #[test]
    fn a_poisoned_previous_app_lock_still_yields_a_usable_guard() {
        let previous_app = Mutex::new(Some(7));
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = previous_app.lock().unwrap();
            panic!("a panel show panicked while holding the front app");
        }));
        assert!(previous_app.is_poisoned());
        assert_eq!(lock_previous_app(&previous_app).take(), Some(7));
    }
}
