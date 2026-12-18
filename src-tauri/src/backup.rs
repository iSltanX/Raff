//! A local backup of the shelf and the settings (IMP-05): one readable JSON
//! file the user saves where they choose, and reads back on another Mac.
//!
//! What goes in is what the user would rebuild by hand: the pinned items —
//! their text, formatting and names — and the settings. Not the history, which
//! is meant to pass, and not pictures, which would make the file a folder.
//! Reading one back is strict: a file that is not exactly this shape is
//! refused whole, never half-applied; items already on the shelf are not
//! added twice, and every added item gets a new id.
//!
//! Importing is two steps (fix 1): `inspect_backup` reads the file the user
//! picks and says what is in it, sorted, and writes nothing; Settings shows
//! that and lets the user choose. `import_backup` then adds the pinned items
//! of that same file, by its token, and hands its settings back for Settings
//! to save only what was chosen. Cancelling between the two changes nothing.

use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::storage::{ItemKind, Settings, Store};
use crate::AppState;

/// What the file says it is, so a stray JSON file is not read as one.
pub const FORMAT: &str = "raff-backup";
pub const VERSION: u32 = 1;
/// Far above any real shelf; a file larger than this is not one of ours.
pub const MAX_FILE_BYTES: usize = 20 * 1024 * 1024;
pub const MAX_ITEMS: usize = 2_000;

pub const INVALID: &str = "raff/backup-invalid";
/// A file from a later Raff, whose shape this one cannot know.
pub const NEWER: &str = "raff/backup-newer";
/// `rtf` is stored base64: the capture cap on its bytes, in base64 characters.
pub const MAX_RTF_BASE64: usize = crate::macos::MAX_RICH_BYTES.div_ceil(3) * 4;
pub const TOO_LARGE: &str = "raff/backup-too-large";
pub const WRITE_FAILED: &str = "raff/backup-write-failed";
/// `import_backup` named a file that is no longer the one inspected last.
pub const STALE: &str = "raff/backup-stale";

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupFile {
    pub format: String,
    pub version: u32,
    pub exported_at: u64,
    pub settings: Settings,
    pub pinned: Vec<BackupItem>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BackupItem {
    #[serde(rename = "type")]
    pub kind: ItemKind,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub html: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rtf: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub created_at: u64,
}

/// The file for this store, and how many pinned pictures it leaves out.
pub fn build(store: &Store, now: u64) -> (BackupFile, usize) {
    let mut pinned: Vec<&crate::storage::ClipItem> = store.pinned.iter().collect();
    pinned.sort_by_key(|item| item.pinned_order.unwrap_or(u32::MAX));
    let pictures = pinned.iter().filter(|i| i.kind == ItemKind::Image).count();
    let items = pinned
        .into_iter()
        .filter(|item| item.kind != ItemKind::Image)
        .map(|item| BackupItem {
            kind: item.kind,
            text: item.text.clone(),
            html: item.html.clone(),
            rtf: item.rtf.clone(),
            label: item.label.clone(),
            created_at: item.created_at,
        })
        .collect();
    let file = BackupFile {
        format: FORMAT.into(),
        version: VERSION,
        exported_at: now,
        settings: store.settings.clone(),
        pinned: items,
    };
    (file, pictures)
}

/// What any version of the file says about itself, read before the rest so
/// a file from a later Raff is told apart from one that is not a backup.
#[derive(Deserialize)]
struct Header {
    format: Option<String>,
    version: Option<u32>,
}

/// Whether the file's settings carry `racks` at all. A file from 7.0.3 has
/// none, and the defaults `parse` fills in for it are not its preferences:
/// Settings applies none of them (RA-003).
pub fn racks_in(bytes: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct File {
        settings: Option<Of>,
    }
    #[derive(Deserialize)]
    struct Of {
        racks: Option<serde::de::IgnoredAny>,
    }
    serde_json::from_slice::<File>(bytes)
        .ok()
        .and_then(|file| file.settings)
        .is_some_and(|settings| settings.racks.is_some())
}

/// Whether the file's settings carry `language`.
fn language_in(bytes: &[u8]) -> bool {
    #[derive(Deserialize)]
    struct File {
        settings: Option<Of>,
    }
    #[derive(Deserialize)]
    struct Of {
        language: Option<serde::de::IgnoredAny>,
    }
    serde_json::from_slice::<File>(bytes)
        .ok()
        .and_then(|file| file.settings)
        .is_some_and(|settings| settings.language.is_some())
}

/// Reads a backup, refusing anything that is not exactly one: another format
/// or version, an unknown field, a picture, an empty item or one over the
/// limits a copy is held to, a name over its cap, or settings `validate`
/// refuses. The settings object itself is lenient as `settings.json` is
/// (missing fields take their defaults, unknown ones are ignored); `validate`
/// is what holds it to account.
pub fn parse(
    bytes: &[u8],
    validate: impl Fn(&Settings) -> Result<(), String>,
) -> Result<BackupFile, String> {
    if bytes.len() > MAX_FILE_BYTES {
        return Err(TOO_LARGE.into());
    }
    let header: Header = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    if header.format.as_deref() != Some(FORMAT) {
        return Err(INVALID.into());
    }
    if header.version.is_some_and(|version| version > VERSION) {
        return Err(NEWER.into());
    }
    let mut file: BackupFile = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    // A file from before the language keeps the one in use: the default
    // standing in for it must not switch the interface on import.
    if !language_in(bytes) {
        file.settings.language = crate::i18n::lang();
    }
    let label_ok = |l: &Option<String>| {
        l.as_deref()
            .is_none_or(|l| l.chars().count() <= crate::storage::LABEL_MAX_CHARS)
    };
    let within_capture_limits = |item: &BackupItem| {
        item.text.chars().count() <= crate::macos::MAX_TEXT_CHARS
            && item
                .html
                .as_ref()
                .is_none_or(|html| html.len() <= crate::macos::MAX_RICH_BYTES)
            && item
                .rtf
                .as_ref()
                .is_none_or(|rtf| rtf.len() <= MAX_RTF_BASE64)
    };
    let sound = file.version == VERSION
        && file.pinned.len() <= MAX_ITEMS
        && file.pinned.iter().all(|item| {
            item.kind != ItemKind::Image
                && !item.text.trim().is_empty()
                && label_ok(&item.label)
                && within_capture_limits(item)
        });
    if !sound {
        return Err(INVALID.into());
    }
    validate(&file.settings).map_err(|_| INVALID.to_string())?;
    Ok(file)
}

/// What an export did.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ExportDto {
    /// False when the save panel was cancelled.
    pub saved: bool,
    pub items: usize,
    /// Pinned pictures the file leaves out.
    pub pictures: usize,
}

/// What an import did. The settings come back for Settings to save through
/// its own path, which words a refused shortcut as it always does.
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ImportDto {
    /// False when the open panel was cancelled.
    pub imported: bool,
    pub added: usize,
    pub skipped: usize,
    pub settings: Option<Settings>,
    /// False when the file has no `racks` (`racks_in`): what `settings`
    /// holds for them is only the defaults.
    pub racks_in_file: bool,
}

/// Runs `panel` on the main thread and waits for its answer, off it: a modal
/// panel inside Tauri's own event task can re-enter it (see `report.rs`).
async fn on_main_panel(panel: impl FnOnce() -> Option<String> + Send + 'static) -> Option<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    crate::macos::dispatch_to_main(move || {
        let _ = tx.send(panel());
    });
    tauri::async_runtime::spawn_blocking(move || rx.recv().ok().flatten())
        .await
        .ok()
        .flatten()
}

/// «تصدير…»: the shelf and the settings into a file the user names.
#[tauri::command]
pub async fn export_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<ExportDto, String> {
    crate::access::require(&window, "export_backup")?;
    let (file, pictures) = {
        let state = app.state::<AppState>();
        let store = crate::lock_store(&state.store);
        build(&store, crate::storage::now_ms())
    };
    let Some(path) = on_main_panel(|| {
        crate::macos::choose_backup_destination(crate::i18n::t("system.backup.file_name"))
    })
    .await
    else {
        return Ok(ExportDto {
            saved: false,
            items: 0,
            pictures,
        });
    };
    let bytes = serde_json::to_vec_pretty(&file).map_err(|_| WRITE_FAILED.to_string())?;
    tauri::async_runtime::spawn_blocking(move || write_backup(&path, &bytes))
        .await
        .map_err(|_| WRITE_FAILED.to_string())?
        .map_err(|_| WRITE_FAILED.to_string())?;
    Ok(ExportDto {
        saved: true,
        items: file.pinned.len(),
        pictures,
    })
}

/// What a backup holds, as `inspect_backup` reads it: nothing is applied.
/// The settings come whole; Settings sorts them into preferences and the
/// racks' settings (`backupImpact` in logic.js).
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InspectDto {
    /// False when the open panel was cancelled.
    pub chosen: bool,
    /// Names this file for `import_backup`.
    pub token: Option<String>,
    /// Pinned items in the file.
    pub pinned: usize,
    /// Of those, the ones this shelf does not have yet.
    pub new_pinned: usize,
    pub settings: Option<Settings>,
    /// False when the file has no `racks` (`racks_in`): a file from before
    /// them. What `settings` holds for them is only the defaults.
    pub racks_in_file: bool,
}

/// The file `inspect_backup` read last, until it is imported or replaced.
struct Pending {
    token: String,
    file: BackupFile,
    racks_in_file: bool,
}

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

fn pending() -> std::sync::MutexGuard<'static, Option<Pending>> {
    PENDING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How many of the file's pinned items this shelf lacks: not pinned here with
/// the same kind and text, and not named twice in the file. What
/// `Store::import_pinned` would add.
pub fn new_pinned(store: &Store, file: &BackupFile) -> usize {
    let mut seen: Vec<(&ItemKind, &str)> = Vec::new();
    file.pinned
        .iter()
        .filter(|item| {
            let key = (&item.kind, item.text.as_str());
            if seen.contains(&key) {
                return false;
            }
            seen.push(key);
            !store
                .pinned
                .iter()
                .any(|p| p.kind == item.kind && p.text == item.text)
        })
        .count()
}

/// What the file says, sorted, with the token that names it. Reads the store
/// and writes nothing.
pub fn inspect(store: &Store, file: &BackupFile, racks_in_file: bool, token: String) -> InspectDto {
    InspectDto {
        chosen: true,
        token: Some(token),
        pinned: file.pinned.len(),
        new_pinned: new_pinned(store, file),
        settings: Some(file.settings.clone()),
        racks_in_file,
    }
}

/// Keeps `file` for `import_backup`, replacing any file inspected before.
fn hold(file: BackupFile, racks_in_file: bool) -> String {
    let token = uuid::Uuid::new_v4().to_string();
    *pending() = Some(Pending {
        token: token.clone(),
        file,
        racks_in_file,
    });
    token
}

/// The file `token` names, taken out of waiting; `STALE` when it is not the
/// one inspected last.
fn take(token: &str) -> Result<Pending, String> {
    let mut slot = pending();
    if slot.as_ref().is_some_and(|p| p.token == token) {
        Ok(slot.take().expect("checked above"))
    } else {
        Err(STALE.into())
    }
}

/// «استيراد…», first step: the file the user picks, read and sorted. Read
/// only: nothing on the shelf or in the settings changes.
#[tauri::command]
pub async fn inspect_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<InspectDto, String> {
    crate::access::require(&window, "inspect_backup")?;
    let Some(path) = on_main_panel(crate::macos::choose_backup_file).await else {
        return Ok(InspectDto {
            chosen: false,
            token: None,
            pinned: 0,
            new_pinned: 0,
            settings: None,
            racks_in_file: false,
        });
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || read_capped(&path))
        .await
        .map_err(|_| INVALID.to_string())??;
    let file = parse(&bytes, crate::commands::check_settings)?;
    let racks_in_file = racks_in(&bytes);
    let state = app.state::<AppState>();
    let store = crate::lock_store(&state.store);
    let token = hold(file.clone(), racks_in_file);
    Ok(inspect(&store, &file, racks_in_file, token))
}

/// «استيراد…», second step: the inspected file's items onto the shelf (when
/// `pinned` is not false), its settings back to Settings, which saves only
/// what the user chose.
#[tauri::command]
pub async fn import_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
    token: String,
    pinned: Option<bool>,
) -> Result<ImportDto, String> {
    crate::access::require(&window, "import_backup")?;
    let Pending {
        file,
        racks_in_file,
        ..
    } = take(&token)?;
    let (added, skipped) = if pinned == Some(false) {
        (0, 0)
    } else {
        let state = app.state::<AppState>();
        let mut store = crate::lock_store(&state.store);
        store
            .import_pinned(&file.pinned)
            .map_err(|e| crate::commands::save_failed_code(&e))?
    };
    if added > 0 {
        use tauri::Emitter;
        let _ = app.emit("raff://changed", ());
    }
    Ok(ImportDto {
        imported: true,
        added,
        skipped,
        settings: Some(file.settings),
        racks_in_file,
    })
}

/// The backup into `path`, whole or not at all: written beside it, flushed,
/// then renamed over it — a file the user chose to replace is never left
/// half-written. Readable by its owner alone, as Raff's own files are.
fn write_backup(path: &str, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
    let path = std::path::Path::new(path);
    let name = path
        .file_name()
        .ok_or(std::io::ErrorKind::InvalidInput)?
        .to_string_lossy();
    let tmp = path.with_file_name(format!(".{name}.raff-tmp"));
    let written = (|| {
        let mut file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .mode(0o600)
            .open(&tmp)?;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))?;
        file.write_all(bytes)?;
        file.sync_all()?;
        std::fs::rename(&tmp, path)
    })();
    if written.is_err() {
        // Ours, made a moment ago in this call: nothing of the user's.
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// A regular file, read up to one byte past the cap.
fn read_capped(path: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let meta = std::fs::metadata(path).map_err(|_| INVALID.to_string())?;
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| INVALID.to_string())?
        .take(MAX_FILE_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn store_with_pins(texts: &[&str]) -> Store {
        store_in(&temp(), texts)
    }

    fn temp() -> std::path::PathBuf {
        std::env::temp_dir().join(format!("raff-backup-test-{}", uuid::Uuid::new_v4()))
    }

    fn store_in(dir: &std::path::Path, texts: &[&str]) -> Store {
        let mut store = Store::load(dir.to_path_buf());
        for text in texts {
            store.capture(
                ItemKind::Text,
                (*text).into(),
                None,
                None,
                None,
                None,
                None,
                ("Notes".into(), "com.apple.Notes".into()),
            );
            let id = store.history[0].id.clone();
            assert!(store.toggle_pin(&id));
        }
        store.save_history();
        store.save_pinned();
        store
    }

    #[test]
    fn a_backup_round_trips_through_its_file() {
        let mut store = store_with_pins(&["أول", "ثانٍ"]);
        let id = store.pinned[0].id.clone();
        store.set_label_persisted(&id, Some("اسم")).unwrap();
        let (file, pictures) = build(&store, 7);
        assert_eq!(pictures, 0);
        assert_eq!(file.pinned.len(), 2);
        let bytes = serde_json::to_vec_pretty(&file).unwrap();
        let back = parse(&bytes, |_| Ok(())).unwrap();
        assert_eq!(back, file);
        assert!(back
            .pinned
            .iter()
            .any(|i| i.label.as_deref() == Some("اسم")));
    }

    /// RA-003: a file from 7.0.3 has no `racks`; `parse` fills in the
    /// defaults, which are not its preferences. The page is told so.
    #[test]
    fn a_file_without_racks_says_so() {
        let store = store_with_pins(&["مثبّت"]);
        let (file, _) = build(&store, 1);
        let mut old = serde_json::to_value(&file).unwrap();
        assert!(racks_in(&serde_json::to_vec(&old).unwrap()));
        old["settings"].as_object_mut().unwrap().remove("racks");
        let bytes = serde_json::to_vec(&old).unwrap();
        assert!(
            parse(&bytes, crate::commands::check_settings).is_ok(),
            "7.0.3's file still reads"
        );
        assert!(!racks_in(&bytes));
        assert!(!racks_in(b"{not json"));
        let dto = ImportDto {
            imported: true,
            added: 0,
            skipped: 0,
            settings: None,
            racks_in_file: false,
        };
        assert_eq!(serde_json::to_value(dto).unwrap()["racksInFile"], false);
    }

    /// Fix 1: inspecting reads the file and the shelf and writes neither —
    /// the shelf, its settings and the files on disk stay as they were.
    #[test]
    fn inspecting_a_backup_changes_nothing() {
        let dir = temp();
        let theirs = store_with_pins(&["قديم", "جديد"]);
        let (mut file, _) = build(&theirs, 1);
        let twice = file
            .pinned
            .iter()
            .find(|i| i.text == "جديد")
            .unwrap()
            .clone();
        file.pinned.push(twice);
        file.settings.racks.count = 2;
        let mut ours = store_in(&dir, &["قديم"]);
        ours.settings.racks.count = 5;
        let settings_before = ours.settings.clone();
        let pinned_before = ours.pinned.clone();
        let on_disk = std::fs::read(dir.join(crate::storage::PINNED_FILE)).ok();

        let dto = inspect(&ours, &file, true, "t".into());
        assert_eq!(dto.pinned, 3);
        assert_eq!(dto.new_pinned, 1, "«جديد» once; «قديم» is pinned here");
        assert_eq!(dto.settings.as_ref().unwrap().racks.count, 2);
        assert!(dto.racks_in_file);
        assert_eq!(ours.settings, settings_before);
        assert_eq!(ours.pinned.len(), pinned_before.len());
        assert_eq!(
            std::fs::read(dir.join(crate::storage::PINNED_FILE)).ok(),
            on_disk
        );
        let json = serde_json::to_value(&dto).unwrap();
        assert_eq!(json["newPinned"], 1);
        assert_eq!(json["racksInFile"], true);
        // `ours` keeps its five racks: nothing was applied.
        assert_eq!(ours.settings.racks.count, 5);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The import takes the file inspected last, once, by its token; any
    /// other token is refused and applies nothing.
    #[test]
    fn an_import_names_the_file_it_inspected() {
        let store = store_with_pins(&["مثبّت"]);
        let (file, _) = build(&store, 1);
        let token = hold(file.clone(), false);
        assert_eq!(take("another").err().as_deref(), Some(STALE));
        let taken = take(&token).unwrap();
        assert_eq!(taken.file, file);
        assert!(!taken.racks_in_file);
        assert_eq!(take(&token).err().as_deref(), Some(STALE), "only once");
        // A second inspection replaces the first.
        let first = hold(file.clone(), true);
        let second = hold(file, true);
        assert_eq!(take(&first).err().as_deref(), Some(STALE));
        assert!(take(&second).is_ok());
    }

    /// A file from before the racks (7.0.3): inspecting says so, and the
    /// page keeps its racks as they are.
    #[test]
    fn inspecting_an_older_file_says_it_has_no_racks() {
        let store = store_with_pins(&["مثبّت"]);
        let (file, _) = build(&store, 1);
        let mut old = serde_json::to_value(&file).unwrap();
        old["settings"].as_object_mut().unwrap().remove("racks");
        let bytes = serde_json::to_vec(&old).unwrap();
        let parsed = parse(&bytes, crate::commands::check_settings).unwrap();
        let dto = inspect(&store, &parsed, racks_in(&bytes), "t".into());
        assert!(!dto.racks_in_file);
        assert_eq!(dto.new_pinned, 0, "already pinned here");
    }

    /// Read back into another shelf: added at its end with new ids, what is
    /// there already skipped, nothing added twice on a second import.
    #[test]
    fn an_import_adds_what_is_missing_once() {
        let source = store_with_pins(&["أول", "ثانٍ"]);
        let (file, _) = build(&source, 7);
        let dir = temp();
        let mut target = store_in(&dir, &["ثانٍ"]);
        assert_eq!(target.import_pinned(&file.pinned).unwrap(), (1, 1));
        assert_eq!(
            target.import_pinned(&file.pinned).unwrap(),
            (0, 2),
            "again: nothing new"
        );
        let texts: Vec<&str> = target.pinned.iter().map(|i| i.text.as_str()).collect();
        assert_eq!(texts, ["ثانٍ", "أول"]);
        assert!(
            source
                .pinned
                .iter()
                .all(|s| target.pinned.iter().all(|t| t.id != s.id)),
            "new ids"
        );
        let reloaded = Store::load(dir);
        assert_eq!(reloaded.pinned.len(), 2, "persisted");
    }

    #[test]
    fn anything_but_a_backup_is_refused_whole() {
        let store = store_with_pins(&["أول"]);
        let (file, _) = build(&store, 7);
        let good = serde_json::to_value(&file).unwrap();
        let refused = |value: serde_json::Value| {
            parse(&serde_json::to_vec(&value).unwrap(), |_| Ok(())).unwrap_err()
        };
        let mut v = good.clone();
        v["format"] = "something-else".into();
        assert_eq!(refused(v), INVALID);
        let mut v = good.clone();
        v["version"] = 2.into();
        assert_eq!(refused(v), NEWER, "a later Raff's file, said as such");
        let mut v = good.clone();
        v["extra"] = true.into();
        assert_eq!(refused(v), INVALID, "an unknown field");
        let mut v = good.clone();
        v["pinned"][0]["type"] = "image".into();
        assert_eq!(refused(v), INVALID, "no pictures");
        let mut v = good.clone();
        v["pinned"][0]["text"] = "  ".into();
        assert_eq!(refused(v), INVALID, "no empty item");
        let mut v = good.clone();
        v["pinned"][0]["label"] = "ب".repeat(41).into();
        assert_eq!(refused(v), INVALID, "a name over its cap");
        assert_eq!(parse(b"not json", |_| Ok(())).unwrap_err(), INVALID);
        let bytes = serde_json::to_vec(&good).unwrap();
        assert_eq!(
            parse(&bytes, |_| Err("no".into())).unwrap_err(),
            INVALID,
            "settings refused"
        );
        assert_eq!(
            parse(&vec![b' '; MAX_FILE_BYTES + 1], |_| Ok(())).unwrap_err(),
            TOO_LARGE
        );
    }

    /// Review 2026-10-22: a file from a later Raff says so, even when it
    /// carries fields this one does not know; and an item is held to the
    /// limits a copy is held to.
    #[test]
    fn a_newer_file_says_so_and_items_keep_capture_limits() {
        let store = store_with_pins(&["أول"]);
        let (file, _) = build(&store, 7);
        let good = serde_json::to_value(&file).unwrap();
        let refused = |value: serde_json::Value| {
            parse(&serde_json::to_vec(&value).unwrap(), |_| Ok(())).unwrap_err()
        };
        let mut v = good.clone();
        v["version"] = 2.into();
        v["somethingNew"] = true.into();
        assert_eq!(refused(v), NEWER);
        let mut v = good.clone();
        v["version"] = 0.into();
        assert_eq!(refused(v), INVALID);
        let mut v = good.clone();
        v["pinned"][0]["text"] = "ا".repeat(crate::macos::MAX_TEXT_CHARS + 1).into();
        assert_eq!(refused(v), INVALID, "text over the capture cap");
        let mut v = good.clone();
        v["pinned"][0]["html"] = "x".repeat(crate::macos::MAX_RICH_BYTES + 1).into();
        assert_eq!(refused(v), INVALID, "html over the capture cap");
        let mut v = good.clone();
        v["pinned"][0]["rtf"] = "x".repeat(MAX_RTF_BASE64 + 1).into();
        assert_eq!(refused(v), INVALID, "rtf over the capture cap");
    }

    /// Review 2026-10-22: a stamp from the future — a wrong clock, an edited
    /// file — would lift every later capture's stamp past it (`next_stamp`),
    /// and retention would never reach them.
    #[test]
    fn an_imported_stamp_is_never_in_the_future() {
        let mut target = store_in(&temp(), &[]);
        let item = BackupItem {
            kind: ItemKind::Text,
            text: "من المستقبل".into(),
            html: None,
            rtf: None,
            label: None,
            created_at: u64::MAX,
        };
        let before = crate::storage::now_ms();
        assert_eq!(target.import_pinned(&[item]).unwrap(), (1, 0));
        let stamp = target.pinned[0].created_at;
        assert!(
            stamp <= crate::storage::now_ms() && stamp >= before,
            "{stamp}"
        );
        assert!(target.pinned[0].last_used_at <= crate::storage::now_ms());
    }

    /// Review 2026-10-22: content already in the history is pinned from there,
    /// not added beside it — the shelf and the history never hold the same
    /// text twice. And a name in the file reaches a pinned item that has none.
    #[test]
    fn an_import_pins_from_the_history_and_brings_missing_names() {
        let dir = temp();
        let mut target = store_in(&dir, &["مثبّت بلا اسم"]);
        target.capture(
            ItemKind::Text,
            "في السجل".into(),
            None,
            None,
            None,
            None,
            None,
            ("Notes".into(), "com.apple.Notes".into()),
        );
        target.save_history();
        let history_id = target.history[0].id.clone();
        let item = |text: &str, label: Option<&str>| BackupItem {
            kind: ItemKind::Text,
            text: text.into(),
            html: None,
            rtf: None,
            label: label.map(Into::into),
            created_at: 5,
        };
        let (added, skipped) = target
            .import_pinned(&[
                item("في السجل", Some("من السجل")),
                item("مثبّت بلا اسم", Some("اسمه")),
            ])
            .unwrap();
        assert_eq!((added, skipped), (1, 1));
        assert!(
            target.history.iter().all(|i| i.text != "في السجل"),
            "no copy left in the history"
        );
        let pinned = target.pinned.iter().find(|i| i.text == "في السجل").unwrap();
        assert_eq!(pinned.id, history_id, "the history row itself, pinned");
        assert_eq!(pinned.label.as_deref(), Some("من السجل"));
        let named = target
            .pinned
            .iter()
            .find(|i| i.text == "مثبّت بلا اسم")
            .unwrap();
        assert_eq!(named.label.as_deref(), Some("اسمه"));

        let reloaded = Store::load(dir);
        assert_eq!(reloaded.pinned.len(), 2);
        assert!(reloaded.history.iter().all(|i| i.text != "في السجل"));
        assert!(reloaded
            .pinned
            .iter()
            .any(|i| i.label.as_deref() == Some("من السجل")));
        assert!(reloaded
            .pinned
            .iter()
            .any(|i| i.label.as_deref() == Some("اسمه")));
    }

    /// Review 2026-10-22: the file lands whole or not at all (a file chosen to
    /// be replaced is not left half-written), and only its owner reads it.
    /// The racks' settings travel with the others; what is on the racks does
    /// not exist on disk to travel (ت١٠٦). A file from before the racks still
    /// reads. Racks that do not read or hold take their defaults, as in
    /// `settings.json` (`lenient_racks`): the settings object is lenient, and
    /// a broken racks object costs the racks alone, not the whole file.
    #[test]
    fn a_backup_carries_the_racks_settings_and_nothing_on_them() {
        let mut store = store_with_pins(&["مثبّت"]);
        store.settings.racks.count = 4;
        store.settings.racks.no_restore_apps = vec!["com.microsoft.Excel".into()];
        let (file, _) = build(&store, 1);
        let bytes = serde_json::to_vec(&file).unwrap();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let mut keys: Vec<_> = json["settings"]["racks"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        assert_eq!(
            keys,
            [
                "announceNameOnly",
                "chord",
                "clearOnRestart",
                "count",
                "enabled",
                "kinds",
                "lockedConfirm",
                "noRestoreApps",
                "restoreClipboard",
                "shortcuts",
                "temporaryMinutes"
            ]
        );
        let back = parse(&bytes, crate::commands::check_settings).unwrap();
        assert_eq!(back.settings.racks, store.settings.racks);

        // From before the racks: the defaults.
        let mut old = json.clone();
        old["settings"].as_object_mut().unwrap().remove("racks");
        let back = parse(
            &serde_json::to_vec(&old).unwrap(),
            crate::commands::check_settings,
        )
        .unwrap();
        assert_eq!(back.settings.racks, crate::storage::RackSettings::default());

        // Review ٤: racks that do not hold, in the file itself.
        for racks in [serde_json::json!({"count": 0}), serde_json::json!("three")] {
            let mut broken = json.clone();
            broken["settings"]["racks"] = racks.clone();
            let back = parse(
                &serde_json::to_vec(&broken).unwrap(),
                crate::commands::check_settings,
            )
            .unwrap();
            assert_eq!(
                back.settings.racks,
                crate::storage::RackSettings::default(),
                "{racks}"
            );
            assert_eq!(back.pinned.len(), 1, "{racks}: the rest of the file reads");
        }
    }

    #[test]
    fn the_file_is_written_whole_and_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp();
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("نسخة.json");
        std::fs::write(&path, b"old").unwrap();
        write_backup(path.to_str().unwrap(), b"{\"new\":1}").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"{\"new\":1}");
        let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600);
        let left: Vec<_> = std::fs::read_dir(&dir).unwrap().collect();
        assert_eq!(left.len(), 1, "no temporary file left behind");
    }
}
