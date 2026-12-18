//! Which window may call which command (014, IMP-04).
//!
//! Every page talks to Rust through the same IPC bridge, so without a check
//! any window could call any command: the report window, which shows a
//! server's answers, could read the whole shelf; Settings could paste. Tauri's
//! own permission files cannot draw that line for app commands without a
//! command manifest in the build, so the line is drawn here, in one table
//! read by the commands themselves, by a test over every registered command,
//! and by a test over every page's calls (`tests/command-windows.test.mjs`).
//!
//! A command missing from the table is refused everywhere, so a new one
//! cannot slip through unguarded; `OPEN` lists the few any window may call,
//! which open a window or a page in the browser, or only read whether
//! Accessibility is granted.

/// Command → the windows that may call it.
pub const WINDOWS: &[(&str, &[&str])] = &[
    // The shelf: only the panel shows it, reads it, pastes from it, changes it.
    ("get_state", &["panel"]),
    ("search_items", &["panel"]),
    // «موضع المطابقة» (3.1): where a search matched inside one item.
    ("find_in_item", &["panel"]),
    ("paste_item", &["panel"]),
    ("copy_item", &["panel"]),
    ("toggle_pin", &["panel"]),
    ("reorder_pinned", &["panel"]),
    ("set_label", &["panel"]),
    ("delete_item", &["panel"]),
    ("undo_delete", &["panel"]),
    ("commit_delete", &["panel"]),
    ("get_image", &["panel"]),
    ("hide_panel", &["panel"]),
    ("panel_preview_side", &["panel"]),
    ("set_panel_preview", &["panel"]),
    // The content commands (2.1): an item's whole text, and a worked-out text
    // pasted or copied without entering history.
    ("get_item_text", &["panel"]),
    ("paste_text", &["panel"]),
    ("copy_text", &["panel"]),
    // The custom transforms (3.5): the panel runs them, Settings edits them.
    ("list_transforms", &["panel", "settings"]),
    ("save_transforms", &["settings"]),
    // Templates (4.2): the panel makes, fills and pastes them.
    ("list_templates", &["panel"]),
    ("save_template", &["panel"]),
    ("remove_template", &["panel"]),
    ("template_sources", &["panel"]),
    // «وضع العرض» (5.1): the windows that draw content ask how it stands —
    // Settings too, for what the racks hold (integration of wave 5).
    ("presentation_state", &["panel", "switcher", "settings"]),
    // «الأكثر استخدامًا» (4.2): the panel shows it, Settings turns it on.
    ("get_usage", &["panel", "settings"]),
    ("set_usage_section", &["settings"]),
    ("dismiss_suggestion", &["panel"]),
    // «استخرج النص» (feature 09): one picture, read on request.
    ("ocr_item", &["panel"]),
    // Preferences and what they reach.
    ("get_settings", &["settings", "firstrun", "about"]),
    ("update_settings", &["panel", "settings", "firstrun"]),
    ("resume_capture", &["panel", "settings"]),
    ("restart_app", &["panel", "settings"]),
    ("clear_history", &["settings"]),
    ("export_backup", &["settings"]),
    ("import_backup", &["settings"]),
    ("inspect_backup", &["settings"]),
    // 5.3: an encrypted file, opened by its password, or forgotten.
    ("unlock_backup", &["settings"]),
    ("discard_backup", &["settings"]),
    ("clear_learning", &["settings"]),
    ("learning_summary", &["settings"]),
    ("list_running_apps", &["settings"]),
    ("firstrun_done", &["firstrun"]),
    ("answer_capture_consent", &["firstrun"]),
    // Updates: anyone may ask whether there is one; only its window installs.
    ("check_for_update", &["settings", "about", "update"]),
    ("download_and_install_update", &["update"]),
    ("restart_to_update", &["update"]),
    ("consume_update_intent", &["update"]),
    // The problem report, and the diagnostics Settings may copy.
    ("report_prepare", &["report"]),
    ("report_send", &["report"]),
    ("report_copy", &["report"]),
    ("report_copy_number", &["report"]),
    ("report_pick_image", &["report"]),
    ("report_paste_image", &["report"]),
    ("report_remove_image", &["report"]),
    ("diagnostics_copy", &["settings", "report"]),
    // «الرفوف» (م-ر١): the panel shows them and puts a row on one; Settings
    // shows and empties them, and checks a shortcut being recorded.
    ("get_racks", &["panel", "settings"]),
    ("put_on_rack", &["panel"]),
    // A chip clicked, or a rack's paste shortcut with the panel shown
    // (المرحلة ١٢): only the panel pastes.
    ("paste_from_rack", &["panel"]),
    ("clear_rack", &["panel", "settings"]),
    // A locked rack (المرحلة ١٣ب): its secret field and «اطلب التأكيد قبل
    // الفتح» are in Settings alone.
    ("seal_onto_rack", &["settings"]),
    ("set_locked_confirm", &["settings"]),
    // A queue's values, managed, and a batch split into one (3.2): the
    // panel alone shows and changes them.
    ("get_queue", &["panel"]),
    ("get_queue_text", &["panel"]),
    ("edit_queue", &["panel"]),
    ("add_to_queue", &["panel"]),
    // «سياسة كل تطبيق» (4.1): what is held from one app, reviewed and
    // forgotten on request — from Settings, and from the panel's exclusion.
    ("saved_from_app", &["panel", "settings"]),
    ("forget_from_app", &["panel", "settings"]),
    // «استبعد هذا التطبيق» from an item's preview (22), and its Undo, which
    // takes back the panel's own last exclusion and nothing else.
    ("exclude_app", &["panel"]),
    ("undo_exclude_app", &["panel"]),
    // «التجميع أثناء النسخ» (4.1): the panel starts, reviews and ends it.
    ("collect_start", &["panel"]),
    ("collect_state", &["panel"]),
    ("collect_cancel", &["panel"]),
    ("collect_finish", &["panel"]),
    ("check_hotkey", &["settings"]),
    // The racks' switcher (المرحلة ١٣): its keys, from its own page alone.
    ("switcher_key", &["switcher"]),
];

/// Commands any window may call: they open a window, open one fixed page in
/// the browser, or answer whether Accessibility is granted. Nothing checks
/// it at run time; the tests on both sides read it, so no command is left out
/// of both lists by accident.
#[cfg_attr(not(test), allow(dead_code))]
pub const OPEN: &[&str] = &[
    "show_panel",
    "open_settings",
    "open_about",
    "open_report",
    "open_updates",
    "open_repository",
    "open_privacy_policy",
    "ax_status",
    "request_accessibility",
    "open_accessibility_settings",
];

/// Whether the window labelled `label` may call `command`. Unknown commands
/// are refused.
pub fn allowed(label: &str, command: &str) -> bool {
    WINDOWS
        .iter()
        .find(|(name, _)| *name == command)
        .is_some_and(|(_, windows)| windows.contains(&label))
}

/// What a window other than Settings may change: capture on or off — the
/// panel's «تفعيل الالتقاط» and the welcome's answer — and nothing else. Every
/// field is named, so a new one cannot join the patch unseen.
pub fn patch_allowed(label: &str, patch: &crate::storage::SettingsPatch) -> bool {
    let crate::storage::SettingsPatch {
        hotkey,
        launch_at_login,
        history_limit,
        capture_enabled: _,
        respect_concealed,
        excluded_apps,
        app_policies,
        learning_enabled,
        first_run_shown,
        appearance,
        follow_system,
        retention_days,
        skip_secrets,
        ocr_enabled,
        racks,
        language,
    } = patch;
    // The welcome offers the language beside the capture question.
    label == "settings"
        || ((language.is_none() || label == "firstrun")
            && hotkey.is_none()
            && launch_at_login.is_none()
            && history_limit.is_none()
            && respect_concealed.is_none()
            && excluded_apps.is_none()
            && app_policies.is_none()
            && learning_enabled.is_none()
            && first_run_shown.is_none()
            && appearance.is_none()
            && follow_system.is_none()
            && retention_days.is_none()
            && skip_secrets.is_none()
            && ocr_enabled.is_none()
            && racks.is_none())
}

/// The check each guarded command makes first.
pub fn require(window: &tauri::WebviewWindow, command: &str) -> Result<(), String> {
    if allowed(window.label(), command) {
        Ok(())
    } else {
        Err(crate::commands::err::WRONG_WINDOW.into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_window_reaches_only_what_the_table_gives_it() {
        assert!(allowed("panel", "get_state"));
        assert!(
            !allowed("report", "get_state"),
            "the report window reads no shelf"
        );
        assert!(
            !allowed("settings", "paste_item"),
            "Settings pastes nothing"
        );
        assert!(allowed("settings", "diagnostics_copy"));
        assert!(!allowed("panel", "download_and_install_update"));
        assert!(!allowed("panel", "no_such_command"), "unknown is refused");
    }

    /// The panel shows clipboard content; it may turn capture on, not change
    /// the shortcut or the exclusions (review of م٥).
    #[test]
    fn only_settings_changes_more_than_capture() {
        use crate::storage::SettingsPatch;
        let capture = SettingsPatch {
            capture_enabled: Some(true),
            ..SettingsPatch::default()
        };
        let hotkey = SettingsPatch {
            hotkey: Some("Cmd+Shift+V".into()),
            ..SettingsPatch::default()
        };
        let exclusions = SettingsPatch {
            excluded_apps: Some(vec![]),
            capture_enabled: Some(true),
            ..SettingsPatch::default()
        };
        for label in ["panel", "firstrun"] {
            assert!(patch_allowed(label, &capture), "{label}");
            assert!(!patch_allowed(label, &hotkey), "{label}");
            assert!(!patch_allowed(label, &exclusions), "{label}");
        }
        assert!(patch_allowed("settings", &hotkey));
        assert!(patch_allowed("settings", &exclusions));
        // The racks' shortcuts and «بلا استعادة» are Settings' alone (م-ر١).
        let racks = SettingsPatch {
            racks: Some(crate::storage::RackPatch {
                restore_clipboard: Some(false),
                ..Default::default()
            }),
            ..SettingsPatch::default()
        };
        for label in ["panel", "firstrun"] {
            assert!(!patch_allowed(label, &racks), "{label}");
        }
        assert!(patch_allowed("settings", &racks));
        assert!(body_of("update_settings").contains("patch_allowed(window.label(), &settings)"));
    }

    /// The commands registered with Tauri, read from `main.rs`.
    fn registered() -> Vec<String> {
        let main = include_str!("main.rs");
        let list = &main[main.find("generate_handler![").unwrap()..];
        let list = &list[..list.find(']').unwrap()];
        list.split(',')
            .filter_map(|entry| entry.trim().rsplit("::").next())
            .filter(|name| !name.is_empty() && !name.contains('['))
            .map(str::to_string)
            .collect()
    }

    /// The body of `fn name` in whichever source file defines it.
    fn body_of(name: &str) -> &'static str {
        const SOURCES: [&str; 17] = [
            include_str!("commands.rs"),
            include_str!("transforms_store.rs"),
            include_str!("report.rs"),
            include_str!("updater.rs"),
            include_str!("backup.rs"),
            include_str!("racks.rs"),
            include_str!("hotkeys.rs"),
            include_str!("rack_session.rs"),
            include_str!("switcher.rs"),
            include_str!("consent.rs"),
            include_str!("rack_queue.rs"),
            include_str!("ocr.rs"),
            include_str!("capture_policy.rs"),
            include_str!("collect.rs"),
            include_str!("templates.rs"),
            include_str!("usage.rs"),
            include_str!("presentation.rs"),
        ];
        let header = format!("fn {name}(");
        for src in SOURCES {
            if let Some(at) = src.find(&header) {
                let rest = &src[at..];
                let open = rest.find("{\n").unwrap();
                let end = rest.find("\n}\n").unwrap();
                return &rest[open..end];
            }
        }
        panic!("no fn {name}");
    }

    /// Every registered command is either in the table or open to all, and
    /// nothing in either is stale.
    #[test]
    fn every_registered_command_is_placed() {
        let registered = registered();
        assert!(registered.len() > 30, "{registered:?}");
        for name in &registered {
            let guarded = WINDOWS.iter().any(|(c, _)| c == name);
            let open = OPEN.contains(&name.as_str());
            assert!(guarded ^ open, "{name}: guarded={guarded} open={open}");
        }
        for (name, _) in WINDOWS {
            assert!(registered.iter().any(|r| r == name), "stale: {name}");
        }
        for name in OPEN {
            assert!(registered.iter().any(|r| r == name), "stale: {name}");
        }
    }

    /// And every guarded command checks before it does anything.
    #[test]
    fn every_guarded_command_checks_its_window_first() {
        for (name, _) in WINDOWS {
            let body = body_of(name);
            let first = body
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty() && *l != "{" && !l.starts_with("//"))
                .unwrap_or_default();
            // The check exactly, with its `?`: a `let _ =` would pass any
            // looser test and guard nothing. The one command with nothing to
            // return refuses by returning early.
            let returns = format!("crate::access::require(&window, \"{name}\")?;");
            let silent = format!("if !crate::access::allowed(window.label(), \"{name}\") {{");
            assert!(
                first == returns || first == silent,
                "{name} starts with: {first}"
            );
        }
    }
}
