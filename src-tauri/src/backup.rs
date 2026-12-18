//! A local backup (IMP-05, 5.3): a file the user saves where they choose,
//! sealed under a password (`backup_crypto`), and reads back on another Mac.
//!
//! The user picks what goes in: the pinned items — their text, formatting,
//! names and the templates made from them — the pinned pictures, the custom
//! transforms, and the settings. Never the history, which is meant to pass,
//! and never anything on a rack, normal, temporary or locked: nothing here
//! reads the racks. The format and its reasons are in
//! `docs/security/backup-encryption.md`.
//!
//! Reading one back is strict: a file that is not exactly this shape is
//! refused whole before anything is applied; what is here already is not
//! added twice, and every added item gets a new id. Merging never removes or
//! replaces anything here. (Applying is not one transaction on disk: a write
//! that fails late leaves the parts written before it — the design
//! document's «حدود معروفة».)
//!
//! Importing is in steps (fix 1), and cancelling between any two changes
//! nothing: `inspect_backup` reads the file the user picks and writes nothing
//! — an encrypted one is only held, still sealed; `unlock_backup` opens it
//! with the password and says what is in it, sorted; Settings shows that and
//! lets the user choose; `import_backup` then adds what was chosen of that
//! same file, by its token, and hands its settings back for Settings to save
//! only what was chosen. `discard_backup` forgets a file the user did not
//! import; closing Settings or `HELD_FOR` forgets it too, and an opened one
//! is wiped as it goes (`Payload::drop`).
//!
//! An older file — version 1, plain JSON — is still read (`parse`), and the
//! page says it was not encrypted. رفّ no longer writes one.

use std::sync::Mutex;

use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use zeroize::Zeroizing;

use crate::storage::{ClipItem, ItemKind, Settings, Store};
use crate::templates::{Field, Template, TemplatesState};
use crate::transforms_store::{Definition, TransformsState};
use crate::AppState;

/// What the payload says it is, so a stray JSON file is not read as one.
pub const FORMAT: &str = "raff-backup";
/// The plain file of 7.x and 8.0: read, no longer written.
pub const VERSION: u32 = 1;
/// The payload inside an encrypted file.
pub const PAYLOAD_VERSION: u32 = 2;
/// Far above any real shelf; a plain file larger than this is not one of ours.
pub const MAX_FILE_BYTES: usize = 20 * 1024 * 1024;
/// An encrypted file: the payload's cap in base64, and its header.
pub const MAX_ENCRYPTED_BYTES: usize = 112 * 1024 * 1024;
/// The payload once opened.
pub const MAX_PAYLOAD_BYTES: usize = 80 * 1024 * 1024;
pub const MAX_ITEMS: usize = 2_000;
/// One pinned picture's PNG; a larger one stays out of the file.
pub const MAX_PICTURE_BYTES: usize = 16 * 1024 * 1024;
/// All the pictures together, and how many.
pub const MAX_PICTURES_BYTES: usize = 48 * 1024 * 1024;
pub const MAX_PICTURES: usize = 100;
const PNG_SIGNATURE: &[u8] = b"\x89PNG\r\n\x1a\n";
/// A picture's pixels, as a copy is held to (`monitor::MAX_IMAGE_PIXELS`).
const MAX_PICTURE_PIXELS: u64 = 80_000_000;

pub const INVALID: &str = "raff/backup-invalid";
/// A file from a later Raff, whose shape this one cannot know.
pub const NEWER: &str = "raff/backup-newer";
/// `rtf` is stored base64: the capture cap on its bytes, in base64 characters.
pub const MAX_RTF_BASE64: usize = crate::macos::MAX_RICH_BYTES.div_ceil(3) * 4;
pub const TOO_LARGE: &str = "raff/backup-too-large";
pub const WRITE_FAILED: &str = "raff/backup-write-failed";
/// `import_backup` named a file that is no longer the one inspected last.
pub const STALE: &str = "raff/backup-stale";
/// `import_backup` named an encrypted file that was not opened yet.
pub const LOCKED: &str = "raff/backup-locked";
/// An export with nothing chosen.
pub const NOTHING_CHOSEN: &str = "raff/backup-nothing-chosen";

/// The plain file (version 1).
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

/// A template, tied to its pinned item by place in `pinned`.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TemplateEntry {
    pub pinned: usize,
    pub body: String,
    pub fields: Vec<Field>,
}

/// A pinned picture: its PNG, base64 in the file.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Picture {
    #[serde(with = "png_base64")]
    pub png: Vec<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub created_at: u64,
}

mod png_base64 {
    use super::B64;
    use base64::Engine as _;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(bytes: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&B64.encode(bytes))
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let text = String::deserialize(d)?;
        B64.decode(text).map_err(serde::de::Error::custom)
    }
}

/// What an encrypted file holds once opened. Each part is there only when it
/// was chosen at export.
#[derive(Serialize, Deserialize, Debug, PartialEq, Clone)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Payload {
    pub format: String,
    pub version: u32,
    pub exported_at: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub settings: Option<Settings>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<Vec<BackupItem>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub templates: Vec<TemplateEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pictures: Option<Vec<Picture>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transforms: Option<Vec<Definition>>,
}

impl Payload {
    fn pinned(&self) -> &[BackupItem] {
        self.pinned.as_deref().unwrap_or_default()
    }

    fn pictures(&self) -> &[Picture] {
        self.pictures.as_deref().unwrap_or_default()
    }

    fn transforms(&self) -> &[Definition] {
        self.transforms.as_deref().unwrap_or_default()
    }
}

/// Overwrites a settings object's words: shortcuts, app ids and names, the
/// racks' names and symbols. Its numbers and switches say nothing.
fn wipe_settings(settings: &mut Settings) {
    use zeroize::Zeroize;
    settings.hotkey.zeroize();
    settings.excluded_apps.zeroize();
    for policy in settings.app_policies.iter_mut() {
        policy.bundle_id.zeroize();
        policy.name.zeroize();
    }
    let racks = &mut settings.racks;
    for keys in racks.shortcuts.iter_mut() {
        keys.copy.zeroize();
        keys.paste.zeroize();
    }
    racks.no_restore_apps.zeroize();
    racks.names.zeroize();
    racks.symbols.zeroize();
}

/// Overwrites a template's words: a copy made to check one.
fn wipe_template(template: &mut Template) {
    use zeroize::Zeroize;
    template.body.zeroize();
    for field in template.fields.iter_mut() {
        field.name.zeroize();
    }
}

/// Overwrites transforms' words: a list made to count or check them.
fn wipe_definitions(list: &mut [Definition]) {
    use zeroize::Zeroize;
    for def in list.iter_mut() {
        def.id.zeroize();
        def.name.zeroize();
        for step in def.steps.iter_mut() {
            step.step.zeroize();
        }
    }
}

impl Payload {
    /// Overwrites everything the file brought: the pinned texts and their
    /// formats and names, the templates, the pictures, the transforms and
    /// the settings' words. An opened file leaves nothing behind it in
    /// memory when it goes (B1, review of 5.3).
    pub fn wipe(&mut self) {
        use zeroize::Zeroize;
        for item in self.pinned.iter_mut().flatten() {
            item.text.zeroize();
            item.html.zeroize();
            item.rtf.zeroize();
            item.label.zeroize();
        }
        for entry in self.templates.iter_mut() {
            entry.body.zeroize();
            for field in entry.fields.iter_mut() {
                field.name.zeroize();
            }
        }
        for picture in self.pictures.iter_mut().flatten() {
            picture.png.zeroize();
            picture.label.zeroize();
        }
        if let Some(list) = self.transforms.as_mut() {
            wipe_definitions(list);
        }
        if let Some(settings) = self.settings.as_mut() {
            wipe_settings(settings);
        }
    }
}

impl Drop for Payload {
    fn drop(&mut self) {
        self.wipe();
    }
}

impl From<BackupFile> for Payload {
    fn from(file: BackupFile) -> Self {
        Payload {
            format: file.format,
            version: file.version,
            exported_at: file.exported_at,
            settings: Some(file.settings),
            pinned: Some(file.pinned),
            templates: Vec::new(),
            pictures: None,
            transforms: None,
        }
    }
}

/// What the user chose to export.
#[derive(Deserialize, Debug, Clone, Copy, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase", default)]
pub struct Parts {
    pub pinned: bool,
    pub pictures: bool,
    pub settings: bool,
    pub transforms: bool,
}

impl Parts {
    fn any(&self) -> bool {
        self.pinned || self.pictures || self.settings || self.transforms
    }
}

/// A pinned picture to read into the file, outside the store's lock.
#[derive(Debug, Clone)]
pub struct PictureSource {
    path: Option<std::path::PathBuf>,
    label: Option<String>,
    created_at: u64,
}

/// The file's payload for `parts`, and the pinned pictures it will read.
/// Reads the store, the templates and the transforms; never the racks.
pub fn build(
    store: &Store,
    templates: &[Template],
    transforms: &[Definition],
    parts: Parts,
    now: u64,
) -> (Payload, Vec<PictureSource>) {
    let mut shelf: Vec<&ClipItem> = store.pinned.iter().collect();
    shelf.sort_by_key(|item| item.pinned_order.unwrap_or(u32::MAX));

    let mut pinned = Vec::new();
    let mut entries = Vec::new();
    if parts.pinned {
        for item in shelf.iter().filter(|item| item.kind != ItemKind::Image) {
            if let Some(t) = templates.iter().find(|t| t.item_id == item.id) {
                entries.push(TemplateEntry {
                    pinned: pinned.len(),
                    body: t.body.clone(),
                    fields: t.fields.clone(),
                });
            }
            pinned.push(BackupItem {
                kind: item.kind,
                text: item.text.clone(),
                html: item.html.clone(),
                rtf: item.rtf.clone(),
                label: item.label.clone(),
                created_at: item.created_at,
            });
        }
    }
    let images = store.images_dir();
    let pictures = if parts.pictures {
        shelf
            .iter()
            .filter(|item| item.kind == ItemKind::Image)
            .map(|item| PictureSource {
                path: item
                    .image_file
                    .as_deref()
                    .and_then(|file| crate::storage::image_path(&images, file)),
                label: item.label.clone(),
                created_at: item.created_at,
            })
            .collect()
    } else {
        Vec::new()
    };
    let payload = Payload {
        format: FORMAT.into(),
        version: PAYLOAD_VERSION,
        exported_at: now,
        settings: parts.settings.then(|| store.settings.clone()),
        pinned: parts.pinned.then_some(pinned),
        templates: entries,
        pictures: parts.pictures.then(Vec::new),
        transforms: parts.transforms.then(|| transforms.to_vec()),
    };
    (payload, pictures)
}

/// Reads the pinned pictures into the payload, within the caps. Returns how
/// many stay out: a file gone or unreadable, one over `MAX_PICTURE_BYTES`,
/// or past the total.
pub fn attach_pictures(payload: &mut Payload, sources: Vec<PictureSource>) -> usize {
    let Some(pictures) = payload.pictures.as_mut() else {
        return sources.len();
    };
    let mut total = 0usize;
    let mut left = 0usize;
    for source in sources {
        let png = source.path.as_deref().and_then(|path| {
            let size = std::fs::metadata(path).ok()?.len() as usize;
            if size > MAX_PICTURE_BYTES || total + size > MAX_PICTURES_BYTES {
                return None;
            }
            std::fs::read(path).ok()
        });
        match png {
            Some(png)
                if pictures.len() < MAX_PICTURES
                    && png.starts_with(PNG_SIGNATURE)
                    && png.len() <= MAX_PICTURE_BYTES
                    && total + png.len() <= MAX_PICTURES_BYTES =>
            {
                total += png.len();
                pictures.push(Picture {
                    png,
                    label: source.label,
                    created_at: source.created_at,
                });
            }
            _ => left += 1,
        }
    }
    left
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

/// A pinned item as a copy is held to: text, not empty, its name and its
/// formats within their caps.
fn item_sound(item: &BackupItem) -> bool {
    item.kind != ItemKind::Image
        && !item.text.trim().is_empty()
        && label_ok(&item.label)
        && item.text.chars().count() <= crate::macos::MAX_TEXT_CHARS
        && item
            .html
            .as_ref()
            .is_none_or(|html| html.len() <= crate::macos::MAX_RICH_BYTES)
        && item
            .rtf
            .as_ref()
            .is_none_or(|rtf| rtf.len() <= MAX_RTF_BASE64)
}

fn label_ok(label: &Option<String>) -> bool {
    label
        .as_deref()
        .is_none_or(|l| l.chars().count() <= crate::storage::LABEL_MAX_CHARS)
}

/// Reads a plain backup (version 1), refusing anything that is not exactly
/// one: another format or version, an unknown field, a picture, an empty
/// item or one over the limits a copy is held to, a name over its cap, or
/// settings `validate` refuses. The settings object itself is lenient as
/// `settings.json` is (missing fields take their defaults, unknown ones are
/// ignored); `validate` is what holds it to account.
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
    let sound = file.version == VERSION
        && file.pinned.len() <= MAX_ITEMS
        && file.pinned.iter().all(item_sound);
    if !sound {
        return Err(INVALID.into());
    }
    validate(&file.settings).map_err(|_| INVALID.to_string())?;
    Ok(file)
}

/// Reads an opened payload (version 2) as strictly as `parse` reads a plain
/// file, part by part: the pinned items as there; each template tied to a
/// pinned text, once, and held to the templates' own rules; the pictures
/// PNG, within their caps; the transforms as the editor would save them.
pub fn parse_payload(
    bytes: &[u8],
    validate: impl Fn(&Settings) -> Result<(), String>,
) -> Result<Payload, String> {
    if bytes.len() > MAX_PAYLOAD_BYTES {
        return Err(TOO_LARGE.into());
    }
    let header: Header = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    if header.format.as_deref() != Some(FORMAT) {
        return Err(INVALID.into());
    }
    match header.version {
        Some(PAYLOAD_VERSION) => {}
        Some(v) if v > PAYLOAD_VERSION => return Err(NEWER.into()),
        _ => return Err(INVALID.into()),
    }
    let mut payload: Payload = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    if let Some(settings) = payload.settings.as_mut() {
        if !language_in(bytes) {
            settings.language = crate::i18n::lang();
        }
    }
    let pinned = payload.pinned();
    let pinned_ok = pinned.len() <= MAX_ITEMS && pinned.iter().all(item_sound);

    let mut tied = std::collections::HashSet::new();
    let templates_ok = (payload.templates.is_empty() || payload.pinned.is_some())
        && payload.templates.len() <= crate::templates::MAX_TEMPLATES
        && payload.templates.iter().all(|entry| {
            entry.pinned < pinned.len()
                && tied.insert(entry.pinned)
                && crate::templates::validate(Template {
                    item_id: "backup".into(),
                    body: entry.body.clone(),
                    fields: entry.fields.clone(),
                })
                .map(|mut checked| wipe_template(&mut checked))
                .is_ok()
        });

    let pictures = payload.pictures();
    let total: usize = pictures.iter().map(|p| p.png.len()).sum();
    let pictures_ok = pictures.len() <= MAX_PICTURES
        && total <= MAX_PICTURES_BYTES
        && pictures.iter().all(|p| {
            p.png.len() <= MAX_PICTURE_BYTES
                && p.png.starts_with(PNG_SIGNATURE)
                && label_ok(&p.label)
        });

    if !(pinned_ok && templates_ok && pictures_ok) {
        return Err(INVALID.into());
    }
    if let Some(list) = payload.transforms.take() {
        // `validate` takes the list; what it drops on the way (a refused
        // list, an untrimmed name) is not wiped: «ما لا يُمحى».
        payload.transforms =
            Some(crate::transforms_store::validate(list).map_err(|_| INVALID.to_string())?);
    }
    if let Some(settings) = &payload.settings {
        validate(settings).map_err(|_| INVALID.to_string())?;
    }
    Ok(payload)
}

/// What an export did.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ExportDto {
    /// False when the save panel was cancelled.
    pub saved: bool,
    /// Pinned texts in the file.
    pub items: usize,
    /// Pinned pictures in the file, and those left out.
    pub pictures: usize,
    pub pictures_left: usize,
    pub templates: usize,
    pub transforms: usize,
    pub settings: bool,
}

impl ExportDto {
    fn of(payload: &Payload, pictures_left: usize) -> Self {
        ExportDto {
            saved: true,
            items: payload.pinned().len(),
            pictures: payload.pictures().len(),
            pictures_left,
            templates: payload.templates.len(),
            transforms: payload.transforms().len(),
            settings: payload.settings.is_some(),
        }
    }
}

/// What an import did. The settings come back for Settings to save through
/// its own path, which words a refused shortcut as it always does.
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct ImportDto {
    /// False when the open panel was cancelled.
    pub imported: bool,
    pub added: usize,
    pub skipped: usize,
    pub templates_added: usize,
    pub pictures_added: usize,
    pub pictures_skipped: usize,
    pub transforms_added: usize,
    pub transforms_skipped: usize,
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

/// The payload, serialized and sealed under `password`: the file's bytes.
/// The serialized payload is overwritten once sealed.
pub fn seal_payload(payload: &Payload, password: &str) -> Result<Vec<u8>, String> {
    let plain = Zeroizing::new(serde_json::to_vec(payload).map_err(|_| WRITE_FAILED.to_string())?);
    if plain.len() > MAX_PAYLOAD_BYTES {
        return Err(TOO_LARGE.into());
    }
    crate::backup_crypto::seal(&plain, password)
}

/// Opens an encrypted file and reads its payload.
pub fn open_payload(
    bytes: &[u8],
    password: &str,
    validate: impl Fn(&Settings) -> Result<(), String>,
) -> Result<(Payload, bool), String> {
    let plain = crate::backup_crypto::open(bytes, password)?;
    let payload = parse_payload(&plain, validate)?;
    Ok((payload, racks_in(&plain)))
}

/// «تصدير…»: what the user chose, sealed under their password, into a file
/// they name. The password is checked before the panel opens, and gone when
/// this returns.
#[tauri::command]
pub async fn export_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
    parts: Parts,
    password: String,
) -> Result<ExportDto, String> {
    crate::access::require(&window, "export_backup")?;
    let password = Zeroizing::new(password);
    if !parts.any() {
        return Err(NOTHING_CHOSEN.into());
    }
    crate::backup_crypto::check_password(&password)?;
    let (mut payload, sources) = {
        let templates = app.state::<TemplatesState>().list();
        let transforms = app.state::<TransformsState>().list();
        let state = app.state::<AppState>();
        let store = crate::lock_store(&state.store);
        build(
            &store,
            &templates,
            &transforms,
            parts,
            crate::storage::now_ms(),
        )
    };
    let Some(path) = on_main_panel(|| {
        crate::macos::choose_backup_destination(crate::i18n::t("system.backup.file_name"))
    })
    .await
    else {
        return Ok(ExportDto::default());
    };
    tauri::async_runtime::spawn_blocking(move || {
        let left = attach_pictures(&mut payload, sources);
        let bytes = seal_payload(&payload, &password)?;
        write_backup(&path, &bytes).map_err(|_| WRITE_FAILED.to_string())?;
        Ok(ExportDto::of(&payload, left))
    })
    .await
    .map_err(|_| WRITE_FAILED.to_string())?
}

/// Which parts the file carries.
#[derive(Serialize, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PartsDto {
    pub pinned: bool,
    pub pictures: bool,
    pub settings: bool,
    pub transforms: bool,
}

/// What a backup holds, as `inspect_backup` and `unlock_backup` read it:
/// nothing is applied. The settings come whole; Settings sorts them into
/// preferences and the racks' settings (`backupImpact` in logic.js).
#[derive(Serialize, Debug, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct InspectDto {
    /// False when the open panel was cancelled.
    pub chosen: bool,
    /// Names this file for `unlock_backup` and `import_backup`.
    pub token: Option<String>,
    /// Sealed under a password. False: an older, plain file.
    pub encrypted: bool,
    /// Sealed and not opened yet: nothing below is known.
    pub locked: bool,
    pub parts: PartsDto,
    /// Pinned texts in the file.
    pub pinned: usize,
    /// Of those, the ones this shelf does not have yet.
    pub new_pinned: usize,
    pub templates: usize,
    /// Templates that would be added: their item is new here, or is here
    /// with no template.
    pub new_templates: usize,
    pub pictures: usize,
    pub new_pictures: usize,
    pub transforms: usize,
    /// Transforms whose name is not here yet, as many as there is room for.
    pub new_transforms: usize,
    pub settings: Option<Settings>,
    /// False when the file has no `racks` (`racks_in`): a file from before
    /// them, or one exported without its settings.
    pub racks_in_file: bool,
}

/// The file `inspect_backup` read last, until it is imported, forgotten or
/// replaced: still sealed, or opened.
enum Held {
    /// Shared with an attempt to open it, not copied for each.
    Sealed(std::sync::Arc<Vec<u8>>),
    Opened {
        payload: Box<Payload>,
        racks_in_file: bool,
    },
}

struct Pending {
    token: String,
    held: Held,
    since: std::time::Instant,
}

/// How long a file waits between the steps: past this, neither imported nor
/// cancelled, it is forgotten (and an opened one wiped, `Payload::drop`).
pub const HELD_FOR: std::time::Duration = std::time::Duration::from_secs(10 * 60);

static PENDING: Mutex<Option<Pending>> = Mutex::new(None);

fn pending() -> std::sync::MutexGuard<'static, Option<Pending>> {
    PENDING
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// How many of `items` this shelf lacks: not pinned here with the same kind
/// and text, and not named twice. What `Store::import_pinned` would add.
fn missing_pinned(store: &Store, items: &[BackupItem]) -> usize {
    let mut seen: Vec<(&ItemKind, &str)> = Vec::new();
    items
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

/// The pinned item here with this item's kind and text.
fn pinned_here<'a>(store: &'a Store, item: &BackupItem) -> Option<&'a ClipItem> {
    store
        .pinned
        .iter()
        .find(|p| p.kind == item.kind && p.text == item.text)
}

/// A pinned picture here with this hash whose file is still there.
fn picture_here<'a>(store: &'a Store, rows: &'a [ClipItem], hash: &str) -> Option<&'a ClipItem> {
    let images = store.images_dir();
    rows.iter().find(|i| {
        i.kind == ItemKind::Image
            && i.hash.as_deref() == Some(hash)
            && i.image_file
                .as_deref()
                .and_then(|file| crate::storage::image_path(&images, file))
                .is_some_and(|path| path.exists())
    })
}

/// The transforms `incoming` would add to `local`: a name already here is
/// skipped, an id already here is renewed, a shortcut already here is left
/// off, and none past `MAX_TRANSFORMS`. Answers the list, how many were
/// added and how many skipped.
pub fn merge_transforms(
    local: &[Definition],
    incoming: &[Definition],
) -> (Vec<Definition>, usize, usize) {
    let mut list = local.to_vec();
    let (mut added, mut skipped) = (0, 0);
    for def in incoming {
        if list.iter().any(|d| d.name == def.name)
            || list.len() >= crate::transforms_store::MAX_TRANSFORMS
        {
            skipped += 1;
            continue;
        }
        let mut def = def.clone();
        if list.iter().any(|d| d.id == def.id) {
            def.id = format!("t-{}", uuid::Uuid::new_v4().simple());
        }
        if def.shortcut.is_some() && list.iter().any(|d| d.shortcut == def.shortcut) {
            def.shortcut = None;
        }
        list.push(def);
        added += 1;
    }
    (list, added, skipped)
}

/// What the file says, sorted, with the token that names it. Reads the
/// store and writes nothing.
pub fn inspect(
    store: &Store,
    templates: &[Template],
    transforms: &[Definition],
    payload: &Payload,
    racks_in_file: bool,
    encrypted: bool,
    token: String,
) -> InspectDto {
    let pinned = payload.pinned();
    let new_templates = payload
        .templates
        .iter()
        .filter(|entry| {
            pinned_here(store, &pinned[entry.pinned])
                .is_none_or(|here| templates.iter().all(|t| t.item_id != here.id))
        })
        .count();
    let mut hashes = Vec::new();
    let new_pictures = payload
        .pictures()
        .iter()
        .filter(|p| {
            let hash = crate::storage::content_hash(&p.png);
            let new =
                !hashes.contains(&hash) && picture_here(store, &store.pinned, &hash).is_none();
            hashes.push(hash);
            new
        })
        .count();
    let (mut merged, new_transforms, _) = merge_transforms(transforms, payload.transforms());
    wipe_definitions(&mut merged);
    InspectDto {
        chosen: true,
        token: Some(token),
        encrypted,
        locked: false,
        parts: PartsDto {
            pinned: payload.pinned.is_some(),
            pictures: payload.pictures.is_some(),
            settings: payload.settings.is_some(),
            transforms: payload.transforms.is_some(),
        },
        pinned: pinned.len(),
        new_pinned: missing_pinned(store, pinned),
        templates: payload.templates.len(),
        new_templates,
        pictures: payload.pictures().len(),
        new_pictures,
        transforms: payload.transforms().len(),
        new_transforms,
        settings: payload.settings.clone(),
        racks_in_file,
    }
}

fn new_token() -> String {
    uuid::Uuid::new_v4().to_string()
}

/// Keeps a file for the next step under `token`, replacing any file
/// inspected before. The one expiry thread forgets it after `HELD_FOR`.
fn put(token: &str, held: Held) {
    *pending() = Some(Pending {
        token: token.to_owned(),
        held,
        since: std::time::Instant::now(),
    });
    start_expiry();
}

/// How often the expiry thread looks: a file is forgotten within this of
/// `HELD_FOR`.
const EXPIRY_TICK: std::time::Duration = std::time::Duration::from_secs(15);

/// Starts, once for the app, the thread that forgets a file left waiting
/// past `HELD_FOR` — one thread however many files are chosen.
fn start_expiry() {
    static STARTED: std::sync::Once = std::sync::Once::new();
    STARTED.call_once(|| {
        let _ = std::thread::Builder::new()
            .name("raff-backup-expiry".into())
            .spawn(|| loop {
                std::thread::sleep(EXPIRY_TICK);
                expire_due(HELD_FOR);
            });
    });
}

/// Forgets the waiting file, whatever its token, if it has waited `age`.
fn expire_due(age: std::time::Duration) -> bool {
    let gone = {
        let mut slot = pending();
        if slot.as_ref().is_some_and(|p| p.since.elapsed() >= age) {
            slot.take()
        } else {
            None
        }
    };
    // Wiped outside the lock.
    let expired = gone.is_some();
    drop(gone);
    expired
}

/// `put` under a new token.
fn hold(held: Held) -> String {
    let token = new_token();
    put(&token, held);
    token
}

/// Forgets whatever file is waiting: Settings closed with it open
/// (`main.rs`, the window's `Destroyed`).
pub fn forget_pending() {
    let gone = pending().take();
    drop(gone);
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

/// The sealed bytes `token` names, left waiting for another try.
fn sealed(token: &str) -> Result<std::sync::Arc<Vec<u8>>, String> {
    match pending().as_ref() {
        Some(Pending {
            token: held,
            held: Held::Sealed(bytes),
            ..
        }) if held == token => Ok(bytes.clone()),
        _ => Err(STALE.into()),
    }
}

/// Puts the opened file in place of the sealed one, if `token` still names
/// it: a file chosen meanwhile wins.
fn opened(token: &str, payload: Payload, racks_in_file: bool) -> Result<(), String> {
    let mut slot = pending();
    match slot.as_mut() {
        Some(p) if p.token == token && matches!(p.held, Held::Sealed(_)) => {
            p.held = Held::Opened {
                payload: Box::new(payload),
                racks_in_file,
            };
            Ok(())
        }
        _ => Err(STALE.into()),
    }
}

/// «استيراد…», first step: the file the user picks, read. Read only:
/// nothing on the shelf or in the settings changes. An encrypted file is
/// held sealed and said to be locked; a plain one is read and sorted.
#[tauri::command]
pub async fn inspect_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
) -> Result<InspectDto, String> {
    crate::access::require(&window, "inspect_backup")?;
    let Some(path) = on_main_panel(crate::macos::choose_backup_file).await else {
        return Ok(InspectDto::default());
    };
    let bytes = tauri::async_runtime::spawn_blocking(move || read_capped(&path))
        .await
        .map_err(|_| INVALID.to_string())??;
    if crate::backup_crypto::is_encrypted(&bytes) {
        let token = hold(Held::Sealed(std::sync::Arc::new(bytes)));
        return Ok(InspectDto {
            chosen: true,
            token: Some(token),
            encrypted: true,
            locked: true,
            ..InspectDto::default()
        });
    }
    let file = parse(&bytes, crate::commands::check_settings)?;
    let racks_in_file = racks_in(&bytes);
    let payload = Payload::from(file);
    let token = new_token();
    let dto = {
        let templates = app.state::<TemplatesState>().list();
        let transforms = app.state::<TransformsState>().list();
        let state = app.state::<AppState>();
        let store = crate::lock_store(&state.store);
        inspect(
            &store,
            &templates,
            &transforms,
            &payload,
            racks_in_file,
            false,
            token.clone(),
        )
    };
    // Read where it is, then held: no second copy of it.
    put(
        &token,
        Held::Opened {
            payload: Box::new(payload),
            racks_in_file,
        },
    );
    Ok(dto)
}

/// «استيراد…», second step for an encrypted file: opened with `password`
/// and sorted. A wrong password (`WRONG_PASSWORD`) leaves the file waiting
/// for another try; nothing is written either way.
#[tauri::command]
pub async fn unlock_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
    token: String,
    password: String,
) -> Result<InspectDto, String> {
    crate::access::require(&window, "unlock_backup")?;
    let password = Zeroizing::new(password);
    let bytes = sealed(&token)?;
    let (payload, racks_in_file) = tauri::async_runtime::spawn_blocking(move || {
        open_payload(&bytes, &password, crate::commands::check_settings)
    })
    .await
    .map_err(|_| INVALID.to_string())??;
    let dto = {
        let templates = app.state::<TemplatesState>().list();
        let transforms = app.state::<TransformsState>().list();
        let state = app.state::<AppState>();
        let store = crate::lock_store(&state.store);
        inspect(
            &store,
            &templates,
            &transforms,
            &payload,
            racks_in_file,
            true,
            token.clone(),
        )
    };
    // Moved into waiting, not copied: one opened file in memory, wiped when
    // it goes. A file chosen meanwhile wins, and this one is wiped here.
    opened(&token, payload, racks_in_file)?;
    Ok(dto)
}

/// Forgets the file `token` names: the user did not import it. Writes
/// nothing; a token no longer waiting is not an error.
#[tauri::command]
pub fn discard_backup(window: tauri::WebviewWindow, token: String) -> Result<(), String> {
    crate::access::require(&window, "discard_backup")?;
    let _ = take(&token);
    Ok(())
}

/// What the user chose to import of the file's own parts (its settings are
/// Settings' to apply).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Choice {
    pub pinned: bool,
    pub pictures: bool,
    pub transforms: bool,
}

/// A picture decoded and made ready outside the store's lock.
pub struct Prepared {
    png: Zeroizing<Vec<u8>>,
    thumb: Option<Zeroizing<Vec<u8>>>,
    hash: String,
    text: String,
    label: Zeroizing<Option<String>>,
    created_at: u64,
}

/// Decodes the pictures (within the capture's pixel budget) and draws their
/// thumbnails. A picture that does not decode is left out: `None` in place.
pub fn prepare_pictures(pictures: &[Picture]) -> Vec<Option<Prepared>> {
    pictures
        .iter()
        .map(|p| {
            // Read in place, within the capture's pixel budget: a picture
            // that does not decode leaves no copy of its bytes behind.
            let fits = image::ImageReader::with_format(
                std::io::Cursor::new(p.png.as_slice()),
                image::ImageFormat::Png,
            )
            .into_dimensions()
            .is_ok_and(|(w, h)| u64::from(w) * u64::from(h) <= MAX_PICTURE_PIXELS);
            if !fits {
                return None;
            }
            let decoded =
                image::load_from_memory_with_format(&p.png, image::ImageFormat::Png).ok()?;
            let png = p.png.clone();
            let thumb = {
                let small = decoded.thumbnail(128, 80);
                let mut out = std::io::Cursor::new(Vec::new());
                small
                    .write_to(&mut out, image::ImageFormat::Png)
                    .ok()
                    .map(|_| out.into_inner())
            };
            Some(Prepared {
                hash: crate::storage::content_hash(&png),
                text: crate::i18n::image_label(decoded.width(), decoded.height()),
                png: Zeroizing::new(png),
                thumb: thumb.map(Zeroizing::new),
                label: Zeroizing::new(p.label.clone()),
                created_at: p.created_at,
            })
        })
        .collect()
}

/// The pictures onto the shelf, in two passes. First, one pinned here
/// already is skipped and one in the history is pinned from there (named
/// from the file only if it has no name here), each through its own pin
/// transaction. Then the rest are written into `images/` and placed at the
/// end of the shelf with new ids, and the shelf is written once. Nothing
/// else writes the shelf between placing those rows and that write, so a
/// failure there takes back exactly what no file on disk names: the rows
/// and their pictures. A pin from the history before it stays.
pub fn import_pictures(
    store: &mut Store,
    prepared: Vec<Option<Prepared>>,
) -> Result<(usize, usize), String> {
    import_pictures_with(store, prepared, |store, ids| {
        store.reorder_pinned_persisted(ids)
    })
}

/// `import_pictures` with the closing write given: the tests' way to fail it.
fn import_pictures_with(
    store: &mut Store,
    prepared: Vec<Option<Prepared>>,
    write_shelf: impl FnOnce(&mut Store, &[String]) -> Result<(), String>,
) -> Result<(usize, usize), String> {
    let (mut added, mut skipped) = (0, 0);
    // First pass: what is here already, on the shelf or in the history.
    let mut new = Vec::new();
    for picture in prepared {
        let Some(p) = picture else {
            skipped += 1;
            continue;
        };
        if picture_here(store, &store.pinned, &p.hash).is_some() {
            skipped += 1;
            continue;
        }
        let in_history = picture_here(store, &store.history, &p.hash).map(|row| row.id.clone());
        let Some(id) = in_history else {
            new.push(p);
            continue;
        };
        let named = store
            .history
            .iter()
            .any(|row| row.id == id && row.label.is_some());
        store.set_pin_persisted(&id, true)?;
        // A name the user gave it here stays.
        if let Some(label) = p
            .label
            .as_deref()
            .filter(|l| !l.trim().is_empty() && !named)
        {
            let _ = store.set_label_persisted(&id, Some(label));
        }
        added += 1;
    }

    // Second pass: the new pictures, placed, then the shelf written once.
    let images = store.images_dir();
    let now = crate::storage::now_ms();
    let mut placed: Vec<String> = Vec::new();
    let mut written: Vec<std::path::PathBuf> = Vec::new();
    let mut next_order = store
        .pinned
        .iter()
        .filter_map(|i| i.pinned_order)
        .max()
        .map_or(0, |o| o + 1);
    for p in new {
        // The file may hold the same picture twice.
        if picture_here(store, &store.pinned, &p.hash).is_some() {
            skipped += 1;
            continue;
        }
        let base = uuid::Uuid::new_v4().to_string();
        let image = format!("{base}.png");
        if std::fs::write(images.join(&image), p.png.as_slice()).is_err() {
            skipped += 1;
            continue;
        }
        written.push(images.join(&image));
        let thumb = p.thumb.as_ref().and_then(|bytes| {
            let name = format!("{base}.thumb.png");
            std::fs::write(images.join(&name), bytes.as_slice()).ok()?;
            written.push(images.join(&name));
            Some(name)
        });
        let stamp = p.created_at.min(now);
        let id = uuid::Uuid::new_v4().to_string();
        placed.push(id.clone());
        let label = p
            .label
            .as_deref()
            .map(|l| l.trim().to_owned())
            .filter(|l| !l.is_empty());
        store.pinned.push(ClipItem {
            id,
            kind: ItemKind::Image,
            text: p.text.clone(),
            html: None,
            rtf: None,
            image_file: Some(image),
            thumb_file: thumb,
            hash: Some(p.hash.clone()),
            source_app_bundle_id: String::new(),
            source_app: crate::i18n::t("content.backup_source").into(),
            created_at: stamp,
            is_pinned: true,
            pinned_order: Some(next_order),
            copy_count: 0,
            paste_count: 0,
            last_used_at: stamp,
            label,
            ocr_text: None,
            memory_only: false,
            expires_at: None,
            ends_on_lock: false,
        });
        next_order += 1;
        added += 1;
    }
    if !placed.is_empty() {
        let mut shelf: Vec<&ClipItem> = store.pinned.iter().collect();
        shelf.sort_by_key(|i| i.pinned_order.unwrap_or(u32::MAX));
        let ids: Vec<String> = shelf.into_iter().map(|i| i.id.clone()).collect();
        if let Err(err) = write_shelf(store, &ids) {
            take_back(store, &placed, &written);
            return Err(err);
        }
    }
    Ok((added, skipped))
}

/// The rows `import_pictures` placed and the files it wrote, taken back.
fn take_back(store: &mut Store, placed: &[String], written: &[std::path::PathBuf]) {
    store.pinned.retain(|i| !placed.contains(&i.id));
    for file in written {
        let _ = std::fs::remove_file(file);
    }
}

/// The file's templates onto the items they were made from, as they stand
/// here now: an item here with no template gets the file's; one with a
/// template keeps its own. Answers how many were added.
pub fn import_templates(
    store: &Store,
    templates: &TemplatesState,
    payload: &Payload,
) -> Result<usize, String> {
    let pinned = payload.pinned();
    let here = templates.list();
    let mut added = 0;
    for entry in &payload.templates {
        let Some(item) = pinned_here(store, &pinned[entry.pinned]) else {
            continue;
        };
        if here.iter().any(|t| t.item_id == item.id) {
            continue;
        }
        templates.upsert(Template {
            item_id: item.id.clone(),
            body: entry.body.clone(),
            fields: entry.fields.clone(),
        })?;
        added += 1;
    }
    Ok(added)
}

/// Everything the user chose of `payload`, onto this Mac's shelf, templates
/// and transforms. The settings are not touched here.
pub fn import_into(
    store: &mut Store,
    templates: &TemplatesState,
    transforms: &TransformsState,
    payload: &Payload,
    prepared: Vec<Option<Prepared>>,
    choice: Choice,
) -> Result<ImportDto, String> {
    let mut dto = ImportDto {
        imported: true,
        ..ImportDto::default()
    };
    if choice.pinned {
        (dto.added, dto.skipped) = store.import_pinned(payload.pinned())?;
        dto.templates_added = import_templates(store, templates, payload)?;
    }
    if choice.pictures {
        (dto.pictures_added, dto.pictures_skipped) = import_pictures(store, prepared)?;
    }
    if choice.transforms && !payload.transforms().is_empty() {
        // Read and written under the list's one lock: a save from the editor
        // in between cannot be lost to the merge.
        (dto.transforms_added, dto.transforms_skipped) = transforms.update(|local| {
            let (list, added, skipped) = merge_transforms(local, payload.transforms());
            (list, (added, skipped))
        })?;
    }
    Ok(dto)
}

/// «استيراد…», last step: what was chosen of the inspected file — its
/// pinned items with their templates (when `pinned` is not false), its
/// pictures and its transforms (when asked for) — and its settings back to
/// Settings, which saves only what the user chose.
#[tauri::command]
pub async fn import_backup(
    window: tauri::WebviewWindow,
    app: AppHandle,
    token: String,
    pinned: Option<bool>,
    pictures: Option<bool>,
    transforms: Option<bool>,
) -> Result<ImportDto, String> {
    crate::access::require(&window, "import_backup")?;
    let Pending { held, .. } = take(&token)?;
    let Held::Opened {
        payload,
        racks_in_file,
        ..
    } = held
    else {
        return Err(LOCKED.into());
    };
    let choice = Choice {
        pinned: pinned != Some(false),
        pictures: pictures == Some(true),
        transforms: transforms == Some(true),
    };
    let payload: std::sync::Arc<Payload> = std::sync::Arc::from(payload);
    let prepared = if choice.pictures {
        let payload = payload.clone();
        tauri::async_runtime::spawn_blocking(move || prepare_pictures(payload.pictures()))
            .await
            .map_err(|_| INVALID.to_string())?
    } else {
        Vec::new()
    };
    let mut dto = {
        let templates = app.state::<TemplatesState>();
        let transforms_state = app.state::<TransformsState>();
        let state = app.state::<AppState>();
        let mut store = crate::lock_store(&state.store);
        import_into(
            &mut store,
            &templates,
            &transforms_state,
            &payload,
            prepared,
            choice,
        )
        .map_err(|e| crate::commands::save_failed_code(&e))?
    };
    if dto.added > 0 || dto.pictures_added > 0 {
        let _ = app.emit("raff://changed", ());
    }
    if dto.templates_added > 0 {
        let _ = app.emit(crate::templates::CHANGED_EVENT, ());
    }
    if dto.transforms_added > 0 {
        let _ = app.emit(crate::transforms_store::CHANGED_EVENT, ());
    }
    dto.settings = payload.settings.clone();
    dto.racks_in_file = racks_in_file;
    Ok(dto)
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

/// A regular file, read up to one byte past the larger cap; a plain file is
/// held to its own, smaller one by `parse`.
fn read_capped(path: &str) -> Result<Vec<u8>, String> {
    use std::io::Read;
    let meta = std::fs::metadata(path).map_err(|_| INVALID.to_string())?;
    if !meta.is_file() {
        return Err(INVALID.into());
    }
    if meta.len() > MAX_ENCRYPTED_BYTES as u64 {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|_| INVALID.to_string())?
        .take(MAX_ENCRYPTED_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| INVALID.to_string())?;
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::racks::{RackContent, RackStore};
    use crate::storage::RackKind;
    use crate::templates::FieldKind;
    use crate::transforms_store::Step;
    use base64::Engine as _;

    /// `PENDING` is one slot for the app: the tests that use it take turns.
    static SLOT: Mutex<()> = Mutex::new(());
    fn slot() -> std::sync::MutexGuard<'static, ()> {
        SLOT.lock().unwrap_or_else(|p| p.into_inner())
    }

    const PASSWORD: &str = "كلمة مرور طويلة 2026";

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

    /// The plain file of 7.x and 8.0, as they wrote it.
    fn legacy(store: &Store, now: u64) -> BackupFile {
        let (mut payload, _) = build(
            store,
            &[],
            &[],
            Parts {
                pinned: true,
                settings: true,
                ..Parts::default()
            },
            now,
        );
        BackupFile {
            format: FORMAT.into(),
            version: VERSION,
            exported_at: now,
            settings: payload.settings.take().unwrap(),
            pinned: payload.pinned.take().unwrap(),
        }
    }

    fn all() -> Parts {
        Parts {
            pinned: true,
            pictures: true,
            settings: true,
            transforms: true,
        }
    }

    /// A PNG of `w`×`h`, one colour.
    fn png(w: u32, h: u32, shade: u8) -> Vec<u8> {
        let img = image::RgbaImage::from_pixel(w, h, image::Rgba([shade, 40, 200, 255]));
        let mut out = std::io::Cursor::new(Vec::new());
        image::DynamicImage::ImageRgba8(img)
            .write_to(&mut out, image::ImageFormat::Png)
            .unwrap();
        out.into_inner()
    }

    /// Pins a picture the way a copy stores one.
    fn pin_picture(store: &mut Store, bytes: &[u8], label: Option<&str>) -> String {
        let images = store.images_dir();
        let name = format!("{}.png", uuid::Uuid::new_v4());
        std::fs::write(images.join(&name), bytes).unwrap();
        store.capture(
            ItemKind::Image,
            "صورة 4×3".into(),
            None,
            None,
            Some(name),
            None,
            Some(crate::storage::content_hash(bytes)),
            ("Preview".into(), "com.apple.Preview".into()),
        );
        let id = store.history[0].id.clone();
        assert!(store.toggle_pin(&id));
        store.save_history();
        store.save_pinned();
        if let Some(label) = label {
            store.set_label_persisted(&id, Some(label)).unwrap();
        }
        id
    }

    fn template_on(item_id: &str) -> Template {
        Template {
            item_id: item_id.into(),
            body: "أهلًا {الاسم}، وصلت رسالتك.".into(),
            fields: vec![Field {
                name: "الاسم".into(),
                kind: FieldKind::Manual,
                rack: None,
                with_year: false,
            }],
        }
    }

    fn transform(id: &str, name: &str, shortcut: Option<u8>) -> Definition {
        Definition {
            id: id.into(),
            name: name.into(),
            shortcut,
            steps: vec![Step {
                step: "latin-digits".into(),
                enabled: true,
            }],
        }
    }

    /// Every file under `dir`, with its bytes: what «nothing changed» means.
    fn snapshot(dir: &std::path::Path) -> Vec<(std::path::PathBuf, Vec<u8>)> {
        fn walk(path: &std::path::Path, out: &mut Vec<(std::path::PathBuf, Vec<u8>)>) {
            match std::fs::read_dir(path) {
                Ok(entries) => {
                    for entry in entries.flatten() {
                        walk(&entry.path(), out);
                    }
                }
                Err(_) => out.push((path.to_path_buf(), std::fs::read(path).unwrap_or_default())),
            }
        }
        let mut out = Vec::new();
        walk(dir, &mut out);
        out.sort();
        out
    }

    /// The whole of an export: built, pictures read, sealed.
    fn export(
        store: &Store,
        templates: &[Template],
        transforms: &[Definition],
        parts: Parts,
    ) -> (Vec<u8>, ExportDto) {
        let (mut payload, sources) = build(store, templates, transforms, parts, 7);
        let left = attach_pictures(&mut payload, sources);
        let bytes = seal_payload(&payload, PASSWORD).unwrap();
        (bytes, ExportDto::of(&payload, left))
    }

    #[test]
    fn a_plain_backup_round_trips_through_its_file() {
        let mut store = store_with_pins(&["أول", "ثانٍ"]);
        let id = store.pinned[0].id.clone();
        store.set_label_persisted(&id, Some("اسم")).unwrap();
        let file = legacy(&store, 7);
        assert_eq!(file.pinned.len(), 2);
        let bytes = serde_json::to_vec_pretty(&file).unwrap();
        let back = parse(&bytes, |_| Ok(())).unwrap();
        assert_eq!(back, file);
        assert!(back
            .pinned
            .iter()
            .any(|i| i.label.as_deref() == Some("اسم")));
    }

    #[test]
    fn an_encrypted_backup_round_trips_with_every_part() {
        let dir = temp();
        let mut store = store_in(&dir, &["أول", "ثانٍ"]);
        let pic = png(4, 3, 10);
        pin_picture(&mut store, &pic, Some("الشعار"));
        let templates = [template_on(&store.pinned[0].id)];
        let transforms = [transform("t1", "تنظيف", Some(1))];
        let (bytes, dto) = export(&store, &templates, &transforms, all());
        assert_eq!(
            dto,
            ExportDto {
                saved: true,
                items: 2,
                pictures: 1,
                pictures_left: 0,
                templates: 1,
                transforms: 1,
                settings: true,
            }
        );
        assert!(crate::backup_crypto::is_encrypted(&bytes));
        let text = String::from_utf8_lossy(&bytes);
        for plain in ["أول", "الشعار", "تنظيف", "أهلًا", "hotkey"] {
            assert!(!text.contains(plain), "{plain} is not readable in the file");
        }
        let (payload, racks) =
            open_payload(&bytes, PASSWORD, crate::commands::check_settings).unwrap();
        assert!(racks);
        assert_eq!(payload.pinned().len(), 2);
        assert_eq!(payload.templates[0].pinned, 0);
        assert_eq!(payload.pictures()[0].png, pic);
        assert_eq!(payload.pictures()[0].label.as_deref(), Some("الشعار"));
        assert_eq!(payload.transforms(), transforms);
        assert_eq!(payload.settings.as_ref(), Some(&store.settings));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Only what was chosen goes in; the rest is absent, not empty.
    #[test]
    fn an_export_carries_only_the_parts_chosen() {
        let mut store = store_with_pins(&["مثبّت"]);
        pin_picture(&mut store, &png(2, 2, 1), None);
        let templates = [template_on(&store.pinned[0].id)];
        let only = |parts: Parts| {
            let (bytes, dto) = export(&store, &templates, &[transform("a", "ب", None)], parts);
            let (payload, _) = open_payload(&bytes, PASSWORD, |_| Ok(())).unwrap();
            (payload, dto)
        };
        let (payload, dto) = only(Parts {
            settings: true,
            ..Parts::default()
        });
        assert!(
            payload.pinned.is_none() && payload.pictures.is_none() && payload.transforms.is_none()
        );
        assert!(
            payload.templates.is_empty(),
            "a template goes with its item"
        );
        assert!(dto.settings && dto.items == 0 && dto.pictures == 0);
        let (payload, _) = only(Parts {
            pinned: true,
            ..Parts::default()
        });
        assert!(payload.settings.is_none() && payload.pictures.is_none());
        assert_eq!(
            payload.pinned().len(),
            1,
            "texts only: the picture is a part of its own"
        );
        assert_eq!(payload.templates.len(), 1);
        let (payload, dto) = only(Parts {
            pictures: true,
            ..Parts::default()
        });
        assert!(payload.pinned.is_none());
        assert_eq!(dto.pictures, 1);
        assert!(!Parts::default().any());
    }

    /// A picture whose file is gone, or over the cap, stays out and is
    /// counted.
    #[test]
    fn pictures_that_cannot_go_are_left_out_and_counted() {
        let mut store = store_with_pins(&[]);
        let gone = pin_picture(&mut store, &png(2, 2, 1), None);
        pin_picture(&mut store, &png(3, 3, 2), None);
        let file = store.find(&gone).unwrap().image_file.clone().unwrap();
        std::fs::remove_file(store.images_dir().join(file)).unwrap();
        let (mut payload, sources) = build(&store, &[], &[], all(), 1);
        assert_eq!(attach_pictures(&mut payload, sources), 1);
        assert_eq!(payload.pictures().len(), 1);
        let (mut payload, sources) = build(&store, &[], &[], Parts::default(), 1);
        assert_eq!(
            attach_pictures(&mut payload, sources),
            0,
            "not chosen: nothing read"
        );
        assert!(payload.pictures.is_none());
    }

    /// Acceptance: nothing on a rack — normal, temporary or locked — is in
    /// any file, checked in the payload once opened.
    #[test]
    fn nothing_on_a_rack_is_ever_in_the_file() {
        use crate::locked_rack::fake::FakeEnclave;
        let dir = temp();
        let mut store = store_in(&dir, &["مثبّت عادي"]);
        store.settings.racks.kinds = vec![RackKind::Normal, RackKind::Temporary, RackKind::Locked];
        store.settings.racks.count = 3;
        store.save_settings();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(
            &dir,
            &store.settings.racks,
            false,
            Some(crate::rack_locked::testing::vault(&fake)),
        );
        let on_rack = |text: &str| {
            let row = ClipItem {
                text: text.into(),
                ..store.pinned[0].clone()
            };
            RackContent::from_item(&row, None, 1)
        };
        const NORMAL: &str = "RACK-NORMAL-SENTINEL";
        const TEMPORARY: &str = "RACK-TEMPORARY-SENTINEL";
        const LOCKED: &str = "RACK-LOCKED-SENTINEL";
        racks.put(1, on_rack(NORMAL)).unwrap();
        racks.put(2, on_rack(TEMPORARY)).unwrap();
        racks.put(3, on_rack(LOCKED)).unwrap();
        assert!(
            racks.holds(1) && racks.holds(2) && racks.holds(3),
            "the racks hold them"
        );

        let (bytes, _) = export(&store, &[], &[], all());
        let plain = crate::backup_crypto::open(&bytes, PASSWORD).unwrap();
        let plain = String::from_utf8(plain.to_vec()).unwrap();
        assert!(
            plain.contains("مثبّت عادي"),
            "the payload is what was opened"
        );
        for sentinel in [NORMAL, TEMPORARY, LOCKED] {
            assert!(!plain.contains(sentinel), "{sentinel} is not in the file");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Acceptance: reply templates and two pinned pictures move to a second
    /// data folder, which keeps its own shortcuts and its number of racks.
    #[test]
    fn templates_and_two_pictures_move_to_a_second_data_folder() {
        let from = temp();
        let mut theirs = store_in(&from, &["أهلًا {الاسم}، وصلت رسالتك.", "شكرًا لك"]);
        let first = png(4, 3, 10);
        let second = png(5, 2, 90);
        pin_picture(&mut theirs, &first, Some("الشعار"));
        pin_picture(&mut theirs, &second, None);
        theirs.settings.hotkey = "alt+super+v".into();
        theirs.settings.racks.count = 2;
        let their_templates = TemplatesState::open(&from);
        their_templates
            .upsert(template_on(&theirs.pinned[0].id))
            .unwrap();
        let (bytes, dto) = export(&theirs, &their_templates.list(), &[], all());
        assert_eq!((dto.items, dto.pictures, dto.templates), (2, 2, 1));

        let to = temp();
        let mut ours = store_in(&to, &["شكرًا لك"]);
        ours.settings.hotkey = "shift+super+v".into();
        ours.settings.racks.count = 5;
        ours.save_settings();
        let our_templates = TemplatesState::open(&to);
        let our_transforms = TransformsState::open(&to);

        let (payload, racks_in_file) =
            open_payload(&bytes, PASSWORD, crate::commands::check_settings).unwrap();
        let seen = inspect(
            &ours,
            &our_templates.list(),
            &[],
            &payload,
            racks_in_file,
            true,
            "t".into(),
        );
        assert_eq!(
            (
                seen.pinned,
                seen.new_pinned,
                seen.templates,
                seen.new_templates,
                seen.pictures,
                seen.new_pictures
            ),
            (2, 1, 1, 1, 2, 2)
        );
        assert_eq!(
            seen.settings.as_ref().unwrap().racks.count,
            2,
            "the file's own, shown"
        );

        let prepared = prepare_pictures(payload.pictures());
        let choice = Choice {
            pinned: true,
            pictures: true,
            transforms: true,
        };
        let dto = import_into(
            &mut ours,
            &our_templates,
            &our_transforms,
            &payload,
            prepared,
            choice,
        )
        .unwrap();
        assert_eq!(
            (
                dto.added,
                dto.skipped,
                dto.templates_added,
                dto.pictures_added,
                dto.pictures_skipped
            ),
            (1, 1, 1, 2, 0)
        );
        // This Mac's shortcuts and racks: as they were. The file's settings
        // are Settings' to apply, and only if chosen.
        assert_eq!(ours.settings.hotkey, "shift+super+v");
        assert_eq!(ours.settings.racks.count, 5);

        // The template is on the item as it is here, by its new id.
        let item = ours
            .pinned
            .iter()
            .find(|i| i.text.starts_with("أهلًا"))
            .unwrap();
        assert!(theirs.pinned.iter().all(|t| t.id != item.id), "a new id");
        let listed = our_templates.listed(&ours);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].item_id, item.id);

        // Both pictures, with their files and thumbnails, after a restart.
        let reloaded = Store::load(to.clone());
        assert_eq!(reloaded.settings.racks.count, 5);
        assert_eq!(reloaded.settings.hotkey, "shift+super+v");
        let pictures: Vec<&ClipItem> = reloaded
            .pinned
            .iter()
            .filter(|i| i.kind == ItemKind::Image)
            .collect();
        assert_eq!(pictures.len(), 2);
        let images = reloaded.images_dir();
        for (picture, bytes) in pictures.iter().zip([&first, &second]) {
            let file = images.join(picture.image_file.as_deref().unwrap());
            assert_eq!(&std::fs::read(file).unwrap(), bytes);
            assert!(images.join(picture.thumb_file.as_deref().unwrap()).exists());
            assert_eq!(
                picture.hash.as_deref(),
                Some(crate::storage::content_hash(bytes).as_str())
            );
        }
        assert_eq!(pictures[0].label.as_deref(), Some("الشعار"));
        assert_eq!(pictures[0].text, "صورة 4×3");
        assert_eq!(TemplatesState::open(&to).listed(&reloaded).len(), 1);

        // Again: nothing twice.
        let prepared = prepare_pictures(payload.pictures());
        let dto = import_into(
            &mut ours,
            &our_templates,
            &our_transforms,
            &payload,
            prepared,
            choice,
        )
        .unwrap();
        assert_eq!(
            (
                dto.added,
                dto.templates_added,
                dto.pictures_added,
                dto.pictures_skipped
            ),
            (0, 0, 0, 2)
        );
        let _ = std::fs::remove_dir_all(from);
        let _ = std::fs::remove_dir_all(to);
    }

    /// A picture already in the history is pinned from there, not stored
    /// twice; one that does not decode is skipped.
    #[test]
    fn a_picture_in_the_history_is_pinned_from_there() {
        let dir = temp();
        let mut ours = store_in(&dir, &[]);
        let bytes = png(3, 3, 7);
        let images = ours.images_dir();
        std::fs::write(images.join("seen.png"), &bytes).unwrap();
        ours.capture(
            ItemKind::Image,
            "صورة 3×3".into(),
            None,
            None,
            Some("seen.png".into()),
            None,
            Some(crate::storage::content_hash(&bytes)),
            ("Preview".into(), "com.apple.Preview".into()),
        );
        ours.save_history();
        let id = ours.history[0].id.clone();
        let pictures = [
            Picture {
                png: bytes,
                label: Some("من السجل".into()),
                created_at: 1,
            },
            Picture {
                png: [PNG_SIGNATURE, b"not a picture"].concat(),
                label: None,
                created_at: 1,
            },
        ];
        let (added, skipped) = import_pictures(&mut ours, prepare_pictures(&pictures)).unwrap();
        assert_eq!((added, skipped), (1, 1));
        assert!(ours.history.iter().all(|i| i.id != id));
        let pinned = ours.pinned.iter().find(|i| i.id == id).unwrap();
        assert_eq!(pinned.label.as_deref(), Some("من السجل"));
        assert_eq!(
            std::fs::read_dir(&images).unwrap().count(),
            1,
            "no second file"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Merging adds, never replaces: a name here is skipped, an id here is
    /// renewed, a shortcut here is left off the newcomer, and the cap holds.
    #[test]
    fn transforms_merge_without_replacing() {
        let local = [
            transform("a", "أرقام", Some(1)),
            transform("b", "تشكيل", None),
        ];
        let incoming = [
            transform("x", "أرقام", Some(5)),
            transform("a", "مسافات", Some(1)),
            transform("y", "أسطر", Some(2)),
        ];
        let (list, added, skipped) = merge_transforms(&local, &incoming);
        assert_eq!((added, skipped), (2, 1));
        assert_eq!(&list[..2], &local);
        let spaces = list.iter().find(|d| d.name == "مسافات").unwrap();
        assert_ne!(spaces.id, "a");
        assert_eq!(spaces.shortcut, None, "rack 1 is taken here");
        assert_eq!(
            list.iter().find(|d| d.name == "أسطر").unwrap().shortcut,
            Some(2)
        );
        assert!(crate::transforms_store::validate(list).is_ok());

        let full: Vec<Definition> = (0..crate::transforms_store::MAX_TRANSFORMS)
            .map(|n| transform(&format!("l{n}"), &format!("محلي {n}"), None))
            .collect();
        let (list, added, skipped) = merge_transforms(&full, &incoming);
        assert_eq!((list.len(), added, skipped), (full.len(), 0, 3));
    }

    /// Acceptance: a wrong password, a damaged or cut file, a cancel, and an
    /// old plain file: nothing on disk changes, and the shelf is as it was.
    #[test]
    fn wrong_damaged_cancelled_or_old_files_change_nothing() {
        let _turn = slot();
        let dir = temp();
        let mut store = store_in(&dir, &["مثبّت هنا"]);
        pin_picture(&mut store, &png(2, 2, 3), None);
        let templates = TemplatesState::open(&dir);
        templates.upsert(template_on(&store.pinned[0].id)).unwrap();
        let transforms = TransformsState::open(&dir);
        transforms
            .replace(vec![transform("a", "أرقام", Some(1))])
            .unwrap();
        let source = store_with_pins(&["من النسخة"]);
        let (bytes, _) = export(&source, &[], &[transform("z", "جديد", None)], all());
        let before = snapshot(&dir);
        let pinned_before = store.pinned.len();

        // A wrong password: the file waits for another try.
        let token = hold(Held::Sealed(std::sync::Arc::new(bytes.clone())));
        let waiting = sealed(&token).unwrap();
        assert_eq!(
            open_payload(&waiting, "كلمة خاطئة تمامًا", |_| Ok(())).unwrap_err(),
            crate::backup_crypto::WRONG_PASSWORD
        );
        assert!(sealed(&token).is_ok(), "still there for another try");
        let _ = take(&token); // `discard_backup`

        // Damaged, cut, from a later Raff.
        let mut flipped: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let mut sealed_bytes = B64.decode(flipped["ciphertext"].as_str().unwrap()).unwrap();
        sealed_bytes[10] ^= 0xff;
        flipped["ciphertext"] = B64.encode(sealed_bytes).into();
        let flipped = serde_json::to_vec(&flipped).unwrap();
        assert_eq!(
            open_payload(&flipped, PASSWORD, |_| Ok(())).unwrap_err(),
            crate::backup_crypto::WRONG_PASSWORD
        );
        assert_eq!(
            open_payload(&bytes[..bytes.len() / 2], PASSWORD, |_| Ok(())).unwrap_err(),
            INVALID
        );

        // Opened, inspected, then cancelled: forgotten, nothing applied.
        let token = hold(Held::Sealed(std::sync::Arc::new(bytes.clone())));
        let (payload, racks) =
            open_payload(&sealed(&token).unwrap(), PASSWORD, |_| Ok(())).unwrap();
        opened(&token, payload.clone(), racks).unwrap();
        let seen = inspect(
            &store,
            &templates.list(),
            &transforms.list(),
            &payload,
            racks,
            true,
            token.clone(),
        );
        assert_eq!((seen.new_pinned, seen.new_transforms), (1, 1));
        let _ = take(&token); // `discard_backup`
        assert_eq!(take(&token).err().as_deref(), Some(STALE), "forgotten");

        // An old plain file, read and inspected.
        let old = serde_json::to_vec(&legacy(&source, 1)).unwrap();
        assert!(!crate::backup_crypto::is_encrypted(&old));
        let file = parse(&old, crate::commands::check_settings).unwrap();
        let seen = inspect(
            &store,
            &[],
            &[],
            &Payload::from(file),
            racks_in(&old),
            false,
            "t".into(),
        );
        assert!(!seen.encrypted && !seen.locked);
        assert_eq!(seen.new_pinned, 1);

        assert_eq!(store.pinned.len(), pinned_before);
        assert_eq!(snapshot(&dir), before, "not one byte on disk changed");
        assert_eq!(templates.list().len(), 1);
        assert_eq!(transforms.list().len(), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The steps take a file by its token: a sealed one cannot be imported
    /// before it is opened, an opened one is not opened again, and a file
    /// chosen meanwhile wins.
    #[test]
    fn the_steps_name_the_file_they_follow() {
        let _turn = slot();
        let store = store_with_pins(&["مثبّت"]);
        let payload = Payload::from(legacy(&store, 1));
        let token = hold(Held::Sealed(std::sync::Arc::new(b"sealed".to_vec())));
        assert_eq!(sealed("another").err().as_deref(), Some(STALE));
        assert!(matches!(take(&token).map(|p| p.held), Ok(Held::Sealed(_))));
        let first = hold(Held::Sealed(std::sync::Arc::new(b"one".to_vec())));
        let second = hold(Held::Sealed(std::sync::Arc::new(b"two".to_vec())));
        assert_eq!(
            opened(&first, payload.clone(), true).err().as_deref(),
            Some(STALE)
        );
        opened(&second, payload.clone(), true).unwrap();
        assert_eq!(sealed(&second).err().as_deref(), Some(STALE), "opened once");
        assert_eq!(opened(&second, payload, true).err().as_deref(), Some(STALE));
        let taken = take(&second).unwrap();
        assert!(matches!(taken.held, Held::Opened { .. }));
        assert_eq!(take(&second).err().as_deref(), Some(STALE), "only once");
    }

    /// RA-003: a file from 7.0.3 has no `racks`; `parse` fills in the
    /// defaults, which are not its preferences. The page is told so.
    #[test]
    fn a_file_without_racks_says_so() {
        let store = store_with_pins(&["مثبّت"]);
        let file = legacy(&store, 1);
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
        let dto = ImportDto::default();
        assert_eq!(serde_json::to_value(dto).unwrap()["racksInFile"], false);
    }

    /// Fix 1: inspecting reads the file and the shelf and writes neither —
    /// the shelf, its settings and the files on disk stay as they were.
    #[test]
    fn inspecting_a_backup_changes_nothing() {
        let dir = temp();
        let theirs = store_with_pins(&["قديم", "جديد"]);
        let mut file = legacy(&theirs, 1);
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
        let before = snapshot(&dir);

        let dto = inspect(
            &ours,
            &[],
            &[],
            &Payload::from(file),
            true,
            false,
            "t".into(),
        );
        assert_eq!(dto.pinned, 3);
        assert_eq!(dto.new_pinned, 1, "«جديد» once; «قديم» is pinned here");
        assert_eq!(dto.settings.as_ref().unwrap().racks.count, 2);
        assert!(dto.racks_in_file);
        assert_eq!(ours.settings, settings_before);
        assert_eq!(snapshot(&dir), before);
        let json = serde_json::to_value(&dto).unwrap();
        assert_eq!(json["newPinned"], 1);
        assert_eq!(json["racksInFile"], true);
        assert_eq!(json["encrypted"], false);
        assert_eq!(json["parts"]["pinned"], true);
        assert_eq!(json["parts"]["pictures"], false);
        assert_eq!(ours.settings.racks.count, 5);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Read back into another shelf: added at its end with new ids, what is
    /// there already skipped, nothing added twice on a second import.
    #[test]
    fn an_import_adds_what_is_missing_once() {
        let source = store_with_pins(&["أول", "ثانٍ"]);
        let file = legacy(&source, 7);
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
        let file = legacy(&store, 7);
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

    /// The opened payload is held to the same rules, part by part.
    #[test]
    fn a_payload_that_breaks_a_rule_is_refused_whole() {
        let mut store = store_with_pins(&["أهلًا {الاسم}، وصلت رسالتك."]);
        pin_picture(&mut store, &png(2, 2, 1), None);
        let templates = [template_on(&store.pinned[0].id)];
        let (mut payload, sources) = build(
            &store,
            &templates,
            &[transform("a", "ب", Some(1))],
            all(),
            1,
        );
        attach_pictures(&mut payload, sources);
        let good = serde_json::to_value(&payload).unwrap();
        let read = |value: &serde_json::Value| {
            parse_payload(&serde_json::to_vec(value).unwrap(), |_| Ok(()))
        };
        assert!(read(&good).is_ok());
        let refused = |edit: &dyn Fn(&mut serde_json::Value)| {
            let mut v = good.clone();
            edit(&mut v);
            read(&v).unwrap_err()
        };
        assert_eq!(refused(&|v| v["version"] = 3.into()), NEWER);
        assert_eq!(refused(&|v| v["version"] = 1.into()), INVALID);
        assert_eq!(refused(&|v| v["format"] = "x".into()), INVALID);
        assert_eq!(
            refused(&|v| v["racks"] = serde_json::json!([])),
            INVALID,
            "no field for a rack"
        );
        assert_eq!(
            refused(&|v| v["templates"][0]["pinned"] = 5.into()),
            INVALID,
            "no such item"
        );
        assert_eq!(
            refused(&|v| v["templates"][0]["body"] = "بلا حقول".into()),
            INVALID,
            "its fields are its placeholders"
        );
        assert_eq!(
            refused(&|v| {
                let entry = v["templates"][0].clone();
                v["templates"].as_array_mut().unwrap().push(entry);
            }),
            INVALID,
            "one template an item"
        );
        assert_eq!(
            refused(&|v| {
                v.as_object_mut().unwrap().remove("pinned");
            }),
            INVALID,
            "a template with no items"
        );
        assert_eq!(
            refused(&|v| v["pictures"][0]["png"] = B64.encode(b"GIF89a").into()),
            INVALID,
            "PNG only"
        );
        assert_eq!(refused(&|v| v["pictures"][0]["png"] = "@@".into()), INVALID);
        assert_eq!(
            refused(&|v| v["transforms"][0]["steps"][0]["step"] = "rm -rf".into()),
            INVALID
        );
        assert_eq!(
            refused(&|v| v["pinned"][0]["type"] = "image".into()),
            INVALID
        );
        let pictures = vec![good["pictures"][0].clone(); MAX_PICTURES + 1];
        assert_eq!(
            refused(&|v| v["pictures"] = pictures.clone().into()),
            INVALID
        );
        assert_eq!(
            parse_payload(&serde_json::to_vec(&good).unwrap(), |_| Err("no".into())).unwrap_err(),
            INVALID
        );
        assert_eq!(
            parse_payload(&vec![b' '; MAX_PAYLOAD_BYTES + 1], |_| Ok(())).unwrap_err(),
            TOO_LARGE
        );
    }

    /// Review 2026-10-22: a file from a later Raff says so, even when it
    /// carries fields this one does not know; and an item is held to the
    /// limits a copy is held to.
    #[test]
    fn a_newer_file_says_so_and_items_keep_capture_limits() {
        let store = store_with_pins(&["أول"]);
        let file = legacy(&store, 7);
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
        let picture = Picture {
            png: png(1, 1, 1),
            label: None,
            created_at: u64::MAX,
        };
        import_pictures(&mut target, prepare_pictures(&[picture])).unwrap();
        assert!(target.pinned[1].created_at <= crate::storage::now_ms());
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
    }

    /// Review 2026-10-22: the racks' settings travel with the others; what is
    /// on the racks does not. A file from before the racks still reads. Racks
    /// that do not read or hold take their defaults, as in `settings.json`
    /// (`lenient_racks`): a broken racks object costs the racks alone.
    #[test]
    fn a_backup_carries_the_racks_settings_and_nothing_on_them() {
        let mut store = store_with_pins(&["مثبّت"]);
        store.settings.racks.count = 4;
        store.settings.racks.no_restore_apps = vec!["com.microsoft.Excel".into()];
        let file = legacy(&store, 1);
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

        let mut old = json.clone();
        old["settings"].as_object_mut().unwrap().remove("racks");
        let back = parse(
            &serde_json::to_vec(&old).unwrap(),
            crate::commands::check_settings,
        )
        .unwrap();
        assert_eq!(back.settings.racks, crate::storage::RackSettings::default());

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

    /// A file larger than any backup is refused before it is read whole.
    #[test]
    fn an_oversized_file_is_refused_before_reading() {
        let dir = temp();
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("big.json");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(MAX_ENCRYPTED_BYTES as u64 + 1).unwrap();
        assert_eq!(read_capped(path.to_str().unwrap()).unwrap_err(), TOO_LARGE);
        assert_eq!(
            read_capped(dir.to_str().unwrap()).unwrap_err(),
            INVALID,
            "a folder"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// B1 (review of 5.3): an opened file is wiped when it goes — every part
    /// and the settings' words; `Payload::drop` calls this.
    #[test]
    fn an_opened_payload_is_wiped_whole() {
        let mut store = store_with_pins(&["أهلًا {الاسم}، WIPE-PINNED"]);
        pin_picture(&mut store, &png(2, 2, 9), Some("WIPE-PICTURE"));
        store.settings.hotkey = "alt+super+F12".into();
        store.settings.excluded_apps = vec!["com.wipe.excluded".into()];
        store.settings.racks.names = vec!["WIPE-RACK".into()];
        store.settings.racks.no_restore_apps = vec!["com.wipe.norestore".into()];
        store.settings.app_policies = vec![crate::capture_policy::AppPolicy {
            bundle_id: "com.wipe.policy".into(),
            name: "WIPE-POLICY".into(),
            ..Default::default()
        }];
        let templates = [template_on(&store.pinned[0].id)];
        let (mut payload, sources) = build(
            &store,
            &templates,
            &[transform("wipe-id", "WIPE-TRANSFORM", None)],
            all(),
            1,
        );
        attach_pictures(&mut payload, sources);
        let before = serde_json::to_string(&payload).unwrap();
        for word in [
            "WIPE-PINNED",
            "WIPE-PICTURE",
            "F12",
            "com.wipe",
            "WIPE-RACK",
            "WIPE-POLICY",
            "WIPE-TRANSFORM",
            "الاسم",
        ] {
            assert!(before.contains(word), "{word} is in the payload first");
        }
        payload.wipe();
        assert!(payload.pictures().iter().all(|p| p.png.is_empty()));
        let after = serde_json::to_string(&payload).unwrap();
        for word in [
            "WIPE-PINNED",
            "WIPE-PICTURE",
            "F12",
            "com.wipe",
            "WIPE-RACK",
            "WIPE-POLICY",
            "WIPE-TRANSFORM",
            "الاسم",
            "wipe-id",
        ] {
            assert!(!after.contains(word), "{word} is wiped");
        }
    }

    /// B1: an opened file does not wait forever — forgotten when Settings
    /// closes (`forget_pending`, from `main.rs`), after `HELD_FOR`, or by
    /// `discard_backup`; and a file opened meanwhile replaces it.
    #[test]
    fn an_opened_file_is_forgotten_on_close_on_time_and_on_discard() {
        let _turn = slot();
        let store = store_with_pins(&["مثبّت"]);
        let opened_file = || Held::Opened {
            payload: Box::new(Payload::from(legacy(&store, 1))),
            racks_in_file: true,
        };
        // Settings closed.
        let token = hold(opened_file());
        forget_pending();
        assert_eq!(take(&token).err().as_deref(), Some(STALE));
        // The time it may wait.
        let token = hold(opened_file());
        assert!(!expire_due(HELD_FOR), "not yet");
        assert!(expire_due(std::time::Duration::ZERO), "past it: forgotten");
        assert!(
            !expire_due(std::time::Duration::ZERO),
            "nothing left to forget"
        );
        assert!(EXPIRY_TICK < HELD_FOR, "one thread, looking often enough");
        assert_eq!(take(&token).err().as_deref(), Some(STALE));
        // Discarded.
        let token = hold(opened_file());
        let _ = take(&token); // `discard_backup`
        assert!(pending().is_none());
        assert!(HELD_FOR <= std::time::Duration::from_secs(10 * 60));
    }

    /// Review of 5.3 (3): a picture found in the history keeps the name the
    /// user gave it here; one with no name takes the file's.
    #[test]
    fn a_picture_from_the_history_keeps_its_own_name() {
        let dir = temp();
        let mut ours = store_in(&dir, &[]);
        let images = ours.images_dir();
        let mut ids = Vec::new();
        for (n, name) in [(1u8, "a.png"), (2, "b.png")] {
            let bytes = png(2, 2, n);
            std::fs::write(images.join(name), &bytes).unwrap();
            ours.capture(
                ItemKind::Image,
                "صورة 2×2".into(),
                None,
                None,
                Some(name.into()),
                None,
                Some(crate::storage::content_hash(&bytes)),
                ("Preview".into(), "com.apple.Preview".into()),
            );
            ids.push(ours.history[0].id.clone());
        }
        ours.history
            .iter_mut()
            .find(|r| r.id == ids[0])
            .unwrap()
            .label = Some("اسمي هنا".into());
        ours.save_history();
        let pictures: Vec<Picture> = [1u8, 2]
            .iter()
            .map(|n| Picture {
                png: png(2, 2, *n),
                label: Some("من الملف".into()),
                created_at: 1,
            })
            .collect();
        assert_eq!(
            import_pictures(&mut ours, prepare_pictures(&pictures)).unwrap(),
            (2, 0)
        );
        let label = |id: &str| {
            ours.pinned
                .iter()
                .find(|i| i.id == id)
                .unwrap()
                .label
                .clone()
        };
        assert_eq!(label(&ids[0]).as_deref(), Some("اسمي هنا"), "kept");
        assert_eq!(label(&ids[1]).as_deref(), Some("من الملف"), "had none");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review of 5.3 (2): a pin from the history that cannot be written
    /// takes back what this import placed before it — the row and its files.
    #[test]
    fn a_failed_pin_takes_back_the_pictures_placed_before_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = temp();
        let mut ours = store_in(&dir, &["مثبّت"]);
        let images = ours.images_dir();
        let seen = png(3, 3, 5);
        std::fs::write(images.join("seen.png"), &seen).unwrap();
        ours.capture(
            ItemKind::Image,
            "صورة 3×3".into(),
            None,
            None,
            Some("seen.png".into()),
            None,
            Some(crate::storage::content_hash(&seen)),
            ("Preview".into(), "com.apple.Preview".into()),
        );
        ours.save_history();
        let pinned_before: Vec<String> = ours.pinned.iter().map(|i| i.id.clone()).collect();
        let files_before = std::fs::read_dir(&images).unwrap().count();
        let pictures = [
            Picture {
                png: png(4, 4, 6),
                label: None,
                created_at: 1,
            },
            Picture {
                png: seen,
                label: None,
                created_at: 1,
            },
        ];
        // The folder's own files cannot be written; `images/` still can.
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o555)).unwrap();
        let result = import_pictures(&mut ours, prepare_pictures(&pictures));
        std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o755)).unwrap();
        assert!(result.is_err());
        let pinned_after: Vec<String> = ours.pinned.iter().map(|i| i.id.clone()).collect();
        assert_eq!(
            pinned_after, pinned_before,
            "the new picture's row is taken back"
        );
        assert_eq!(
            std::fs::read_dir(&images).unwrap().count(),
            files_before,
            "and its files"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review of 5.3 (4): the merge reads and writes the transforms under
    /// one lock (`TransformsState::update`), and writes nothing when nothing
    /// is new.
    #[test]
    fn transforms_merge_under_one_lock() {
        let dir = temp();
        let state = TransformsState::open(&dir);
        state
            .replace(vec![transform("a", "أرقام", Some(1))])
            .unwrap();
        let incoming = [
            transform("b", "تشكيل", Some(1)),
            transform("c", "أرقام", None),
        ];
        let counts = state
            .update(|local| {
                let (list, added, skipped) = merge_transforms(local, &incoming);
                (list, (added, skipped))
            })
            .unwrap();
        assert_eq!(counts, (1, 1));
        let saved = TransformsState::open(&dir).list();
        assert_eq!(saved.len(), 2, "written");
        assert_eq!(saved[1].shortcut, None);
        let file = dir.join(crate::transforms_store::FILE);
        let stamp = std::fs::metadata(&file).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        let again = state.update(|local| (local.to_vec(), ())).map(|_| ());
        assert!(again.is_ok());
        assert_eq!(
            std::fs::metadata(&file).unwrap().modified().unwrap(),
            stamp,
            "unchanged: not written"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review of 5.3 (N1): a write that fails after an earlier one succeeded
    /// — a picture pinned from the history, then the closing write of the
    /// shelf — leaves no row on disk without its picture: the new picture's
    /// row was never written, and its files are taken back; the pin from the
    /// history stays, with its file.
    #[test]
    fn a_late_failed_write_leaves_no_row_without_its_picture() {
        let dir = temp();
        let mut ours = store_in(&dir, &["مثبّت"]);
        let images = ours.images_dir();
        let seen = png(3, 3, 5);
        std::fs::write(images.join("seen.png"), &seen).unwrap();
        ours.capture(
            ItemKind::Image,
            "صورة 3×3".into(),
            None,
            None,
            Some("seen.png".into()),
            None,
            Some(crate::storage::content_hash(&seen)),
            ("Preview".into(), "com.apple.Preview".into()),
        );
        ours.save_history();
        let seen_id = ours.history[0].id.clone();
        let files_before = std::fs::read_dir(&images).unwrap().count();
        // The new picture first: the order that once let the history's pin
        // write its row before the failure took its file away.
        let pictures = [
            Picture {
                png: png(4, 4, 6),
                label: None,
                created_at: 1,
            },
            Picture {
                png: seen,
                label: None,
                created_at: 1,
            },
        ];
        let mut closing_writes = 0;
        let result = import_pictures_with(&mut ours, prepare_pictures(&pictures), |_, _| {
            closing_writes += 1;
            Err("raff/save-failed".into())
        });
        assert_eq!(result.unwrap_err(), "raff/save-failed");
        assert_eq!(closing_writes, 1);

        let on_disk = Store::load(dir.clone());
        for row in on_disk.pinned.iter().filter(|i| i.kind == ItemKind::Image) {
            let file = row.image_file.as_deref().unwrap();
            assert!(
                images.join(file).exists(),
                "{file}: every saved row has its picture"
            );
        }
        assert!(
            on_disk.pinned.iter().any(|i| i.id == seen_id),
            "the history's pin stays"
        );
        assert_eq!(
            on_disk
                .pinned
                .iter()
                .filter(|i| i.kind == ItemKind::Image)
                .count(),
            1,
            "the new picture's row was never written"
        );
        let mem: Vec<&String> = ours.pinned.iter().map(|i| &i.id).collect();
        let disk: Vec<&String> = on_disk.pinned.iter().map(|i| &i.id).collect();
        assert_eq!(mem, disk, "memory and disk agree");
        assert_eq!(
            std::fs::read_dir(&images).unwrap().count(),
            files_before,
            "its files taken back"
        );
        let _ = std::fs::remove_dir_all(dir);
    }
}
