//! The racks' queues and names (3.2).
//!
//! - **Names (05):** a rack may carry a name and a symbol, from its settings;
//!   its number and its shortcuts stay what they were. `label` is what the
//!   HUD, the menu-bar menu, the switcher's voice and the reasons call it:
//!   «2 · الردود», or «2» with no name.
//! - **Managing a queue (03):** every value it holds, moved, reversed,
//!   removed, its first sent to its end, and «استعد آخر عنصر»: the last value
//!   a paste took off it comes back to its front — once.
//! - **A batch (02):** the values «قسّم إلى طابور» made, added together or
//!   not at all: a batch larger than the room left is refused, and the page
//!   shows the room first.
//! - **Repeating (04):** «كرّر الطابور» keeps every value and moves a place
//!   on with each paste, back to the first after the last
//!   (`RackStore::finish_paste`).
//! - **The temporary queue (23):** a queue in memory alone — never written,
//!   whatever «أفرغ الرفوف عند إعادة التشغيل» says — emptied, with its undo
//!   memory, when its time is up, the screen locks, the Mac sleeps, another
//!   user switches in, or رفّ quits (`racks.rs`, `rack_wipe.rs`).
//!
//! The engine's state is `racks.rs`'s; what is here works on it.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::racks::{
    preview, Entry, RackContent, RackStore, Slot, NO_SUCH_RACK, QUEUE_FULL, RACKS_OFF,
};
use crate::storage::{ItemKind, RackKind, RackSettings, MAX_QUEUE, MAX_RACKS};
use crate::AppState;

/// The rack asked for is not a queue.
pub const NOT_QUEUE: &str = "raff/not-queue";
/// A batch larger than the room the queue has left: nothing was added.
pub const QUEUE_ROOM: &str = "raff/queue-room";
/// «استعد آخر عنصر» with nothing to bring back.
pub const NOTHING_TO_RESTORE: &str = "raff/nothing-to-restore";
/// A value the queue no longer holds.
pub const NO_SUCH_ITEM: &str = "raff/no-such-item";
/// A batch's values: none, more than a queue holds, or one too long.
pub const BATCH_INVALID: &str = "raff/batch-invalid";

/// A rack that holds a queue.
pub fn is_queue(kind: RackKind) -> bool {
    matches!(kind, RackKind::Queue | RackKind::TemporaryQueue)
}

/// A rack that is never written to disk.
pub fn memory_only(kind: RackKind) -> bool {
    matches!(kind, RackKind::Temporary | RackKind::TemporaryQueue)
}

type Label = (Option<String>, Option<String>);

/// Every rack's name and symbol, as the settings have them.
pub fn labels_of(settings: &RackSettings) -> Vec<Label> {
    (1..=MAX_RACKS)
        .map(|n| {
            (
                settings.name_for(n).map(String::from),
                settings.symbol_for(n).map(String::from),
            )
        })
        .collect()
}

/// Rack `n`'s name and symbol among `labels`.
pub fn label_at(labels: &[Label], n: u8) -> Label {
    usize::from(n)
        .checked_sub(1)
        .and_then(|i| labels.get(i))
        .cloned()
        .unwrap_or_default()
}

/// What rack `n` is called: «2 · ✉ الردود», «2 · الردود», or «2». Its
/// number is written in 123 digits, in either language.
pub fn label_text(n: u8, name: Option<&str>, symbol: Option<&str>) -> String {
    match (symbol, name) {
        (None, None) => n.to_string(),
        (Some(symbol), None) => format!("{n} · {symbol}"),
        (None, Some(name)) => format!("{n} · {name}"),
        (Some(symbol), Some(name)) => format!("{n} · {symbol} {name}"),
    }
}

/// A queue as the panel shows it: every value, as previews.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueView {
    pub n: u8,
    pub kind: RackKind,
    pub name: Option<String>,
    pub symbol: Option<String>,
    pub looping: bool,
    /// A repeating queue's place: the value the next paste sends, from 1.
    pub position: Option<usize>,
    pub items: Vec<QueueItem>,
    /// How many more it takes.
    pub room: usize,
    pub max: usize,
    pub can_restore: bool,
    /// A temporary queue's end, in milliseconds since the epoch.
    pub expires_at: Option<u64>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct QueueItem {
    pub id: String,
    #[serde(rename = "type")]
    pub kind: ItemKind,
    /// Cut as the history's rows are; a picture's is its label.
    pub text: String,
    pub has_image: bool,
}

/// What `edit_queue` is asked to do.
#[derive(Deserialize, Debug, Clone, PartialEq)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum QueueEdit {
    /// The value `id` to place `to` (from 0), by drag or by keys.
    Move {
        id: String,
        to: usize,
    },
    Remove {
        id: String,
    },
    Reverse,
    /// «انقل الأولى إلى النهاية».
    FirstToEnd,
    /// «استعد آخر عنصر».
    RestoreLast,
    /// «عُد إلى البداية»: a repeating queue's place back to its first.
    Rewind,
    /// «كرّر الطابور» on or off.
    Loop {
        on: bool,
    },
}

/// What an edit did: the values that went, overwritten outside the lock,
/// and whether the queue changed.
struct Edited {
    gone: Vec<Entry>,
    changed: bool,
}

/// Runs `edit` on a repeating queue keeping the value it was on as its place.
fn keep_place(slot: &mut Slot, edit: impl FnOnce(&mut Slot)) {
    let current = slot
        .looping
        .then(|| slot.items.get(slot.cursor).map(|e| e.id.clone()))
        .flatten();
    edit(slot);
    slot.cursor = current
        .and_then(|id| slot.items.iter().position(|e| e.id == id))
        .unwrap_or(0);
    if slot.cursor >= slot.items.len() {
        slot.cursor = 0;
    }
}

impl RackStore {
    /// What rack `n` is called (`label_text`).
    pub fn label(&self, n: u8) -> String {
        let (name, symbol) = label_at(&self.slots().labels, n);
        label_text(n, name.as_deref(), symbol.as_deref())
    }

    /// A repeating queue's place and size, as «2 من 4»: `None` for any
    /// other rack.
    pub fn loop_place(&self, n: u8) -> Option<(usize, usize)> {
        let i = Self::index(n)?;
        let inner = self.slots();
        let slot = &inner.slots[i];
        (slot.looping && !slot.items.is_empty()).then(|| (slot.cursor + 1, slot.items.len()))
    }

    /// Queue `n` as the panel shows it.
    pub fn queue_view(&self, n: u8) -> Result<QueueView, &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let inner = self.slots();
        let slot = &inner.slots[i];
        if !is_queue(slot.kind) {
            return Err(NOT_QUEUE);
        }
        let (name, symbol) = label_at(&inner.labels, n);
        Ok(QueueView {
            n,
            kind: slot.kind,
            name,
            symbol,
            looping: slot.looping,
            position: (slot.looping && !slot.items.is_empty()).then_some(slot.cursor + 1),
            items: slot
                .items
                .iter()
                .map(|entry| QueueItem {
                    id: entry.id.clone(),
                    kind: entry.content.kind,
                    text: match entry.content.kind {
                        ItemKind::Image => crate::i18n::shown_image_label(&entry.content.text),
                        _ => preview(&entry.content.text),
                    },
                    has_image: entry.content.png.is_some(),
                })
                .collect(),
            room: MAX_QUEUE.saturating_sub(slot.items.len()),
            max: MAX_QUEUE,
            can_restore: slot.last_out.is_some() || slot.stepped,
            expires_at: if slot.items.is_empty() {
                None
            } else {
                slot.expires_at
            },
        })
    }

    /// How many more values queue `n` takes; `None` when it is no queue.
    pub fn room(&self, n: u8) -> Option<usize> {
        let i = Self::index(n)?;
        let inner = self.slots();
        let slot = &inner.slots[i];
        is_queue(slot.kind).then(|| MAX_QUEUE.saturating_sub(slot.items.len()))
    }

    /// Queue `n`'s text values in the order they paste — from a repeating
    /// queue's place round to it — for «الصقها معًا». Pictures have none.
    pub fn queue_texts(&self, n: u8) -> Result<Vec<String>, &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let inner = self.slots();
        let slot = &inner.slots[i];
        if !is_queue(slot.kind) {
            return Err(NOT_QUEUE);
        }
        let start = if slot.looping { slot.cursor } else { 0 };
        Ok(slot
            .items
            .iter()
            .skip(start)
            .chain(slot.items.iter().take(start))
            .filter(|entry| entry.content.kind != ItemKind::Image)
            .map(|entry| entry.content.text.clone())
            .collect())
    }

    /// Runs `edit` on queue `n` and keeps what changed: written, unless the
    /// queue is in memory alone.
    fn edit_slot(
        &self,
        n: u8,
        edit: impl FnOnce(&mut Slot) -> Result<Edited, &'static str>,
    ) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let (edited, kind) = {
            let mut inner = self.slots();
            let slot = &mut inner.slots[i];
            if !is_queue(slot.kind) {
                return Err(NOT_QUEUE);
            }
            (edit(slot)?, slot.kind)
        };
        drop(edited.gone);
        if edited.changed && !memory_only(kind) {
            self.persist();
        }
        Ok(())
    }

    /// One of the queue's edits (03, 04).
    pub fn apply_edit(&self, n: u8, edit: &QueueEdit) -> Result<(), &'static str> {
        match edit {
            QueueEdit::Move { id, to } => self.move_item(n, id, *to),
            QueueEdit::Remove { id } => self.remove_item(n, id),
            QueueEdit::Reverse => self.reverse(n),
            QueueEdit::FirstToEnd => self.first_to_end(n),
            QueueEdit::RestoreLast => self.restore_last(n),
            QueueEdit::Rewind => self.rewind(n),
            // Settings' to change: `set_queue_loop`, below.
            QueueEdit::Loop { .. } => Err(NOT_QUEUE),
        }
    }

    /// The value `id` to place `to` (from 0); past the end is the end.
    pub fn move_item(&self, n: u8, id: &str, to: usize) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            let from = slot
                .items
                .iter()
                .position(|e| e.id == id)
                .ok_or(NO_SUCH_ITEM)?;
            let to = to.min(slot.items.len() - 1);
            if from == to {
                return Ok(Edited {
                    gone: Vec::new(),
                    changed: false,
                });
            }
            keep_place(slot, |slot| {
                if let Some(entry) = slot.items.remove(from) {
                    slot.items.insert(to, entry);
                }
            });
            Ok(Edited {
                gone: Vec::new(),
                changed: true,
            })
        })
    }

    /// Takes the value `id` off the queue.
    pub fn remove_item(&self, n: u8, id: &str) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            let at = slot
                .items
                .iter()
                .position(|e| e.id == id)
                .ok_or(NO_SUCH_ITEM)?;
            let mut gone = Vec::new();
            let was = slot.cursor;
            keep_place(slot, |slot| gone.extend(slot.items.remove(at)));
            // The value it was on went: the place stays where it was, on the
            // one that followed it.
            if slot.looping && at == was {
                slot.cursor = if slot.items.is_empty() {
                    0
                } else {
                    at % slot.items.len()
                };
            }
            if slot.items.is_empty() {
                slot.expires_at = None;
            }
            Ok(Edited {
                gone,
                changed: true,
            })
        })
    }

    /// The queue's order, reversed.
    pub fn reverse(&self, n: u8) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            let changed = slot.items.len() > 1;
            keep_place(slot, |slot| slot.items.make_contiguous().reverse());
            Ok(Edited {
                gone: Vec::new(),
                changed,
            })
        })
    }

    /// «انقل الأولى إلى النهاية»: the value the next paste would send goes
    /// to the end, and the one after it leads.
    pub fn first_to_end(&self, n: u8) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            let changed = slot.items.len() > 1;
            if changed {
                let at = slot.cursor.min(slot.items.len() - 1);
                if let Some(entry) = slot.items.remove(at) {
                    slot.items.push_back(entry);
                }
                if slot.cursor >= slot.items.len() {
                    slot.cursor = 0;
                }
            }
            Ok(Edited {
                gone: Vec::new(),
                changed,
            })
        })
    }

    /// «استعد آخر عنصر» (03): the last value a paste took off the queue back
    /// at its front, once; a repeating queue's place one step back. The rest
    /// keep their order.
    pub fn restore_last(&self, n: u8) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            if slot.looping {
                if !slot.stepped || slot.items.is_empty() {
                    return Err(NOTHING_TO_RESTORE);
                }
                slot.cursor = (slot.cursor + slot.items.len() - 1) % slot.items.len();
                slot.stepped = false;
                return Ok(Edited {
                    gone: Vec::new(),
                    changed: false,
                });
            }
            if slot.last_out.is_none() {
                return Err(NOTHING_TO_RESTORE);
            }
            if slot.items.len() >= MAX_QUEUE {
                return Err(QUEUE_FULL);
            }
            if let Some(entry) = slot.last_out.take() {
                slot.items.push_front(entry);
            }
            Ok(Edited {
                gone: Vec::new(),
                changed: true,
            })
        })
    }

    /// «عُد إلى البداية» (04): a repeating queue's place back to its first.
    pub fn rewind(&self, n: u8) -> Result<(), &'static str> {
        self.edit_slot(n, |slot| {
            slot.cursor = 0;
            slot.stepped = false;
            Ok(Edited {
                gone: Vec::new(),
                changed: false,
            })
        })
    }

    /// Adds `batch` at queue `n`'s end, all of it or nothing: a batch larger
    /// than the room left is refused (`QUEUE_ROOM`) and the queue is as it
    /// was. A temporary queue's time starts again.
    pub fn put_batch(&self, n: u8, batch: Vec<RackContent>) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let now = self.now();
        let kind = {
            let mut inner = self.slots();
            let temporary_ms = inner.temporary_ms;
            let slot = &mut inner.slots[i];
            if !is_queue(slot.kind) {
                return Err(NOT_QUEUE);
            }
            if batch.len() > MAX_QUEUE.saturating_sub(slot.items.len()) {
                return Err(QUEUE_ROOM);
            }
            if batch.is_empty() {
                return Ok(());
            }
            if slot.kind == RackKind::TemporaryQueue {
                slot.expires_at = Some(now.saturating_add(temporary_ms));
            }
            slot.items.extend(batch.into_iter().map(Entry::new));
            slot.kind
        };
        if memory_only(kind) {
            self.nudge();
        } else {
            self.persist();
        }
        Ok(())
    }
}

/// Rack `n` in use, by the settings of now.
fn rack_in_use(state: &AppState, n: u8) -> Result<(), String> {
    let store = crate::lock_store(&state.store);
    let racks = &store.settings.racks;
    if !racks.enabled {
        return Err(RACKS_OFF.into());
    }
    if n == 0 || n > racks.count {
        return Err(NO_SUCH_RACK.into());
    }
    Ok(())
}

/// Every value on queue `n`, for the panel's queue (03).
#[tauri::command]
pub fn get_queue(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    n: u8,
) -> Result<QueueView, String> {
    crate::access::require(&window, "get_queue")?;
    rack_in_use(&state, n)?;
    Ok(state.racks.queue_view(n)?)
}

/// The queue's text values, in the order they paste, for «الصقها معًا».
#[tauri::command]
pub fn get_queue_text(
    window: tauri::WebviewWindow,
    state: State<AppState>,
    n: u8,
) -> Result<Vec<String>, String> {
    crate::access::require(&window, "get_queue_text")?;
    rack_in_use(&state, n)?;
    Ok(state.racks.queue_texts(n)?)
}

/// One edit of queue `n` (03, 04), and the queue as it now stands. Off the
/// main thread: the folder is written.
#[tauri::command(async)]
pub fn edit_queue(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    n: u8,
    edit: QueueEdit,
) -> Result<QueueView, String> {
    crate::access::require(&window, "edit_queue")?;
    rack_in_use(&state, n)?;
    match &edit {
        QueueEdit::Loop { on } => set_queue_loop(&state, n, *on)?,
        edit => state.racks.apply_edit(n, edit)?,
    }
    let _ = app.emit("raff://changed", ());
    Ok(state.racks.queue_view(n)?)
}

/// «كرّر الطابور» from the queue itself: the setting saved, then the racks
/// told, as a save from Settings does.
fn set_queue_loop(state: &AppState, n: u8, on: bool) -> Result<(), String> {
    let racks = {
        let mut store = crate::lock_store(&state.store);
        let mut settings = store.settings.clone();
        // A temporary queue empties by itself: it never repeats.
        if settings.racks.kind_for(n) != RackKind::Queue {
            return Err(NOT_QUEUE.into());
        }
        let loops = &mut settings.racks.loops;
        loops.resize(usize::from(MAX_RACKS), false);
        loops[usize::from(n - 1)] = on;
        if !loops.iter().any(|on| *on) {
            loops.clear();
        }
        store
            .update_settings_persisted(settings.clone())
            .map_err(|detail| crate::commands::save_failed_code(&detail))?;
        settings.racks
    };
    state.racks.configure(&racks);
    Ok(())
}

/// The values «قسّم إلى طابور» made, added to queue `n` all together or not
/// at all (02). An empty value stays, in its place. `id` names the row they
/// came from, for where they were copied. Nothing of them enters history.
///
/// What is kept in memory alone (4.1) goes on a temporary queue alone: the
/// row `id` or any of `from`, or a batch the panel marks `memory` (pieces
/// collected from such an app), is refused by a queue written to disk.
#[tauri::command(async)]
pub fn add_to_queue(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    n: u8,
    values: Vec<String>,
    id: Option<String>,
    from: Option<Vec<String>>,
    memory: Option<bool>,
) -> Result<QueueView, String> {
    crate::access::require(&window, "add_to_queue")?;
    rack_in_use(&state, n)?;
    {
        let store = crate::lock_store(&state.store);
        let rows_in_memory = id
            .iter()
            .chain(from.iter().flatten())
            .any(|row| store.find(row).is_some_and(|item| item.memory_only));
        if (memory == Some(true) || rows_in_memory)
            && !crate::capture_policy::rack_takes_memory(store.settings.racks.kind_for(n))
        {
            return Err(crate::capture_policy::MEMORY_ONLY_RACK.into());
        }
    }
    if values.is_empty()
        || values.len() > MAX_QUEUE
        || values
            .iter()
            .any(|value| value.chars().count() > crate::macos::MAX_TEXT_CHARS)
    {
        return Err(BATCH_INVALID.into());
    }
    let (source_app, source_app_bundle_id) = id
        .and_then(|id| {
            let store = crate::lock_store(&state.store);
            store
                .find(&id)
                .map(|item| (item.source_app.clone(), item.source_app_bundle_id.clone()))
        })
        .unwrap_or_default();
    let placed_at = crate::storage::now_ms();
    let batch = values
        .into_iter()
        .map(|text| RackContent {
            kind: ItemKind::Text,
            text,
            html: None,
            rtf: None,
            png: None,
            source_app: source_app.clone(),
            source_app_bundle_id: source_app_bundle_id.clone(),
            placed_at,
        })
        .collect();
    state.racks.put_batch(n, batch)?;
    let _ = app.emit("raff://changed", ());
    Ok(state.racks.queue_view(n)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{RackShortcuts, Store};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Arc;

    fn text(value: &str) -> RackContent {
        RackContent {
            kind: ItemKind::Text,
            text: value.into(),
            html: None,
            rtf: None,
            png: None,
            source_app: "Notes".into(),
            source_app_bundle_id: "com.apple.Notes".into(),
            placed_at: 1,
        }
    }

    fn batch(values: &[&str]) -> Vec<RackContent> {
        values.iter().map(|v| text(v)).collect()
    }

    fn with_kinds(kinds: &[RackKind]) -> RackSettings {
        RackSettings {
            kinds: kinds.to_vec(),
            ..RackSettings::default()
        }
    }

    fn looping_one() -> RackSettings {
        RackSettings {
            loops: vec![true],
            ..with_kinds(&[RackKind::Queue])
        }
    }

    /// A paste as the engine makes it: the value it sends, then the queue
    /// told that its ⌘V went (`rack_session::paste_inner`).
    fn paste(racks: &RackStore, n: u8) -> Option<String> {
        let (id, content) = racks.get_first(n)?;
        racks.finish_paste(n, &id);
        Some(content.text.clone())
    }

    fn texts(racks: &RackStore, n: u8) -> Vec<String> {
        racks.queue_texts(n).unwrap()
    }

    fn tmp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("raff-queue-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    /// Whether any file under `dir` holds `needle`'s bytes.
    fn on_disk(dir: &Path, needle: &str) -> bool {
        fn walk(dir: &Path, needle: &[u8]) -> bool {
            std::fs::read_dir(dir)
                .into_iter()
                .flatten()
                .flatten()
                .any(|entry| {
                    let path = entry.path();
                    if path.is_dir() {
                        walk(&path, needle)
                    } else {
                        std::fs::read(&path)
                            .map(|bytes| bytes.windows(needle.len()).any(|w| w == needle))
                            .unwrap_or(false)
                    }
                })
        }
        walk(dir, needle.as_bytes())
    }

    // ─── 04: repeating ───────────────────────────────────────────────────

    #[test]
    fn four_pastes_from_a_repeating_queue_of_three_give_a_b_c_a() {
        let racks = RackStore::new();
        racks.configure(&looping_one());
        racks.put_batch(1, batch(&["أ", "ب", "ج"])).unwrap();
        let got: Vec<_> = (0..4).map(|_| paste(&racks, 1).unwrap()).collect();
        assert_eq!(got, ["أ", "ب", "ج", "أ"]);
        // Nothing left the queue, and its place says «2 من 3».
        assert_eq!(racks.queued(1), 3);
        assert_eq!(racks.loop_place(1), Some((2, 3)));
        let view = racks.queue_view(1).unwrap();
        assert!(view.looping);
        assert_eq!(view.position, Some(2));
        assert_eq!(racks.views(1)[0].position, Some(2));
    }

    #[test]
    fn a_queue_that_does_not_repeat_ends_after_its_last() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Queue]));
        racks.put_batch(1, batch(&["أ", "ب", "ج"])).unwrap();
        let got: Vec<_> = (0..4).map(|_| paste(&racks, 1)).collect();
        assert_eq!(
            got,
            [Some("أ".into()), Some("ب".into()), Some("ج".into()), None]
        );
        assert_eq!(racks.loop_place(1), None);
    }

    #[test]
    fn back_to_the_start_and_stopping_the_repeat_lose_nothing() {
        let racks = RackStore::new();
        racks.configure(&looping_one());
        racks.put_batch(1, batch(&["أ", "ب", "ج"])).unwrap();
        paste(&racks, 1);
        paste(&racks, 1);
        racks.rewind(1).unwrap();
        assert_eq!(paste(&racks, 1).as_deref(), Some("أ"));
        // Stopped on «ب»: it leads, and every value is still there.
        racks.configure(&with_kinds(&[RackKind::Queue]));
        assert_eq!(texts(&racks, 1), ["ب", "ج", "أ"]);
        assert_eq!(paste(&racks, 1).as_deref(), Some("ب"));
        assert_eq!(racks.queued(1), 2);
    }

    #[test]
    fn only_a_plain_queue_repeats() {
        for kind in [
            RackKind::Normal,
            RackKind::Temporary,
            RackKind::TemporaryQueue,
            RackKind::Locked,
        ] {
            let settings = RackSettings {
                loops: vec![true],
                ..with_kinds(&[kind])
            };
            assert!(!settings.loops_for(1), "{kind:?}");
        }
        assert!(looping_one().loops_for(1));
    }

    // ─── 03: managing, and «استعد آخر عنصر» ──────────────────────────────

    #[test]
    fn the_last_value_out_comes_back_once_and_the_rest_keep_their_order() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Queue]));
        racks
            .put_batch(1, batch(&["الاسم", "البريد", "الهاتف", "المدينة"]))
            .unwrap();
        assert_eq!(paste(&racks, 1).as_deref(), Some("الاسم"));
        assert_eq!(paste(&racks, 1).as_deref(), Some("البريد"));
        assert!(racks.queue_view(1).unwrap().can_restore);
        racks.restore_last(1).unwrap();
        assert_eq!(texts(&racks, 1), ["البريد", "الهاتف", "المدينة"]);
        // Once: «البريد» is no longer the last out, and «الاسم» never was
        // kept twice.
        assert_eq!(racks.restore_last(1), Err(NOTHING_TO_RESTORE));
        assert!(!racks.queue_view(1).unwrap().can_restore);
        assert_eq!(texts(&racks, 1), ["البريد", "الهاتف", "المدينة"]);
        assert_eq!(paste(&racks, 1).as_deref(), Some("البريد"));
    }

    #[test]
    fn a_repeating_queue_steps_back_once() {
        let racks = RackStore::new();
        racks.configure(&looping_one());
        racks.put_batch(1, batch(&["أ", "ب", "ج"])).unwrap();
        assert_eq!(racks.restore_last(1), Err(NOTHING_TO_RESTORE));
        paste(&racks, 1);
        paste(&racks, 1);
        racks.restore_last(1).unwrap();
        assert_eq!(racks.restore_last(1), Err(NOTHING_TO_RESTORE));
        assert_eq!(paste(&racks, 1).as_deref(), Some("ب"));
        assert_eq!(racks.queued(1), 3);
    }

    #[test]
    fn a_full_queue_does_not_take_its_last_back() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Queue]));
        racks.put(1, text("خرج")).unwrap();
        paste(&racks, 1);
        let fill: Vec<String> = (0..MAX_QUEUE).map(|i| format!("{i}")).collect();
        let fill: Vec<&str> = fill.iter().map(String::as_str).collect();
        racks.put_batch(1, batch(&fill)).unwrap();
        assert_eq!(racks.restore_last(1), Err(QUEUE_FULL));
        assert_eq!(racks.queued(1), MAX_QUEUE);
    }

    #[test]
    fn values_move_reverse_leave_and_go_to_the_end() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Normal, RackKind::Queue]));
        racks.put_batch(2, batch(&["1", "2", "3", "4"])).unwrap();
        let id_of = |text: &str| {
            let view = racks.queue_view(2).unwrap();
            view.items
                .iter()
                .find(|i| i.text == text)
                .unwrap()
                .id
                .clone()
        };
        racks.move_item(2, &id_of("4"), 0).unwrap();
        assert_eq!(texts(&racks, 2), ["4", "1", "2", "3"]);
        racks.move_item(2, &id_of("4"), 99).unwrap();
        assert_eq!(texts(&racks, 2), ["1", "2", "3", "4"]);
        racks.reverse(2).unwrap();
        assert_eq!(texts(&racks, 2), ["4", "3", "2", "1"]);
        racks.first_to_end(2).unwrap();
        assert_eq!(texts(&racks, 2), ["3", "2", "1", "4"]);
        racks.remove_item(2, &id_of("2")).unwrap();
        assert_eq!(texts(&racks, 2), ["3", "1", "4"]);
        assert_eq!(racks.remove_item(2, "ليس-هنا"), Err(NO_SUCH_ITEM));
        assert_eq!(racks.reverse(1), Err(NOT_QUEUE));
        assert_eq!(racks.queue_view(1), Err(NOT_QUEUE));
    }

    #[test]
    fn a_queues_edits_are_kept_on_disk() {
        let dir = tmp();
        let settings = with_kinds(&[RackKind::Queue]);
        let racks = RackStore::open(&dir, &settings);
        racks.put_batch(1, batch(&["أ", "ب", "ج"])).unwrap();
        racks.reverse(1).unwrap();
        let back = RackStore::open(&dir, &settings);
        assert_eq!(texts(&back, 1), ["ج", "ب", "أ"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    // ─── 02: a batch ─────────────────────────────────────────────────────

    #[test]
    fn a_split_batch_pastes_in_order_and_keeps_an_empty_value_in_its_place() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Queue]));
        racks.put_batch(1, batch(&["سلطان", "", "12345"])).unwrap();
        assert_eq!(texts(&racks, 1), ["سلطان", "", "12345"]);
        let view = racks.queue_view(1).unwrap();
        assert_eq!(view.items.len(), 3);
        assert_eq!(view.room, MAX_QUEUE - 3);
        assert_eq!(paste(&racks, 1).as_deref(), Some("سلطان"));
        assert_eq!(paste(&racks, 1).as_deref(), Some(""));
        assert_eq!(paste(&racks, 1).as_deref(), Some("12345"));
        assert_eq!(paste(&racks, 1), None);
    }

    #[test]
    fn a_batch_larger_than_the_room_left_adds_nothing() {
        let racks = RackStore::new();
        racks.configure(&with_kinds(&[RackKind::Queue, RackKind::Normal]));
        let first: Vec<String> = (0..18).map(|i| format!("{i}")).collect();
        let first: Vec<&str> = first.iter().map(String::as_str).collect();
        racks.put_batch(1, batch(&first)).unwrap();
        assert_eq!(racks.room(1), Some(2));
        assert_eq!(
            racks.put_batch(1, batch(&["سلطان", "رفحاء", "12345"])),
            Err(QUEUE_ROOM)
        );
        assert_eq!(racks.queued(1), 18, "all of it or nothing");
        assert_eq!(racks.put_batch(1, batch(&["سلطان", "رفحاء"])), Ok(()));
        assert_eq!(racks.room(1), Some(0));
        assert_eq!(racks.room(2), None, "a normal rack is no queue");
        assert_eq!(racks.put_batch(2, batch(&["x"])), Err(NOT_QUEUE));
    }

    // ─── 23: the temporary queue ─────────────────────────────────────────

    /// A temporary queue in a store with a folder, two values pasted of
    /// three, its undo memory full.
    fn half_used(dir: &Path, clock: Arc<AtomicU64>) -> RackStore {
        let settings = RackSettings {
            temporary_minutes: 1,
            ..with_kinds(&[RackKind::Queue, RackKind::TemporaryQueue])
        };
        let racks = RackStore::open(dir, &settings).with_clock({
            let clock = clock.clone();
            Arc::new(move || clock.load(Ordering::SeqCst))
        });
        racks.put(1, text("دائم")).unwrap();
        racks
            .put_batch(2, batch(&["سر-أول", "سر-ثان", "سر-ثالث"]))
            .unwrap();
        assert_eq!(paste(&racks, 2).as_deref(), Some("سر-أول"));
        assert_eq!(paste(&racks, 2).as_deref(), Some("سر-ثان"));
        assert!(racks.queue_view(2).unwrap().can_restore);
        racks
    }

    fn emptied(racks: &RackStore, dir: &Path) {
        assert_eq!(racks.queued(2), 0);
        let view = racks.queue_view(2).unwrap();
        assert!(!view.can_restore, "its undo memory went with it");
        assert_eq!(racks.restore_last(2), Err(NOTHING_TO_RESTORE));
        for secret in ["سر-أول", "سر-ثان", "سر-ثالث"] {
            assert!(!on_disk(dir, secret), "{secret} on disk");
        }
        // The other racks are as they were.
        assert_eq!(racks.get(1).unwrap().text, "دائم");
    }

    #[test]
    fn a_temporary_queue_is_never_written_and_pastes_in_order() {
        let dir = tmp();
        let racks = half_used(&dir, Arc::new(AtomicU64::new(0)));
        assert_eq!(racks.queued(2), 1);
        assert!(on_disk(&dir, "دائم"), "the folder is written");
        for secret in ["سر-أول", "سر-ثان", "سر-ثالث"] {
            assert!(!on_disk(&dir, secret), "{secret} on disk");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_lock_sleep_or_user_switch_empties_the_temporary_queue_and_its_undo() {
        // The three end alike: `rack_wipe::on_lock` hears each and calls
        // `wipe_temporary` (its own test holds the events to it).
        let dir = tmp();
        let racks = half_used(&dir, Arc::new(AtomicU64::new(0)));
        assert!(racks.wipe_temporary());
        emptied(&racks, &dir);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_temporary_queue_empties_when_its_time_is_up() {
        let dir = tmp();
        let clock = Arc::new(AtomicU64::new(1_000));
        let racks = half_used(&dir, clock.clone());
        assert_eq!(racks.next_expiry(), Some(1_000 + 60_000));
        clock.store(1_000 + 59_999, Ordering::SeqCst);
        assert!(!racks.expire_due());
        assert_eq!(racks.queued(2), 1);
        clock.store(1_000 + 60_000, Ordering::SeqCst);
        assert!(racks.expire_due());
        emptied(&racks, &dir);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn quitting_leaves_no_temporary_queue_behind() {
        let dir = tmp();
        let racks = half_used(&dir, Arc::new(AtomicU64::new(0)));
        // At quit (`rack_session::flush`), then the next launch.
        racks.wipe_temporary();
        emptied(&racks, &dir);
        drop(racks);
        let settings = with_kinds(&[RackKind::Queue, RackKind::TemporaryQueue]);
        let back = RackStore::open(&dir, &settings);
        assert_eq!(back.queued(2), 0);
        assert!(!back.queue_view(2).unwrap().can_restore);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_quit_path_wipes_the_temporary_racks() {
        let src = include_str!("rack_session.rs");
        let flush = &src[src.find("pub fn flush(self: &Arc<Self>)").unwrap()..];
        let flush = &flush[..flush.find("\n    }\n").unwrap()];
        assert!(flush.contains("wipe_temporary()"));
        let wipe = include_str!("rack_wipe.rs");
        assert!(wipe.contains("wipe_temporary()"));
    }

    #[test]
    fn a_queue_made_temporary_leaves_the_disk_and_one_made_lasting_starts_empty() {
        let dir = tmp();
        let lasting = with_kinds(&[RackKind::Queue]);
        let racks = RackStore::open(&dir, &lasting);
        racks.put_batch(1, batch(&["قيمة-أ", "قيمة-ب"])).unwrap();
        assert!(on_disk(&dir, "قيمة-أ"));
        racks.configure(&with_kinds(&[RackKind::TemporaryQueue]));
        assert_eq!(texts(&racks, 1), ["قيمة-أ", "قيمة-ب"]);
        assert!(!on_disk(&dir, "قيمة-أ"), "it left the disk");
        assert!(racks.next_expiry().is_some(), "its time started");
        // Back to a lasting queue: what was promised never to reach the disk
        // does not.
        racks.configure(&lasting);
        assert_eq!(racks.queued(1), 0);
        assert!(!on_disk(&dir, "قيمة-أ"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_temporary_queue_is_not_written_even_with_the_clearing_option_off() {
        let dir = tmp();
        let settings = RackSettings {
            clear_on_restart: false,
            ..with_kinds(&[RackKind::TemporaryQueue])
        };
        let racks = RackStore::open(&dir, &settings);
        racks.put(1, text("نسخة-مؤقتة")).unwrap();
        racks.put_batch(1, batch(&["دفعة-مؤقتة"])).unwrap();
        assert_eq!(racks.queued(1), 2);
        assert!(!on_disk(&dir, "نسخة-مؤقتة"));
        assert!(!on_disk(&dir, "دفعة-مؤقتة"));
        assert_eq!(RackStore::open(&dir, &settings).queued(1), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_temporary_queue_reads_and_writes_as_its_own_kind() {
        assert_eq!(
            serde_json::to_value(RackKind::TemporaryQueue).unwrap(),
            "temporaryQueue"
        );
        assert!(is_queue(RackKind::TemporaryQueue) && memory_only(RackKind::TemporaryQueue));
        assert!(is_queue(RackKind::Queue) && !memory_only(RackKind::Queue));
        assert!(!is_queue(RackKind::Temporary) && memory_only(RackKind::Temporary));
    }

    // ─── 05: names ───────────────────────────────────────────────────────

    #[test]
    fn a_name_is_kept_across_a_restart_with_the_content_and_the_shortcut() {
        let dir = tmp();
        let mut store = Store::load(dir.clone());
        let mut settings = store.settings.clone();
        settings.racks.names = vec!["".into(), "".into(), "المشروع الحالي".into()];
        settings.racks.symbols = vec!["".into(), "".into(), "📁".into()];
        settings.racks.shortcuts[2] = RackShortcuts {
            copy: "ctrl+alt+shift+k".into(),
            paste: "ctrl+alt+k".into(),
        };
        store.update_settings_persisted(settings).unwrap();
        let racks = RackStore::open(&dir, &store.settings.racks);
        racks.put(3, text("ما يحمله")).unwrap();
        assert_eq!(racks.label(3), "3 · 📁 المشروع الحالي");
        drop((racks, store));

        let store = Store::load(dir.clone());
        let back = RackStore::open(&dir, &store.settings.racks);
        assert_eq!(store.settings.racks.name_for(3), Some("المشروع الحالي"));
        assert_eq!(back.label(3), "3 · 📁 المشروع الحالي");
        assert_eq!(back.get(3).unwrap().text, "ما يحمله");
        assert_eq!(store.settings.racks.shortcuts_for(3).paste, "ctrl+alt+k");
        let view = &back.views(3)[2];
        assert_eq!(view.name.as_deref(), Some("المشروع الحالي"));
        assert_eq!(view.symbol.as_deref(), Some("📁"));
        // Its content changes; its name stays.
        back.put(3, text("شيء آخر")).unwrap();
        assert_eq!(back.label(3), "3 · 📁 المشروع الحالي");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_name_cleared_gives_the_number_back() {
        let racks = RackStore::new();
        let named = RackSettings {
            names: vec!["التوقيع".into(), "الردود".into()],
            ..RackSettings::default()
        };
        racks.configure(&named);
        assert_eq!(racks.label(1), "1 · التوقيع");
        assert_eq!(racks.label(2), "2 · الردود");
        assert_eq!(racks.label(3), "3");
        let cleared = RackSettings {
            names: vec!["  ".into(), "الردود".into()],
            ..RackSettings::default()
        };
        racks.configure(&cleared);
        assert_eq!(racks.label(1), "1", "a blank name is none");
        assert_eq!(racks.views(1)[0].name, None);
        racks.configure(&RackSettings::default());
        assert_eq!(racks.label(2), "2");
    }

    #[test]
    fn a_settings_file_from_before_names_reads_and_writes_as_it_did() {
        let old = serde_json::json!({ "enabled": true, "count": 3, "kinds": ["queue"] });
        let racks: RackSettings = serde_json::from_value(old).unwrap();
        assert!(racks.names.is_empty() && racks.symbols.is_empty() && racks.loops.is_empty());
        assert_eq!(racks.check(), Ok(()));
        let written = serde_json::to_value(&racks).unwrap();
        for field in ["names", "symbols", "loops"] {
            assert!(written.get(field).is_none(), "{field}");
        }
    }

    #[test]
    fn names_and_symbols_are_bounded() {
        let with = |names: Vec<String>, symbols: Vec<String>| RackSettings {
            names,
            symbols,
            ..RackSettings::default()
        };
        assert!(with(vec!["ا".repeat(40)], vec![]).check().is_ok());
        assert!(with(vec!["ا".repeat(41)], vec![]).check().is_err());
        assert!(with(vec!["سطر\nثان".into()], vec![]).check().is_err());
        assert!(with(vec![], vec!["👨‍👩‍👧".into()]).check().is_ok());
        assert!(with(vec![], vec!["123456789".into()]).check().is_err());
        assert!(with(vec!["x".into(); 10], vec![]).check().is_err());
        let loops = RackSettings {
            loops: vec![true; 10],
            ..RackSettings::default()
        };
        assert!(loops.check().is_err());
    }

    #[test]
    fn a_label_is_its_number_then_its_symbol_and_name() {
        assert_eq!(label_text(2, None, None), "2");
        assert_eq!(label_text(2, Some("الردود"), None), "2 · الردود");
        assert_eq!(label_text(2, None, Some("✉️")), "2 · ✉️");
        assert_eq!(label_text(2, Some("Replies"), Some("✉️")), "2 · ✉️ Replies");
    }

    #[test]
    fn an_edit_reads_as_the_page_sends_it() {
        let edit: QueueEdit =
            serde_json::from_value(serde_json::json!({ "op": "move", "id": "x", "to": 2 }))
                .unwrap();
        assert_eq!(
            edit,
            QueueEdit::Move {
                id: "x".into(),
                to: 2
            }
        );
        for op in ["reverse", "firstToEnd", "restoreLast", "rewind"] {
            assert!(serde_json::from_value::<QueueEdit>(serde_json::json!({ "op": op })).is_ok());
        }
        let on: QueueEdit =
            serde_json::from_value(serde_json::json!({ "op": "loop", "on": true })).unwrap();
        assert_eq!(on, QueueEdit::Loop { on: true });
    }
}
