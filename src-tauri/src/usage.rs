//! «الأكثر استخدامًا» (phase 4.2, feature 15): an optional section of the
//! panel that ranks what is pasted often and lately, from the learning counts
//! each row already carries. Rust keeps only whether the section is shown and
//! which suggestions were ignored (`usage.json`): no text, and no order of its
//! own — the history's order and its ⌘1–9 are never touched.
//!
//! With learning off there are no suggestions; «مسح بيانات التعلّم» zeroes the
//! counts they rest on and forgets what was ignored (`forget`).

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::storage::{ClipItem, ItemKind, Store};
use crate::AppState;

/// The file, in the data folder.
pub const FILE: &str = "usage.json";
/// What every window hears when the section or its ignored list changes.
pub const CHANGED_EVENT: &str = "raff://usage-changed";

/// The most the section lists.
pub const MAX_SUGGESTIONS: usize = 20;
/// The most ignored suggestions kept, the oldest let go first.
const MAX_DISMISSED: usize = 1000;
/// A row is worth suggesting once pasted this often…
const MIN_PASTES: u32 = 2;
/// …or copied this often (a capture counts as the first).
const MIN_COPIES: u32 = 3;
/// A paste says far more than a copy: the section is for pasting.
const PASTE_WEIGHT: f64 = 5.0;
/// A use counts half as much after this long.
const HALF_LIFE_MS: f64 = 14.0 * 24.0 * 60.0 * 60.0 * 1000.0;

/// How strongly a row is suggested at `now`: its pastes (and, much less, its
/// copies), fading with the time since it was last used.
pub fn score(copies: u32, pastes: u32, last_used_at: u64, now: u64) -> f64 {
    let age = now.saturating_sub(last_used_at) as f64;
    (f64::from(pastes) * PASTE_WEIGHT + f64::from(copies)) * 0.5_f64.powf(age / HALF_LIFE_MS)
}

/// The ids to suggest, the strongest first: texts alone, used often enough,
/// not ignored.
pub fn rank<'a>(
    rows: impl Iterator<Item = &'a ClipItem>,
    dismissed: &HashSet<&str>,
    now: u64,
) -> Vec<String> {
    let mut ranked: Vec<(f64, u64, &str)> = rows
        .filter(|row| row.kind != ItemKind::Image)
        .filter(|row| row.paste_count >= MIN_PASTES || row.copy_count >= MIN_COPIES)
        .filter(|row| !dismissed.contains(row.id.as_str()))
        .map(|row| {
            (
                score(row.copy_count, row.paste_count, row.last_used_at, now),
                row.last_used_at,
                row.id.as_str(),
            )
        })
        .collect();
    ranked.sort_by(|a, b| b.0.total_cmp(&a.0).then(b.1.cmp(&a.1)));
    ranked
        .into_iter()
        .take(MAX_SUGGESTIONS)
        .map(|(_, _, id)| id.to_owned())
        .collect()
}

#[derive(Serialize, Deserialize, Clone, Default, PartialEq, Eq, Debug)]
struct File {
    #[serde(default)]
    version: u32,
    /// Off until chosen: the section is optional.
    #[serde(default)]
    enabled: bool,
    #[serde(default)]
    dismissed: Vec<String>,
}

/// The section as a window shows it.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct UsageView {
    pub enabled: bool,
    pub learning: bool,
    /// Ranked; empty while the section is off or learning is.
    pub ids: Vec<String>,
}

/// The file in memory, and where it is kept.
pub struct UsageState {
    dir: PathBuf,
    file: Mutex<File>,
    /// Ignored suggestions of rows kept in memory alone (4.1): held here and
    /// never written, so `usage.json` names no such row.
    in_memory: Mutex<HashSet<String>>,
}

impl UsageState {
    /// A missing or unreadable file is the section as it starts.
    pub fn open(dir: &Path) -> Self {
        let file = fs::read(dir.join(FILE))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default();
        Self {
            dir: dir.to_path_buf(),
            file: Mutex::new(file),
            in_memory: Mutex::new(HashSet::new()),
        }
    }

    fn change(&self, change: impl FnOnce(&mut File)) -> Result<(), String> {
        let mut held = self.file.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = held.clone();
        change(&mut next);
        if next != *held {
            next.version = 1;
            crate::templates::write_json(&self.dir, FILE, &next)?;
            *held = next;
        }
        Ok(())
    }

    pub fn set_enabled(&self, enabled: bool) -> Result<(), String> {
        self.change(|file| file.enabled = enabled)
    }

    /// `memory_only`: the row is kept in memory alone by its app's policy
    /// (4.1), so its id stays in memory too.
    pub fn dismiss(&self, id: &str, memory_only: bool) -> Result<(), String> {
        if memory_only {
            let mut held = self.in_memory.lock().unwrap_or_else(|e| e.into_inner());
            held.insert(id.to_owned());
            return Ok(());
        }
        self.change(|file| {
            if !file.dismissed.iter().any(|held| held == id) {
                file.dismissed.push(id.to_owned());
                let over = file.dismissed.len().saturating_sub(MAX_DISMISSED);
                file.dismissed.drain(..over);
            }
        })
    }

    /// Forgets what was ignored, as «مسح بيانات التعلّم» clears the counts.
    pub fn forget(&self) -> Result<(), String> {
        self.in_memory
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clear();
        self.change(|file| file.dismissed.clear())
    }

    pub fn view(&self, store: &Store, now: u64) -> UsageView {
        let file = self.file.lock().unwrap_or_else(|e| e.into_inner());
        let learning = store.settings.learning_enabled;
        let ids = if file.enabled && learning {
            let in_memory = self.in_memory.lock().unwrap_or_else(|e| e.into_inner());
            let dismissed = file
                .dismissed
                .iter()
                .chain(in_memory.iter())
                .map(String::as_str)
                .collect();
            rank(
                store.pinned.iter().chain(store.history.iter()),
                &dismissed,
                now,
            )
        } else {
            Vec::new()
        };
        UsageView {
            enabled: file.enabled,
            learning,
            ids,
        }
    }
}

#[tauri::command(async)]
pub fn get_usage(
    window: tauri::WebviewWindow,
    state: State<'_, UsageState>,
    app_state: State<'_, AppState>,
) -> Result<UsageView, String> {
    crate::access::require(&window, "get_usage")?;
    let store = crate::lock_store(&app_state.store);
    Ok(state.view(&store, crate::storage::now_ms()))
}

/// Shows the section in the panel, or takes it away (Settings).
#[tauri::command(async)]
pub fn set_usage_section(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, UsageState>,
    enabled: bool,
) -> Result<(), String> {
    crate::access::require(&window, "set_usage_section")?;
    state.set_enabled(enabled)?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// «تجاهل الاقتراح»: the item leaves the section and stays in history.
#[tauri::command(async)]
pub fn dismiss_suggestion(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, UsageState>,
    app_state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    crate::access::require(&window, "dismiss_suggestion")?;
    let memory_only = crate::lock_store(&app_state.store)
        .find(&id)
        .is_some_and(|item| item.memory_only);
    state.dismiss(&id, memory_only)?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const HOUR: u64 = 60 * 60 * 1000;
    const DAY: u64 = 24 * HOUR;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "raff-usage-{tag}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn row(id: &str, copies: u32, pastes: u32, last_used_at: u64) -> ClipItem {
        ClipItem {
            id: id.into(),
            kind: ItemKind::Text,
            text: id.into(),
            html: None,
            rtf: None,
            image_file: None,
            thumb_file: None,
            hash: None,
            source_app_bundle_id: String::new(),
            source_app: String::new(),
            created_at: last_used_at,
            is_pinned: false,
            pinned_order: None,
            copy_count: copies,
            paste_count: pastes,
            last_used_at,
            label: None,
            ocr_text: None,
            memory_only: false,
            expires_at: None,
            ends_on_lock: false,
        }
    }

    fn ranked(rows: &[ClipItem], dismissed: &[&str], now: u64) -> Vec<String> {
        rank(rows.iter(), &dismissed.iter().copied().collect(), now)
    }

    /// The feature's own example.
    #[test]
    fn a_signature_pasted_often_comes_before_a_paragraph_only_copied() {
        let now = 100 * DAY;
        let rows = [
            row("paragraph", 10, 0, now - HOUR),
            row("signature", 1, 30, now - 2 * HOUR),
        ];
        assert_eq!(ranked(&rows, &[], now), ["signature", "paragraph"]);
    }

    #[test]
    fn what_was_used_long_ago_gives_way() {
        let now = 1000 * DAY;
        let rows = [
            row("old", 1, 30, now - 120 * DAY),
            row("new", 1, 4, now - DAY),
        ];
        assert_eq!(ranked(&rows, &[], now), ["new", "old"]);
    }

    #[test]
    fn rarely_used_pictures_and_ignored_rows_are_left_out() {
        let now = DAY;
        let mut picture = row("picture", 9, 9, now);
        picture.kind = ItemKind::Image;
        let rows = [
            row("once", 1, 1, now),
            picture,
            row("ignored", 1, 5, now),
            row("kept", 1, 2, now),
        ];
        assert_eq!(ranked(&rows, &["ignored"], now), ["kept"]);
    }

    #[test]
    fn off_until_chosen_and_nothing_with_learning_off() {
        let dir = temp_dir("view");
        let mut store = Store::load(dir.join("shelf"));
        store.history.push(row("sig", 1, 30, 5));
        let state = UsageState::open(&dir);
        assert_eq!(
            state.view(&store, 10),
            UsageView {
                enabled: false,
                learning: true,
                ids: vec![]
            }
        );
        state.set_enabled(true).unwrap();
        assert_eq!(state.view(&store, 10).ids, ["sig"]);
        assert!(UsageState::open(&dir).view(&store, 10).enabled);
        store.settings.learning_enabled = false;
        assert!(state.view(&store, 10).ids.is_empty());
    }

    #[test]
    fn clearing_the_learning_data_removes_the_results() {
        let dir = temp_dir("clear");
        let mut store = Store::load(dir.join("shelf"));
        store.history.push(row("sig", 1, 30, 5));
        store.history.push(row("note", 1, 3, 5));
        let state = UsageState::open(&dir);
        state.set_enabled(true).unwrap();
        state.dismiss("note", false).unwrap();
        assert_eq!(state.view(&store, 10).ids, ["sig"]);
        store.clear_learning();
        state.forget().unwrap();
        assert!(state.view(&store, 10).ids.is_empty());
        store.history[1].paste_count = 3;
        assert_eq!(state.view(&store, 10).ids, ["note"], "no longer ignored");
    }

    /// Wave 4: a row kept in memory alone until the screen locks is
    /// suggested while it lives, and never once the lock has ended it.
    #[test]
    fn a_row_kept_until_the_lock_leaves_the_section_with_it() {
        let dir = temp_dir("lock");
        let mut store = Store::load(dir.join("shelf"));
        store.history.push(row("sig", 1, 30, 5));
        let mut chat = row("chat", 1, 40, 5);
        chat.memory_only = true;
        chat.ends_on_lock = true;
        store.history.push(chat);
        let state = UsageState::open(&dir);
        state.set_enabled(true).unwrap();
        assert_eq!(state.view(&store, 10).ids, ["chat", "sig"]);
        assert!(store.end_at_lock());
        assert_eq!(state.view(&store, 10).ids, ["sig"]);
    }

    /// 4.1: ignoring a row kept in memory alone hides it, and writes no id.
    #[test]
    fn ignoring_a_row_kept_in_memory_writes_nothing() {
        let dir = temp_dir("memory");
        let mut store = Store::load(dir.join("shelf"));
        store.history.push(row("sig", 1, 30, 5));
        store.history.push(row("chat", 1, 30, 5));
        let state = UsageState::open(&dir);
        state.set_enabled(true).unwrap();
        state.dismiss("chat", true).unwrap();
        assert_eq!(state.view(&store, 10).ids, ["sig"]);
        let written = fs::read_to_string(dir.join(FILE)).unwrap();
        assert!(!written.contains("chat"), "{written}");
        assert!(UsageState::open(&dir)
            .view(&store, 10)
            .ids
            .contains(&"chat".to_owned()));
        state.forget().unwrap();
        assert_eq!(state.view(&store, 10).ids.len(), 2);
    }
}
