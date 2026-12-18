//! «الرفوف» (م-ر١): what is on them is kept on disk apart from the history
//! (المرحلة ١٣، ت١٢٥، `rack_disk.rs`) — the normal racks and the queue, never
//! the temporary one, never a secret, never the restore snapshot (ت١٠٧) —
//! unless «أفرغ الرفوف عند إعادة التشغيل» is on, and never in a backup or a
//! report: the diagnostics name their settings, not their content.
//!
//! `RackStore` has a lock of its own, never taken while the store's or the
//! pasteboard gate is held: the lock order is the session, then `OwnWrites`,
//! then the store (§٨.٣), and the racks come after all of them, alone. Inside
//! the racks the order is the disk lock, then the slots: a write takes the disk
//! lock first and copies the state under the slots' lock only for that moment,
//! so a state older than another already written can never be written after it.
//!
//! A locked rack (المرحلة ١٣ب) holds what is put on it sealed under this
//! Mac's Secure Enclave (`rack_locked.rs`): sealed as it arrives, never asking,
//! and never kept, shown, written or logged as text. A paste opens it on
//! demand (`open_sealed`), once the owner confirmed the session.
//!
//! In code they are `rack`, in the interface «الرفوف»: «shelf» in this code
//! base already means the history and the pinned (§١٠).

use std::collections::{HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::locked_rack::{Error as LockError, Mode, Sealed, Secret};
use crate::rack_disk;
use crate::rack_locked::Vault;
use crate::rack_queue::{is_queue, label_at, memory_only};
use crate::storage::{ClipItem, ItemKind, RackKind, RackSettings, MAX_QUEUE, MAX_RACKS};
use crate::AppState;

/// «الرفوف» are turned off in Settings.
pub const RACKS_OFF: &str = "raff/racks-off";
/// A rack number outside 1…the count.
pub const NO_SUCH_RACK: &str = "raff/no-such-rack";
/// A queue rack already holds `MAX_QUEUE`: the copy is refused, not dropped.
pub const QUEUE_FULL: &str = "raff/queue-full";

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
        let label = crate::i18n::image_label(decoded.width(), decoded.height());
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

    /// The bytes a locked rack seals: every representation and where it came
    /// from, in a layout only this file writes and reads (`RFL1`). They go to
    /// `Vault::seal` and nowhere else, and the caller wipes them. Sized once,
    /// so no growing copy of them is left behind in freed memory.
    pub fn to_sealed_bytes(&self) -> Vec<u8> {
        let fields: [Option<&[u8]>; 6] = [
            Some(self.text.as_bytes()),
            self.html.as_deref().map(str::as_bytes),
            self.rtf.as_deref(),
            self.png.as_deref(),
            Some(self.source_app.as_bytes()),
            Some(self.source_app_bundle_id.as_bytes()),
        ];
        let size = SEALED_MAGIC.len()
            + 1
            + 8
            + fields
                .iter()
                .map(|f| 1 + f.map_or(0, |b| 8 + b.len()))
                .sum::<usize>();
        let mut out = Vec::with_capacity(size);
        out.extend_from_slice(SEALED_MAGIC);
        out.push(match self.kind {
            ItemKind::Text => 0,
            ItemKind::Link => 1,
            ItemKind::Code => 2,
            ItemKind::Image => 3,
        });
        out.extend_from_slice(&self.placed_at.to_le_bytes());
        for field in fields {
            match field {
                None => out.push(0),
                Some(bytes) => {
                    out.push(1);
                    out.extend_from_slice(&(bytes.len() as u64).to_le_bytes());
                    out.extend_from_slice(bytes);
                }
            }
        }
        out
    }

    /// What `to_sealed_bytes` wrote, or `None` for anything else.
    pub fn from_sealed_bytes(bytes: &[u8]) -> Option<Self> {
        let mut rest = bytes.strip_prefix(SEALED_MAGIC)?;
        let mut take = |n: usize| -> Option<&[u8]> {
            let (head, tail) = rest.split_at_checked(n)?;
            rest = tail;
            Some(head)
        };
        let kind = match take(1)?[0] {
            0 => ItemKind::Text,
            1 => ItemKind::Link,
            2 => ItemKind::Code,
            3 => ItemKind::Image,
            _ => return None,
        };
        let placed_at = u64::from_le_bytes(take(8)?.try_into().ok()?);
        let mut field = || -> Option<Option<Vec<u8>>> {
            match take(1)?[0] {
                0 => Some(None),
                1 => {
                    let len = u64::from_le_bytes(take(8)?.try_into().ok()?);
                    Some(Some(take(usize::try_from(len).ok()?)?.to_vec()))
                }
                _ => None,
            }
        };
        let text = String::from_utf8(field()??).ok()?;
        let html = match field()? {
            Some(bytes) => Some(String::from_utf8(bytes).ok()?),
            None => None,
        };
        let rtf = field()?;
        let png = field()?;
        let source_app = String::from_utf8(field()??).ok()?;
        let source_app_bundle_id = String::from_utf8(field()??).ok()?;
        if !rest.is_empty() {
            return None;
        }
        Some(Self {
            kind,
            text,
            html,
            rtf,
            png,
            source_app,
            source_app_bundle_id,
            placed_at,
        })
    }

    /// What the HUD and VoiceOver say of it: at most `max` characters of the
    /// text, on one line, or that it is a picture.
    pub fn glimpse(&self, max: usize) -> String {
        if self.png.is_some() {
            return crate::i18n::t("hud.image").into();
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
pub(crate) fn zero(bytes: &mut [u8]) {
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

/// What a page shows of a locked rack's content: never a character of it.
pub const LOCKED_GLIMPSE: &str = "••••";
/// What VoiceOver says in its place.
pub fn locked_said() -> &'static str {
    crate::i18n::t("hud.locked_rack")
}
/// The first bytes of what a locked rack seals.
const SEALED_MAGIC: &[u8] = b"RFL1";
/// The rack asked for is not a locked one (the secret field).
pub const NOT_LOCKED: &str = "raff/not-locked";
/// The owner dismissed the confirmation: nothing changed.
pub const LOCK_CANCELLED: &str = "raff/locked-cancelled";
/// The owner could not be confirmed: nothing changed.
pub const LOCK_NOT_CONFIRMED: &str = "raff/locked-not-confirmed";
/// The secret field's text is empty, or longer than a capture would keep.
pub const SECRET_INVALID: &str = "raff/secret-invalid";
/// A locked rack sealed on another Mac, or under keys this one lost.
pub const LOCKED_ELSEWHERE: &str = "raff/locked-elsewhere";
/// A locked rack whose sealed bytes or keys changed on disk.
pub const LOCKED_DAMAGED: &str = "raff/locked-damaged";
/// A locked rack where this Mac cannot seal (no Secure Enclave).
pub const LOCKED_UNAVAILABLE: &str = "raff/locked-unavailable";
/// Sealing failed for another reason.
pub const LOCK_FAILED: &str = "raff/lock-failed";

/// A rack as a page sees it: its number, its kind, how many items are on it
/// and, if it holds something, a preview of the first — never the HTML, the
/// RTF or the picture.
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RackView {
    pub n: u8,
    pub kind: RackKind,
    /// Items on the rack: 0 when empty, 1 for a normal or a temporary one.
    pub queued: usize,
    /// When a temporary rack empties by itself, in milliseconds since the
    /// epoch; `null` for the others and for an empty one.
    pub expires_at: Option<u64>,
    /// The first item: the queue's head.
    pub item: Option<RackItemView>,
    /// A locked rack holding something: `ok`, `otherDevice` or `damaged`,
    /// decided without the Secure Enclave; `null` for the others.
    pub seal_state: Option<&'static str>,
    /// The rack's name and symbol (3.2), `null` where it has none: its
    /// number and shortcuts stay what they were.
    pub name: Option<String>,
    pub symbol: Option<String>,
    /// «كرّر الطابور» (3.2): a queue that goes back to its first.
    pub looping: bool,
    /// A repeating queue's place: the item the next paste sends, from 1.
    pub position: Option<usize>,
    /// «استعد آخر عنصر» has something to bring back.
    pub can_restore: bool,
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
    /// This Mac can hold a locked rack (المرحلة ١٣ب): «مقفل» is offered.
    pub locked_available: bool,
}

pub(crate) fn preview(text: &str) -> String {
    let max = crate::commands::PREVIEW_MAX_CHARS;
    let mut out: String = text.chars().take(max).collect();
    if text.chars().count() > max {
        out.push('…');
    }
    out
}

/// Milliseconds since the epoch, from the real clock or a test's.
pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

/// One thing on a rack, with the id that names it (and its picture's file).
pub(crate) struct Entry {
    pub(crate) id: String,
    pub(crate) content: RackContent,
}

impl Entry {
    pub(crate) fn new(content: RackContent) -> Self {
        Self {
            id: uuid::Uuid::new_v4().to_string(),
            content,
        }
    }
}

pub(crate) struct Slot {
    pub(crate) kind: RackKind,
    pub(crate) items: VecDeque<Entry>,
    /// A temporary rack's end, while it holds something.
    pub(crate) expires_at: Option<u64>,
    /// A locked rack's content, sealed; its `items` stay empty.
    sealed: Option<SealedEntry>,
    /// «كرّر الطابور» (3.2): the queue keeps its items and `cursor` names
    /// the one the next paste sends.
    pub(crate) looping: bool,
    /// The next paste's item in a repeating queue; 0 in any other.
    pub(crate) cursor: usize,
    /// The last item a paste took off the queue, for «استعد آخر عنصر» —
    /// once. In memory alone, and emptied with the rack (3.2).
    pub(crate) last_out: Option<Entry>,
    /// A repeating queue moved on since: «استعد» steps it back once.
    pub(crate) stepped: bool,
}

impl Slot {
    fn empty() -> Self {
        Self {
            kind: RackKind::Normal,
            items: VecDeque::new(),
            expires_at: None,
            sealed: None,
            looping: false,
            cursor: 0,
            last_out: None,
            stepped: false,
        }
    }

    /// The undo memory goes, and a repeating queue's place is its first
    /// again — the items turned so the one it was on leads.
    pub(crate) fn settle(&mut self) -> Option<Entry> {
        if self.cursor > 0 && self.cursor < self.items.len() {
            self.items.rotate_left(self.cursor);
        }
        self.cursor = 0;
        self.stepped = false;
        self.last_out.take()
    }
}

/// A switch of «اطلب التأكيد قبل الفتح» the owner answered, its items moved
/// to the other key but not yet kept: `commit_locked_mode` keeps it once the
/// setting is saved, and dropping it changes nothing (review ١).
pub struct LockedSwitch {
    to: Mode,
    moved: Vec<(usize, String, Sealed)>,
}

/// What a locked rack holds: sealed, with the id that names it on disk.
#[derive(Clone)]
struct SealedEntry {
    id: String,
    sealed: Sealed,
    placed_at: u64,
}

pub(crate) struct Inner {
    pub(crate) slots: Vec<Slot>,
    pub(crate) temporary_ms: u64,
    /// Rack N's name and symbol at N − 1 (3.2), as the settings have them.
    pub(crate) labels: Vec<(Option<String>, Option<String>)>,
}

/// What the disk writer knows, under the disk lock.
struct Disk {
    dir: Option<PathBuf>,
    /// Nothing is written while «أفرغ الرفوف عند إعادة التشغيل» is on.
    enabled: bool,
    /// Nothing is written this launch either: the settings stand in for a
    /// `settings.json` that did not read, and their count of three must not
    /// cut the folder (review ٣).
    held: bool,
    /// Ids whose picture is already in the folder.
    with_picture: HashSet<String>,
    /// The locked racks' key records as `racks/locked/keys.json` holds them,
    /// so they are written when they change and not on every write.
    keys_on_disk: Option<crate::locked_rack::Keyring>,
}

/// Every rack there can be.
pub struct RackStore {
    inner: Mutex<Inner>,
    disk: Mutex<Disk>,
    clock: Clock,
    /// Counts what the expiry thread should look at again.
    signal: (Mutex<u64>, Condvar),
    /// The locked racks' keys and session (المرحلة ١٣ب); `None` in a run
    /// with no data folder.
    vault: Option<Arc<dyn Vault>>,
}

impl Default for RackStore {
    fn default() -> Self {
        Self::new()
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl RackStore {
    /// Empty, all normal, and with no disk: the tests', and any run that has
    /// no data folder.
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                slots: (0..MAX_RACKS).map(|_| Slot::empty()).collect(),
                temporary_ms: u64::from(RackSettings::default().temporary_minutes) * 60_000,
                labels: Vec::new(),
            }),
            disk: Mutex::new(Disk {
                dir: None,
                enabled: false,
                held: false,
                with_picture: HashSet::new(),
                keys_on_disk: None,
            }),
            clock: Arc::new(crate::storage::now_ms),
            signal: (Mutex::new(0), Condvar::new()),
            vault: None,
        }
    }

    /// The same, with the locked racks' vault.
    pub fn with_vault(mut self, vault: Arc<dyn Vault>) -> Self {
        self.vault = Some(vault);
        self
    }

    /// The same, told what time it is by `clock`.
    pub fn with_clock(mut self, clock: Clock) -> Self {
        self.clock = clock;
        self
    }

    /// The racks at launch: what `<data_dir>/racks/` holds, within the racks'
    /// settings — or nothing, emptied, when «أفرغ الرفوف عند إعادة التشغيل» is
    /// on. A folder that does not read costs the racks their content, not the
    /// launch. The tests' door: the app opens with `open_full`.
    #[cfg(test)]
    pub fn open(data_dir: &Path, settings: &RackSettings) -> Self {
        Self::open_with(data_dir, settings, false)
    }

    /// `open`, told whether `settings` stand in for a `settings.json` that did
    /// not read (`Settings::settings_recovered`).
    #[cfg(test)]
    pub fn open_with(data_dir: &Path, settings: &RackSettings, recovered: bool) -> Self {
        Self::open_full(data_dir, settings, recovered, None)
    }

    /// `open_with`, with the locked racks' vault: the keys `racks/locked/`
    /// holds go to it, and the sealed items to their racks.
    pub fn open_full(
        data_dir: &Path,
        settings: &RackSettings,
        recovered: bool,
        vault: Option<Arc<dyn Vault>>,
    ) -> Self {
        let mut store = Self::new();
        if let Some(vault) = &vault {
            vault.set_mode(if settings.locked_confirm {
                Mode::Confirm
            } else {
                Mode::Silent
            });
        }
        store.vault = vault;
        let dir = rack_disk::dir_of(data_dir);
        {
            let mut inner = lock(&store.inner);
            inner.temporary_ms = u64::from(settings.temporary_minutes) * 60_000;
            inner.labels = crate::rack_queue::labels_of(settings);
            for (i, slot) in inner.slots.iter_mut().enumerate() {
                let n = u8::try_from(i + 1).unwrap_or(u8::MAX);
                slot.kind = settings.kind_for(n);
                slot.looping = settings.loops_for(n);
            }
        }
        {
            let mut disk = lock(&store.disk);
            disk.dir = Some(dir.clone());
            disk.enabled = !settings.clear_on_restart;
            disk.held = recovered;
        }
        if settings.clear_on_restart {
            rack_disk::wipe(&dir);
            return store;
        }
        let mut existed = dir.exists();
        let mut loaded = rack_disk::load(&dir);
        if loaded.unreadable {
            // Kept whole beside a fresh folder, never written over (review ٣).
            if rack_disk::put_aside(&dir, store.now()) {
                existed = false;
            } else {
                lock(&store.disk).held = true;
            }
            loaded.racks.clear();
            loaded.sealed.clear();
            loaded.keys = None;
        } else if loaded.keys_unreadable && !rack_disk::put_keys_aside(&dir, store.now()) {
            // Keys that did not read are put aside whole before new ones can
            // be written over them; when they will not move, nothing is
            // written this launch (RA-016).
            lock(&store.disk).held = true;
        }
        // The keys go to the vault untouched; nothing is checked or reaches
        // the Secure Enclave until a locked rack is used.
        if let (Some(vault), Some(keys)) = (&store.vault, &loaded.keys) {
            vault.install(keys.clone());
            lock(&store.disk).keys_on_disk = Some(keys.clone());
        }
        let count = if settings.enabled { settings.count } else { 0 };
        {
            let mut inner = lock(&store.inner);
            for (n, items) in loaded.racks {
                let Some(i) = Self::index(n).filter(|_| n <= count) else {
                    continue;
                };
                let slot = &mut inner.slots[i];
                // A locked rack takes only what is sealed (below): text the
                // index still holds for it is dropped, and written no more
                // (RA-014).
                let room = match slot.kind {
                    RackKind::Temporary | RackKind::TemporaryQueue | RackKind::Locked => 0,
                    RackKind::Normal => 1,
                    RackKind::Queue => MAX_QUEUE,
                };
                if !slot.items.is_empty() {
                    continue;
                }
                for (id, content) in items.into_iter().take(room) {
                    slot.items.push_back(Entry { id, content });
                }
            }
            for (n, id, sealed, placed_at) in loaded.sealed {
                let Some(i) = Self::index(n).filter(|_| n <= count) else {
                    continue;
                };
                let slot = &mut inner.slots[i];
                if slot.kind == RackKind::Locked && slot.sealed.is_none() {
                    slot.sealed = Some(SealedEntry {
                        id,
                        sealed,
                        placed_at,
                    });
                }
            }
        }
        lock(&store.disk).with_picture = loaded.with_picture;
        // The index as it now stands, and nothing it does not name left in the
        // folder — unless the settings are the defaults standing in for a file
        // that did not read.
        if existed && !recovered {
            store.persist();
        }
        store
    }

    pub(crate) fn slots(&self) -> MutexGuard<'_, Inner> {
        lock(&self.inner)
    }

    /// Rack `n` (from 1) as an index, or `None` past the racks there can be.
    pub(crate) fn index(n: u8) -> Option<usize> {
        (1..=MAX_RACKS).contains(&n).then(|| usize::from(n - 1))
    }

    pub(crate) fn now(&self) -> u64 {
        (self.clock)()
    }

    /// Writes what may be kept. The disk lock first, so two writes are ordered;
    /// the state is copied under the slots' lock at that moment and not
    /// before, so the later write always carries the later state. The temporary
    /// racks are not in it.
    pub(crate) fn persist(&self) {
        if let Err(err) = self.write_now() {
            eprintln!("raff: {err}");
        }
    }

    /// `persist`, saying whether the write failed. Nothing to write — no
    /// folder, «أفرغ الرفوف عند إعادة التشغيل» on, a held launch — is not a
    /// failure.
    fn write_now(&self) -> Result<(), String> {
        let mut disk = lock(&self.disk);
        let Some(dir) = disk.dir.clone() else {
            return Ok(());
        };
        if !disk.enabled || disk.held {
            return Ok(());
        }
        // Written once, before an index that names what they sealed.
        let keys = self.vault.as_ref().and_then(|vault| vault.keyring());
        let new_keys = keys
            .clone()
            .filter(|k| disk.keys_on_disk.as_ref() != Some(k));
        let snapshot: Vec<rack_disk::SnapRack> = {
            let inner = self.slots();
            inner
                .slots
                .iter()
                .enumerate()
                .filter(|(_, slot)| !memory_only(slot.kind))
                .map(|(i, slot)| rack_disk::SnapRack {
                    n: u8::try_from(i + 1).unwrap_or(u8::MAX),
                    items: slot
                        .items
                        .iter()
                        .map(|entry| {
                            let has_image = entry.content.png.is_some();
                            // A picture already in the folder is not copied
                            // again on every write (review ٧).
                            let on_disk = disk.with_picture.contains(&entry.id);
                            let content = RackContent {
                                kind: entry.content.kind,
                                text: entry.content.text.clone(),
                                html: entry.content.html.clone(),
                                rtf: entry.content.rtf.clone(),
                                png: if on_disk {
                                    None
                                } else {
                                    entry.content.png.clone()
                                },
                                source_app: entry.content.source_app.clone(),
                                source_app_bundle_id: entry.content.source_app_bundle_id.clone(),
                                placed_at: entry.content.placed_at,
                            };
                            rack_disk::SnapItem {
                                id: entry.id.clone(),
                                content,
                                has_image,
                            }
                        })
                        .collect(),
                    sealed: slot
                        .sealed
                        .as_ref()
                        .map(|e| (e.id.clone(), e.sealed.clone(), e.placed_at)),
                })
                .collect()
        };
        let files = rack_disk::write(&dir, &snapshot, new_keys.as_ref())?;
        disk.with_picture = files;
        if new_keys.is_some() {
            disk.keys_on_disk = keys;
        }
        Ok(())
    }

    pub(crate) fn nudge(&self) {
        *lock(&self.signal.0) += 1;
        self.signal.1.notify_all();
    }

    /// Puts `content` on rack `n`: in place of what was there, or at the end
    /// of a queue, which refuses it (`QUEUE_FULL`) once it holds `MAX_QUEUE`.
    pub fn put(&self, n: u8, content: RackContent) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        if self.slots().slots[i].kind == RackKind::Locked {
            return self.put_locked(i, content);
        }
        let now = self.now();
        let (old, kind) = {
            let mut inner = self.slots();
            let temporary_ms = inner.temporary_ms;
            let slot = &mut inner.slots[i];
            let old: Vec<Entry> = match slot.kind {
                RackKind::Queue => {
                    if slot.items.len() >= MAX_QUEUE {
                        return Err(QUEUE_FULL);
                    }
                    Vec::new()
                }
                // A temporary queue: its time starts again with each item.
                RackKind::TemporaryQueue => {
                    if slot.items.len() >= MAX_QUEUE {
                        return Err(QUEUE_FULL);
                    }
                    slot.expires_at = Some(now.saturating_add(temporary_ms));
                    Vec::new()
                }
                RackKind::Temporary => {
                    slot.expires_at = Some(now.saturating_add(temporary_ms));
                    slot.items.drain(..).collect()
                }
                RackKind::Normal | RackKind::Locked => slot.items.drain(..).collect(),
            };
            slot.items.push_back(Entry::new(content));
            (old, slot.kind)
        };
        // Overwritten outside the lock.
        drop(old);
        if memory_only(kind) {
            self.nudge();
        } else {
            self.persist();
        }
        Ok(())
    }

    /// Seals `content` onto locked rack `i`, in place of what was there.
    /// Never asks: sealing needs the public key alone. The plain bytes are
    /// wiped as soon as they are sealed.
    fn put_locked(&self, i: usize, content: RackContent) -> Result<(), &'static str> {
        let vault = self.vault.as_ref().ok_or(LOCKED_UNAVAILABLE)?;
        let placed_at = content.placed_at;
        let mut bytes = content.to_sealed_bytes();
        drop(content);
        let sealed = vault.seal(&bytes);
        zero(&mut bytes);
        let sealed = sealed.map_err(|err| match err {
            LockError::Unavailable => LOCKED_UNAVAILABLE,
            err => {
                eprintln!("raff: a locked rack could not seal: {err}");
                LOCK_FAILED
            }
        })?;
        let entry = SealedEntry {
            id: uuid::Uuid::new_v4().to_string(),
            sealed,
            placed_at,
        };
        {
            let mut inner = self.slots();
            let slot = &mut inner.slots[i];
            // Settings saved meanwhile made it another kind: what was sealed
            // for it goes.
            if slot.kind != RackKind::Locked {
                return Err(LOCK_FAILED);
            }
            slot.sealed = Some(entry);
        }
        self.persist();
        Ok(())
    }

    /// Whether rack `n` holds something (the menu-bar menu).
    pub fn holds(&self, n: u8) -> bool {
        Self::index(n).is_some_and(|i| {
            let slot = &self.slots().slots[i];
            !slot.items.is_empty() || slot.sealed.is_some()
        })
    }

    /// Rack `n`'s kind as the store holds it; normal past the racks there are.
    pub fn kind_of(&self, n: u8) -> RackKind {
        Self::index(n).map_or(RackKind::Normal, |i| self.slots().slots[i].kind)
    }

    /// How many items are on rack `n`.
    pub fn queued(&self, n: u8) -> usize {
        Self::index(n).map_or(0, |i| {
            let slot = &self.slots().slots[i];
            slot.items.len() + usize::from(slot.sealed.is_some())
        })
    }

    /// Whether rack `n` is a queue that takes no more.
    pub fn is_full(&self, n: u8) -> bool {
        Self::index(n).is_some_and(|i| {
            let slot = &self.slots().slots[i];
            is_queue(slot.kind) && slot.items.len() >= MAX_QUEUE
        })
    }

    /// A copy of what rack `n` holds first, for a paste from it.
    pub fn get(&self, n: u8) -> Option<RackContent> {
        self.get_first(n).map(|(_, content)| content)
    }

    /// The same with the item's id, which `finish_paste` asks for.
    pub fn get_first(&self, n: u8) -> Option<(String, RackContent)> {
        let i = Self::index(n)?;
        let inner = self.slots();
        let slot = &inner.slots[i];
        // A repeating queue sends the item its place names; any other rack
        // its first (the place of any other is 0).
        slot.items
            .get(slot.cursor)
            .or_else(|| slot.items.front())
            .map(|entry| (entry.id.clone(), entry.content.clone()))
    }

    /// A paste from rack `n` has sent its ⌘V. A queue lets go of its first
    /// item — if it is still `id`, so what was added meanwhile is not lost —
    /// keeps it for «استعد آخر عنصر», and answers how many are left; a
    /// repeating queue keeps them all and moves its place on, back to its
    /// first after its last (3.2). Any other rack answers `None` and keeps
    /// what it holds.
    pub fn finish_paste(&self, n: u8, id: &str) -> Option<usize> {
        let i = Self::index(n)?;
        let (replaced, left, kind, moved) = {
            let mut inner = self.slots();
            let slot = &mut inner.slots[i];
            if !is_queue(slot.kind) {
                return None;
            }
            if slot.looping {
                if slot
                    .items
                    .get(slot.cursor)
                    .is_some_and(|entry| entry.id == id)
                {
                    slot.cursor = (slot.cursor + 1) % slot.items.len();
                    slot.stepped = true;
                }
                return Some(slot.items.len());
            }
            let replaced = if slot.items.front().is_some_and(|entry| entry.id == id) {
                let out = slot.items.pop_front();
                std::mem::replace(&mut slot.last_out, out)
            } else {
                None
            };
            let moved = slot.last_out.as_ref().is_some_and(|entry| entry.id == id);
            (replaced, slot.items.len(), slot.kind, moved)
        };
        // The one kept before goes, overwritten outside the lock.
        drop(replaced);
        if moved && !memory_only(kind) {
            self.persist();
        }
        Some(left)
    }

    /// «أفرغ»: rack `n` holds nothing after this — a queue loses all of it.
    pub fn clear(&self, n: u8) -> Result<(), &'static str> {
        let i = Self::index(n).ok_or(NO_SUCH_RACK)?;
        let (old, kind, sealed, last): (Vec<Entry>, RackKind, Option<SealedEntry>, _) = {
            let mut inner = self.slots();
            let slot = &mut inner.slots[i];
            slot.expires_at = None;
            let last = slot.settle();
            (
                slot.items.drain(..).collect(),
                slot.kind,
                slot.sealed.take(),
                last,
            )
        };
        let had = !old.is_empty() || sealed.is_some();
        drop(old);
        drop(last);
        if had && !memory_only(kind) {
            self.persist();
        }
        Ok(())
    }

    /// Empties every rack past `count`: one no window shows, and none can
    /// empty, does not stay in memory — nor on disk. `0` empties them all
    /// (racks off).
    pub fn keep(&self, count: u8) {
        let (gone, persistent) = self.take_past(count);
        drop(gone);
        if persistent {
            self.persist();
        }
    }

    /// What is past `count`, taken; and whether any of it was on disk's side.
    fn take_past(&self, count: u8) -> (Vec<Entry>, bool) {
        let mut inner = self.slots();
        let mut persistent = false;
        let mut gone = Vec::new();
        for slot in inner.slots.iter_mut().skip(usize::from(count)) {
            slot.expires_at = None;
            if !memory_only(slot.kind) && (!slot.items.is_empty() || slot.sealed.is_some()) {
                persistent = true;
            }
            slot.sealed = None;
            gone.extend(slot.settle());
            gone.extend(slot.items.drain(..));
        }
        (gone, persistent)
    }

    /// Settings saved (المرحلة ١٣): the kinds, the temporary minutes, the
    /// racks past the count, and the option to keep nothing on disk.
    ///
    /// A queue that becomes normal keeps its first item; a normal rack that
    /// becomes a queue holds its content as the queue's first; one that
    /// becomes temporary leaves the disk and its time starts now. A temporary
    /// rack that becomes another kind is emptied: it was promised never to
    /// reach the disk.
    pub fn configure(&self, settings: &RackSettings) {
        let count = if settings.enabled { settings.count } else { 0 };
        let mut dirty = false;
        {
            let mut disk = lock(&self.disk);
            let was = disk.enabled;
            disk.enabled = !settings.clear_on_restart;
            if settings.clear_on_restart {
                if let Some(dir) = &disk.dir {
                    rack_disk::wipe(dir);
                }
                disk.with_picture.clear();
                disk.keys_on_disk = None;
            } else if !was {
                dirty = true;
            }
        }
        let now = self.now();
        let mut gone: Vec<Entry> = Vec::new();
        let mut to_seal: Vec<(usize, Entry)> = Vec::new();
        let mut nudge = false;
        {
            let mut inner = self.slots();
            inner.temporary_ms = u64::from(settings.temporary_minutes) * 60_000;
            inner.labels = crate::rack_queue::labels_of(settings);
            let temporary_ms = inner.temporary_ms;
            for (i, slot) in inner.slots.iter_mut().enumerate() {
                let n = u8::try_from(i + 1).unwrap_or(u8::MAX);
                let kind = settings.kind_for(n);
                let looping = settings.loops_for(n);
                if kind != slot.kind || looping != slot.looping {
                    // «أوقف التكرار», or another kind: the queue goes on from
                    // the item it was on, nothing of it lost (3.2).
                    gone.extend(slot.settle());
                    slot.looping = looping;
                    if kind == slot.kind && !memory_only(kind) {
                        dirty = true;
                    }
                }
                if kind == slot.kind {
                    continue;
                }
                let was = slot.kind;
                slot.kind = kind;
                match (was, kind) {
                    (RackKind::Temporary | RackKind::TemporaryQueue, _) => {
                        gone.extend(slot.items.drain(..));
                        slot.expires_at = None;
                    }
                    // Unlocked, it is emptied: opening it would take the
                    // owner, and a settings change asks no one.
                    (RackKind::Locked, _) => {
                        slot.sealed = None;
                        dirty = true;
                    }
                    // Locked, what is on it is sealed (a queue's first
                    // alone), below and outside the lock.
                    (_, RackKind::Locked) => {
                        let mut items = slot.items.drain(..);
                        if let Some(first) = items.next() {
                            to_seal.push((i, first));
                        }
                        gone.extend(items);
                        dirty = true;
                    }
                    (RackKind::Queue, RackKind::Normal) => {
                        gone.extend(slot.items.drain(1.min(slot.items.len())..));
                        dirty = true;
                    }
                    (_, RackKind::Temporary) => {
                        // A queue made temporary keeps its first alone (review ٩).
                        gone.extend(slot.items.drain(1.min(slot.items.len())..));
                        if !slot.items.is_empty() {
                            slot.expires_at = Some(now.saturating_add(temporary_ms));
                            nudge = true;
                            dirty = true;
                        }
                    }
                    // A temporary queue takes what was on the rack, and it
                    // leaves the disk; its time starts now (3.2).
                    (_, RackKind::TemporaryQueue) => {
                        if !slot.items.is_empty() {
                            slot.expires_at = Some(now.saturating_add(temporary_ms));
                            nudge = true;
                            dirty = true;
                        }
                    }
                    _ => dirty = true,
                }
            }
        }
        drop(gone);
        for (i, entry) in to_seal {
            match self.put_locked(i, entry.content) {
                Ok(()) | Err(LOCK_FAILED) => {}
                Err(code) => eprintln!("raff: a rack was locked with nothing to seal it: {code}"),
            }
        }
        let (past, persistent) = self.take_past(count);
        drop(past);
        if nudge {
            self.nudge();
        }
        if dirty || persistent {
            self.persist();
        }
    }

    /// Empties every temporary rack whose time has come; whether any went.
    pub fn expire_due(&self) -> bool {
        let now = self.now();
        let mut gone = Vec::new();
        {
            let mut inner = self.slots();
            for slot in inner.slots.iter_mut() {
                if slot.expires_at.is_some_and(|at| at <= now) {
                    slot.expires_at = None;
                    // Its undo memory with it (3.2).
                    gone.extend(slot.settle());
                    gone.extend(slot.items.drain(..));
                }
            }
        }
        let any = !gone.is_empty();
        drop(gone);
        any
    }

    /// The soonest end among the temporary racks that hold something.
    pub fn next_expiry(&self) -> Option<u64> {
        self.slots()
            .slots
            .iter()
            .filter(|slot| !slot.items.is_empty())
            .filter_map(|slot| slot.expires_at)
            .min()
    }

    /// The screen locked, the Mac slept or the user switched: every temporary
    /// rack is emptied. Whether any held something.
    pub fn wipe_temporary(&self) -> bool {
        let mut gone = Vec::new();
        {
            let mut inner = self.slots();
            for slot in inner.slots.iter_mut() {
                if memory_only(slot.kind) {
                    slot.expires_at = None;
                    // A temporary queue's undo memory with it (3.2).
                    gone.extend(slot.settle());
                    gone.extend(slot.items.drain(..));
                }
            }
        }
        let any = !gone.is_empty();
        drop(gone);
        any
    }

    /// A locked rack's sealed content, with its id.
    pub fn get_sealed(&self, n: u8) -> Option<(String, Sealed)> {
        let i = Self::index(n)?;
        self.slots().slots[i]
            .sealed
            .as_ref()
            .map(|e| (e.id.clone(), e.sealed.clone()))
    }

    /// Whether `sealed` could open here, decided without the Secure Enclave.
    pub fn sealed_state(&self, sealed: &Sealed) -> Result<(), LockError> {
        self.vault
            .as_ref()
            .ok_or(LockError::Unavailable)?
            .check(sealed)
    }

    /// Opens what a locked rack holds, asking the owner once per session.
    /// Waits for the answer: never on the main thread.
    pub fn open_sealed(&self, sealed: &Sealed) -> Result<Secret, LockError> {
        self.vault
            .as_ref()
            .ok_or(LockError::Unavailable)?
            .open(sealed)
    }

    /// Whether this Mac can hold a locked rack: the «مقفل» kind is offered
    /// only then.
    pub fn locked_available(&self) -> bool {
        self.vault.as_ref().is_some_and(|vault| vault.available())
    }

    /// The screen locked, the Mac is going to sleep, another user switched
    /// in, or the user is logging out (`rack_wipe.rs`).
    pub fn end_locked_session(&self) {
        if let Some(vault) = &self.vault {
            vault.end_session();
        }
    }

    /// «اطلب التأكيد قبل الفتح» changed: every locked rack that opens here
    /// moves to the other key, all or nothing. Off asks the owner once,
    /// always (ت١٢٩); a cancel changes nothing. On never asks. A rack locked
    /// on another Mac stays as it is: it opens nowhere here.
    pub fn set_locked_mode(&self, to: Mode) -> Result<(), LockError> {
        let switch = self.prepare_locked_mode(to)?;
        if let Err(err) = self.commit_locked_mode(switch) {
            eprintln!("raff: {err}");
        }
        Ok(())
    }

    /// The first half of a switch: the owner is asked when it needs them,
    /// and the items are sealed again under `to`'s key — in a `LockedSwitch`,
    /// not on the racks. Nothing changes until it is committed.
    pub fn prepare_locked_mode(&self, to: Mode) -> Result<LockedSwitch, LockError> {
        let vault = self.vault.as_ref().ok_or(LockError::Unavailable)?;
        let movable = self.sealed_items(to);
        if to == Mode::Confirm && movable.is_empty() {
            // Nothing to move, and turning it on never asks: no key is made.
            return Ok(LockedSwitch {
                to,
                moved: Vec::new(),
            });
        }
        let items: Vec<Sealed> = movable.iter().map(|(_, _, s)| s.clone()).collect();
        let moved = vault.reseal(&items, to)?;
        Ok(LockedSwitch {
            to,
            moved: movable
                .into_iter()
                .zip(moved)
                .map(|((i, id, _), sealed)| (i, id, sealed))
                .collect(),
        })
    }

    /// The second half: new seals take `to`'s key, the moved items replace
    /// theirs if they are still on their racks, and the folder is written.
    /// What was put on a locked rack meanwhile, under the old key, is moved
    /// too when the confirmation comes back on — that never asks (review ٥).
    pub fn commit_locked_mode(&self, switch: LockedSwitch) -> Result<(), String> {
        let Some(vault) = self.vault.as_ref() else {
            return Ok(());
        };
        vault.set_mode(switch.to);
        self.replace_sealed(switch.moved);
        if switch.to == Mode::Confirm {
            let late = self.sealed_items(Mode::Confirm);
            if !late.is_empty() {
                let items: Vec<Sealed> = late.iter().map(|(_, _, s)| s.clone()).collect();
                match vault.reseal(&items, Mode::Confirm) {
                    Ok(moved) => self.replace_sealed(
                        late.into_iter()
                            .zip(moved)
                            .map(|((i, id, _), sealed)| (i, id, sealed))
                            .collect(),
                    ),
                    Err(err) => {
                        eprintln!("raff: a locked rack stayed under the silent key: {err}")
                    }
                }
            }
        }
        // A held launch writes nothing (review of RA-017): the racks stay on
        // disk as they were, which is not kept.
        if lock(&self.disk).held {
            return Err("the racks' folder is not written this launch".into());
        }
        self.write_now()
    }

    /// The locked racks' items that open here and are not under `to`'s key.
    fn sealed_items(&self, to: Mode) -> Vec<(usize, String, Sealed)> {
        let held: Vec<(usize, String, Sealed)> = self
            .slots()
            .slots
            .iter()
            .enumerate()
            .filter_map(|(i, slot)| {
                slot.sealed
                    .as_ref()
                    .filter(|e| e.sealed.mode != to)
                    .map(|e| (i, e.id.clone(), e.sealed.clone()))
            })
            .collect();
        held.into_iter()
            .filter(|(_, _, sealed)| self.sealed_state(sealed).is_ok())
            .collect()
    }

    /// Puts each moved item in place of the one it was, if that one is still
    /// on its rack.
    fn replace_sealed(&self, moved: Vec<(usize, String, Sealed)>) {
        let mut inner = self.slots();
        for (i, id, sealed) in moved {
            if let Some(entry) = inner.slots[i].sealed.as_mut().filter(|e| e.id == id) {
                entry.sealed = sealed;
            }
        }
    }

    /// Racks 1 to `count`, as a page sees them. A locked rack shows that it
    /// holds something, «••••», and whether it opens here — never a
    /// character of what it holds, nor where it came from.
    pub fn views(&self, count: u8) -> Vec<RackView> {
        let (mut views, sealed): (Vec<RackView>, Vec<Option<Sealed>>) = {
            let inner = self.slots();
            (1..=count.min(MAX_RACKS))
                .map(|n| {
                    let slot = &inner.slots[usize::from(n - 1)];
                    if slot.kind == RackKind::Locked {
                        let (name, symbol) = label_at(&inner.labels, n);
                        let view = RackView {
                            n,
                            kind: slot.kind,
                            queued: usize::from(slot.sealed.is_some()),
                            expires_at: None,
                            seal_state: None,
                            name,
                            symbol,
                            looping: false,
                            position: None,
                            can_restore: false,
                            item: slot.sealed.as_ref().map(|e| RackItemView {
                                kind: ItemKind::Text,
                                text: LOCKED_GLIMPSE.into(),
                                source_app: String::new(),
                                placed_at: e.placed_at,
                                has_image: false,
                            }),
                        };
                        return (view, slot.sealed.as_ref().map(|e| e.sealed.clone()));
                    }
                    (self.plain_view(n, slot, label_at(&inner.labels, n)), None)
                })
                .unzip()
        };
        // Outside the racks' lock: the vault has its own.
        for (view, sealed) in views.iter_mut().zip(sealed) {
            if let Some(sealed) = sealed {
                // Only what raff knows is said: a failure to tell (this
                // Mac's id did not read) is not «another Mac» (review ٦).
                view.seal_state = Some(match self.sealed_state(&sealed) {
                    Ok(()) => "ok",
                    Err(LockError::Damaged) => "damaged",
                    Err(LockError::OtherDevice) => "otherDevice",
                    Err(_) => "unchecked",
                });
            }
        }
        views
    }

    fn plain_view(&self, n: u8, slot: &Slot, label: (Option<String>, Option<String>)) -> RackView {
        let (name, symbol) = label;
        RackView {
            n,
            kind: slot.kind,
            name,
            symbol,
            looping: slot.looping,
            position: (slot.looping && !slot.items.is_empty()).then_some(slot.cursor + 1),
            can_restore: slot.last_out.is_some() || slot.stepped,
            queued: slot.items.len(),
            expires_at: if slot.items.is_empty() {
                None
            } else {
                slot.expires_at
            },
            seal_state: None,
            item: slot.items.get(slot.cursor).map(|entry| RackItemView {
                kind: entry.content.kind,
                text: match entry.content.kind {
                    ItemKind::Image => crate::i18n::shown_image_label(&entry.content.text),
                    _ => preview(&entry.content.text),
                },
                source_app: crate::i18n::shown_source(
                    &entry.content.source_app,
                    &entry.content.source_app_bundle_id,
                ),
                placed_at: entry.content.placed_at,
                has_image: entry.content.png.is_some(),
            }),
        }
    }

    #[cfg(test)]
    fn set_temporary_ms(&self, ms: u64) {
        self.slots().temporary_ms = ms;
    }

    fn generation(&self) -> u64 {
        *lock(&self.signal.0)
    }

    /// Waits until `nudge` moves the count from `seen`, or `timeout` ends.
    fn wait_change(&self, seen: u64, timeout: Option<Duration>) {
        let deadline = timeout.map(|t| Instant::now() + t);
        let mut generation = lock(&self.signal.0);
        while *generation == seen {
            generation = match deadline {
                None => self
                    .signal
                    .1
                    .wait(generation)
                    .unwrap_or_else(|p| p.into_inner()),
                Some(deadline) => {
                    let left = deadline.saturating_duration_since(Instant::now());
                    if left.is_zero() {
                        return;
                    }
                    self.signal
                        .1
                        .wait_timeout(generation, left)
                        .unwrap_or_else(|p| p.into_inner())
                        .0
                }
            };
        }
    }
}

/// The temporary racks' timer: one thread that sleeps until the soonest end
/// (no polling) and is woken when one begins. `on_emptied` is told each time
/// something went. Returns once `stopped` is set and the store nudged.
pub fn run_expiry(store: &RackStore, stopped: &AtomicBool, on_emptied: &dyn Fn()) {
    loop {
        let seen = store.generation();
        if stopped.load(Ordering::SeqCst) {
            return;
        }
        if store.expire_due() {
            on_emptied();
        }
        let wait = store
            .next_expiry()
            .map(|at| Duration::from_millis(at.saturating_sub(store.now())));
        store.wait_change(seen, wait);
    }
}

/// Starts the temporary racks' timer, once, at launch.
pub fn start_expiry(app: &AppHandle) {
    use tauri::Manager;
    let app = app.clone();
    let spawned = std::thread::Builder::new()
        .name("rack-expiry".into())
        .spawn(move || {
            let state = app.state::<AppState>();
            run_expiry(&state.racks, &AtomicBool::new(false), &|| {
                let _ = app.emit("raff://changed", ());
            });
        });
    if let Err(err) = spawned {
        eprintln!("raff: no thread for the temporary racks' timer: {err}");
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
        locked_available: state.racks.locked_available(),
    })
}

/// The longest secret the field takes: what a capture keeps of a text.
const SECRET_MAX_CHARS: usize = crate::macos::MAX_TEXT_CHARS;

/// A locked rack's code for a page, for an error from the vault.
fn locked_code(err: &LockError) -> &'static str {
    match err {
        LockError::Cancelled | LockError::NeedsConfirmation => LOCK_CANCELLED,
        LockError::NotConfirmed => LOCK_NOT_CONFIRMED,
        LockError::Unavailable => LOCKED_UNAVAILABLE,
        LockError::OtherDevice => LOCKED_ELSEWHERE,
        LockError::Damaged => LOCKED_DAMAGED,
        LockError::KeyUnusable | LockError::Bridge { .. } => LOCK_FAILED,
    }
}

/// The secret field on a locked rack's card in «الرفوف» (المرحلة ١٣ب): what
/// is typed or pasted there is sealed onto rack `n` and is never kept as
/// text — the text the page sent is wiped once sealed. Never asks. Off the
/// main thread: the keys may be made the first time, and the folder is written.
#[tauri::command(async)]
pub fn seal_onto_rack(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    n: u8,
    text: String,
) -> Result<(), String> {
    crate::access::require(&window, "seal_onto_rack")?;
    // Wiped however this ends, refused or sealed.
    let mut text = WipedText(text);
    {
        let store = crate::lock_store(&state.store);
        let racks = &store.settings.racks;
        if !racks.enabled {
            return Err(RACKS_OFF.into());
        }
        if n == 0 || n > racks.count {
            return Err(NO_SUCH_RACK.into());
        }
    }
    if state.racks.kind_of(n) != RackKind::Locked {
        return Err(NOT_LOCKED.into());
    }
    if text.0.trim().is_empty() || text.0.chars().count() > SECRET_MAX_CHARS {
        return Err(SECRET_INVALID.into());
    }
    let content = RackContent {
        kind: ItemKind::Text,
        text: std::mem::take(&mut text.0),
        html: None,
        rtf: None,
        png: None,
        source_app: String::new(),
        source_app_bundle_id: String::new(),
        placed_at: crate::storage::now_ms(),
    };
    state.racks.put(n, content)?;
    let _ = app.emit("raff://changed", ());
    Ok(())
}

/// The secret field's text on its way in, overwritten when it goes.
struct WipedText(String);

impl Drop for WipedText {
    fn drop(&mut self) {
        // SAFETY: zero bytes are valid UTF-8, and the string is not read again.
        unsafe { zero(self.0.as_bytes_mut()) };
    }
}

/// «اطلب التأكيد قبل الفتح» (ت١٢٩), on its own path: turning it off asks the
/// owner once — even with nothing locked — and a cancel leaves it on and
/// every locked rack as it was. Turning it on never asks. Saved only once
/// the locked racks moved. Off the main thread: the dialog waits for the owner.
#[tauri::command(async)]
pub fn set_locked_confirm(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
    on: bool,
) -> Result<(), String> {
    crate::access::require(&window, "set_locked_confirm")?;
    let current = crate::lock_store(&state.store)
        .settings
        .racks
        .locked_confirm;
    if current == on {
        return Ok(());
    }
    // The store's lock is not held while the owner is asked. The racks move
    // only once the setting is saved: a save that fails keeps both as they
    // were (review ١).
    let to = if on { Mode::Confirm } else { Mode::Silent };
    let switch = state
        .racks
        .prepare_locked_mode(to)
        .map_err(|err| locked_code(&err).to_string())?;
    keep_locked_confirm(
        on,
        || state.racks.commit_locked_mode(switch),
        || {
            let mut store = crate::lock_store(&state.store);
            let mut settings = store.settings.clone();
            settings.racks.locked_confirm = on;
            store.update_settings_persisted(settings)
        },
    )
    .map_err(|detail| crate::commands::save_failed_code(&detail))?;
    let _ = app.emit("raff://changed", ());
    Ok(())
}

/// The order «اطلب التأكيد قبل الفتح» is kept in (RA-017). Turned on, the
/// racks move to the confirm key and are written first, and the setting is
/// saved only once they are. Turned off, the setting is saved first. Either
/// way a write that fails leaves the owner asked: never the setting saying
/// «اطلب» over racks that open without asking.
fn keep_locked_confirm(
    on: bool,
    commit: impl FnOnce() -> Result<(), String>,
    save: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    if on {
        commit()?;
        save()
    } else {
        save()?;
        if let Err(err) = commit() {
            eprintln!("raff: the locked racks stay under the confirm key on disk: {err}");
        }
        Ok(())
    }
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
        // Kept in memory alone by its app's policy (4.1): never on a rack
        // that is written to disk.
        if item.memory_only && !crate::capture_policy::rack_takes_memory(racks.kind_for(n)) {
            return Err(crate::capture_policy::MEMORY_ONLY_RACK.into());
        }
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

/// «أفرغ»: empties rack `n`. Off the main thread: the folder is written
/// (review ٧).
#[tauri::command(async)]
pub fn clear_rack(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, AppState>,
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
            locked_available: false,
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
        let mut rack_keys: Vec<_> = json["racks"][0]
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect();
        rack_keys.sort();
        // Its name and a queue's state beside them (3.2): words the user
        // chose, never more of what it holds.
        assert_eq!(
            rack_keys,
            [
                "canRestore",
                "expiresAt",
                "item",
                "kind",
                "looping",
                "n",
                "name",
                "position",
                "queued",
                "sealState",
                "symbol"
            ]
        );
        assert!(json["racks"][0]["sealState"].is_null(), "not a locked rack");
        assert_eq!(json["racks"][0]["kind"], "normal");
        assert_eq!(json["racks"][0]["queued"], 1);
        assert!(json["racks"][0]["expiresAt"].is_null());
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
        // The disk is `rack_disk`'s alone; this file only asks it to write
        // what `write_now` (behind `persist`) hands it, which leaves the
        // temporary racks out.
        for disk in ["fs::write", "save_json", "File::create", "racks.json"] {
            assert!(!production.contains(disk), "{disk}");
        }
        let persist = &production[production.find("fn write_now(").unwrap()..];
        let persist = &persist[..persist.find("\n    }\n").unwrap()];
        assert!(
            persist.contains("!memory_only(slot.kind)"),
            "never the temporary"
        );
        assert!(
            persist.contains("if !disk.enabled"),
            "never with the option on"
        );
        // The store's lock is let go before the racks' is taken.
        let body = &production[production.find("pub fn put_on_rack(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let store = body.find("lock_store").unwrap();
        // The block that took it ends before the racks' lock is taken.
        let released = store + body[store..].find("};").unwrap();
        assert!(released < body.find("state.racks.put").unwrap());
        assert_eq!(body.matches("lock_store").count(), 1);
    }

    // ─── المرحلة ١٣: disk, queue, temporary ───────────────────────────────

    fn tmp() -> PathBuf {
        let dir = std::env::temp_dir().join(format!("raff-racks-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn kinds(kinds: &[RackKind]) -> RackSettings {
        RackSettings {
            kinds: kinds.to_vec(),
            ..RackSettings::default()
        }
    }

    fn picture(label: &str, bytes: &[u8]) -> RackContent {
        RackContent::from_item(&row(ItemKind::Image, label), Some(bytes.to_vec()), 9)
    }

    fn files_of(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir.join("racks"))
            .map(|d| {
                d.flatten()
                    .map(|e| e.file_name().to_string_lossy().into_owned())
                    .collect()
            })
            .unwrap_or_default();
        names.sort();
        names
    }

    #[test]
    fn what_is_on_the_racks_is_kept_across_a_restart() {
        let dir = tmp();
        let settings = RackSettings::default();
        let racks = RackStore::open(&dir, &settings);
        let mut item = row(ItemKind::Text, "نصّ باقٍ");
        item.html = Some("<b>x</b>".into());
        item.rtf = Some(base64::engine::general_purpose::STANDARD.encode(b"{\\rtf1}"));
        racks
            .put(1, RackContent::from_item(&item, None, 5))
            .unwrap();
        racks
            .put(2, picture("صورة 1×1", &[137, 80, 78, 71]))
            .unwrap();
        drop(racks);
        let back = RackStore::open(&dir, &settings);
        let first = back.get(1).unwrap();
        assert_eq!(first.text, "نصّ باقٍ");
        assert_eq!(first.html.as_deref(), Some("<b>x</b>"));
        assert_eq!(first.rtf.as_deref(), Some(&b"{\\rtf1}"[..]));
        assert_eq!(first.placed_at, 5);
        assert_eq!(first.source_app, "Notes");
        let second = back.get(2).unwrap();
        assert_eq!(second.png.as_deref(), Some(&[137u8, 80, 78, 71][..]));
        assert_eq!(second.kind, ItemKind::Image);
        // The picture is its own file; the index holds no bytes of it.
        let names = files_of(&dir);
        assert_eq!(names.len(), 2, "{names:?}");
        assert!(names.contains(&"racks.json".to_string()));
        assert!(names.iter().any(|n| n.ends_with(".png")));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_store_without_a_folder_writes_nothing() {
        let racks = RackStore::new();
        racks.put(1, content("x")).unwrap();
        racks.clear(1).unwrap();
        racks.keep(0);
        // No path to look in: the guard is that `persist` has no folder.
        assert!(lock(&racks.disk).dir.is_none());
    }

    #[test]
    fn emptying_a_rack_empties_the_disk_too_and_removes_its_picture() {
        let dir = tmp();
        let settings = RackSettings::default();
        let racks = RackStore::open(&dir, &settings);
        racks.put(1, picture("صورة", &[1, 2, 3])).unwrap();
        racks.put(2, content("باقٍ")).unwrap();
        assert!(files_of(&dir).iter().any(|n| n.ends_with(".png")));
        racks.clear(1).unwrap();
        assert!(
            !files_of(&dir).iter().any(|n| n.ends_with(".png")),
            "{:?}",
            files_of(&dir)
        );
        let back = RackStore::open(&dir, &settings);
        assert!(back.get(1).is_none());
        assert_eq!(back.get(2).unwrap().text, "باقٍ");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ت١١٦: racks past the count, or racks off, leave the disk as well.
    #[test]
    fn racks_past_the_count_leave_the_disk_too() {
        let dir = tmp();
        let settings = RackSettings::default();
        let racks = RackStore::open(&dir, &settings);
        racks.put(2, content("اثنان")).unwrap();
        let mut nine = settings.clone();
        nine.count = 9;
        racks.configure(&nine);
        racks.put(5, picture("صورة", &[7])).unwrap();
        racks.keep(3);
        let back = RackStore::open(&dir, &nine);
        assert!(back.get(5).is_none(), "rack 5 is gone from the disk");
        assert!(!files_of(&dir).iter().any(|n| n.ends_with(".png")));
        assert_eq!(back.get(2).unwrap().text, "اثنان");
        // Racks off: all of it.
        let mut off = settings.clone();
        off.enabled = false;
        back.configure(&off);
        assert!(RackStore::open(&dir, &settings).get(2).is_none());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn at_launch_an_item_past_the_count_is_not_loaded_and_the_strays_go() {
        let dir = tmp();
        let nine = RackSettings {
            count: 9,
            ..RackSettings::default()
        };
        let racks = RackStore::open(&dir, &nine);
        racks.put(2, content("اثنان")).unwrap();
        racks.put(7, content("سبعة")).unwrap();
        drop(racks);
        std::fs::write(dir.join("racks").join("stray.png"), b"x").unwrap();
        std::fs::write(dir.join("racks").join("racks.json.tmp"), b"x").unwrap();
        // `images/` beside it is none of the racks' business.
        std::fs::create_dir_all(dir.join("images")).unwrap();
        std::fs::write(dir.join("images").join("keep.png"), b"x").unwrap();
        let back = RackStore::open(&dir, &RackSettings::default());
        assert!(back.get(7).is_none());
        assert_eq!(back.get(2).unwrap().text, "اثنان");
        assert_eq!(files_of(&dir), ["racks.json"], "orphans swept");
        assert!(dir.join("images").join("keep.png").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review ٣ (المرحلة ١٣): a file that does not read is put aside whole —
    /// its pictures with it — never written over, and the racks start empty
    /// in a fresh folder.
    #[test]
    fn a_file_that_does_not_read_is_put_aside_with_its_pictures() {
        let dir = tmp();
        std::fs::create_dir_all(dir.join("racks")).unwrap();
        std::fs::write(dir.join("racks").join("racks.json"), b"{not json").unwrap();
        std::fs::write(dir.join("racks").join("0000.png"), b"x").unwrap();
        let racks = RackStore::open(&dir, &RackSettings::default());
        assert!(racks.views(3).iter().all(|v| v.item.is_none()));
        let aside: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with("racks-unreadable-"))
            .collect();
        assert_eq!(aside.len(), 1, "{aside:?}");
        let kept = dir.join(&aside[0]);
        assert_eq!(
            std::fs::read(kept.join("racks.json")).unwrap(),
            b"{not json"
        );
        assert!(kept.join("0000.png").exists(), "its picture kept with it");
        racks.put(1, content("جديد")).unwrap();
        assert_eq!(
            RackStore::open(&dir, &RackSettings::default())
                .get(1)
                .unwrap()
                .text,
            "جديد"
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review ٣: settings standing in for a file that did not read say three
    /// racks. The racks' folder is not cut to them, nor written this launch.
    #[test]
    fn recovered_settings_leave_the_folder_as_it_was() {
        let dir = tmp();
        let nine = RackSettings {
            count: 9,
            ..RackSettings::default()
        };
        let racks = RackStore::open(&dir, &nine);
        racks.put(7, content("سبعة")).unwrap();
        drop(racks);
        let before = std::fs::read(dir.join("racks").join("racks.json")).unwrap();
        let recovered = RackStore::open_with(&dir, &RackSettings::default(), true);
        recovered.put(1, content("واحد")).unwrap();
        assert_eq!(
            std::fs::read(dir.join("racks").join("racks.json")).unwrap(),
            before,
            "untouched"
        );
        assert_eq!(RackStore::open(&dir, &nine).get(7).unwrap().text, "سبعة");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review ٩: a queue made temporary keeps its first alone, as a queue
    /// made normal does.
    #[test]
    fn a_queue_made_temporary_keeps_its_first_alone() {
        let racks = RackStore::new();
        racks.configure(&kinds(&[RackKind::Queue]));
        for text in ["أ", "ب", "ج"] {
            racks.put(1, content(text)).unwrap();
        }
        racks.configure(&kinds(&[RackKind::Temporary]));
        assert_eq!(racks.queued(1), 1);
        assert_eq!(racks.get(1).unwrap().text, "أ");
    }

    /// Review ٣: the index reaches the device before it takes the old one's
    /// place, as `settings.json` does.
    #[test]
    fn the_index_is_flushed_before_it_replaces_the_old_one() {
        let src = include_str!("rack_disk.rs");
        let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
        let body = &production[production.find("fn write_atomic(").unwrap()..];
        let body = &body[..body.find("\n}\n").unwrap()];
        let synced = body.find("sync_all").expect("flushed");
        assert!(synced < body.find("fs::rename").unwrap(), "{body}");
    }

    #[test]
    fn an_id_that_could_name_another_file_is_not_followed() {
        let dir = tmp();
        std::fs::create_dir_all(dir.join("racks")).unwrap();
        std::fs::write(dir.join("outside.png"), b"OUTSIDE").unwrap();
        std::fs::write(
            dir.join("racks").join("racks.json"),
            r#"{"version":1,"racks":[{"n":1,"items":[{"id":"../outside","type":"image","text":"x","hasImage":true,"sourceApp":"a","sourceAppBundleId":"b","placedAt":1}]}]}"#,
        )
        .unwrap();
        let racks = RackStore::open(&dir, &RackSettings::default());
        assert!(racks.get(1).is_none());
        assert!(dir.join("outside.png").exists(), "and not removed either");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The files are written with the permissions `storage.rs` writes its own
    /// with: the same `fs::write` and rename, so the same mode.
    #[test]
    fn the_files_have_the_mode_the_stores_layers_have() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        let store = crate::storage::Store::load(dir.clone());
        store.save_settings();
        let racks = RackStore::open(&dir, &RackSettings::default());
        racks.put(1, picture("صورة", &[1])).unwrap();
        let mode = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        let reference = mode(dir.join("settings.json"));
        for name in files_of(&dir) {
            assert_eq!(mode(dir.join("racks").join(&name)), reference, "{name}");
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn with_the_clearing_option_on_nothing_is_written_and_the_folder_is_emptied() {
        let dir = tmp();
        let normal = RackSettings::default();
        let racks = RackStore::open(&dir, &normal);
        racks.put(1, content("كان")).unwrap();
        assert!(dir.join("racks").exists());
        let clearing = RackSettings {
            clear_on_restart: true,
            ..RackSettings::default()
        };
        // Turned on while running: the folder goes at once; memory stays.
        racks.configure(&clearing);
        assert!(!dir.join("racks").exists());
        assert_eq!(racks.get(1).unwrap().text, "كان");
        racks.put(2, picture("صورة", &[5])).unwrap();
        racks.put(1, content("بعدها")).unwrap();
        assert!(!dir.join("racks").exists(), "nothing written");
        // Turned off: what is in memory is kept from then on.
        racks.configure(&normal);
        assert_eq!(RackStore::open(&dir, &normal).get(1).unwrap().text, "بعدها");
        // At launch with it on: emptied, even when files are there.
        let back = RackStore::open(&dir, &clearing);
        assert!(back.views(3).iter().all(|v| v.item.is_none()));
        assert!(!dir.join("racks").exists());
        back.put(1, content("x")).unwrap();
        assert!(!dir.join("racks").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_queue_takes_copies_at_its_end_until_it_is_full() {
        let racks = RackStore::new();
        racks.configure(&kinds(&[RackKind::Queue]));
        for i in 0..MAX_QUEUE {
            racks.put(1, content(&format!("عنصر {i}"))).unwrap();
        }
        assert!(racks.is_full(1));
        assert_eq!(racks.put(1, content("زائد")), Err(QUEUE_FULL));
        assert_eq!(racks.queued(1), MAX_QUEUE);
        assert_eq!(racks.get(1).unwrap().text, "عنصر 0");
        let view = racks.views(1).remove(0);
        assert_eq!((view.kind, view.queued), (RackKind::Queue, MAX_QUEUE));
        assert_eq!(view.item.unwrap().text, "عنصر 0");
        assert!(!racks.is_full(2), "a normal rack is never full");
        racks.clear(1).unwrap();
        assert_eq!(racks.queued(1), 0, "«أفرغ» empties all of it");
    }

    #[test]
    fn a_queue_lets_go_of_its_first_only_if_it_is_still_the_first() {
        let racks = RackStore::new();
        racks.configure(&kinds(&[RackKind::Queue]));
        racks.put(1, content("أ")).unwrap();
        racks.put(1, content("ب")).unwrap();
        let (id, first) = racks.get_first(1).unwrap();
        assert_eq!(first.text, "أ");
        // A copy lands while the paste is in flight.
        racks.put(1, content("ج")).unwrap();
        assert_eq!(racks.finish_paste(1, &id), Some(2));
        assert_eq!(racks.get(1).unwrap().text, "ب");
        // The same id again: the first is no longer it.
        assert_eq!(racks.finish_paste(1, &id), Some(2));
        assert_eq!(racks.queued(1), 2);
        // A normal rack keeps what was pasted from it.
        racks.put(2, content("باقٍ")).unwrap();
        let (id2, _) = racks.get_first(2).unwrap();
        assert_eq!(racks.finish_paste(2, &id2), None);
        assert!(racks.holds(2));
    }

    #[test]
    fn a_queue_is_kept_on_disk_in_order() {
        let dir = tmp();
        let settings = kinds(&[RackKind::Queue]);
        let racks = RackStore::open(&dir, &settings);
        for word in ["أ", "ب", "ج"] {
            racks.put(1, content(word)).unwrap();
        }
        let (id, _) = racks.get_first(1).unwrap();
        racks.finish_paste(1, &id);
        let back = RackStore::open(&dir, &settings);
        assert_eq!(back.queued(1), 2);
        let order: Vec<String> = (0..2)
            .map(|_| {
                let (id, c) = back.get_first(1).unwrap();
                back.finish_paste(1, &id);
                c.text.clone()
            })
            .collect();
        assert_eq!(order, ["ب", "ج"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn changing_a_racks_kind_moves_what_is_on_it() {
        // Queue to normal: the first stays, the rest go.
        let dir = tmp();
        let queue = kinds(&[RackKind::Queue]);
        let racks = RackStore::open(&dir, &queue);
        for word in ["أ", "ب", "ج"] {
            racks.put(1, content(word)).unwrap();
        }
        racks.configure(&RackSettings::default());
        assert_eq!(racks.queued(1), 1);
        assert_eq!(racks.get(1).unwrap().text, "أ");
        assert_eq!(RackStore::open(&dir, &RackSettings::default()).queued(1), 1);
        // Normal to queue: it becomes the queue's first.
        racks.configure(&queue);
        racks.put(1, content("د")).unwrap();
        assert_eq!(racks.get(1).unwrap().text, "أ");
        assert_eq!(racks.queued(1), 2);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_temporary_rack_is_never_written_and_leaves_the_disk_when_a_rack_becomes_one() {
        let dir = tmp();
        let temp = kinds(&[RackKind::Normal, RackKind::Temporary]);
        let racks = RackStore::open(&dir, &RackSettings::default());
        racks.put(2, picture("صورة", &[4, 4])).unwrap();
        assert!(files_of(&dir).iter().any(|n| n.ends_with(".png")));
        // Normal to temporary: out of the disk, in memory, the clock started.
        racks.configure(&temp);
        assert!(!files_of(&dir).iter().any(|n| n.ends_with(".png")));
        assert!(racks.holds(2));
        assert!(racks.views(2)[1].expires_at.is_some());
        assert_eq!(racks.views(2)[1].kind, RackKind::Temporary);
        // Content put on it afterwards never reaches the disk.
        racks.put(2, content("TEMPORARY-SENTINEL")).unwrap();
        racks.put(1, content("عادي")).unwrap();
        for name in files_of(&dir) {
            let bytes = std::fs::read(dir.join("racks").join(name)).unwrap();
            assert!(!String::from_utf8_lossy(&bytes).contains("SENTINEL"));
        }
        let back = RackStore::open(&dir, &temp);
        assert!(back.get(2).is_none());
        assert_eq!(back.get(1).unwrap().text, "عادي");
        // Temporary to normal: emptied, not carried onto the disk.
        racks.configure(&RackSettings::default());
        assert!(!racks.holds(2));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_temporary_rack_empties_when_its_minutes_are_up() {
        let now = Arc::new(std::sync::atomic::AtomicU64::new(1_000_000));
        let clock = now.clone();
        let racks = RackStore::new().with_clock(Arc::new(move || clock.load(Ordering::SeqCst)));
        let settings = RackSettings {
            temporary_minutes: 10,
            ..kinds(&[RackKind::Normal, RackKind::Temporary])
        };
        racks.configure(&settings);
        assert_eq!(racks.next_expiry(), None, "empty: nothing to wait for");
        racks.put(2, content("مؤقّت")).unwrap();
        assert_eq!(racks.next_expiry(), Some(1_000_000 + 600_000));
        assert_eq!(racks.views(2)[1].expires_at, Some(1_600_000));
        now.store(1_599_999, Ordering::SeqCst);
        assert!(!racks.expire_due());
        assert!(racks.holds(2));
        now.store(1_600_000, Ordering::SeqCst);
        assert!(racks.expire_due());
        assert!(!racks.holds(2));
        assert!(!racks.expire_due(), "nothing more went");
        assert_eq!(racks.next_expiry(), None);
        // A new item starts its own ten minutes.
        racks.put(2, content("آخر")).unwrap();
        assert_eq!(racks.next_expiry(), Some(2_200_000));
        // Put again: the clock restarts from the new one.
        now.store(1_700_000, Ordering::SeqCst);
        racks.put(2, content("وآخر")).unwrap();
        assert_eq!(racks.next_expiry(), Some(2_300_000));
        // A normal rack never expires.
        racks.put(1, content("عادي")).unwrap();
        now.store(u64::MAX / 2, Ordering::SeqCst);
        assert!(racks.expire_due());
        assert!(racks.holds(1));
    }

    #[test]
    fn locking_sleeping_or_switching_empties_the_temporary_racks_alone() {
        let racks = RackStore::new();
        racks.configure(&kinds(&[
            RackKind::Normal,
            RackKind::Temporary,
            RackKind::Queue,
        ]));
        for n in 1..=3 {
            racks.put(n, content("x")).unwrap();
        }
        assert!(racks.wipe_temporary());
        assert!(racks.holds(1) && racks.holds(3));
        assert!(!racks.holds(2));
        assert!(!racks.wipe_temporary(), "nothing left to empty");
    }

    #[test]
    fn the_timer_thread_sleeps_until_the_soonest_end_and_is_woken_by_a_new_one() {
        let racks = Arc::new(RackStore::new());
        let settings = kinds(&[RackKind::Temporary]);
        racks.configure(&settings);
        racks.set_temporary_ms(150);
        let stopped = Arc::new(AtomicBool::new(false));
        let emptied = Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let thread = {
            let (racks, stopped, emptied) = (racks.clone(), stopped.clone(), emptied.clone());
            std::thread::spawn(move || {
                run_expiry(&racks, &stopped, &|| {
                    emptied.fetch_add(1, Ordering::SeqCst);
                })
            })
        };
        // The thread is already waiting with nothing to wait for; a put wakes it.
        std::thread::sleep(Duration::from_millis(50));
        racks.put(1, content("ينتهي")).unwrap();
        let started = Instant::now();
        while racks.holds(1) && started.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(!racks.holds(1), "emptied by the timer");
        assert!(started.elapsed() >= Duration::from_millis(100));
        let started = Instant::now();
        while emptied.load(Ordering::SeqCst) == 0 && started.elapsed() < Duration::from_secs(2) {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(
            emptied.load(Ordering::SeqCst),
            1,
            "and the windows told once"
        );
        stopped.store(true, Ordering::SeqCst);
        racks.nudge();
        thread.join().unwrap();
    }

    /// The disk lock orders the writes: whatever the threads do, the file ends
    /// as the memory ends.
    #[test]
    fn concurrent_writes_end_with_the_disk_as_the_memory() {
        let dir = tmp();
        let nine = RackSettings {
            count: 9,
            ..RackSettings::default()
        };
        let racks = Arc::new(RackStore::open(&dir, &nine));
        let threads: Vec<_> = (1..=8u8)
            .map(|n| {
                let racks = racks.clone();
                std::thread::spawn(move || {
                    for i in 0..15 {
                        racks.put(n, content(&format!("{n}-{i}"))).unwrap();
                        if i % 5 == 4 {
                            racks.clear(n).unwrap();
                        }
                    }
                    racks.put(n, content(&format!("{n}-last"))).unwrap();
                })
            })
            .collect();
        for t in threads {
            t.join().unwrap();
        }
        let back = RackStore::open(&dir, &nine);
        for n in 1..=8u8 {
            assert_eq!(back.get(n).unwrap().text, format!("{n}-last"), "{n}");
            assert_eq!(racks.get(n).unwrap().text, format!("{n}-last"));
        }
        let _ = std::fs::remove_dir_all(dir);
    }

    // ─── The locked rack (المرحلة ١٣ب) ───────────────────────────────────

    use crate::locked_rack::fake::FakeEnclave;
    use crate::locked_rack::{REASON_OPEN, REASON_TURN_OFF};
    use crate::rack_locked::testing::vault;

    const SENTINEL: &str = "RAFF-13B-STEP2-SENTINEL";

    fn locked_first() -> RackSettings {
        kinds(&[RackKind::Locked])
    }

    /// Everything under `racks/`, as bytes: no file there may hold the
    /// secret's text.
    fn nothing_on_disk_reads(dir: &Path, text: &str) -> bool {
        fn walk(path: &Path, text: &[u8]) -> bool {
            match std::fs::read_dir(path) {
                Ok(entries) => entries.flatten().all(|e| walk(&e.path(), text)),
                Err(_) => std::fs::read(path)
                    .map(|bytes| !bytes.windows(text.len()).any(|w| w == text))
                    .unwrap_or(true),
            }
        }
        walk(&dir.join("racks"), text.as_bytes())
    }

    fn opened(racks: &RackStore, n: u8) -> Option<String> {
        let (_, sealed) = racks.get_sealed(n)?;
        let secret = racks.open_sealed(&sealed).ok()?;
        RackContent::from_sealed_bytes(secret.as_bytes()).map(|c| c.text.clone())
    }

    #[test]
    fn a_locked_rack_keeps_its_content_sealed_on_disk_and_across_a_restart() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        assert!(
            fake.asked().is_empty(),
            "putting on a locked rack never asks"
        );
        assert!(racks.holds(1));
        assert!(
            racks.get(1).is_none(),
            "no plain copy of it leaves the store"
        );
        let view = &racks.views(1)[0];
        assert_eq!(view.kind, RackKind::Locked);
        assert_eq!(view.queued, 1);
        assert_eq!(view.item.as_ref().unwrap().text, LOCKED_GLIMPSE);
        assert_eq!(view.seal_state, Some("ok"));
        assert!(nothing_on_disk_reads(&dir, SENTINEL));
        assert!(dir.join("racks/locked/keys.json").exists());

        // Another launch, another vault over the same Mac.
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(opened(&back, 1).as_deref(), Some(SENTINEL));
        assert_eq!(opened(&back, 1).as_deref(), Some(SENTINEL));
        assert_eq!(fake.asked(), [REASON_OPEN], "once for the session");
        assert_eq!(fake.bad_blobs(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn locking_a_rack_seals_what_is_on_it_without_asking() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &RackSettings::default(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        assert!(
            !nothing_on_disk_reads(&dir, SENTINEL),
            "a normal rack is kept as it is"
        );
        racks.configure(&locked_first());
        assert!(racks.get(1).is_none());
        assert!(
            nothing_on_disk_reads(&dir, SENTINEL),
            "locked, it is sealed on disk"
        );
        assert!(fake.asked().is_empty());
        assert_eq!(opened(&racks, 1).as_deref(), Some(SENTINEL));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_locked_rack_made_another_kind_is_emptied() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        racks.configure(&RackSettings::default());
        assert!(!racks.holds(1));
        assert!(racks.get_sealed(1).is_none());
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert!(!back.holds(1), "nor on disk");
        assert!(fake.asked().is_empty(), "nothing was opened to empty it");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_copy_to_another_rack_keeps_the_locked_racks_keys() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        racks.put(2, content("عادي")).unwrap();
        racks.clear(3).unwrap();
        assert!(dir.join("racks/locked/keys.json").exists());
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(opened(&back, 1).as_deref(), Some(SENTINEL));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_keys_file_has_the_mode_the_stores_layers_have() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        let store = crate::storage::Store::load(dir.clone());
        store.save_settings();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        let mode = |p: PathBuf| std::fs::metadata(p).unwrap().permissions().mode() & 0o777;
        assert_eq!(
            mode(dir.join("racks/locked/keys.json")),
            mode(dir.join("settings.json"))
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn clearing_on_restart_takes_the_locked_rack_and_its_keys_too() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        let clearing = RackSettings {
            clear_on_restart: true,
            ..locked_first()
        };
        racks.configure(&clearing);
        assert!(!dir.join("racks").exists(), "the folder went, keys and all");
        racks.put(1, content("بعده")).unwrap();
        assert!(
            !dir.join("racks").exists(),
            "nothing is written while it is on"
        );
        let back = RackStore::open_full(&dir, &clearing, false, Some(vault(&fake)));
        assert!(!back.holds(1));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn turning_the_confirmation_off_asks_once_and_a_cancel_changes_nothing() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        fake.answer_next(Err(LockError::Cancelled));
        assert_eq!(
            racks.set_locked_mode(Mode::Silent),
            Err(LockError::Cancelled)
        );
        assert_eq!(racks.get_sealed(1).unwrap().1.mode, Mode::Confirm);
        assert_eq!(fake.asked(), [REASON_TURN_OFF]);

        assert_eq!(racks.set_locked_mode(Mode::Silent), Ok(()));
        assert_eq!(fake.asked(), [REASON_TURN_OFF, REASON_TURN_OFF]);
        assert_eq!(racks.get_sealed(1).unwrap().1.mode, Mode::Silent);
        // Off: it opens without asking, still sealed, and stays so after a restart.
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(back.get_sealed(1).unwrap().1.mode, Mode::Silent);
        assert_eq!(opened(&back, 1).as_deref(), Some(SENTINEL));
        assert_eq!(fake.asked().len(), 2, "a silent rack opens unasked");
        assert!(nothing_on_disk_reads(&dir, SENTINEL));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn turning_the_confirmation_off_with_nothing_locked_still_asks() {
        let fake = FakeEnclave::new();
        let racks = RackStore::new().with_vault(vault(&fake));
        assert_eq!(racks.set_locked_mode(Mode::Silent), Ok(()));
        assert_eq!(fake.asked(), [REASON_TURN_OFF]);
        // Back on: never asks.
        assert_eq!(racks.set_locked_mode(Mode::Confirm), Ok(()));
        assert_eq!(fake.asked(), [REASON_TURN_OFF]);
    }

    #[test]
    fn a_locked_rack_from_another_mac_says_so_and_can_be_emptied() {
        let dir = tmp();
        let other = FakeEnclave::another_mac();
        let there = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&other)));
        there.put(1, content(SENTINEL)).unwrap();

        let fake = FakeEnclave::new();
        let here = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(here.views(1)[0].seal_state, Some("otherDevice"));
        let (_, sealed) = here.get_sealed(1).unwrap();
        assert_eq!(
            here.open_sealed(&sealed).err(),
            Some(LockError::OtherDevice)
        );
        assert!(
            fake.calls().is_empty(),
            "nothing foreign reached the enclave"
        );
        assert!(fake.asked().is_empty());
        here.clear(1).unwrap();
        assert!(!here.holds(1));
        // Locking something new here makes keys of this Mac's own.
        here.put(1, content("هنا")).unwrap();
        assert_eq!(here.views(1)[0].seal_state, Some("ok"));
        assert_eq!(opened(&here, 1).as_deref(), Some("هنا"));
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn without_a_secure_enclave_a_locked_rack_takes_nothing() {
        let fake = FakeEnclave::unavailable();
        let racks = RackStore::new().with_vault(vault(&fake));
        racks.configure(&locked_first());
        assert_eq!(racks.put(1, content(SENTINEL)), Err(LOCKED_UNAVAILABLE));
        assert!(!racks.holds(1));
        // And none without a vault at all.
        let bare = RackStore::new();
        bare.configure(&locked_first());
        assert_eq!(bare.put(1, content(SENTINEL)), Err(LOCKED_UNAVAILABLE));
    }

    #[test]
    fn a_locked_rack_past_the_count_leaves_with_its_sealed_content() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let mut settings = kinds(&[RackKind::Normal, RackKind::Locked]);
        let racks = RackStore::open_full(&dir, &settings, false, Some(vault(&fake)));
        racks.put(2, content(SENTINEL)).unwrap();
        settings.count = 1;
        racks.configure(&settings);
        assert!(racks.get_sealed(2).is_none());
        settings.count = 3;
        let back = RackStore::open_full(&dir, &settings, false, Some(vault(&fake)));
        assert!(back.get_sealed(2).is_none(), "nor on disk");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn sealed_bytes_carry_every_representation_and_wipe_themselves() {
        let mut item = row(ItemKind::Text, SENTINEL);
        item.html = Some("<b>سرّ</b>".into());
        item.rtf = Some(base64::engine::general_purpose::STANDARD.encode(b"{\\rtf1}"));
        let content = RackContent::from_item(&item, None, 77);
        let bytes = content.to_sealed_bytes();
        let back = RackContent::from_sealed_bytes(&bytes).unwrap();
        assert_eq!(back.text, SENTINEL);
        assert_eq!(back.html.as_deref(), Some("<b>سرّ</b>"));
        assert_eq!(back.rtf.as_deref(), Some(&b"{\\rtf1}"[..]));
        assert_eq!(back.placed_at, 77);
        assert_eq!(back.source_app, "Notes");
        let picture = picture("صورة 1×1", &[9, 8, 7]);
        let back = RackContent::from_sealed_bytes(&picture.to_sealed_bytes()).unwrap();
        assert_eq!(back.png.as_deref(), Some(&[9u8, 8, 7][..]));
        assert_eq!(back.kind, ItemKind::Image);
        // Anything else does not read as content.
        for bad in [&b""[..], b"RFL", b"RFL1\x09", &bytes[..bytes.len() - 1]] {
            assert!(RackContent::from_sealed_bytes(bad).is_none());
        }
    }

    /// Review ١: the switch is asked for and prepared, then kept only once
    /// the setting is saved. One not kept leaves everything as it was.
    #[test]
    fn a_switch_prepared_and_not_kept_changes_nothing() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        let before = std::fs::read(dir.join("racks/racks.json")).unwrap();
        let switch = racks.prepare_locked_mode(Mode::Silent).unwrap();
        assert_eq!(fake.asked(), [REASON_TURN_OFF]);
        drop(switch);
        assert_eq!(racks.get_sealed(1).unwrap().1.mode, Mode::Confirm);
        assert_eq!(std::fs::read(dir.join("racks/racks.json")).unwrap(), before);
        // And the next seal is still under the confirm key.
        racks.put(1, content("بعده")).unwrap();
        assert_eq!(racks.get_sealed(1).unwrap().1.mode, Mode::Confirm);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review of RA-017: a launch that writes nothing to the racks' folder
    /// (settings that did not read, keys that would not move) keeps the
    /// racks silently sealed on disk; the setting is not saved over them.
    #[test]
    fn turning_the_confirmation_on_is_not_saved_in_a_held_launch() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let silent = RackSettings {
            locked_confirm: false,
            ..locked_first()
        };
        RackStore::open_full(&dir, &silent, false, Some(vault(&fake)))
            .put(1, content(SENTINEL))
            .unwrap();
        let held = RackStore::open_full(&dir, &silent, true, Some(vault(&fake)));
        let switch = held.prepare_locked_mode(Mode::Confirm).unwrap();
        let mut saved = false;
        let kept = keep_locked_confirm(
            true,
            || held.commit_locked_mode(switch),
            || {
                saved = true;
                Ok(())
            },
        );
        assert!(kept.is_err() && !saved, "{kept:?}");
        drop(held);
        let next = RackStore::open_full(&dir, &silent, false, Some(vault(&fake)));
        assert_eq!(next.get_sealed(1).map(|(_, s)| s.mode), Some(Mode::Silent));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// RA-017: «اطلب التأكيد قبل الفتح» turned on while the racks' folder
    /// will not take a write. The setting is not saved over racks still
    /// sealed silently on disk: the next launch opens them as the setting it
    /// finds says. Once the write goes through, both are kept.
    #[test]
    fn turning_the_confirmation_on_saves_it_only_once_the_racks_are_kept() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tmp();
        let fake = FakeEnclave::new();
        let silent = RackSettings {
            locked_confirm: false,
            ..locked_first()
        };
        let racks = RackStore::open_full(&dir, &silent, false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        let folder = dir.join("racks");
        let mode = |bits: u32| {
            std::fs::set_permissions(&folder, std::fs::Permissions::from_mode(bits)).unwrap();
        };
        let switch = racks.prepare_locked_mode(Mode::Confirm).unwrap();
        let mut saved = false;
        mode(0o555);
        let kept = keep_locked_confirm(
            true,
            || racks.commit_locked_mode(switch),
            || {
                saved = true;
                Ok(())
            },
        );
        mode(0o755);
        assert!(kept.is_err(), "the failed write is said");
        assert!(!saved, "and the setting not saved over it");
        let switch = racks.prepare_locked_mode(Mode::Confirm).unwrap();
        let kept = keep_locked_confirm(
            true,
            || racks.commit_locked_mode(switch),
            || {
                saved = true;
                Ok(())
            },
        );
        assert!(kept.is_ok() && saved);
        drop(racks);
        let next = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(next.get_sealed(1).map(|(_, s)| s.mode), Some(Mode::Confirm));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Review ٥: what is put on a locked rack while the confirmation is
    /// being turned back on ends under the confirm key too.
    #[test]
    fn an_item_put_while_turning_the_confirmation_on_is_moved_too() {
        let fake = FakeEnclave::new();
        let racks = RackStore::new().with_vault(vault(&fake));
        racks.configure(&kinds(&[RackKind::Locked, RackKind::Locked]));
        racks.set_locked_mode(Mode::Silent).unwrap();
        racks.put(1, content("أول")).unwrap();
        let switch = racks.prepare_locked_mode(Mode::Confirm).unwrap();
        racks.put(2, content("في أثنائه")).unwrap();
        assert_eq!(racks.get_sealed(2).unwrap().1.mode, Mode::Silent);
        racks.commit_locked_mode(switch).unwrap();
        assert_eq!(racks.get_sealed(1).unwrap().1.mode, Mode::Confirm);
        assert_eq!(racks.get_sealed(2).unwrap().1.mode, Mode::Confirm);
        assert_eq!(fake.asked(), [REASON_TURN_OFF], "turning on asked nothing");
    }

    /// RA-014: settings.json says «مقفل» while the index still holds rack 1
    /// as text (a quit between the settings' save and `configure`'s write,
    /// a held launch, a write that failed). The launch takes none of it, and
    /// writes none of it back.
    #[test]
    fn plain_text_on_disk_never_enters_a_rack_set_to_locked() {
        const PLAIN: &str = "RAFF-RA014-PLAIN-SENTINEL";
        let dir = tmp();
        let fake = FakeEnclave::new();
        let plain = RackStore::open(&dir, &RackSettings::default());
        plain.put(1, content(PLAIN)).unwrap();
        drop(plain);
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert!(!back.holds(1), "a locked rack holds nothing unsealed");
        assert!(back.views(1)[0].item.is_none());
        assert!(
            nothing_on_disk_reads(&dir, PLAIN),
            "the launch wrote the text again"
        );
        // «من مقفل إلى غيره يُفرَّغ» (ت١٣٩(٢)): nothing old comes back.
        back.configure(&RackSettings::default());
        assert_eq!(back.get(1).map(|c| c.text.clone()), None);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// RA-005: «أفرغ الرفوف عند إعادة التشغيل» promises nothing of the racks
    /// on disk — the folder put aside when its index did not read included,
    /// with the racks' text and the locked keys in it.
    #[test]
    fn clearing_on_restart_takes_the_folder_put_aside_too() {
        const PLAIN: &str = "RAFF-RA005-PLAIN-SENTINEL";
        let dir = tmp();
        let fake = FakeEnclave::new();
        let settings = kinds(&[RackKind::Normal, RackKind::Locked]);
        let racks = RackStore::open_full(&dir, &settings, false, Some(vault(&fake)));
        racks.put(1, content(PLAIN)).unwrap();
        racks.put(2, content(SENTINEL)).unwrap();
        drop(racks);
        let index = dir.join("racks/racks.json");
        let mut bytes = std::fs::read(&index).unwrap();
        bytes.extend_from_slice(b"\n}damaged");
        std::fs::write(&index, bytes).unwrap();
        let aside = |dir: &Path| -> Vec<String> {
            std::fs::read_dir(dir)
                .unwrap()
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .filter(|name| name.starts_with("racks-unreadable-"))
                .collect()
        };
        let launch = RackStore::open_full(&dir, &settings, false, Some(vault(&fake)));
        assert_eq!(aside(&dir).len(), 1, "put aside, whole");
        // Turned on in Settings: the folder put aside goes with the racks'.
        let clearing = RackSettings {
            clear_on_restart: true,
            ..settings.clone()
        };
        launch.configure(&clearing);
        assert!(aside(&dir).is_empty(), "{:?}", aside(&dir));
        // And at a launch with it on, one put aside meanwhile goes too.
        std::fs::create_dir_all(dir.join("racks-unreadable-1")).unwrap();
        std::fs::write(dir.join("racks-unreadable-1/racks.json"), PLAIN).unwrap();
        drop(RackStore::open_full(
            &dir,
            &clearing,
            false,
            Some(vault(&fake)),
        ));
        assert!(aside(&dir).is_empty(), "{:?}", aside(&dir));
        assert!(!dir.join("racks").exists());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// RA-016: keys.json is whole, and one read of it fails at a launch (an
    /// I/O error, a permission). It is never written over: put aside whole
    /// as `keys.json.unreadable-<ms>` before new keys are made, or — when it
    /// cannot even be moved — nothing is written that launch, and the next
    /// one opens rack 1 as before.
    #[test]
    fn a_keys_file_that_fails_to_read_once_is_never_written_over() {
        use std::os::unix::fs::PermissionsExt;
        let mode = |path: &Path, bits: u32| {
            std::fs::set_permissions(path, std::fs::Permissions::from_mode(bits)).unwrap();
        };
        let two = kinds(&[RackKind::Locked, RackKind::Locked]);
        // Moved aside.
        let dir = tmp();
        let fake = FakeEnclave::new();
        RackStore::open_full(&dir, &two, false, Some(vault(&fake)))
            .put(1, content(SENTINEL))
            .unwrap();
        let locked = dir.join("racks/locked");
        let keys = locked.join("keys.json");
        let original = std::fs::read(&keys).unwrap();
        mode(&keys, 0o000);
        let back = RackStore::open_full(&dir, &two, false, Some(vault(&fake)));
        back.put(2, content("الرفّ الثاني")).unwrap(); // the next lock
        drop(back);
        let aside: Vec<PathBuf> = std::fs::read_dir(&locked)
            .unwrap()
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .unwrap()
                    .to_string_lossy()
                    .starts_with("keys.json.unreadable-")
            })
            .collect();
        assert_eq!(aside.len(), 1, "{aside:?}");
        mode(&aside[0], 0o600);
        assert_eq!(std::fs::read(&aside[0]).unwrap(), original, "kept whole");
        let _ = std::fs::remove_dir_all(&dir);
        // Not even movable: nothing written that launch.
        let dir = tmp();
        RackStore::open_full(&dir, &two, false, Some(vault(&fake)))
            .put(1, content(SENTINEL))
            .unwrap();
        let locked = dir.join("racks/locked");
        let keys = locked.join("keys.json");
        let original = std::fs::read(&keys).unwrap();
        mode(&keys, 0o000);
        mode(&locked, 0o555);
        let back = RackStore::open_full(&dir, &two, false, Some(vault(&fake)));
        let _ = back.put(2, content("الرفّ الثاني"));
        drop(back);
        mode(&locked, 0o755);
        mode(&keys, 0o600);
        assert_eq!(std::fs::read(&keys).unwrap(), original, "not written over");
        let later = RackStore::open_full(&dir, &two, false, Some(vault(&fake)));
        assert_eq!(opened(&later, 1).as_deref(), Some(SENTINEL));
        assert_eq!(fake.bad_blobs(), 0);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A keys file that does not read: what was sealed says «جهاز آخر», and
    /// the next lock makes keys of this Mac's own.
    #[test]
    fn a_keys_file_that_does_not_read_reads_as_elsewhere_and_a_new_lock_works() {
        let dir = tmp();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        racks.put(1, content(SENTINEL)).unwrap();
        std::fs::write(dir.join("racks/locked/keys.json"), b"{not json").unwrap();
        let back = RackStore::open_full(&dir, &locked_first(), false, Some(vault(&fake)));
        assert_eq!(back.views(1)[0].seal_state, Some("otherDevice"));
        back.put(1, content("جديد")).unwrap();
        assert_eq!(back.views(1)[0].seal_state, Some("ok"));
        assert_eq!(opened(&back, 1).as_deref(), Some("جديد"));
        let _ = std::fs::remove_dir_all(dir);
    }

    /// RA-002: one field of `racks` in settings.json does not read, and the
    /// defaults stand in for all of them (`lenient_racks`). The launch must
    /// not cut the racks' folder to those defaults: the locked rack, the
    /// queue and rack 5 are there when the settings read again.
    #[test]
    fn racks_settings_that_do_not_read_leave_the_racks_folder_as_it_was() {
        for (field, broken) in [
            ("temporaryMinutes", serde_json::json!(0)),
            ("kinds", serde_json::json!(["pinned"])),
        ] {
            let dir = tmp();
            let fake = FakeEnclave::new();
            let mine = RackSettings {
                count: 5,
                ..kinds(&[RackKind::Locked, RackKind::Queue])
            };
            let racks = RackStore::open_full(&dir, &mine, false, Some(vault(&fake)));
            racks.put(1, content(SENTINEL)).unwrap();
            racks.put(2, content("أول الطابور")).unwrap();
            racks.put(2, content("ثاني الطابور")).unwrap();
            racks.put(5, content("الرفّ الخامس")).unwrap();
            drop(racks);
            let index = dir.join("racks/racks.json");
            let before = std::fs::read(&index).unwrap();
            let mut json = serde_json::to_value(crate::storage::Settings {
                racks: mine.clone(),
                ..Default::default()
            })
            .unwrap();
            json["racks"][field] = broken;
            std::fs::write(
                dir.join(crate::storage::SETTINGS_FILE),
                serde_json::to_vec(&json).unwrap(),
            )
            .unwrap();
            let store = crate::storage::Store::load(dir.clone());
            assert_eq!(store.settings.racks, RackSettings::default(), "{field}");
            assert!(store.unreadable_racks && !store.settings.settings_recovered);
            drop(RackStore::open_full(
                &dir,
                &store.settings.racks,
                store.racks_held_at_launch(),
                Some(vault(&fake)),
            ));
            assert!(
                std::fs::read(&index).unwrap() == before,
                "{field}: the index was cut"
            );
            // Review of RA-002: a save of another setting keeps the racks it
            // could not read as they were, so the next launch holds again.
            let mut store = store;
            store.set_launch_at_login_persisted(true).unwrap();
            let next = crate::storage::Store::load(dir.clone());
            assert!(
                next.racks_held_at_launch(),
                "{field}: held at the next launch too"
            );
            drop(RackStore::open_full(
                &dir,
                &next.settings.racks,
                next.racks_held_at_launch(),
                Some(vault(&fake)),
            ));
            assert!(
                std::fs::read(&index).unwrap() == before,
                "{field}: cut at the launch after a save"
            );
            // The racks set by the user replace it: the next launch is theirs.
            let mut set = next;
            let mut settings = set.settings.clone();
            settings.racks.count = 4;
            set.update_settings_persisted(settings).unwrap();
            assert!(
                !crate::storage::Store::load(dir.clone()).racks_held_at_launch(),
                "{field}: set here"
            );
            let again = RackStore::open_full(&dir, &mine, false, Some(vault(&fake)));
            assert!(again.holds(1), "{field}: the locked rack");
            assert_eq!(again.queued(2), 2, "{field}: the queue");
            assert!(again.holds(5), "{field}: rack 5");
            // 7.0.3's file has no `racks` at all: nothing to hold.
            json.as_object_mut().unwrap().remove("racks");
            std::fs::write(
                dir.join(crate::storage::SETTINGS_FILE),
                serde_json::to_vec(&json).unwrap(),
            )
            .unwrap();
            assert!(!crate::storage::Store::load(dir.clone()).racks_held_at_launch());
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}
