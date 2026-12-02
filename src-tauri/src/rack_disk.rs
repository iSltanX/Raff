//! What «الرفوف» keep on disk (المرحلة ١٣، ت١٢٥): `racks/racks.json` and one
//! `racks/<id>.png` for each picture, in the app's data folder beside
//! `images/` and apart from it, so `cleanup_orphan_images` never counts them
//! and never touches them.
//!
//! Only this file writes or reads that folder, and it knows nothing of the
//! clipboard's restore copy (ت١٠٧), of the temporary rack, or of a secret: `RackStore` hands it only what may be kept. Each file
//! lands whole or not at all (a temporary file, then a rename), with the same
//! permissions `storage.rs` writes its layers with.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use base64::Engine;
use serde::{Deserialize, Serialize};

use crate::racks::RackContent;
use crate::storage::ItemKind;

/// The folder, inside the data folder.
pub const DIR: &str = "racks";
/// The index of what the racks hold.
pub const FILE: &str = "racks.json";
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
            format!("تعذّر حفظ {}: {err}", path.display())
        })?;
    // The rename itself, best effort: the index is already whole either way.
    if let Some(parent) = path.parent() {
        let _ = fs::File::open(parent).and_then(|dir| dir.sync_all());
    }
    Ok(())
}

/// Writes `racks` as the folder's whole content, and returns the ids whose
/// picture is on disk. Pictures first, then the index, then whatever the index
/// does not name is removed — a stop in between leaves the old index valid.
pub fn write(dir: &Path, racks: &[SnapRack]) -> Result<HashSet<String>, String> {
    fs::create_dir_all(dir).map_err(|err| format!("تعذّر إنشاء {}: {err}", dir.display()))?;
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
        stored.push(StoredRack { n: rack.n, items });
    }
    let mut bytes = serde_json::to_vec(&File {
        version: VERSION,
        racks: stored,
    })
    .map_err(|err| format!("تعذّر تجهيز {} للحفظ: {err}", dir.join(FILE).display()))?;
    let written = write_atomic(&dir.join(FILE), &bytes);
    crate::racks::zero(&mut bytes);
    written?;
    sweep(dir, &with_picture);
    Ok(with_picture)
}

/// Removes every file in `dir` the index does not name: a picture of an item
/// that left, a half-written temporary file.
fn sweep(dir: &Path, with_picture: &HashSet<String>) {
    let keep: HashSet<String> = with_picture
        .iter()
        .map(|id| png_name(id))
        .chain([FILE.to_string()])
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

/// Empties the folder, and removes it.
pub fn wipe(dir: &Path) {
    if let Err(err) = fs::remove_dir_all(dir) {
        if err.kind() != std::io::ErrorKind::NotFound {
            eprintln!("raff: could not empty {}: {err}", dir.display());
        }
    }
}

/// What the folder held: each rack's items, with the ids whose picture was
/// there.
pub struct Loaded {
    pub racks: Vec<(u8, Vec<(String, RackContent)>)>,
    pub with_picture: HashSet<String>,
    /// The index is there and does not read: the folder is to be put aside
    /// (`put_aside`), never written over.
    pub unreadable: bool,
}

/// Moves the whole folder to `racks-unreadable-<ms>` beside it, kept for
/// whoever wants it back; the racks start again in a fresh folder. `false`
/// when it would not move — then nothing is to be written there either.
pub fn put_aside(dir: &Path, now_ms: u64) -> bool {
    let Some(parent) = dir.parent() else {
        return false;
    };
    let aside = parent.join(format!("racks-unreadable-{now_ms}"));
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
    let mut loaded = Loaded {
        racks: Vec::new(),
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
        loaded.racks.push((rack.n, items));
    }
    loaded
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_ids_this_code_writes_name_a_file() {
        assert!(id_is_sound(&uuid::Uuid::new_v4().to_string()));
        for bad in ["", "../x", "a/b", "A", "x.png", "é", &"a".repeat(65)] {
            assert!(!id_is_sound(bad), "{bad:?}");
        }
    }
}
