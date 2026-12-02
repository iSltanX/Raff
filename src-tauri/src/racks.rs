//! «الرفوف» in memory only (م-ر١، ت١٠٦): what is on them is never written to
//! disk, never backed up and never sent in a report — the diagnostics name
//! their settings, not their content. A restart empties them; keeping them is
//! an option for المرحلة ١٣.
//!
//! `RackStore` has a lock of its own, never taken while the store's or the
//! pasteboard gate is held: the lock order is the session, then `OwnWrites`,
//! then the store (§٨.٣), and the racks come after all of them, alone.
//!
//! In code they are `rack`, in the interface «الرفوف»: «shelf» in this code
//! base already means the history and the pinned (§١٠).

use std::sync::{Mutex, MutexGuard};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::storage::{ClipItem, ItemKind, MAX_RACKS};
use crate::AppState;

/// «الرفوف» are turned off in Settings.
pub const RACKS_OFF: &str = "raff/racks-off";
/// A rack number outside 1…the count.
pub const NO_SUCH_RACK: &str = "raff/no-such-rack";

/// What one rack holds: what رفّ captures today — text, HTML, RTF and a
/// picture (§٨.٦) — and where it came from.
///
/// Neither `Serialize` nor `Debug`: its content crosses to a page only cut to
/// a preview (`RackView`), and never reaches a log.
#[derive(Clone)]
pub struct RackContent {
    pub kind: ItemKind,
    pub text: String,
    pub html: Option<String>,
    pub rtf: Option<Vec<u8>>,
    pub png: Option<Vec<u8>>,
    pub source_app: String,
    pub source_app_bundle_id: String,
    /// Milliseconds since the epoch.
    pub placed_at: u64,
}

impl RackContent {
    /// A history or pinned row, with its picture's bytes if it is one.
    pub fn from_item(item: &ClipItem, png: Option<Vec<u8>>, placed_at: u64) -> Self {
        Self {
            kind: item.kind,
            text: item.text.clone(),
            html: item.html.clone(),
            // Stored base64 in the row; a rack holds the bytes it will write.
            rtf: item
                .rtf
                .as_deref()
                .and_then(|b64| base64::engine::general_purpose::STANDARD.decode(b64).ok()),
            png,
            source_app: item.source_app.clone(),
            source_app_bundle_id: item.source_app_bundle_id.clone(),
            placed_at,
        }
    }

    /// What a rack's copy read (`pb_snapshot::read_rack`), or `None` when it
    /// holds nothing a rack keeps: text first, as a capture does, then a
    /// picture — a TIFF becomes PNG under the capture's pixel budget.
    pub fn from_pasteboard(
        read: &crate::pb_snapshot::Read,
        source: &crate::macos::FrontApp,
        placed_at: u64,
    ) -> Option<Self> {
        use crate::pb_snapshot::{HTML, PNG, RTF, TEXT, TIFF};
        let data = |t: &str| {
            read.item
                .iter()
                .find(|(kind, _)| kind.as_str() == t)
                .map(|(_, bytes)| bytes.as_slice())
        };
        let utf8 = |t: &str| data(t).map(|bytes| String::from_utf8_lossy(bytes).into_owned());
        let base = |kind, text| Self {
            kind,
            text,
            html: None,
            rtf: None,
            png: None,
            source_app: source.name.clone(),
            source_app_bundle_id: source.bundle_id.clone(),
            placed_at,
        };
        if let Some(text) = utf8(TEXT).filter(|t| !t.trim().is_empty()) {
            let mut content = base(crate::storage::detect_kind(&text), text);
            content.html = utf8(HTML);
            content.rtf = data(RTF).map(<[u8]>::to_vec);
            return Some(content);
        }
        let (png, decoded) = crate::monitor::decode_capture(
            data(PNG).map(<[u8]>::to_vec),
            data(TIFF).map(<[u8]>::to_vec),
        )?;
        let label = format!("صورة {}×{}", decoded.width(), decoded.height());
        let mut content = base(ItemKind::Image, label);
        content.png = Some(png);
        Some(content)
    }

    /// The pasteboard item a paste from the rack writes: the text with its
    /// HTML and RTF, or the picture alone.
    pub fn to_item(&self) -> crate::pb_snapshot::Item {
        use crate::pb_snapshot::{HTML, PNG, RTF, TEXT};
        if let Some(png) = &self.png {
            return vec![(PNG.into(), png.clone())];
        }
        let mut item = vec![(TEXT.to_string(), self.text.as_bytes().to_vec())];
        if let Some(html) = &self.html {
            item.push((HTML.into(), html.as_bytes().to_vec()));
        }
        if let Some(rtf) = &self.rtf {
            item.push((RTF.into(), rtf.clone()));
        }
        item
    }

    /// «لصق كنص عادي» from the rack: the text alone, or the picture.
    pub fn to_plain_item(&self) -> crate::pb_snapshot::Item {
        match &self.png {
            Some(png) => vec![(crate::pb_snapshot::PNG.into(), png.clone())],
            None => vec![(
                crate::pb_snapshot::TEXT.into(),
                self.text.as_bytes().to_vec(),
            )],
        }
    }

    /// What the HUD and VoiceOver say of it: at most `max` characters of the
    /// text, on one line, or that it is a picture.
    pub fn glimpse(&self, max: usize) -> String {
        if self.png.is_some() {
            return "صورة".into();
        }
        let line: String = self.text.split_whitespace().collect::<Vec<_>>().join(" ");
        let mut out: String = line.chars().take(max).collect();
        if line.chars().count() > max {
            out.push('…');
        }
        out
    }
}

/// Overwrites `bytes` in a way the compiler keeps.
fn zero(bytes: &mut [u8]) {
    for byte in bytes.iter_mut() {
        // SAFETY: `byte` is a valid, writable reference to one byte.
        unsafe { std::ptr::write_volatile(byte, 0) };
    }
    std::sync::atomic::compiler_fence(std::sync::atomic::Ordering::SeqCst);
}

/// What leaves a rack is overwritten, not only freed. Best effort: a copy
/// an allocation left behind earlier is out of reach.
impl Drop for RackContent {
    fn drop(&mut self) {
        // SAFETY: zero bytes are valid UTF-8, and the strings are not read
        // again.
        unsafe { zero(self.text.as_bytes_mut()) };
        if let Some(html) = self.html.as_mut() {
            // SAFETY: as above.
            unsafe { zero(html.as_bytes_mut()) };
        }
        for bytes in [self.rtf.as_mut(), self.png.as_mut()].into_iter().flatten() {
            zero(bytes);
        }
    }
}

/// A rack as a page sees it: its number and, if it holds something, a
/// preview — never the HTML, the RTF or the picture.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RackView {
    pub n: u8,
    pub item: Option<RackItemView>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RackItemView {
    #[serde(rename = "type")]
    pub kind: ItemKind,
    /// Cut as the history's rows are (`PREVIEW_MAX_CHARS`).
    pub text: String,
    pub source_app: String,
    pub placed_at: u64,
    pub has_image: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct RacksPayload {
    pub enabled: bool,
    pub racks: Vec<RackView>,
}

fn preview(text: &str) -> String {
    let max = crate::commands::PREVIEW_MAX_CHARS;
    let mut out: String = text.chars().take(max).collect();
    if text.chars().count() > max {
        out.push('…');
    }
    out
}

/// Every rack there can be, empty at launch.
pub struct RackStore {
    racks: Mutex<Vec<Option<RackContent>>>,
}

impl Default for RackStore {
    fn default() -> Self {
        Self::new()
    }
}

impl RackStore {
    pub fn new() -> Self {
        Self {
            racks: Mutex::new((0..MAX_RACKS).map(|_| None).collect()),
        }
    }

    fn slots(&self) -> MutexGuard<'_, Vec<Option<RackContent>>> {
        self.racks
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    /// Rack `n` (from 1) as an index, or `None` past the racks there can be.
    fn index(n: u8) -> Option<usize> {
        (1..=MAX_RACKS).contains(&n).then(|| usize::from(n - 1))
    }

    /// Puts `content` on rack `n`, in place of what was there.
    pub fn put(&self, n: u8, content: RackContent) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let old = self.slots()[i].replace(content);
        // Overwritten outside the lock.
        drop(old);
        Ok(())
    }

    /// Whether rack `n` holds something (the menu-bar menu).
    pub fn holds(&self, n: u8) -> bool {
        Self::index(n).is_some_and(|i| self.slots()[i].is_some())
    }

    /// A copy of what rack `n` holds, for a paste from it.
    pub fn get(&self, n: u8) -> Option<RackContent> {
        let i = Self::index(n)?;
        self.slots()[i].clone()
    }

    /// «أفرغ»: rack `n` holds nothing after this.
    pub fn clear(&self, n: u8) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let old = self.slots()[i].take();
        drop(old);
        Ok(())
    }

    /// Empties every rack past `count`: one no window shows, and none can
    /// empty, does not stay in memory. `0` empties them all (racks off).
    pub fn keep(&self, count: u8) {
        let gone: Vec<RackContent> = self
            .slots()
            .iter_mut()
            .skip(usize::from(count))
            .filter_map(Option::take)
            .collect();
        // Overwritten outside the lock.
        drop(gone);
    }

    /// Racks 1 to `count`, as a page sees them.
    pub fn views(&self, count: u8) -> Vec<RackView> {
        let slots = self.slots();
        (1..=count.min(MAX_RACKS))
            .map(|n| RackView {
                n,
                item: slots[usize::from(n - 1)]
                    .as_ref()
                    .map(|content| RackItemView {
                        kind: content.kind,
                        text: preview(&content.text),
                        source_app: content.source_app.clone(),
                        placed_at: content.placed_at,
                        has_image: content.png.is_some(),
                    }),
            })
            .collect()
    }
}

/// The racks in use, for the panel's chips (المرحلة ١٢) and Settings' tab
/// (المرحلة ١١).
#[tauri::command]
pub fn get_racks(
    window: tauri::WebviewWindow,
    state: State<AppState>,
) -> Result<RacksPayload, String> {
    crate::access::require(&window, "get_racks")?;
    let (enabled, count) = {
        let store = crate::lock_store(&state.store);
        (store.settings.racks.enabled, store.settings.racks.count)
    };
    Ok(RacksPayload {
        enabled,
        racks: state.racks.views(count),
    })
}

/// Puts a history or pinned row on rack `n` (from the panel, المرحلة ١٢). It
/// reads no clipboard, so a pause, disabled capture or an excluded app does
/// not stop it (ت١٠٧). Off the main thread: a picture is read from disk.
#[tauri::command(async)]
pub fn put_on_rack(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    n: u8,
    id: String,
) -> Result<(), String> {
    crate::access::require(&window, "put_on_rack")?;
    let (item, picture) = {
        let store = crate::lock_store(&state.store);
        let racks = &store.settings.racks;
        if !racks.enabled {
            return Err(RACKS_OFF.into());
        }
        if n == 0 || n > racks.count {
            return Err(NO_SUCH_RACK.into());
        }
        let item = store
            .find(&id)
            .cloned()
            .ok_or(crate::commands::err::NOT_FOUND)?;
        let picture = item
            .image_file
            .as_deref()
            .and_then(|file| crate::storage::image_path(&store.images_dir(), file));
        (item, picture)
    };
    // The store's lock is released: the picture is read, then the racks'
    // lock is taken alone.
    let png = match (item.kind, picture) {
        (ItemKind::Image, Some(path)) => {
            Some(std::fs::read(path).map_err(|_| crate::commands::err::NOT_FOUND)?)
        }
        (ItemKind::Image, None) => return Err(crate::commands::err::NOT_FOUND.into()),
        _ => None,
    };
    let content = RackContent::from_item(&item, png, crate::storage::now_ms());
    state.racks.put(n, content)?;
    let _ = app.emit("raff://changed", ());
    Ok(())
}

/// «أفرغ»: empties rack `n`.
#[tauri::command]
pub fn clear_rack(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<AppState>,
    n: u8,
) -> Result<(), String> {
    crate::access::require(&window, "clear_rack")?;
    state.racks.clear(n)?;
    let _ = app.emit("raff://changed", ());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(kind: ItemKind, text: &str) -> ClipItem {
        serde_json::from_value(serde_json::json!({
            "id": "i", "type": kind, "text": text, "sourceApp": "Notes",
            "sourceAppBundleId": "com.apple.Notes", "createdAt": 1, "isPinned": false,
            "copyCount": 0, "pasteCount": 0, "lastUsedAt": 1
        }))
        .unwrap()
    }

    fn content(text: &str) -> RackContent {
        RackContent::from_item(&row(ItemKind::Text, text), None, 42)
    }

    #[test]
    fn racks_are_numbered_from_one_and_start_empty() {
        let racks = RackStore::new();
        let views = racks.views(3);
        assert_eq!(views.iter().map(|v| v.n).collect::<Vec<_>>(), [1, 2, 3]);
        assert!(views.iter().all(|v| v.item.is_none()));
        assert_eq!(racks.views(MAX_RACKS + 3).len(), usize::from(MAX_RACKS));
        for n in [0, MAX_RACKS + 1, u8::MAX] {
            assert_eq!(racks.put(n, content("x")), Err(NO_SUCH_RACK), "{n}");
            assert_eq!(racks.clear(n), Err(NO_SUCH_RACK), "{n}");
        }
    }

    #[test]
    fn a_rack_holds_one_thing_until_it_is_emptied() {
        let racks = RackStore::new();
        racks.put(2, content("الأول")).unwrap();
        racks.put(2, content("الثاني")).unwrap();
        let views = racks.views(3);
        assert!(views[0].item.is_none());
        let item = views[1].item.as_ref().unwrap();
        assert_eq!(item.text, "الثاني");
        assert_eq!(item.source_app, "Notes");
        assert_eq!(item.placed_at, 42);
        assert!(!item.has_image);
        racks.clear(2).unwrap();
        assert!(racks.views(3)[1].item.is_none());
        assert_eq!(racks.clear(2), Ok(()), "an empty rack empties again");
    }

    /// Review ٣: what no window shows or can empty does not stay in memory.
    /// Fewer racks empties those past the count; turning them off, all.
    #[test]
    fn racks_past_the_count_are_emptied() {
        let racks = RackStore::new();
        for n in [1, 3, 5] {
            racks.put(n, content(&format!("رفّ {n}"))).unwrap();
        }
        racks.keep(3);
        assert!(racks.views(9)[4].item.is_none(), "rack 5 emptied");
        assert_eq!(racks.views(3)[2].item.as_ref().unwrap().text, "رفّ 3");
        racks.keep(0);
        assert!(racks.views(9).iter().all(|v| v.item.is_none()), "off: all");
    }

    #[test]
    fn a_row_brings_every_representation_and_its_picture() {
        let mut item = row(ItemKind::Text, "نص");
        item.html = Some("<b>نص</b>".into());
        item.rtf = Some(base64::engine::general_purpose::STANDARD.encode(b"{\\rtf1 x}"));
        let c = RackContent::from_item(&item, None, 7);
        assert_eq!(c.html.as_deref(), Some("<b>نص</b>"));
        assert_eq!(
            c.rtf.as_deref(),
            Some(&b"{\\rtf1 x}"[..]),
            "bytes, not base64"
        );
        let picture =
            RackContent::from_item(&row(ItemKind::Image, "صورة 4×4"), Some(vec![137, 80]), 7);
        assert_eq!(picture.png.as_deref(), Some(&[137u8, 80][..]));
        let racks = RackStore::new();
        racks.put(1, picture).unwrap();
        let view = racks.views(1).remove(0).item.unwrap();
        assert!(view.has_image);
        assert_eq!(view.kind, ItemKind::Image);
    }

    #[test]
    fn a_page_sees_a_preview_and_nothing_more() {
        let racks = RackStore::new();
        let mut item = row(ItemKind::Text, &"ب".repeat(1500));
        item.html = Some("<i>HTML-SENTINEL</i>".into());
        item.rtf = Some(base64::engine::general_purpose::STANDARD.encode(b"RTF-SENTINEL"));
        racks
            .put(1, RackContent::from_item(&item, None, 1))
            .unwrap();
        let json = serde_json::to_value(RacksPayload {
            enabled: true,
            racks: racks.views(1),
        })
        .unwrap();
        let text = json.to_string();
        assert!(!text.contains("SENTINEL"), "{text}");
        let shown = json["racks"][0]["item"]["text"].as_str().unwrap();
        assert_eq!(
            shown.chars().count(),
            crate::commands::PREVIEW_MAX_CHARS + 1
        );
        assert!(shown.ends_with('…'));
        let mut keys: Vec<_> = json["racks"][0]["item"]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        keys.sort();
        assert_eq!(keys, ["hasImage", "placedAt", "sourceApp", "text", "type"]);
    }

    #[test]
    fn what_leaves_a_rack_is_overwritten() {
        let mut bytes = b"SECRET".to_vec();
        zero(&mut bytes);
        assert_eq!(bytes, [0; 6]);
    }

    /// Source contract: the content cannot be serialized or logged whole,
    /// is overwritten on drop, and is never written to disk.
    #[test]
    fn the_content_never_leaves_memory_whole() {
        let src = include_str!("racks.rs");
        let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
        let derive = production
            .split("pub struct RackContent")
            .next()
            .unwrap()
            .rsplit("#[derive(")
            .next()
            .unwrap();
        assert_eq!(
            derive.split(')').next(),
            Some("Clone"),
            "no Serialize, no Debug"
        );
        assert!(production.contains("impl Drop for RackContent"));
        for disk in ["fs::write", "save_json", "File::create", "racks.json"] {
            assert!(!production.contains(disk), "{disk}");
        }
        // The store's lock is let go before the racks' is taken.
        let body = &production[production.find("pub fn put_on_rack(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let store = body.find("lock_store").unwrap();
        // The block that took it ends before the racks' lock is taken.
        let released = store + body[store..].find("};").unwrap();
        assert!(released < body.find("state.racks.put").unwrap());
        assert_eq!(body.matches("lock_store").count(), 1);
    }
}
