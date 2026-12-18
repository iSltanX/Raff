//! What «الرفوف» keep on disk (المرحلة ١٣، ت١٢٥): `racks/racks.json` and one
//! `racks/<id>.png` for each picture, in the app's data folder beside
//! `images/` and apart from it, so `cleanup_orphan_images` never counts them
//! and never touches them.
//!
//! The locked racks (المرحلة ١٣ب): what is on them is in the index sealed —
//! bytes this Mac's Secure Enclave alone opens, never their text — and the
//! two key records are in `racks/locked/keys.json`. The keys are written
//! before an index that names anything sealed under them, and the sweep
//! after a write leaves `locked/` where it is.
//!
//! Only this file writes or reads that folder, and it knows nothing of the
//! clipboard's restore copy (ت١٠٧), of the temporary rack, or of a secret:
//! `RackStore` hands it only what may be kept. Each file lands whole or not
//! at all (a temporary file, then a rename), with the same permissions
//! `storage.rs` writes its layers with.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::locked_rack::{DeviceId, KeyPair, Keyring, Mode, Sealed};
use crate::racks::RackContent;
use crate::storage::ItemKind;

/// The folder, inside the data folder.
pub const DIR: &str = "racks";
/// The index of what the racks hold.
pub const FILE: &str = "racks.json";
/// The locked racks' key records (المرحلة ١٣ب), in a folder of their own.
pub const LOCKED_DIR: &str = "locked";
pub const KEYS_FILE: &str = "keys.json";
/// A folder whose index did not read, put aside beside it (`put_aside`).
const ASIDE_PREFIX: &str = "racks-unreadable-";
const VERSION: u32 = 1;

/// The racks' folder inside `data_dir`.
pub fn dir_of(data_dir: &Path) -> PathBuf {
    data_dir.join(DIR)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct File {
    version: u32,
    racks: Vec<StoredRack>,
}

#[derive(Serialize, Deserialize)]
struct StoredRack {
    n: u8,
    items: Vec<StoredItem>,
    /// A locked rack's content, sealed (المرحلة ١٣ب).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sealed: Option<StoredSealed>,
}

/// A sealed item as the index holds it: which key, and the sealed bytes.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredSealed {
    id: String,
    /// `confirm` or `silent`: which of the two keys sealed it.
    mode: String,
    /// The sealing key's id, hex: public, and it tells keys apart.
    key_id: String,
    /// Base64.
    data: String,
    placed_at: u64,
}

/// `racks/locked/keys.json`.
#[derive(Serialize, Deserialize)]
struct StoredKeys {
    version: u32,
    confirm: StoredKey,
    silent: StoredKey,
}

/// One key record, base64 throughout: the wrapped key only this Mac's Secure
/// Enclave opens, its public key, the Mac's hashed id, and the digest that
/// `KeyPair::verify` checks before the wrapped key goes anywhere.
#[derive(Serialize, Deserialize)]
struct StoredKey {
    blob: String,
    public: String,
    device: String,
    digest: String,
}

/// One item as the file holds it: the picture's bytes are in `<id>.png`.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredItem {
    id: String,
    #[serde(rename = "type")]
    kind: ItemKind,
    text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    html: Option<String>,
    /// Base64, as the history's rows hold it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    rtf: Option<String>,
    #[serde(default)]
    has_image: bool,
    source_app: String,
    source_app_bundle_id: String,
    placed_at: u64,
}

/// One item to write. `content.png` is `None` for a picture already on disk.
pub struct SnapItem {
    pub id: String,
    pub content: RackContent,
    pub has_image: bool,
}

/// What to write: the racks that may be kept, in order.
pub struct SnapRack {
    pub n: u8,
    pub items: Vec<SnapItem>,
    /// A locked rack's content: its id, what sealed it, and when it was put.
    pub sealed: Option<(String, Sealed, u64)>,
}

fn b64(bytes: &[u8]) -> String {
    base64::engine::general_purpose::STANDARD.encode(bytes)
}

fn unb64(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(text).ok()
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex8(text: &str) -> Option<[u8; 8]> {
    if text.len() != 16 || !text.is_ascii() {
        return None;
    }
    let mut out = [0u8; 8];
    for (i, byte) in out.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&text[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

fn mode_word(mode: Mode) -> &'static str {
    match mode {
        Mode::Confirm => "confirm",
        Mode::Silent => "silent",
    }
}

fn stored_key(key: &KeyPair) -> StoredKey {
    StoredKey {
        blob: b64(&key.blob),
        public: b64(&key.public),
        device: b64(&key.device.0),
        digest: b64(&key.digest),
    }
}

/// A record as it was written. Its digest is not checked here: the engine
/// checks it before the wrapped key is used (`KeyPair::verify`), and a
/// record that changed says «تالف» there.
fn key_from(stored: &StoredKey) -> Option<KeyPair> {
    Some(KeyPair {
        blob: unb64(&stored.blob)?,
        public: unb64(&stored.public)?,
        device: DeviceId(unb64(&stored.device)?.try_into().ok()?),
        digest: unb64(&stored.digest)?.try_into().ok()?,
    })
}

/// An id that names a file here and nothing else: what `Uuid` writes.
fn id_is_sound(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .chars()
            .all(|c| c.is_ascii_digit() || ('a'..='f').contains(&c) || c == '-')
}

fn png_name(id: &str) -> String {
    format!("{id}.png")
}

/// Writes `bytes` beside `path`, flushes them to the device — `sync_all` is
/// `F_FULLFSYNC` on macOS, as `settings.json` is written — and only then puts
/// them in `path`'s place, so a power cut never leaves an empty index for the
/// next launch to read (review ٣).
fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::File::create(&tmp)
        .and_then(|mut file| {
            file.write_all(bytes)?;
            file.sync_all()
        })
        .and_then(|_| fs::rename(&tmp, path))
        .map_err(|err| {
            let _ = fs::remove_file(&tmp);
            said("errors.save_failed", path, &err)
        })?;
    // The rename itself, best effort: the index is already whole either way.
    if let Some(parent) = path.parent() {
        let _ = fs::File::open(parent).and_then(|dir| dir.sync_all());
    }
    Ok(())
}

/// What a file or folder that could not be written says.
fn said(key: &'static str, path: &Path, err: &dyn std::fmt::Display) -> String {
    crate::i18n::tf(key, &[("path", &path.display()), ("error", err)])
}

/// Writes the locked racks' key records, in a folder of their own.
fn write_keys(dir: &Path, keys: &Keyring) -> Result<(), String> {
    let folder = dir.join(LOCKED_DIR);
    fs::create_dir_all(&folder).map_err(|err| said("errors.create_failed", &folder, &err))?;
    let bytes = serde_json::to_vec(&StoredKeys {
        version: VERSION,
        confirm: stored_key(&keys.confirm),
        silent: stored_key(&keys.silent),
    })
    .map_err(|err| crate::i18n::tf("errors.locked_keys_prepare", &[("error", &err)]))?;
    write_atomic(&folder.join(KEYS_FILE), &bytes)
}

/// Writes `racks` as the folder's whole content, and returns the ids whose
/// picture is on disk. `keys`, when given, first: an index never names what
/// was sealed under keys that are not on disk yet. Then pictures, then the
/// index, then whatever the index does not name is removed — a stop in
/// between leaves the old index valid. The locked racks' folder is not the
/// index's to sweep.
pub fn write(
    dir: &Path,
    racks: &[SnapRack],
    keys: Option<&Keyring>,
) -> Result<HashSet<String>, String> {
    fs::create_dir_all(dir).map_err(|err| said("errors.create_failed", dir, &err))?;
    if let Some(keys) = keys {
        write_keys(dir, keys)?;
    }
    let mut with_picture = HashSet::new();
    let mut stored = Vec::with_capacity(racks.len());
    for rack in racks {
        let mut items = Vec::with_capacity(rack.items.len());
        for item in &rack.items {
            if !id_is_sound(&item.id) {
                continue;
            }
            if let Some(png) = &item.content.png {
                write_atomic(&dir.join(png_name(&item.id)), png)?;
            }
            if item.has_image {
                with_picture.insert(item.id.clone());
            }
            let c = &item.content;
            items.push(StoredItem {
                id: item.id.clone(),
                kind: c.kind,
                text: c.text.clone(),
                html: c.html.clone(),
                rtf: c
                    .rtf
                    .as_deref()
                    .map(|bytes| base64::engine::general_purpose::STANDARD.encode(bytes)),
                has_image: item.has_image,
                source_app: c.source_app.clone(),
                source_app_bundle_id: c.source_app_bundle_id.clone(),
                placed_at: c.placed_at,
            });
        }
        let sealed = rack
            .sealed
            .as_ref()
            .filter(|(id, _, _)| id_is_sound(id))
            .map(|(id, sealed, placed_at)| StoredSealed {
                id: id.clone(),
                mode: mode_word(sealed.mode).into(),
                key_id: hex(&sealed.key_id),
                data: b64(&sealed.data),
                placed_at: *placed_at,
            });
        stored.push(StoredRack {
            n: rack.n,
            items,
            sealed,
        });
    }
    let mut bytes = serde_json::to_vec(&File {
        version: VERSION,
        racks: stored,
    })
    .map_err(|err| said("errors.prepare_failed", &dir.join(FILE), &err))?;
    let written = write_atomic(&dir.join(FILE), &bytes);
    crate::racks::zero(&mut bytes);
    written?;
    sweep(dir, &with_picture);
    Ok(with_picture)
}

/// Removes every file in `dir` the index does not name: a picture of an item
/// that left, a half-written temporary file. Not `locked/`: the keys there
/// are named by no index, and every locked rack needs them.
fn sweep(dir: &Path, with_picture: &HashSet<String>) {
    let keep: HashSet<String> = with_picture
        .iter()
        .map(|id| png_name(id))
        .chain([FILE.to_string(), LOCKED_DIR.to_string()])
        .collect();
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if !keep.contains(&name) {
            let path = entry.path();
            if path.is_dir() {
                let _ = fs::remove_dir_all(path);
            } else {
                let _ = fs::remove_file(path);
            }
        }
    }
}

/// Empties the folder, and removes it — and every folder `put_aside` left
/// beside it, which holds the racks' text and the locked keys as they were:
/// «أفرغ الرفوف عند إعادة التشغيل» keeps none of the racks on disk (RA-005).
pub fn wipe(dir: &Path) {
    let aside = dir
        .parent()
        .and_then(|parent| fs::read_dir(parent).ok())
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with(ASIDE_PREFIX)
        })
        .map(|entry| entry.path());
    for folder in std::iter::once(dir.to_path_buf()).chain(aside) {
        if let Err(err) = fs::remove_dir_all(&folder) {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!("raff: could not empty {}: {err}", folder.display());
            }
        }
    }
}

/// What the folder held: each rack's items, with the ids whose picture was
/// there.
pub struct Loaded {
    pub racks: Vec<(u8, Vec<(String, RackContent)>)>,
    /// The locked racks' content, sealed: rack, id, sealed, when it was put.
    pub sealed: Vec<(u8, String, Sealed, u64)>,
    /// The locked racks' key records, when `locked/keys.json` reads.
    pub keys: Option<Keyring>,
    /// `locked/keys.json` is there and does not read: it is to be put aside
    /// (`put_keys_aside`) before new keys can be written over it (RA-016).
    pub keys_unreadable: bool,
    pub with_picture: HashSet<String>,
    /// The index is there and does not read: the folder is to be put aside
    /// (`put_aside`), never written over.
    pub unreadable: bool,
}

/// Moves `locked/keys.json` to `locked/keys.json.unreadable-<ms>` beside it,
/// whole, as `put_aside` does the index: what was sealed under those keys
/// may come back with it. `false` when it would not move — then nothing is
/// to be written there either.
pub fn put_keys_aside(dir: &Path, now_ms: u64) -> bool {
    let keys = dir.join(LOCKED_DIR).join(KEYS_FILE);
    let aside = dir
        .join(LOCKED_DIR)
        .join(format!("{KEYS_FILE}.unreadable-{now_ms}"));
    match fs::rename(&keys, &aside) {
        Ok(()) => {
            eprintln!(
                "raff: the locked racks' keys did not read; kept aside in {}",
                aside.display()
            );
            true
        }
        Err(err) => {
            eprintln!("raff: the locked racks' unreadable keys could not be put aside: {err}");
            false
        }
    }
}

/// Moves the whole folder to `racks-unreadable-<ms>` beside it, kept for
/// whoever wants it back; the racks start again in a fresh folder. `false`
/// when it would not move — then nothing is to be written there either.
pub fn put_aside(dir: &Path, now_ms: u64) -> bool {
    let Some(parent) = dir.parent() else {
        return false;
    };
    let aside = parent.join(format!("{ASIDE_PREFIX}{now_ms}"));
    match fs::rename(dir, &aside) {
        Ok(()) => {
            eprintln!(
                "raff: the racks' index did not read; kept aside in {}",
                aside.display()
            );
            true
        }
        Err(err) => {
            eprintln!("raff: the racks' unreadable folder could not be put aside: {err}");
            false
        }
    }
}

/// Reads the folder. A file that does not read is named in the log (never
/// what was in it) and the racks start empty; so does a folder that is not
/// there. An item whose picture is gone, or whose id is not one this code
/// wrote, is left out.
pub fn load(dir: &Path) -> Loaded {
    let (keys, keys_unreadable) = match load_keys(dir) {
        Ok(keys) => (keys, false),
        Err(()) => (None, true),
    };
    let mut loaded = Loaded {
        racks: Vec::new(),
        sealed: Vec::new(),
        keys,
        keys_unreadable,
        with_picture: HashSet::new(),
        unreadable: false,
    };
    let path = dir.join(FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) => {
            if err.kind() != std::io::ErrorKind::NotFound {
                eprintln!(
                    "raff: {} did not read; the racks start empty",
                    path.display()
                );
                loaded.unreadable = true;
            }
            return loaded;
        }
    };
    let Ok(file) = serde_json::from_slice::<File>(&bytes) else {
        eprintln!(
            "raff: {} did not read; the racks start empty",
            path.display()
        );
        loaded.unreadable = true;
        return loaded;
    };
    for rack in file.racks {
        let mut items = Vec::new();
        for item in rack.items {
            if !id_is_sound(&item.id) {
                eprintln!("raff: a rack's item had an id that is not one of ours; left out");
                continue;
            }
            let png = if item.has_image {
                match fs::read(dir.join(png_name(&item.id))) {
                    Ok(png) => Some(png),
                    Err(_) => {
                        eprintln!("raff: a rack's picture is gone; the item is left out");
                        continue;
                    }
                }
            } else {
                None
            };
            if png.is_some() {
                loaded.with_picture.insert(item.id.clone());
            }
            let rtf = item
                .rtf
                .as_deref()
                .and_then(|b64| base64::engine::general_purpose::STANDARD.decode(b64).ok());
            items.push((
                item.id,
                RackContent {
                    kind: item.kind,
                    text: item.text,
                    html: item.html,
                    rtf,
                    png,
                    source_app: item.source_app,
                    source_app_bundle_id: item.source_app_bundle_id,
                    placed_at: item.placed_at,
                },
            ));
        }
        if let Some(stored) = rack.sealed {
            let sealed = id_is_sound(&stored.id).then_some(()).and_then(|()| {
                Some(Sealed {
                    mode: match stored.mode.as_str() {
                        "confirm" => Mode::Confirm,
                        "silent" => Mode::Silent,
                        _ => return None,
                    },
                    key_id: unhex8(&stored.key_id)?,
                    data: unb64(&stored.data)?,
                })
            });
            match sealed {
                Some(sealed) => loaded
                    .sealed
                    .push((rack.n, stored.id, sealed, stored.placed_at)),
                None => eprintln!("raff: a locked rack's item did not read; left out"),
            }
        }
        loaded.racks.push((rack.n, items));
    }
    loaded
}

/// The key records, `None` when there are none, or `Err` when the file is
/// there and does not read — a read that failed, or bytes that do not parse.
/// Either way what is sealed says «جهاز آخر», and the next lock makes new
/// keys; a file that did not read is put aside first (RA-016).
fn load_keys(dir: &Path) -> Result<Option<Keyring>, ()> {
    let path = dir.join(LOCKED_DIR).join(KEYS_FILE);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => {
            eprintln!("raff: {} did not read", path.display());
            return Err(());
        }
    };
    let keys = serde_json::from_slice::<StoredKeys>(&bytes)
        .ok()
        .and_then(|stored| {
            Some(Keyring {
                confirm: key_from(&stored.confirm)?,
                silent: key_from(&stored.silent)?,
            })
        });
    if keys.is_none() {
        eprintln!("raff: {} did not read", path.display());
        return Err(());
    }
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The trap the phase 13 left for 13b: the sweep after every write
    /// removed whatever the index did not name, folders too, and the locked
    /// racks' keys live in `racks/locked/`. A copy to any rack would have
    /// taken them, and every locked rack with them.
    #[test]
    fn a_write_leaves_the_locked_racks_folder_where_it_is() {
        let dir = std::env::temp_dir().join(format!("raff-rack-disk-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(dir.join(LOCKED_DIR)).unwrap();
        fs::write(dir.join(LOCKED_DIR).join(KEYS_FILE), b"{}").unwrap();
        fs::write(dir.join("stray.png"), b"x").unwrap();
        write(&dir, &[], None).unwrap();
        assert!(
            dir.join(LOCKED_DIR).join(KEYS_FILE).exists(),
            "the keys are still there after a write"
        );
        assert!(!dir.join("stray.png").exists(), "the sweep still sweeps");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn only_the_ids_this_code_writes_name_a_file() {
        assert!(id_is_sound(&uuid::Uuid::new_v4().to_string()));
        for bad in ["", "../x", "a/b", "A", "x.png", "é", &"a".repeat(65)] {
            assert!(!id_is_sound(bad), "{bad:?}");
        }
    }
}
