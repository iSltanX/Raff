//! «سياسة كل تطبيق» (feature 20, 4.1): for one app, three things decided
//! apart — whether what is copied in it is captured at all, whether it is
//! kept in memory alone or on this Mac's disk, and how long it lives: the
//! general limits, a number of days, or until an event ends it (the screen
//! locking, or رفّ quitting).
//!
//! The order is fixed: the excluded apps first (`Settings::excluded_apps`,
//! and an app whose policy refuses capture is one more of them), then the
//! app's own policy, then the general settings for every app not given one.
//!
//! A policy decides each copy when it is made. Changing it changes the
//! copies after; what was kept before is left as it was until the user asks,
//! in so many words, to review it and forget it (`forget_from_app`).
//!
//! Memory alone means exactly that: the row is held with the others, shown,
//! searched and pasted, but every write of the history layer and of the
//! journals leaves it out (`Store::durable_history`), and a copy of the same
//! text from an app kept on disk never takes its source or its date. A
//! picture from such an app is not captured: a picture is only ever kept as
//! a file.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::storage::{ClipItem, Settings};
use crate::AppState;

/// The most apps that may have a policy of their own.
pub const MAX_POLICIES: usize = 200;
/// The longest a number of days may be: ten years.
pub const MAX_DAYS: u32 = 3650;

/// Where an app's copies are kept.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum Storage {
    #[default]
    Disk,
    Memory,
}

/// How long an app's copies live.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Retention {
    /// The general limits: the count, the size and «احذف بعد».
    #[default]
    General,
    /// This many days from the copy.
    Days { days: u32 },
    /// Until the screen locks, the Mac sleeps or the user logs out.
    Lock,
    /// Until رفّ quits: memory alone, by its nature.
    Session,
}

/// One app's policy.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct AppPolicy {
    pub bundle_id: String,
    /// The app's name as it was when the policy was made, for Settings.
    pub name: String,
    pub capture: bool,
    pub storage: Storage,
    pub retention: Retention,
}

impl Default for AppPolicy {
    fn default() -> Self {
        Self {
            bundle_id: String::new(),
            name: String::new(),
            capture: true,
            storage: Storage::Disk,
            retention: Retention::General,
        }
    }
}

/// Where and for how long one copy is kept, worked out when it is made.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Placement {
    pub memory: bool,
    /// Milliseconds since the epoch past which the row goes.
    pub expires_at: Option<u64>,
    pub ends_on_lock: bool,
}

/// The policies as they may be kept: one per app, a known id each, days
/// within bounds, and «until رفّ quits» held in memory, which is the only
/// place it can be true. Later entries for an app give way to the first.
pub fn normalize(policies: Vec<AppPolicy>) -> Vec<AppPolicy> {
    let mut kept: Vec<AppPolicy> = Vec::new();
    for mut policy in policies {
        policy.bundle_id = policy.bundle_id.trim().to_string();
        policy.name = policy.name.trim().chars().take(120).collect();
        if policy.bundle_id.is_empty()
            || policy.bundle_id.len() > 255
            || kept.iter().any(|p| p.bundle_id == policy.bundle_id)
        {
            continue;
        }
        if let Retention::Days { days } = &mut policy.retention {
            *days = (*days).clamp(1, MAX_DAYS);
        }
        if policy.retention == Retention::Session {
            policy.storage = Storage::Memory;
        }
        kept.push(policy);
        if kept.len() == MAX_POLICIES {
            break;
        }
    }
    kept
}

/// The policy of the app with `bundle_id`, if it has one. A copy whose
/// source is unknown has none: the general settings decide it.
pub fn policy_for<'a>(settings: &'a Settings, bundle_id: &str) -> Option<&'a AppPolicy> {
    if bundle_id.is_empty() {
        return None;
    }
    settings
        .app_policies
        .iter()
        .find(|policy| policy.bundle_id == bundle_id)
}

/// Every app nothing is captured from: the excluded ones, and those whose
/// policy refuses capture. Decided before the pasteboard is read.
pub fn blocked_apps(settings: &Settings) -> Vec<String> {
    let mut blocked = settings.excluded_apps.clone();
    blocked.extend(
        settings
            .app_policies
            .iter()
            .filter(|policy| !policy.capture)
            .map(|policy| policy.bundle_id.clone()),
    );
    blocked
}

/// A row kept in memory alone, refused by a rack that writes to disk (4.1,
/// Sultan's decision): it goes on a temporary rack or a temporary queue alone.
pub const MEMORY_ONLY_RACK: &str = "raff/memory-only-rack";

/// Whether rack kind `kind` may hold what is kept in memory alone: the two
/// kinds that are never written to disk.
pub fn rack_takes_memory(kind: crate::storage::RackKind) -> bool {
    matches!(
        kind,
        crate::storage::RackKind::Temporary | crate::storage::RackKind::TemporaryQueue
    )
}

/// Every app whose copies are kept in memory alone and still captured.
pub fn memory_apps(settings: &Settings) -> Vec<String> {
    settings
        .app_policies
        .iter()
        .filter(|policy| policy.capture && policy.storage == Storage::Memory)
        .map(|policy| policy.bundle_id.clone())
        .collect()
}

/// Where a copy from `bundle_id`, made at `now`, is kept.
pub fn placement(settings: &Settings, bundle_id: &str, now: u64) -> Placement {
    let Some(policy) = policy_for(settings, bundle_id) else {
        return Placement::default();
    };
    let day = 24 * 60 * 60 * 1000;
    Placement {
        memory: policy.storage == Storage::Memory,
        expires_at: match policy.retention {
            Retention::Days { days } => Some(now.saturating_add(u64::from(days) * day)),
            _ => None,
        },
        ends_on_lock: policy.retention == Retention::Lock,
    }
}

/// Whether a copy from `bundle_id` is kept in memory alone.
pub fn in_memory(settings: &Settings, bundle_id: &str) -> bool {
    placement(settings, bundle_id, 0).memory
}

/// Whether a row's time is up at `now`.
pub fn expired(item: &ClipItem, now: u64) -> bool {
    item.expires_at.is_some_and(|at| at <= now)
}

/// What رفّ holds now from one app, for «راجع ما حُفظ».
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SavedFromApp {
    /// In history, on disk.
    pub on_disk: usize,
    /// In history, in memory alone.
    pub in_memory: usize,
    /// Pinned: kept by the user's own choice, never forgotten from here.
    pub pinned: usize,
}

/// Counts what is held from `bundle_id`.
pub fn saved_from(history: &[ClipItem], pinned: &[ClipItem], bundle_id: &str) -> SavedFromApp {
    let from = |item: &&ClipItem| item.source_app_bundle_id == bundle_id;
    SavedFromApp {
        on_disk: history
            .iter()
            .filter(from)
            .filter(|i| !i.memory_only)
            .count(),
        in_memory: history
            .iter()
            .filter(from)
            .filter(|i| i.memory_only)
            .count(),
        pinned: pinned.iter().filter(from).count(),
    }
}

/// «راجع ما حُفظ»: how much is held from one app.
#[tauri::command]
pub fn saved_from_app(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    bundle_id: String,
) -> Result<SavedFromApp, String> {
    crate::access::require(&window, "saved_from_app")?;
    let store = crate::lock_store(&state.store);
    Ok(saved_from(&store.history, &store.pinned, bundle_id.trim()))
}

/// «احذف ما حُفظ منه»: every history row from one app, asked for in so many
/// words. Pinned rows stay: the user kept them. Answers how many went.
#[tauri::command(async)]
pub fn forget_from_app(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    bundle_id: String,
) -> Result<usize, String> {
    crate::access::require(&window, "forget_from_app")?;
    let bundle_id = bundle_id.trim();
    if bundle_id.is_empty() {
        return Err(crate::i18n::t("privacy.no_source").into());
    }
    let gone = crate::lock_store(&state.store)
        .forget_source(bundle_id)
        .map_err(|detail| crate::commands::save_failed_code(&detail))?;
    if gone > 0 {
        let _ = app.emit("raff://changed", ());
    }
    Ok(gone)
}

/// The app the panel last excluded, while its Undo may still take it back.
static LAST_EXCLUDED: std::sync::Mutex<Option<String>> = std::sync::Mutex::new(None);

/// What the panel is told after «استبعد هذا التطبيق».
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Excluded {
    /// False when the app was excluded already: nothing changed, and
    /// there is nothing to take back.
    pub added: bool,
    /// What is still held from it, for «راجع ما حُفظ» — never deleted here.
    pub saved: SavedFromApp,
}

/// Saves the settings with `change` made to the excluded apps. True when
/// they changed.
fn change_exclusions(
    state: &AppState,
    change: impl FnOnce(&mut Vec<String>) -> bool,
) -> Result<bool, String> {
    let mut store = crate::lock_store(&state.store);
    let mut settings = store.settings.clone();
    if !change(&mut settings.excluded_apps) {
        return Ok(false);
    }
    store
        .update_settings_persisted(settings)
        .map_err(|detail| crate::commands::save_failed_code(&detail))?;
    Ok(true)
}

/// «استبعد هذا التطبيق من الحفظ» (22): from the next copy on, nothing is
/// captured from it. What was kept before stays until the user reviews it.
#[tauri::command]
pub fn exclude_app(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<AppState>,
    bundle_id: String,
) -> Result<Excluded, String> {
    crate::access::require(&window, "exclude_app")?;
    let bundle_id = bundle_id.trim().to_string();
    if bundle_id.is_empty() {
        return Err(crate::i18n::t("privacy.no_source").into());
    }
    let added = change_exclusions(&state, |apps| {
        if apps.contains(&bundle_id) {
            return false;
        }
        apps.push(bundle_id.clone());
        true
    })?;
    *LAST_EXCLUDED.lock().unwrap_or_else(|p| p.into_inner()) = added.then(|| bundle_id.clone());
    if added {
        let _ = app.emit("raff://changed", ());
    }
    let store = crate::lock_store(&state.store);
    Ok(Excluded {
        added,
        saved: saved_from(&store.history, &store.pinned, &bundle_id),
    })
}

/// Its Undo: the panel's own last exclusion, and only that one, taken back.
#[tauri::command]
pub fn undo_exclude_app(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<AppState>,
    bundle_id: String,
) -> Result<bool, String> {
    crate::access::require(&window, "undo_exclude_app")?;
    let mut last = LAST_EXCLUDED.lock().unwrap_or_else(|p| p.into_inner());
    if last.as_deref() != Some(bundle_id.trim()) {
        return Ok(false);
    }
    let undone = change_exclusions(&state, |apps| {
        let before = apps.len();
        apps.retain(|id| id != bundle_id.trim());
        apps.len() != before
    })?;
    *last = None;
    if undone {
        let _ = app.emit("raff://changed", ());
    }
    Ok(undone)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{ItemKind, Store, HISTORY_FILE};
    use std::path::Path;

    const BROWSER: (&str, &str) = ("Browser Example", "com.example.browser");
    const MESSAGES: (&str, &str) = ("Messages Example", "com.example.messages");

    fn source((name, id): (&str, &str)) -> (String, String) {
        (name.to_string(), id.to_string())
    }

    fn memory_policy() -> AppPolicy {
        AppPolicy {
            bundle_id: MESSAGES.1.into(),
            name: MESSAGES.0.into(),
            storage: Storage::Memory,
            retention: Retention::Session,
            ..AppPolicy::default()
        }
    }

    /// A data folder of its own, removed with the test.
    struct Folder(std::path::PathBuf);

    impl Folder {
        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn store_with(policies: Vec<AppPolicy>) -> (Folder, std::sync::Mutex<Store>) {
        let dir =
            Folder(std::env::temp_dir().join(format!("raff-policy-{}", uuid::Uuid::new_v4())));
        std::fs::create_dir_all(dir.path()).unwrap();
        let mut store = Store::load(dir.path().to_path_buf());
        store.settings.capture_enabled = true;
        store.settings.app_policies = normalize(policies);
        (dir, std::sync::Mutex::new(store))
    }

    fn copy(store: &std::sync::Mutex<Store>, text: &str, from: (&str, &str)) {
        crate::storage::capture_and_persist(store, |s| {
            s.capture(
                ItemKind::Text,
                text.into(),
                Some(format!("<b>{text}</b>")),
                None,
                None,
                None,
                None,
                source(from),
            )
        })
        .unwrap();
    }

    /// Every byte of every file under `dir`.
    fn everything_on_disk(dir: &Path) -> String {
        let mut all = String::new();
        for entry in std::fs::read_dir(dir).unwrap().flatten() {
            let path = entry.path();
            if path.is_dir() {
                all.push_str(&everything_on_disk(&path));
            } else {
                all.push_str(&String::from_utf8_lossy(&std::fs::read(&path).unwrap()));
            }
        }
        all
    }

    #[test]
    fn exclusion_comes_first_then_the_policy_then_the_general_settings() {
        let settings = Settings {
            excluded_apps: vec![MESSAGES.1.into()],
            app_policies: normalize(vec![
                memory_policy(),
                AppPolicy {
                    bundle_id: "com.example.mail".into(),
                    capture: false,
                    ..AppPolicy::default()
                },
            ]),
            ..Settings::default()
        };
        let blocked = blocked_apps(&settings);
        assert!(blocked.contains(&MESSAGES.1.to_string()), "excluded first");
        assert!(blocked.contains(&"com.example.mail".to_string()));
        assert!(!blocked.contains(&BROWSER.1.to_string()));
        assert_eq!(placement(&settings, BROWSER.1, 5), Placement::default());
        assert_eq!(placement(&settings, "", 5), Placement::default(), "unknown");
        assert!(placement(&settings, MESSAGES.1, 5).memory);
    }

    #[test]
    fn days_lock_and_session() {
        let settings = Settings {
            app_policies: normalize(vec![
                AppPolicy {
                    bundle_id: "a".into(),
                    retention: Retention::Days { days: 2 },
                    ..AppPolicy::default()
                },
                AppPolicy {
                    bundle_id: "b".into(),
                    retention: Retention::Lock,
                    ..AppPolicy::default()
                },
                AppPolicy {
                    bundle_id: "c".into(),
                    retention: Retention::Session,
                    ..AppPolicy::default()
                },
                AppPolicy {
                    bundle_id: "d".into(),
                    retention: Retention::Days { days: 0 },
                    ..AppPolicy::default()
                },
            ]),
            ..Settings::default()
        };
        let day = 24 * 60 * 60 * 1000;
        assert_eq!(placement(&settings, "a", 10).expires_at, Some(10 + 2 * day));
        assert!(placement(&settings, "b", 10).ends_on_lock);
        assert!(
            !placement(&settings, "b", 10).memory,
            "on disk until the lock"
        );
        assert!(placement(&settings, "c", 10).memory, "session is memory");
        assert_eq!(
            placement(&settings, "d", 0).expires_at,
            Some(day),
            "at least a day"
        );
    }

    #[test]
    fn normalize_keeps_one_policy_per_app() {
        let kept = normalize(vec![
            AppPolicy {
                bundle_id: " com.x ".into(),
                capture: false,
                ..AppPolicy::default()
            },
            AppPolicy {
                bundle_id: "com.x".into(),
                ..AppPolicy::default()
            },
            AppPolicy::default(),
        ]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].bundle_id, "com.x");
        assert!(!kept[0].capture);
    }

    /// The acceptance test of feature 20: the same text from two apps with two
    /// policies. Each stays by its own policy, and nothing of the one kept in
    /// memory — its source, its rich text — reaches any file, merged or not.
    #[test]
    fn the_same_text_from_two_policies() {
        for memory_first in [true, false] {
            let (dir, store) = store_with(vec![memory_policy()]);
            let shared = "نص مشترك بين تطبيقين";
            if memory_first {
                copy(&store, shared, MESSAGES);
                copy(&store, shared, BROWSER);
            } else {
                copy(&store, shared, BROWSER);
                copy(&store, shared, MESSAGES);
            }
            copy(&store, "رسالة في الذاكرة وحدها", MESSAGES);
            copy(&store, "رسالة في الذاكرة وحدها", MESSAGES);
            {
                let s = store.lock().unwrap();
                let disk: Vec<_> = s.history.iter().filter(|i| !i.memory_only).collect();
                assert_eq!(disk.len(), 1, "memory_first={memory_first}");
                assert_eq!(disk[0].source_app_bundle_id, BROWSER.1);
                assert_eq!(disk[0].text, shared);
                let memory: Vec<_> = s.history.iter().filter(|i| i.memory_only).collect();
                assert!(memory.iter().all(|i| i.source_app_bundle_id == MESSAGES.1));
                assert!(memory.iter().any(|i| i.text == "رسالة في الذاكرة وحدها"));
            }
            let on_disk = everything_on_disk(dir.path());
            assert!(on_disk.contains(shared), "the browser's copy is kept");
            for leak in [MESSAGES.0, MESSAGES.1, "رسالة في الذاكرة وحدها"] {
                assert!(
                    !on_disk.contains(leak),
                    "{leak} on disk (memory_first={memory_first})"
                );
            }
        }
    }

    /// A row in memory, deleted with Undo, or pushed out by the count while
    /// a pin is journaled, still never reaches a file.
    #[test]
    fn the_journals_leave_memory_rows_out() {
        let (dir, store) = store_with(vec![memory_policy()]);
        copy(&store, "سرّ الذاكرة", MESSAGES);
        copy(&store, "من المتصفح", BROWSER);
        let mut s = store.lock().unwrap();
        let id = s.history.iter().find(|i| i.memory_only).unwrap().id.clone();
        let token = s.delete_reversible(&id).unwrap();
        assert!(!everything_on_disk(dir.path()).contains("سرّ الذاكرة"));
        assert!(s.undo_delete(&token).is_ok());
        assert!(s.history.iter().any(|i| i.memory_only), "undo still works");
        assert!(!everything_on_disk(dir.path()).contains("سرّ الذاكرة"));
        assert!(dir.path().join(HISTORY_FILE).exists());
    }

    /// 4.1 (review): deleting a disk row between two memory rows, with Undo,
    /// names neither of them in the journal — no id, no date.
    #[test]
    fn the_undo_journal_names_no_memory_neighbour() {
        let (dir, store) = store_with(vec![memory_policy()]);
        copy(&store, "قبله على القرص", BROWSER);
        copy(&store, "جار في الذاكرة أ", MESSAGES);
        copy(&store, "المحذوف", BROWSER);
        copy(&store, "جار في الذاكرة ب", MESSAGES);
        let mut s = store.lock().unwrap();
        let memory_ids: Vec<String> = s
            .history
            .iter()
            .filter(|i| i.memory_only)
            .map(|i| i.id.clone())
            .collect();
        let id = s
            .history
            .iter()
            .find(|i| i.text == "المحذوف")
            .unwrap()
            .id
            .clone();
        let token = s.delete_reversible(&id).unwrap();
        let journal = everything_on_disk(dir.path());
        assert!(journal.contains("المحذوف"), "the journal is written");
        for memory_id in &memory_ids {
            assert!(
                !journal.contains(memory_id.as_str()),
                "a memory neighbour's id"
            );
        }
        let disk_neighbour = s
            .history
            .iter()
            .find(|i| i.text == "قبله على القرص")
            .unwrap()
            .id
            .clone();
        assert!(
            journal.contains(disk_neighbour.as_str()),
            "the nearest disk row stands in"
        );
        assert!(s.undo_delete(&token).is_ok());
        let texts: Vec<_> = s.history.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(
            texts,
            [
                "جار في الذاكرة ب",
                "المحذوف",
                "جار في الذاكرة أ",
                "قبله على القرص"
            ]
        );
    }

    /// 4.1 (review): forgetting an app ends a delete waiting in its Undo
    /// window first, so the journal keeps no row from it and Undo brings none
    /// back.
    #[test]
    fn forgetting_an_app_ends_a_pending_delete_first() {
        let (dir, store) = store_with(Vec::new());
        copy(&store, "من البريد يُحذف", MESSAGES);
        copy(&store, "من البريد يبقى للنسيان", MESSAGES);
        let mut s = store.lock().unwrap();
        let id = s
            .history
            .iter()
            .find(|i| i.text == "من البريد يُحذف")
            .unwrap()
            .id
            .clone();
        let token = s.delete_reversible(&id).unwrap();
        assert!(
            everything_on_disk(dir.path()).contains("من البريد يُحذف"),
            "journaled"
        );
        assert_eq!(s.forget_source(MESSAGES.1).unwrap(), 1);
        assert!(s.undo_delete(&token).is_err(), "nothing left to undo");
        assert!(s.history.is_empty());
        let on_disk = everything_on_disk(dir.path());
        assert!(!on_disk.contains("من البريد"), "{on_disk}");
    }

    /// 4.1 (Sultan's decision): what is kept in memory alone goes on a
    /// temporary rack or queue alone — the two kinds never written to disk —
    /// and every way onto a rack from the panel asks.
    #[test]
    fn memory_rows_go_on_temporary_racks_alone() {
        use crate::storage::RackKind;
        assert!(rack_takes_memory(RackKind::Temporary));
        assert!(rack_takes_memory(RackKind::TemporaryQueue));
        for kind in [RackKind::Normal, RackKind::Queue, RackKind::Locked] {
            assert!(!rack_takes_memory(kind), "{kind:?}");
        }
        let body = |src: &'static str, name: &str| {
            let at = src.find(&format!("pub fn {name}(")).unwrap();
            let rest = &src[at..];
            rest[..rest.find("\n}\n").unwrap()].to_string()
        };
        for (src, name) in [
            (include_str!("racks.rs"), "put_on_rack"),
            (include_str!("rack_queue.rs"), "add_to_queue"),
        ] {
            let body = body(src, name);
            assert!(body.contains("memory_only"), "{name} asks the row");
            assert!(body.contains("rack_takes_memory("), "{name} asks the rack");
            assert!(body.contains("MEMORY_ONLY_RACK"), "{name} refuses by name");
        }
        assert!(
            body(include_str!("rack_queue.rs"), "add_to_queue").contains("memory == Some(true)")
        );
    }

    /// The lock ends what is kept until it, on disk or in memory; the rest stays.
    #[test]
    fn the_lock_ends_what_waits_for_it() {
        let (dir, store) = store_with(vec![
            AppPolicy {
                bundle_id: BROWSER.1.into(),
                retention: Retention::Lock,
                ..AppPolicy::default()
            },
            memory_policy(),
        ]);
        copy(&store, "حتى القفل", BROWSER);
        copy(&store, "حتى الخروج", MESSAGES);
        copy(&store, "عام", ("Other", "com.example.other"));
        assert!(everything_on_disk(dir.path()).contains("حتى القفل"));
        let mut s = store.lock().unwrap();
        assert!(s.end_at_lock());
        let texts: Vec<_> = s.history.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(texts, ["عام", "حتى الخروج"]);
        assert!(!everything_on_disk(dir.path()).contains("حتى القفل"));
        assert!(!s.end_at_lock(), "nothing left to end");
    }

    /// Days: a row whose time is up goes at the next prune.
    #[test]
    fn days_end_a_row() {
        let (_dir, store) = store_with(vec![AppPolicy {
            bundle_id: BROWSER.1.into(),
            retention: Retention::Days { days: 1 },
            ..AppPolicy::default()
        }]);
        copy(&store, "يوم واحد", BROWSER);
        let mut s = store.lock().unwrap();
        assert!(s.history[0].expires_at.is_some());
        s.history[0].expires_at = Some(1);
        drop(s);
        copy(&store, "بعده", ("Other", "com.example.other"));
        let s = store.lock().unwrap();
        assert!(s.history.iter().all(|i| i.text != "يوم واحد"));
    }

    /// A changed policy changes the copies after it; the rows from before
    /// stay until the user forgets them on purpose.
    #[test]
    fn a_change_is_for_what_comes_next_and_forgetting_is_asked_for() {
        let (dir, store) = store_with(Vec::new());
        copy(&store, "قبل السياسة", MESSAGES);
        store.lock().unwrap().settings.app_policies = normalize(vec![memory_policy()]);
        copy(&store, "بعد السياسة", MESSAGES);
        let mut s = store.lock().unwrap();
        let before = s.history.iter().find(|i| i.text == "قبل السياسة").unwrap();
        assert!(!before.memory_only, "the old row is left as it was");
        assert_eq!(
            saved_from(&s.history, &s.pinned, MESSAGES.1),
            SavedFromApp {
                on_disk: 1,
                in_memory: 1,
                pinned: 0
            }
        );
        assert_eq!(s.forget_source(MESSAGES.1).unwrap(), 2);
        assert!(s.history.is_empty());
        assert!(!everything_on_disk(dir.path()).contains("قبل السياسة"));
    }

    /// Pinning a row held in memory is the user's own choice to keep it.
    #[test]
    fn a_pin_keeps_a_memory_row_on_purpose() {
        let (dir, store) = store_with(vec![memory_policy()]);
        copy(&store, "أريد الاحتفاظ بها", MESSAGES);
        let mut s = store.lock().unwrap();
        let id = s.history[0].id.clone();
        assert!(s.toggle_pin(&id));
        s.save_pinned();
        assert!(!s.pinned[0].memory_only);
        assert!(everything_on_disk(dir.path()).contains("أريد الاحتفاظ بها"));
    }
}
