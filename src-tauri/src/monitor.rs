//! Clipboard capture: a background thread polls the pasteboard change count
//! every ~350ms (the standard macOS approach — there is no push notification).

use std::ops::ControlFlow;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use base64::Engine;
use tauri::{AppHandle, Emitter, Manager};

use crate::storage::{
    capture_and_persist, content_hash, detect_kind, CaptureResult, ItemKind, Store,
};
use crate::{macos, tray, AppState, Pause};

const POLL_MS: u64 = 350;
/// The least a capture looks back when asking who owned the clipboard. The
/// span it actually looks back over is the time since the last look (`Watch`),
/// which is never shorter than the sleep between two looks.
const SOURCE_WINDOW: Duration = Duration::from_millis(POLL_MS);
/// How long a poll waits for its look before leaving it to answer on a later
/// tick. Far above any read seen where macOS does not ask (0.3 ms for text,
/// tens of ms for a large picture), far below an alert waiting for the user
/// or an app that promised data and hung.
const LOOK_WAIT: Duration = Duration::from_millis(250);
/// Images declaring more pixels than this are refused before anything is
/// allocated for them. A full-screen Retina capture on a 6K display is ~20
/// megapixels, so this leaves a wide margin above any real screenshot while
/// stopping a crafted header from asking for gigabytes.
const MAX_IMAGE_PIXELS: u64 = 80_000_000;
/// The panel displays image previews at 64×40 logical pixels. Store at 2x
/// for Retina screens while preserving the source aspect ratio; `thumbnail`
/// fits inside this box and never crops.
const THUMB_MAX_W: u32 = 128;
const THUMB_MAX_H: u32 = 80;

pub fn start(app: AppHandle) {
    macos::start_activation_watch();
    start_signal_flusher(app.clone());
    start_retention_sweeper(app.clone());
    std::thread::spawn(move || {
        let mut watch = Watch::from(macos::change_count(), Instant::now());
        macos::keep_activations_since(watch.looked_at);
        let outcome = supervise(|| {
            std::thread::sleep(Duration::from_millis(POLL_MS));
            in_pool(|| poll_once(&app, &mut watch));
            ControlFlow::Continue(())
        });
        if outcome == Supervision::GaveUp {
            macos::stop_keeping_activations();
            let state = app.state::<AppState>();
            state.capture_alive.store(false, Ordering::SeqCst);
            // Say it where the user is looking, not only where they might go
            // looking: the settings row needs the window opened first.
            tray::note_capture_stopped();
            let _ = app.emit("raff://changed", ());
        }
    });
}

/// Runs one tick of the capture loop inside its own autorelease pool. The
/// loop's thread lives as long as رفّ, and what AppKit hands back autoreleased
/// from a pasteboard read would otherwise wait for the thread's implicit pool,
/// which drains only when the thread ends — never (018).
fn in_pool<R>(tick: impl FnOnce() -> R) -> R {
    objc2::rc::autoreleasepool(|_| tick())
}

/// How often the retention policy is re-applied while Raff is running.
///
/// Hourly is enough for a promise measured in days, and it is the only cost a
/// machine sitting idle pays: an age limit cannot ride on captures, because
/// the case it exists for is a sensitive copy followed by nobody touching the
/// clipboard for a fortnight.
const RETENTION_SWEEP_MS: u64 = 60 * 60 * 1000;

/// Re-applies the retention policy on a timer, and tells the windows only
/// when a row went: an announcement makes a shown panel fetch and redraw
/// everything, which an hour with nothing past its limit does not need.
fn start_retention_sweeper(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(RETENTION_SWEEP_MS));
        let trimmed = crate::lock_store(&app.state::<AppState>().store).trim_history();
        if trimmed {
            let _ = app.emit("raff://changed", ());
        }
    });
}

/// How long coalesced learning counters wait for the user to pause. Long
/// enough that a run of pastes costs one write instead of one per paste, short
/// enough that quitting rarely drops any.
const SIGNAL_FLUSH_MS: u64 = 2_000;

/// Writes the learning counters that `paste` only marked, once they settle.
fn start_signal_flusher(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(Duration::from_millis(SIGNAL_FLUSH_MS));
        let writes = crate::lock_store(&app.state::<AppState>().store).stage_signal_flush();
        // Written with the store lock released, like every other layer write.
        for write in writes {
            if let Err(err) = write.commit() {
                eprintln!("raff: {err}");
            }
        }
    });
}

/// How many ticks may fail back to back before the loop gives up. One panic is
/// an incident worth riding out; a run of them means every tick will fail, and
/// spinning would only burn the battery and flood the log.
const MAX_CONSECUTIVE_PANICS: u32 = 3;

#[derive(PartialEq, Eq, Debug)]
enum Supervision {
    /// `tick` asked to stop.
    Finished,
    /// `tick` failed `MAX_CONSECUTIVE_PANICS` times in a row.
    GaveUp,
}

/// Runs `tick` until it stops or fails repeatedly, absorbing isolated panics.
///
/// Without this, a single panic — a poisoned lock, a decoder that trips over a
/// malformed image — ended the capture thread for the rest of the session with
/// nothing to show for it.
fn supervise(mut tick: impl FnMut() -> ControlFlow<()>) -> Supervision {
    let mut consecutive = 0u32;
    loop {
        match std::panic::catch_unwind(std::panic::AssertUnwindSafe(&mut tick)) {
            Ok(ControlFlow::Break(())) => return Supervision::Finished,
            Ok(ControlFlow::Continue(())) => consecutive = 0,
            Err(_) => {
                consecutive += 1;
                // The payload is deliberately not logged: nothing about a
                // capture, not even its shape, belongs in a log.
                eprintln!("raff: capture tick failed ({consecutive} in a row)");
                if consecutive >= MAX_CONSECUTIVE_PANICS {
                    eprintln!("raff: capture stopped");
                    return Supervision::GaveUp;
                }
            }
        }
    }
}

/// رفّ's own writes to the pasteboard, and the gate that keeps the capture
/// loop from seeing one half-done (F-OWNWRITE, audit 2026-10-21).
///
/// A write is `clearContents`, the representations, then recording the change
/// count the clear produced; a poll is reading the count, deciding whose
/// change it is, then reading the content. Unless one lock covers both, a poll
/// can land between the clear and the record and take رفّ's write for a new
/// copy — dropping a row's rich parts on «لصق كنص عادي», moving it to the top,
/// spending a pending «تجاهل النسخة التالية» — or a write can land between a
/// poll's check and its read, and رفّ's content is stored as the user's copy.
/// Narrowing either window only makes it rarer; holding the gate closes both.
///
/// Neither side waits on anything else while it holds the gate: the poll
/// reads the settings before it and stores after it, and every writer runs
/// off the main thread. The most a write waits is one pasteboard read, and
/// only when the two coincide — but that read lasts as long as macOS holds it
/// for the user's answer to its alert, or an app takes to deliver what it
/// promised (risk 1, `Looking`). The look keeps the gate all that time, since
/// AppKit must not see a write beside a read; a write waits it out.
pub struct OwnWrites(Mutex<Option<isize>>);

impl OwnWrites {
    pub const fn new() -> Self {
        Self(Mutex::new(None))
    }

    /// Runs `write` — which returns the change count its clear produced, or
    /// `None` when nothing was written — with the gate held, and records that
    /// count before any poll can look at the pasteboard again.
    pub fn write(&self, write: impl FnOnce() -> Option<isize>) -> Option<isize> {
        let mut record = self.hold();
        let count = write()?;
        *record = Some(count);
        Some(count)
    }

    /// A panic under the gate must not turn every later copy and poll into
    /// one: the record is a single count, valid or harmlessly stale.
    ///
    /// The rack engine holds it for a whole copy — snapshot, ⌘C, read,
    /// restore — and records the restore's count before letting go: a poll
    /// waits here meanwhile, then finds that count and reads nothing of what
    /// showed in between (§١٠). A restore's deadline only tries it
    /// (`try_hold`): it runs with the rack session locked, and a capture
    /// read may hold the gate for as long as an app takes to deliver.
    pub(crate) fn try_hold(&self) -> Option<MutexGuard<'_, Option<isize>>> {
        match self.0.try_lock() {
            Ok(held) => Some(held),
            Err(std::sync::TryLockError::Poisoned(poisoned)) => Some(poisoned.into_inner()),
            Err(std::sync::TryLockError::WouldBlock) => None,
        }
    }

    /// The gate, waited for.
    pub(crate) fn hold(&self) -> MutexGuard<'_, Option<isize>> {
        self.0
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// What a poll reads from a pasteboard: the system's, or a test's.
trait Pasteboard {
    fn change_count(&self) -> isize;
    /// What macOS will do with a read of the content (15.4+).
    fn access(&self) -> macos::PasteAccess;
    fn has_concealed_type(&self) -> bool;
    fn read_clip(&self) -> macos::RawClip;
}

struct SystemPasteboard;

impl Pasteboard for SystemPasteboard {
    fn change_count(&self) -> isize {
        macos::change_count()
    }
    fn access(&self) -> macos::PasteAccess {
        macos::paste_access()
    }
    fn has_concealed_type(&self) -> bool {
        macos::has_concealed_type()
    }
    fn read_clip(&self) -> macos::RawClip {
        macos::read_clip()
    }
}

/// «يحتاج إذن اللصق»: macOS asks before every read رفّ makes of what other
/// apps copy, or refuses them, so nothing copied is kept. Set and cleared from
/// what macOS answers, never from a read that came back empty.
struct PastePermission(AtomicBool);

impl PastePermission {
    const fn new() -> Self {
        Self(AtomicBool::new(false))
    }

    /// Notes what macOS last answered. True when that changes the state.
    fn note(&self, access: macos::PasteAccess) -> bool {
        let needed = access.withholds();
        self.0.swap(needed, Ordering::SeqCst) != needed
    }

    fn needed(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

static PASTE_PERMISSION: PastePermission = PastePermission::new();

/// «يحتاج إذن اللصق», for the panel's and Settings' payloads (المرحلة ٩).
pub fn paste_permission_needed() -> bool {
    PASTE_PERMISSION.needed()
}

/// Asks macOS what it will do with a read, holding the gate like every other
/// touch of the pasteboard: AppKit does not take two threads at once.
fn ask_access(pb: &impl Pasteboard, own: &OwnWrites) -> macos::PasteAccess {
    let _gate = own.hold();
    pb.access()
}

/// Everything besides the pasteboard that decides a capture, gathered before
/// the gate is taken so that nothing under it waits on the store lock.
struct Rules {
    enabled: bool,
    respect_concealed: bool,
    /// «لا تحفظ ما يشبه مفتاحًا سريًا» (IMP-10).
    skip_secrets: bool,
    /// An excluded app was in front somewhere the copy could have happened.
    excluded: bool,
    /// An app kept in memory alone (4.1) was in front somewhere the copy
    /// could have happened: the copy is kept by that app's policy, whoever
    /// it is credited to. Judged over the same window as the exclusion.
    memory_app: Option<String>,
    source: macos::FrontApp,
}

/// The first app kept in memory alone that held the front anywhere in the
/// window the copy could have happened, as `window_has_excluded` looks.
pub(crate) fn memory_app_in_window(
    log: &[macos::Activation],
    memory_apps: &[String],
    front_now: &str,
    at: Instant,
    window: Duration,
) -> Option<String> {
    memory_apps
        .iter()
        .find(|id| {
            id.as_str() == front_now
                || macos::window_has_excluded(log, std::slice::from_ref(*id), at, window)
        })
        .cloned()
}

impl Rules {
    fn now(store: &Mutex<Store>, detected_at: Instant, window: Duration) -> Self {
        let (enabled, respect_concealed, skip_secrets, excluded_apps, memory_apps) = {
            let store = crate::lock_store(store);
            (
                store.settings.capture_enabled,
                store.settings.respect_concealed,
                store.settings.skip_secrets,
                // The excluded apps, and those whose policy refuses capture (4.1).
                crate::capture_policy::blocked_apps(&store.settings),
                crate::capture_policy::memory_apps(&store.settings),
            )
        };
        // Exclusion is decided before the pasteboard is read, and over the
        // whole window the copy could have happened in — not just over
        // whoever is frontmost by the time the poll runs.
        let activations = macos::activation_snapshot();
        let front_now = macos::frontmost_app();
        let excluded = excluded_apps.contains(&front_now.bundle_id)
            || macos::window_has_excluded(&activations, &excluded_apps, detected_at, window);
        let memory_app = memory_app_in_window(
            &activations,
            &memory_apps,
            &front_now.bundle_id,
            detected_at,
            window,
        );
        let source = macos::front_at(&activations, detected_at, window).unwrap_or(front_now);
        Rules {
            enabled,
            respect_concealed,
            skip_secrets,
            excluded,
            memory_app,
            source,
        }
    }
}

/// What one look at the pasteboard found.
enum Look {
    /// رفّ's own write.
    Own,
    /// Not read: paused or skipped, capture off, an excluded app, or content
    /// an app marked secret.
    Skipped,
    /// The pasteboard moved on between the count this look decided on and the
    /// read. What it holds now was never checked, so it is left to the next
    /// poll, which starts from the new count.
    Moved,
    /// Not read: macOS asks before every read, or refuses them
    /// (`PasteAccess::withholds`). Seen, like a skip, and the permission
    /// state says why nothing was kept. Not left for later either: the
    /// exclusions were judged for the moment it was copied, and by the time
    /// the user has allowed رفّ another app may be in front.
    Withheld,
    Read(ClipReading),
}

/// What one look found, and what it learned on the way.
struct Looked {
    found: Look,
    /// A pause ended here.
    pause_ended: bool,
    /// The change count the loop settles on.
    last: isize,
    /// What macOS answered about reading, when the look got as far as asking.
    access: Option<macos::PasteAccess>,
}

/// A look handed to a thread of its own (risk 1, REPORT §١١). A read macOS
/// holds until the user answers its alert — or one an app promised and never
/// delivers — then leaves the capture loop free instead of stuck in it.
///
/// The look keeps the gate the whole time, so nothing touches the pasteboard
/// beside it; the loop waits for it a while, and on each later tick takes its
/// answer if it has come, looking at nothing else meanwhile. A read still
/// under way is never an empty clipboard: what it finds is kept when it comes.
struct Looking<T = Looked> {
    answer: mpsc::Receiver<T>,
    worker: std::thread::JoinHandle<()>,
    started: Instant,
    /// Whether the log has been told this look is overdue.
    told: bool,
}

enum Waited<T = Looked> {
    Done(T),
    Reading(Looking<T>),
}

/// How long a look may read before the log says capture is waiting on it.
/// Nothing about the copy is said, only that one read has not come back.
const LOOK_OVERDUE: Duration = Duration::from_secs(30);

impl<T: Send + 'static> Looking<T> {
    fn start(look: impl FnOnce() -> T + Send + 'static) -> Self {
        let (tell, answer) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            // Its own pool, as the loop's ticks have: what a read autoreleases
            // is freed when the look ends, not when the thread does (018).
            // The answer goes nowhere once the loop has given up; that is fine.
            let _ = tell.send(in_pool(look));
        });
        Self {
            answer,
            worker,
            started: Instant::now(),
            told: false,
        }
    }

    /// True once, the first time it is asked at `now` past `LOOK_OVERDUE`.
    fn overdue(&mut self, now: Instant) -> bool {
        let overdue = !self.told && now.saturating_duration_since(self.started) >= LOOK_OVERDUE;
        self.told |= overdue;
        overdue
    }

    /// Waits up to `limit` for the answer. A look that panicked panics here,
    /// on the loop's thread, where `supervise` counts it as it always has.
    fn wait(self, limit: Duration) -> Waited<T> {
        match self.answer.recv_timeout(limit) {
            Ok(looked) => Waited::Done(looked),
            Err(mpsc::RecvTimeoutError::Timeout) => Waited::Reading(self),
            Err(mpsc::RecvTimeoutError::Disconnected) => match self.worker.join() {
                Err(panic) => std::panic::resume_unwind(panic),
                Ok(()) => panic!("a look ended without an answer"),
            },
        }
    }
}

/// Where the poll loop left off: the change count it last settled on, when it
/// last read the count, and a look still reading, if one is.
struct Watch {
    last: isize,
    looked_at: Instant,
    looking: Option<Looking>,
}

impl Watch {
    fn from(count: isize, at: Instant) -> Self {
        Self {
            last: count,
            looked_at: at,
            looking: None,
        }
    }

    /// Takes in a look's answer: settles on its count, and notes what macOS
    /// said about reading. Returns what is left to act on, and whether the
    /// permission state changed.
    fn take_in(&mut self, looked: Looked, permission: &PastePermission) -> (Look, bool, bool) {
        self.last = looked.last;
        let permission_changed = looked.access.is_some_and(|access| permission.note(access));
        (looked.found, looked.pause_ended, permission_changed)
    }

    /// Takes one look at the count, read between `before` and `after`. When it
    /// moved, answers the span the change could have happened in: from the
    /// previous look to this one.
    ///
    /// The previous look is the right start, not a fixed interval back: the
    /// loop sleeps between looks, but the poll before that sleep can take far
    /// longer than one interval (a large image, a wait at the gate), and an
    /// excluded app in front during that time must still be found (007 ج1).
    /// The next span starts before this read, so nothing falls between two.
    fn notice(&mut self, count: isize, before: Instant, after: Instant) -> Option<Duration> {
        let since = after.saturating_duration_since(self.looked_at);
        self.looked_at = before;
        (count != self.last).then(|| since.max(SOURCE_WINDOW))
    }
}

/// One poll of the pasteboard. `watch` carries the change count across ticks.
fn poll_once(app: &AppHandle, watch: &mut Watch) {
    // A look an earlier tick left reading comes first. Until it answers,
    // nothing else touches the pasteboard.
    if let Some(looking) = watch.looking.take() {
        match looking.wait(Duration::ZERO) {
            Waited::Done(looked) => settle(app, watch, looked, true),
            Waited::Reading(mut looking) => {
                if looking.overdue(Instant::now()) {
                    eprintln!(
                        "raff: a clipboard read has not come back in 30 s; capture waits for it"
                    );
                }
                watch.looking = Some(looking);
                macos::keep_activations_since(watch.looked_at);
                return;
            }
        }
    }
    let before = Instant::now();
    let glance = macos::change_count();
    let detected_at = Instant::now();
    // The next window opens at this look, and however long this poll takes,
    // what happens from then on must stay in the activation log for it. Told
    // only once this window's rules hold their snapshot of the log: told
    // sooner, a window longer than the keep could lose its own start.
    let Some(window) = watch.notice(glance, before, detected_at) else {
        // Nothing new, but while macOS stands between رفّ and the clipboard
        // it is asked again, so the state clears as soon as macOS lets رفّ
        // read — not at the next copy. (System Settings may say the choice
        // holds only once رفّ is reopened, and offer to; then it clears at
        // the first poll after.)
        if PASTE_PERMISSION.needed() {
            let state = app.state::<AppState>();
            let access = ask_access(&SystemPasteboard, &state.own_writes);
            if PASTE_PERMISSION.note(access) {
                tray::note_paste_permission(PASTE_PERMISSION.needed());
                let _ = app.emit("raff://changed", ());
            }
        }
        macos::keep_activations_since(watch.looked_at);
        return;
    };
    let state = app.state::<AppState>();
    let rules = Rules::now(&state.store, detected_at, window);
    macos::keep_activations_since(watch.looked_at);
    // Seen from here, as it was when the poll read it itself: a look that
    // panics is not looked at again tick after tick until `supervise` gives
    // the loop up. Its answer settles the count it decided on.
    watch.last = glance;
    let looking = Looking::start({
        let app = app.clone();
        move || {
            let state = app.state::<AppState>();
            look(
                &SystemPasteboard,
                &state.own_writes,
                &state.pause,
                rules,
                glance,
            )
        }
    });
    match looking.wait(LOOK_WAIT) {
        Waited::Done(looked) => settle(app, watch, looked, false),
        Waited::Reading(looking) => watch.looking = Some(looking),
    }
}

/// Whether a copy a look read on an earlier tick may still be kept. The look
/// judged it by the settings and the pause as they were before its read; an
/// answer that came on a later tick — once the user replied to macOS's alert,
/// say — is kept only if capture is still on and no pause has begun since.
fn still_capturing(store: &Mutex<Store>, pause: &Mutex<Pause>) -> bool {
    let enabled = crate::lock_store(store).settings.capture_enabled;
    // A skip set meanwhile is for the copy after this one.
    let paused = crate::lock_pause(pause).holds_capture();
    enabled && !paused
}

/// Acts on what a look found, on the loop's thread: an ended pause, a change
/// in the permission state, and a copy to store. `late` when the look
/// answered on a tick after the one that started it.
fn settle(app: &AppHandle, watch: &mut Watch, looked: Looked, late: bool) {
    let (found, pause_ended, permission_changed) = watch.take_in(looked, &PASTE_PERMISSION);
    if pause_ended {
        tray::sync_paused();
        // The panel and Settings show the pause; tell them it ended.
        let _ = app.emit("raff://changed", ());
    }
    if permission_changed {
        // Nothing about a copy, only the state: the log says why captures
        // stopped or came back.
        if PASTE_PERMISSION.needed() {
            eprintln!("raff: macOS asks before Raff reads the clipboard — nothing is kept");
        } else {
            eprintln!("raff: macOS lets Raff read the clipboard again");
        }
        // The tooltip says it (ت٩٥).
        tray::note_paste_permission(PASTE_PERMISSION.needed());
        let _ = app.emit("raff://changed", ());
    }
    if let Look::Read(reading) = found {
        let state = app.state::<AppState>();
        if late && !still_capturing(&state.store, &state.pause) {
            return;
        }
        // Collected (06) as the capture decided it, before history merges
        // a repeat into an earlier row.
        let noted = collect_reading(&crate::collect::COLLECTION, &reading, &state.store);
        if capture_reading(&state.store, reading) {
            let _ = app.emit("raff://changed", ());
        }
        if let Some((text, kind, source, memory)) = noted {
            crate::collect::note_copy(app, &text, kind, &source, memory);
        }
    }
}

/// What of a reading a collection under way takes: its text, its kind and
/// its app. Nothing when none is under way, or the reading is unstable.
fn collect_reading(
    collection: &crate::collect::Collection,
    reading: &ClipReading,
    store: &Mutex<Store>,
) -> Option<(String, ItemKind, String, bool)> {
    if !collection.state().active || !reading.is_stable() {
        return None;
    }
    let text = reading
        .clip
        .text
        .as_deref()
        .filter(|t| !t.trim().is_empty())?;
    // Kept in memory alone, as the capture keeps it (4.1).
    let memory = reading.memory_app.is_some()
        || crate::capture_policy::in_memory(
            &crate::lock_store(store).settings,
            &reading.source.bundle_id,
        );
    Some((
        text.to_string(),
        detect_kind(text),
        reading.source.name.clone(),
        memory,
    ))
}

/// Looks at the pasteboard once, with the gate held from the change count to
/// the last byte read. `glance` is the count `rules` were gathered for.
fn look(
    pb: &impl Pasteboard,
    own: &OwnWrites,
    pause: &Mutex<Pause>,
    rules: Rules,
    glance: isize,
) -> Looked {
    let mut record = own.hold();
    let count = pb.change_count();
    let settled = |found, pause_ended, access| Looked {
        found,
        pause_ended,
        last: count,
        access,
    };
    // Spent either way. One slot is enough: a poll only ever sees the
    // pasteboard as it is now, so of two writes رفّ makes before one poll the
    // first is already gone; and a record older than the count is a write the
    // user's own copy replaced.
    if record.take() == Some(count) {
        return settled(Look::Own, false, None);
    }
    // Another app's copy landed after the rules were gathered: the front app
    // and the exclusions they hold may be about the change before it. The
    // next poll looks at it afresh, so it is not marked as seen.
    if count != glance {
        return Looked {
            last: glance,
            ..settled(Look::Moved, false, None)
        };
    }

    // Before the pasteboard is touched at all: a change skipped on purpose
    // must leave no trace of itself anywhere, not even its length.
    let (skip, pause_ended) = {
        let mut pause = crate::lock_pause(pause);
        let was_active = pause.is_active();
        let skip = pause.consume();
        (skip, was_active && !pause.is_active())
    };
    if skip || !rules.enabled || rules.excluded {
        return settled(Look::Skipped, pause_ended, None);
    }

    // Asked before a byte is read (risk 1, REPORT §١١). Where macOS asks at
    // every read, or refuses them all, nothing is read; the state says why.
    // Never asked yet, the read is made: it raises the alert, which is the
    // only way into the settings list where the user can allow رفّ for good.
    let access = pb.access();
    if access.withholds() {
        return settled(Look::Withheld, pause_ended, Some(access));
    }

    // Bracket the probe and the read: if the pasteboard changes in between,
    // what we hold mixes two clipboards and the concealed-type answer belongs
    // to the older one. And the bracket starts at the count the checks above
    // were made for.
    let before = pb.change_count();
    if before != count {
        return settled(Look::Moved, pause_ended, Some(access));
    }
    // Never store password-manager / auto-generated content.
    if rules.respect_concealed && pb.has_concealed_type() {
        return settled(Look::Skipped, pause_ended, Some(access));
    }
    let clip = pb.read_clip();
    let after = pb.change_count();
    // That first read raised the alert, and whatever the user answered,
    // macOS asks from now on — so Apple documents `.default`: the first alert
    // turns it into `.ask`. The state is said now, not at the next copy.
    let access = match access {
        macos::PasteAccess::NotAskedYet => pb.access(),
        known => known,
    };
    // IMP-10: shaped like a private key or a token, and asked not to keep
    // such things — read only to be told so, and dropped here, before the
    // store or any file sees it.
    if rules.skip_secrets
        && clip
            .text
            .as_deref()
            .is_some_and(crate::secrets::looks_like_secret)
    {
        return settled(Look::Skipped, pause_ended, Some(access));
    }
    let reading = ClipReading {
        before,
        after,
        clip,
        source: rules.source,
        memory_app: rules.memory_app,
    };
    settled(Look::Read(reading), pause_ended, Some(access))
}

/// A pasteboard read bracketed by change counts, plus the app credited with it.
struct ClipReading {
    before: isize,
    after: isize,
    clip: macos::RawClip,
    source: macos::FrontApp,
    /// An app kept in memory alone in the copy's window (4.1).
    memory_app: Option<String>,
}

impl ClipReading {
    /// False when the pasteboard changed while we were probing and reading it.
    /// Such a reading describes no single clipboard, and the checks that
    /// guarded it answered for content we no longer hold, so it is dropped —
    /// the next poll sees the new content from its own beginning.
    fn is_stable(&self) -> bool {
        self.before == self.after
    }
}

/// Stores a pasteboard reading. Returns true when the store changed.
fn capture_reading(store_lock: &Mutex<Store>, reading: ClipReading) -> bool {
    if !reading.is_stable() {
        return false;
    }
    let ClipReading {
        clip: raw,
        source: front,
        memory_app,
        ..
    } = reading;

    // Prefer text; fall back to image data.
    if let Some(text) = raw.text.filter(|t| !t.trim().is_empty()) {
        let rtf_b64 = raw
            .rtf
            .map(|r| base64::engine::general_purpose::STANDARD.encode(r));
        let kind = detect_kind(&text);
        // Applied and staged under one hold of the lock; the layer is then
        // written with the lock free, so opening the panel does not wait on it.
        return capture_and_persist(store_lock, |store| {
            // Kept by the policy of an app kept in memory alone, if one was
            // in the copy's window, whoever it is credited to.
            store.memory_for = memory_app;
            store.capture(
                kind,
                text,
                raw.html,
                rtf_b64,
                None,
                None,
                None,
                (front.name, front.bundle_id),
            )
        })
        .is_ok();
    }

    // A picture is only ever kept as a file: from an app kept in memory
    // alone it is not captured (4.1).
    if memory_app.is_some()
        || crate::capture_policy::in_memory(
            &crate::lock_store(store_lock).settings,
            &front.bundle_id,
        )
    {
        return false;
    }
    let Some((png, decoded)) = decode_capture(raw.png, raw.tiff) else {
        return false;
    };
    capture_image(store_lock, png, decoded, front, || {})
}

/// Stores a decoded picture. `between` runs after the files are written ahead
/// and before the capture is applied: nothing in production, a racing capture
/// in a test.
///
/// The picture and its thumbnail are written before the store is locked for
/// the capture (IMP-02 أ): a 5K screenshot held the lock 40–150 ms writing
/// them, and the panel opening meanwhile waited on it on the main thread. The
/// lock is taken briefly first to ask whether the picture is already stored;
/// under the lock for the capture that is asked again, since a delete or
/// another capture may have changed the answer meanwhile.
fn capture_image(
    store_lock: &Mutex<Store>,
    png: Vec<u8>,
    decoded: image::DynamicImage,
    front: macos::FrontApp,
    between: impl FnOnce(),
) -> bool {
    let hash = content_hash(&png);
    let (w, h) = (decoded.width(), decoded.height());
    let label = crate::i18n::image_label(w, h);

    let (dir, stored) = {
        let store = crate::lock_store(store_lock);
        let dir = store.images_dir();
        let stored = has_live_copy(&store, &dir, &hash);
        (dir, stored)
    };
    // Files written for this capture, to take back if it does not use them.
    let mut created: Vec<std::path::PathBuf> = Vec::new();
    let mut ahead = if stored {
        None
    } else {
        let Some(files) = write_image_files(&dir, &png, &decoded) else {
            return false;
        };
        created.extend(files.paths(&dir));
        Some(files)
    };
    between();

    let mut used = false;
    let persisted = capture_and_persist(store_lock, |store| {
        let files = if has_live_copy(store, &dir, &hash) {
            None
        } else if let Some(files) = ahead.take() {
            Some(files)
        } else {
            // The copy that made a write unnecessary went in between: the one
            // case written under the lock, as every capture used to be.
            let Some(files) = write_image_files(&dir, &png, &decoded) else {
                return CaptureResult::failed();
            };
            created.extend(files.paths(&dir));
            Some(files)
        };
        used = files.is_some();
        let (image_file, thumb_file) = files.map_or((None, None), |f| (Some(f.image), f.thumb));
        store.capture(
            ItemKind::Image,
            label,
            None,
            None,
            image_file,
            thumb_file,
            Some(hash),
            (front.name, front.bundle_id),
        )
    });

    // Taken back or never made, the capture names none of these files; one
    // that landed on a picture already stored never used them. (One that moved
    // to the other layer while its write was in flight is settled as `Ok`, and
    // keeps them.)
    if persisted.is_err() || !used {
        for file in created {
            let _ = std::fs::remove_file(file);
        }
    }
    persisted.is_ok()
}

/// Whether this picture is stored already, *and* its file is still there.
/// Asking the metadata alone let a row whose file had vanished swallow the
/// re-copy as a duplicate, so no replacement was ever written and the row
/// stayed broken for good — while copying it back out failed with «العنصر غير
/// موجود».
fn has_live_copy(store: &Store, dir: &std::path::Path, hash: &str) -> bool {
    store.pinned.iter().chain(store.history.iter()).any(|i| {
        i.kind == ItemKind::Image
            && i.hash.as_deref() == Some(hash)
            && i.image_file
                .as_deref()
                .and_then(|file| crate::storage::image_path(dir, file))
                .is_some_and(|path| path.exists())
    })
}

/// A picture's files, written and named.
struct ImageFiles {
    image: String,
    thumb: Option<String>,
}

impl ImageFiles {
    fn paths(&self, dir: &std::path::Path) -> Vec<std::path::PathBuf> {
        std::iter::once(&self.image)
            .chain(self.thumb.iter())
            .map(|name| dir.join(name))
            .collect()
    }
}

/// Writes the picture and its thumbnail under fresh names. `None` when the
/// picture itself could not be written; a thumbnail that fails is left out.
fn write_image_files(
    dir: &std::path::Path,
    png: &[u8],
    decoded: &image::DynamicImage,
) -> Option<ImageFiles> {
    let id_base = uuid::Uuid::new_v4().to_string();
    let image = format!("{id_base}.png");
    std::fs::write(dir.join(&image), png).ok()?;
    let thumb = write_thumbnail(dir, format!("{id_base}.thumb.png"), decoded);
    Some(ImageFiles { image, thumb })
}

/// The PNG bytes to store and the decoded image they came from.
///
/// PNG is preferred; a TIFF-only clipboard is decoded once and re-encoded, and
/// that same decode is handed back rather than decoding the PNG we just wrote —
/// the old path decoded the pixels twice for every TIFF capture.
pub(crate) fn decode_capture(
    png: Option<Vec<u8>>,
    tiff: Option<Vec<u8>>,
) -> Option<(Vec<u8>, image::DynamicImage)> {
    if let Some(png) = png {
        if !fits_pixel_budget(&png, image::ImageFormat::Png) {
            return None;
        }
        let decoded = image::load_from_memory_with_format(&png, image::ImageFormat::Png).ok()?;
        return Some((png, decoded));
    }

    let tiff = tiff?;
    if !fits_pixel_budget(&tiff, image::ImageFormat::Tiff) {
        return None;
    }
    let decoded = image::load_from_memory_with_format(&tiff, image::ImageFormat::Tiff).ok()?;
    let png = encode_png(&decoded)?;
    Some((png, decoded))
}

/// Whether the dimensions an image *declares* stay inside the budget.
///
/// This reads the header only. A buffer is sized from those declared
/// dimensions during decoding, so the answer has to come before the decoder is
/// handed the bytes — afterwards the allocation has already been attempted.
/// Bytes whose header cannot be read at all do not pass either.
fn fits_pixel_budget(bytes: &[u8], format: image::ImageFormat) -> bool {
    image::ImageReader::with_format(std::io::Cursor::new(bytes), format)
        .into_dimensions()
        .is_ok_and(|(w, h)| u64::from(w) * u64::from(h) <= MAX_IMAGE_PIXELS)
}

fn encode_png(img: &image::DynamicImage) -> Option<Vec<u8>> {
    let mut out = std::io::Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Png).ok()?;
    Some(out.into_inner())
}

/// Writes an aspect-preserving Retina thumbnail and returns its persisted
/// filename. A failed encode or write must not leave a dangling `thumbFile`
/// entry in history; `get_image` can then fall back to the original PNG.
fn write_thumbnail(
    dir: &std::path::Path,
    filename: String,
    decoded: &image::DynamicImage,
) -> Option<String> {
    let thumb = decoded.thumbnail(THUMB_MAX_W, THUMB_MAX_H);
    let bytes = encode_png(&thumb)?;
    std::fs::write(dir.join(&filename), bytes).ok()?;
    Some(filename)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::GenericImageView;

    #[test]
    fn one_panic_does_not_end_the_capture_loop() {
        let mut turns = 0;
        let outcome = supervise(|| {
            turns += 1;
            if turns == 2 {
                panic!("a lock this tick touched was poisoned");
            }
            if turns == 5 {
                return std::ops::ControlFlow::Break(());
            }
            std::ops::ControlFlow::Continue(())
        });

        assert_eq!(
            outcome,
            Supervision::Finished,
            "the loop was not given up on"
        );
        assert_eq!(turns, 5, "polling carried on across the panic");
    }

    #[test]
    fn a_run_of_panics_gives_the_loop_up() {
        let mut turns = 0;
        let outcome = supervise(|| -> std::ops::ControlFlow<()> {
            turns += 1;
            panic!("every tick fails now");
        });

        assert_eq!(outcome, Supervision::GaveUp);
        assert_eq!(
            turns, MAX_CONSECUTIVE_PANICS,
            "it stops rather than spinning on a tick that cannot succeed"
        );
    }

    // ── F-OWNWRITE: رفّ's own writes and the gate (audit 2026-10-21) ──────
    //
    // A pasteboard shared by two threads, with a hook that runs at the start
    // of a chosen change-count read: a write on another thread can be placed
    // exactly where the audit found the windows, instead of hoping a timer
    // lands there. With the gate, a write placed inside a poll — or a poll
    // inside a write — cannot proceed, so each test waits `BLOCKED_FOR` to
    // give it every chance to, then checks it did not.

    use std::sync::atomic::{AtomicBool, AtomicUsize};
    use std::sync::{mpsc, Arc};

    const BLOCKED_FOR: Duration = Duration::from_millis(300);

    #[derive(Default)]
    struct Board {
        count: isize,
        text: String,
        html: Option<String>,
    }

    type Hook = Box<dyn FnOnce() + Send>;

    #[derive(Default)]
    struct FakeBoard {
        board: Mutex<Board>,
        count_reads: AtomicUsize,
        clip_reads: AtomicUsize,
        hook: Mutex<Option<(usize, Hook)>>,
        /// What macOS answers about reading (risk 1).
        access: Mutex<macos::PasteAccess>,
        access_asks: AtomicUsize,
        /// A read that waits here until released: an alert left open.
        held_read: Mutex<Option<mpsc::Receiver<()>>>,
        /// Runs inside the next read: the user answering macOS's alert.
        on_read: Mutex<Option<Hook>>,
    }

    impl FakeBoard {
        fn new(count: isize, text: &str) -> Arc<Self> {
            let board = Self::default();
            *board.board.lock().unwrap() = Board {
                count,
                text: text.into(),
                html: None,
            };
            Arc::new(board)
        }

        /// What `macos::write_clip` does, by any app: clear (the count moves),
        /// set, and answer the count the clear produced.
        fn write(&self, text: &str, html: Option<&str>) -> isize {
            let mut board = self.board.lock().unwrap();
            board.count += 1;
            board.text = text.into();
            board.html = html.map(Into::into);
            board.count
        }

        /// Runs `f` at the start of the `n`th change-count read from now.
        fn at_count_read(&self, n: usize, f: impl FnOnce() + Send + 'static) {
            let due = self.count_reads.load(Ordering::SeqCst) + n;
            *self.hook.lock().unwrap() = Some((due, Box::new(f)));
        }

        fn answer(&self, access: macos::PasteAccess) {
            *self.access.lock().unwrap() = access;
        }

        /// Holds the next read until the returned sender is used (or dropped),
        /// or for `HELD_AT_MOST`, whichever comes first.
        fn hold_next_read(&self) -> mpsc::Sender<()> {
            let (release, held) = mpsc::channel();
            *self.held_read.lock().unwrap() = Some(held);
            release
        }
    }

    /// The longest a held read waits: long enough that a loop stuck in it is
    /// plain to see, short enough that a test of one still ends.
    const HELD_AT_MOST: Duration = Duration::from_secs(5);

    impl Pasteboard for FakeBoard {
        fn change_count(&self) -> isize {
            let n = self.count_reads.fetch_add(1, Ordering::SeqCst) + 1;
            let due = {
                let mut hook = self.hook.lock().unwrap();
                match &*hook {
                    Some((at, _)) if *at == n => hook.take().map(|(_, f)| f),
                    _ => None,
                }
            };
            if let Some(f) = due {
                f();
            }
            self.board.lock().unwrap().count
        }
        fn access(&self) -> macos::PasteAccess {
            self.access_asks.fetch_add(1, Ordering::SeqCst);
            *self.access.lock().unwrap()
        }
        fn has_concealed_type(&self) -> bool {
            false
        }
        fn read_clip(&self) -> macos::RawClip {
            self.clip_reads.fetch_add(1, Ordering::SeqCst);
            let held = self.held_read.lock().unwrap().take();
            if let Some(held) = held {
                let _ = held.recv_timeout(HELD_AT_MOST);
            }
            let answered = self.on_read.lock().unwrap().take();
            if let Some(answer) = answered {
                answer();
            }
            let board = self.board.lock().unwrap();
            macos::RawClip {
                text: Some(board.text.clone()),
                html: board.html.clone(),
                ..Default::default()
            }
        }
    }

    fn rules() -> Rules {
        Rules {
            enabled: true,
            respect_concealed: true,
            skip_secrets: false,
            excluded: false,
            memory_app: None,
            source: macos::FrontApp {
                name: "Safari".into(),
                bundle_id: "com.apple.Safari".into(),
                ..Default::default()
            },
        }
    }

    /// `poll_once` with the test's pasteboard: one look, then the store.
    fn poll(
        board: &FakeBoard,
        own: &OwnWrites,
        pause: &Mutex<Pause>,
        store: &Mutex<Store>,
        last: &mut isize,
    ) -> &'static str {
        let glance = board.change_count();
        if glance == *last {
            return "unchanged";
        }
        let looked = look(board, own, pause, rules(), glance);
        *last = looked.last;
        outcome(looked.found, store)
    }

    /// `poll_once` with its loop state, at a chosen instant: what it found,
    /// and the window its rules would have been gathered over.
    fn poll_at(
        board: &FakeBoard,
        own: &OwnWrites,
        pause: &Mutex<Pause>,
        store: &Mutex<Store>,
        watch: &mut Watch,
        at: Instant,
    ) -> (&'static str, Option<Duration>) {
        let glance = board.change_count();
        let Some(window) = watch.notice(glance, at, at) else {
            return ("unchanged", None);
        };
        let looked = look(board, own, pause, rules(), glance);
        watch.last = looked.last;
        (outcome(looked.found, store), Some(window))
    }

    /// One copy by `app`, looked at under the rules the settings give it
    /// (4.1): excluded by `blocked_apps`, collected as `settle` collects.
    fn copy_from(
        board: &FakeBoard,
        store: &Mutex<Store>,
        collection: &crate::collect::Collection,
        text: &str,
        app: (&str, &str),
    ) -> &'static str {
        let glance = board.write(text, None);
        let (enabled, blocked) = {
            let s = crate::lock_store(store);
            (
                s.settings.capture_enabled,
                crate::capture_policy::blocked_apps(&s.settings),
            )
        };
        let source = macos::FrontApp {
            name: app.0.into(),
            bundle_id: app.1.into(),
            ..Default::default()
        };
        let found = look(
            board,
            &OwnWrites::new(),
            &Mutex::new(Pause::Off),
            Rules {
                enabled,
                excluded: blocked.contains(&source.bundle_id),
                source,
                ..rules()
            },
            glance,
        )
        .found;
        if let Look::Read(reading) = &found {
            if let Some((text, kind, app, memory)) = collect_reading(collection, reading, store) {
                collection.offer(&text, kind, &app, memory);
            }
        }
        outcome(found, store)
    }

    const MAIL: (&str, &str) = ("Mail Example", "com.example.mail");
    const BROWSER: (&str, &str) = ("Browser Example", "com.example.browser");

    /// 22: after «استبعد هذا التطبيق», a copy from it then one from the
    /// browser — the browser's alone is new. Undo, and the app is captured
    /// again.
    #[test]
    fn an_excluded_app_then_the_browser_and_undo() {
        let board = FakeBoard::new(1, "");
        let (_dir, store) = empty_store();
        let none = crate::collect::Collection::new();
        crate::lock_store(&store)
            .settings
            .excluded_apps
            .push(MAIL.1.into());
        assert_eq!(
            copy_from(&board, &store, &none, "رسالة عمل", MAIL),
            "skipped"
        );
        assert_eq!(
            copy_from(&board, &store, &none, "رابط بحث", BROWSER),
            "captured"
        );
        let texts: Vec<_> = crate::lock_store(&store)
            .history
            .iter()
            .map(|i| i.text.clone())
            .collect();
        assert_eq!(texts, ["رابط بحث"]);
        crate::lock_store(&store)
            .settings
            .excluded_apps
            .retain(|id| id != MAIL.1);
        assert_eq!(
            copy_from(&board, &store, &none, "رسالة عمل", MAIL),
            "captured"
        );
    }

    /// 06: «أ، ب، أ» collects three pieces in order though history keeps two
    /// rows; capture turned off collects nothing, and an excluded app (by
    /// its policy) stays out.
    #[test]
    fn collecting_follows_the_capture_decision() {
        let board = FakeBoard::new(1, "");
        let (_dir, store) = empty_store();
        crate::lock_store(&store).settings.app_policies =
            crate::capture_policy::normalize(vec![crate::capture_policy::AppPolicy {
                bundle_id: MAIL.1.into(),
                capture: false,
                ..Default::default()
            }]);
        let c = crate::collect::Collection::new();
        c.start();
        copy_from(&board, &store, &c, "أ", BROWSER);
        copy_from(&board, &store, &c, "ب", BROWSER);
        copy_from(&board, &store, &c, "أ", BROWSER);
        assert_eq!(crate::lock_store(&store).history.len(), 2, "history merges");
        assert_eq!(copy_from(&board, &store, &c, "من البريد", MAIL), "skipped");
        crate::lock_store(&store).settings.capture_enabled = false;
        assert_eq!(
            copy_from(&board, &store, &c, "والالتقاط متوقف", BROWSER),
            "skipped"
        );
        crate::lock_store(&store).settings.capture_enabled = true;
        copy_from(&board, &store, &c, "د", BROWSER);
        let pieces = c.finish().unwrap();
        assert!(
            pieces.iter().all(|p| !p.memory),
            "none from an app kept in memory"
        );
        let texts: Vec<_> = pieces.into_iter().map(|p| p.text).collect();
        assert_eq!(texts, ["أ", "ب", "أ", "د"]);

        // From an app kept in memory alone, a piece says so: a temporary
        // queue alone takes it (4.1).
        crate::lock_store(&store).settings.app_policies =
            crate::capture_policy::normalize(vec![crate::capture_policy::AppPolicy {
                bundle_id: MAIL.1.into(),
                storage: crate::capture_policy::Storage::Memory,
                ..Default::default()
            }]);
        c.start();
        copy_from(&board, &store, &c, "من البريد", MAIL);
        copy_from(&board, &store, &c, "من المتصفح", BROWSER);
        let memory: Vec<_> = c.finish().unwrap().into_iter().map(|p| p.memory).collect();
        assert_eq!(memory, [true, false]);
    }

    /// 4.1 (review): from Safari to an app kept in memory alone, a copy made
    /// there inside the window is credited to Safari — and still kept in
    /// memory alone, by that app's policy, never written to history.json.
    #[test]
    fn a_memory_app_anywhere_in_the_window_keeps_the_copy_in_memory() {
        let t0 = Instant::now();
        let log = vec![
            front(t0, "com.apple.Safari"),
            front(t0 + MS(100), "com.example.messages"),
            front(t0 + MS(200), "com.apple.Safari"),
        ];
        let memory = vec!["com.example.messages".to_string()];
        let (at, window) = (t0 + MS(300), MS(350));
        assert_eq!(
            memory_app_in_window(&log, &memory, "com.apple.Safari", at, window).as_deref(),
            Some("com.example.messages")
        );
        assert_eq!(
            memory_app_in_window(&log[..1], &memory, "com.apple.Safari", at, window),
            None,
            "Safari alone: its own policy"
        );
        assert!(
            memory_app_in_window(&[], &memory, "com.example.messages", at, window).is_some(),
            "in front now"
        );

        let (dir, store) = empty_store();
        crate::lock_store(&store).settings.app_policies =
            crate::capture_policy::normalize(vec![crate::capture_policy::AppPolicy {
                bundle_id: "com.example.messages".into(),
                storage: crate::capture_policy::Storage::Memory,
                ..Default::default()
            }]);
        let reading = ClipReading {
            before: 1,
            after: 1,
            clip: macos::RawClip {
                text: Some("رسالة نُسبت إلى المتصفح".into()),
                ..Default::default()
            },
            source: macos::FrontApp {
                name: "Safari".into(),
                bundle_id: "com.apple.Safari".into(),
                ..Default::default()
            },
            memory_app: Some("com.example.messages".into()),
        };
        assert!(capture_reading(&store, reading));
        {
            let s = crate::lock_store(&store);
            assert!(s.history[0].memory_only);
            assert!(s.memory_for.is_none(), "taken by the capture");
        }
        let on_disk =
            std::fs::read_to_string(dir.join(crate::storage::HISTORY_FILE)).unwrap_or_default();
        assert!(!on_disk.contains("رسالة نُسبت إلى المتصفح"));
        assert!(!on_disk.contains("com.apple.Safari"));
    }

    /// 4.1: a picture from an app kept in memory alone is not captured — it
    /// would only ever be kept as a file.
    #[test]
    fn a_picture_from_a_memory_app_is_not_kept() {
        let (dir, store) = empty_store();
        crate::lock_store(&store).settings.app_policies =
            crate::capture_policy::normalize(vec![crate::capture_policy::AppPolicy {
                bundle_id: MAIL.1.into(),
                storage: crate::capture_policy::Storage::Memory,
                ..Default::default()
            }]);
        let png = {
            let mut bytes = Vec::new();
            image::DynamicImage::new_rgba8(4, 4)
                .write_to(
                    &mut std::io::Cursor::new(&mut bytes),
                    image::ImageFormat::Png,
                )
                .unwrap();
            bytes
        };
        let reading = ClipReading {
            before: 1,
            after: 1,
            clip: macos::RawClip {
                png: Some(png),
                ..Default::default()
            },
            memory_app: None,
            source: macos::FrontApp {
                name: MAIL.0.into(),
                bundle_id: MAIL.1.into(),
                ..Default::default()
            },
        };
        assert!(!capture_reading(&store, reading));
        assert!(crate::lock_store(&store).history.is_empty());
        assert!(
            !dir.join("images").exists()
                || std::fs::read_dir(dir.join("images"))
                    .unwrap()
                    .next()
                    .is_none()
        );
    }

    /// IMP-10: with «لا تحفظ ما يشبه مفتاحًا سريًا» on, a copy shaped like a
    /// secret is not stored; with it off (the default) it is, as before.
    #[test]
    fn a_secret_shaped_copy_is_skipped_only_when_asked() {
        let token = "ghp_0123456789abcdefABCDEF0123456789abcd";
        for (skip_secrets, expected) in [(true, "skipped"), (false, "captured")] {
            let board = FakeBoard::new(1, token);
            let own = OwnWrites::new();
            let pause = Mutex::new(Pause::Off);
            let (_dir, store) = empty_store();
            let glance = board.change_count();
            let found = look(
                &*board,
                &own,
                &pause,
                Rules {
                    skip_secrets,
                    ..rules()
                },
                glance,
            )
            .found;
            assert_eq!(
                outcome(found, &store),
                expected,
                "skip_secrets={skip_secrets}"
            );
            let held = crate::lock_store(&store).history.len();
            assert_eq!(held, usize::from(!skip_secrets));
        }
        // An ordinary copy is stored either way.
        let board = FakeBoard::new(1, "نص عادي");
        let (_dir, store) = empty_store();
        let glance = board.change_count();
        let found = look(
            &*board,
            &OwnWrites::new(),
            &Mutex::new(Pause::Off),
            Rules {
                skip_secrets: true,
                ..rules()
            },
            glance,
        )
        .found;
        assert_eq!(outcome(found, &store), "captured");
    }

    fn outcome(found: Look, store: &Mutex<Store>) -> &'static str {
        match found {
            Look::Own => "own",
            Look::Skipped => "skipped",
            Look::Moved => "moved",
            Look::Withheld => "withheld",
            Look::Read(reading) => {
                if capture_reading(store, reading) {
                    "captured"
                } else {
                    "not stored"
                }
            }
        }
    }

    /// One poll as a new install's loop makes it: capture on or off as the
    /// store says.
    fn poll_as_set(
        board: &FakeBoard,
        own: &OwnWrites,
        store: &Mutex<Store>,
        last: &mut isize,
    ) -> &'static str {
        let glance = board.change_count();
        if glance == *last {
            return "unchanged";
        }
        let rules = Rules {
            enabled: crate::lock_store(store).settings.capture_enabled,
            ..rules()
        };
        let looked = look(board, own, &Mutex::new(Pause::Off), rules, glance);
        *last = looked.last;
        outcome(looked.found, store)
    }

    /// «لا يحفظ رفّ شيئًا قبل موافقة صريحة»: a copy before the welcome and one
    /// during «جرّب بأمثلة», the app closed and opened again, leave the real
    /// history empty; after «ابدأ الحفظ» the next copy is the only one kept.
    #[test]
    fn a_new_install_keeps_only_what_is_copied_after_the_yes() {
        let dir = std::env::temp_dir().join(format!("raff-consent-{}", uuid::Uuid::new_v4()));
        let board = FakeBoard::new(1, "قديم");
        let own = OwnWrites::new();
        let mut last = 1;

        let store = Mutex::new(Store::load(dir.clone()));
        board.write("نسخة قبل الترحيب", None);
        assert_eq!(poll_as_set(&board, &own, &store, &mut last), "skipped");
        board.write("نسخة أثناء التجربة", None);
        assert_eq!(poll_as_set(&board, &own, &store, &mut last), "skipped");
        assert_eq!(
            board.clip_reads.load(Ordering::SeqCst),
            0,
            "nothing was read"
        );
        // Closed without an answer, and opened again.
        store
            .lock()
            .unwrap()
            .mark_first_run_shown_persisted()
            .unwrap();
        drop(store);

        let store = Mutex::new(Store::load(dir.clone()));
        assert!(texts(&store).is_empty());
        assert!(!store.lock().unwrap().settings.capture_enabled);

        // «ابدأ الحفظ», with a copy the loop has not polled yet.
        board.write("نسخة قبيل الموافقة", None);
        {
            let mut held = store.lock().unwrap();
            let mut next = held.settings.clone();
            next.capture_enabled = true;
            crate::consent::pass_over(&own, board.board.lock().unwrap().count);
            held.update_settings_persisted(next).unwrap();
        }
        assert_eq!(poll_as_set(&board, &own, &store, &mut last), "own");
        board.write("النسخة الثالثة", None);
        assert_eq!(poll_as_set(&board, &own, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["النسخة الثالثة"]);
        assert_eq!(
            texts(&Mutex::new(Store::load(dir.clone()))),
            ["النسخة الثالثة"]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Updating a رفّ whose user had capture off leaves it off.
    #[test]
    fn an_update_leaves_capture_off_where_it_was_turned_off() {
        let (dir, store) = empty_store();
        {
            let mut held = store.lock().unwrap();
            held.settings.capture_enabled = false;
            held.settings.first_run_shown = true;
            held.save_settings();
        }
        let store = Mutex::new(Store::load(dir.clone()));
        let board = FakeBoard::new(1, "قديم");
        let mut last = 1;
        board.write("بعد التحديث", None);
        assert_eq!(
            poll_as_set(&board, &OwnWrites::new(), &store, &mut last),
            "skipped"
        );
        assert!(texts(&store).is_empty());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 018: on a thread of its own, as the capture loop runs, an object a
    /// tick autoreleases is gone once the tick is over.
    #[test]
    fn what_a_tick_autoreleases_is_freed_when_the_tick_ends() {
        std::thread::spawn(|| {
            let weak = in_pool(|| {
                let object = objc2_foundation::NSObject::new();
                let weak = objc2::rc::Weak::from_retained(&object);
                let _ = objc2::rc::Retained::autorelease_ptr(object);
                assert!(weak.load().is_some(), "held by the pool until it drains");
                weak
            });
            assert!(weak.load().is_none(), "still alive after the tick");
        })
        .join()
        .unwrap();
    }

    /// Every look tells the activation log where the next window opens, so a
    /// window without a limit never outlasts the history it reads.
    #[test]
    fn every_look_tells_the_log_where_the_next_window_opens() {
        let src = include_str!("monitor.rs");
        let poll = &src[src.find("fn poll_once(").unwrap()..src.find("fn settle(").unwrap()];
        let told = "macos::keep_activations_since(watch.looked_at)";
        let snapshot = poll.find("Rules::now(").unwrap();
        // Every way out before the snapshot — a look still reading, a look
        // that found nothing — tells it on the way out…
        let early: Vec<_> = poll[..snapshot].split("return;").collect();
        assert_eq!(early.len(), 3, "two ways out before the snapshot");
        for (way, before) in early[..2].iter().enumerate() {
            let block = &before[before.rfind("{\n").unwrap()..];
            assert!(block.contains(told), "way out {way}");
        }
        // …and a look that found a change tells it only once its rules hold
        // their snapshot.
        assert!(!early[2].contains(told), "not before its snapshot");
        assert!(
            poll[snapshot..].contains(told),
            "a look that found a change"
        );
        let start = &src[src.find("pub fn start(").unwrap()..src.find("fn in_pool").unwrap()];
        assert!(start.contains("macos::keep_activations_since(watch.looked_at)"));
        let gave_up = &start[start.find("Supervision::GaveUp").unwrap()..];
        assert!(
            gave_up.contains("macos::stop_keeping_activations()"),
            "and lets go when it gives up"
        );
    }

    /// And the loop does run every tick that way.
    #[test]
    fn the_capture_loop_runs_each_tick_in_a_pool() {
        let src = include_str!("monitor.rs");
        let start = &src[src.find("pub fn start(").unwrap()..src.find("fn in_pool").unwrap()];
        assert!(start.contains("in_pool(|| poll_once("));
    }

    // ── Risk 1 (REPORT §١١): «Paste from Other Apps», macOS 15.4+ ─────────
    //
    // `Loop` is `poll_once` with the test's pasteboard and state, a tick at a
    // time: the same `Looking`, `look`, `Watch::take_in` and `ask_access`,
    // in the same order (`the_loop_never_waits_on_a_read_without_a_limit`
    // holds `poll_once` to it). Each tick says what it did.

    use crate::macos::PasteAccess;

    struct Loop {
        board: Arc<FakeBoard>,
        own: Arc<OwnWrites>,
        pause: Arc<Mutex<Pause>>,
        store: Mutex<Store>,
        dir: std::path::PathBuf,
        permission: PastePermission,
        watch: Watch,
    }

    impl Loop {
        fn new(board: Arc<FakeBoard>) -> Self {
            let (dir, store) = empty_store();
            let last = board.board.lock().unwrap().count;
            Self {
                board,
                own: Arc::new(OwnWrites::new()),
                pause: Arc::new(Mutex::new(Pause::Off)),
                store,
                dir,
                permission: PastePermission::new(),
                watch: Watch::from(last, Instant::now()),
            }
        }

        fn tick(&mut self) -> String {
            let mut did = Vec::new();
            if let Some(looking) = self.watch.looking.take() {
                match looking.wait(Duration::ZERO) {
                    Waited::Done(looked) => did.push(self.settle(looked, true)),
                    Waited::Reading(looking) => {
                        self.watch.looking = Some(looking);
                        return "reading".into();
                    }
                }
            }
            let glance = self.board.change_count();
            let now = Instant::now();
            if self.watch.notice(glance, now, now).is_none() {
                if self.permission.needed() {
                    self.permission.note(ask_access(&*self.board, &self.own));
                }
                if did.is_empty() {
                    did.push("unchanged");
                }
                return did.join(", ");
            }
            self.watch.last = glance;
            let looking = Looking::start({
                let (board, own, pause) =
                    (self.board.clone(), self.own.clone(), self.pause.clone());
                move || look(&*board, &own, &pause, rules(), glance)
            });
            match looking.wait(LOOK_WAIT) {
                Waited::Done(looked) => did.push(self.settle(looked, false)),
                Waited::Reading(looking) => {
                    self.watch.looking = Some(looking);
                    did.push("reading");
                }
            }
            did.join(", ")
        }

        fn settle(&mut self, looked: Looked, late: bool) -> &'static str {
            let (found, _, _) = self.watch.take_in(looked, &self.permission);
            if late && matches!(found, Look::Read(_)) && !still_capturing(&self.store, &self.pause)
            {
                return "dropped";
            }
            outcome(found, &self.store)
        }
    }

    impl Drop for Loop {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }

    /// Asked before every read, a clipboard manager is an alert at every copy;
    /// refused, it reads a nothing that passes for an empty clipboard. Either
    /// way not a byte is read, the change is seen, and the state says why.
    #[test]
    fn where_macos_asks_before_every_read_nothing_is_read_and_the_state_says_so() {
        for access in [PasteAccess::Asks, PasteAccess::Refused] {
            let board = FakeBoard::new(1, "قديم");
            board.answer(access);
            let mut l = Loop::new(board.clone());
            board.write("نسخة من تطبيق آخر", None);
            assert_eq!(l.tick(), "withheld", "{access:?}");
            assert_eq!(
                board.clip_reads.load(Ordering::SeqCst),
                0,
                "{access:?}: not a byte read"
            );
            assert_eq!(
                l.watch.last, 2,
                "{access:?}: seen, not asked about at every tick"
            );
            assert!(l.permission.needed(), "{access:?}: the state says why");
            assert!(texts(&l.store).is_empty());
            assert_eq!(l.tick(), "unchanged");
            assert_eq!(board.clip_reads.load(Ordering::SeqCst), 0);
        }
    }

    /// Never asked yet: the first read is made — it is the one that raises
    /// macOS's alert and puts رفّ in the settings list — and macOS is asked
    /// again after it, because whatever the user answered, it asks from then
    /// on. Allowed that once, the copy is kept.
    #[test]
    fn the_first_read_is_made_and_macos_is_asked_again_after_it() {
        let board = FakeBoard::new(1, "قديم");
        board.answer(PasteAccess::NotAskedYet);
        {
            let b = board.clone();
            *board.on_read.lock().unwrap() = Some(Box::new(move || b.answer(PasteAccess::Asks)));
        }
        let mut l = Loop::new(board.clone());
        board.write("أول نسخة", None);
        assert_eq!(l.tick(), "captured", "allowed once, and kept");
        assert!(l.permission.needed(), "and from now on macOS asks");
        board.write("ثانية", None);
        assert_eq!(l.tick(), "withheld");
        assert_eq!(
            board.clip_reads.load(Ordering::SeqCst),
            1,
            "one read: the first"
        );
        assert_eq!(texts(&l.store), ["أول نسخة"]);
    }

    /// 27.2.1 today, and every macOS before 15.4: read as always. The answer
    /// is asked once a look is about to read, never on a quiet tick.
    #[test]
    fn where_macos_reads_freely_nothing_changes() {
        let board = FakeBoard::new(1, "قديم");
        let mut l = Loop::new(board.clone());
        board.write("نسخة", None);
        assert_eq!(l.tick(), "captured");
        assert_eq!(
            board.access_asks.load(Ordering::SeqCst),
            1,
            "asked once, before the read"
        );
        assert!(!l.permission.needed());
        assert_eq!(l.tick(), "unchanged");
        assert_eq!(
            board.access_asks.load(Ordering::SeqCst),
            1,
            "not on a quiet tick"
        );
        assert_eq!(texts(&l.store), ["نسخة"]);
    }

    /// The alert left open (or an app that promised data and hung): the loop
    /// waits `LOOK_WAIT`, then goes on. While the read is under way nothing
    /// else touches the pasteboard — not the loop, not رفّ's own write, which
    /// waits at the gate the look holds. When the answer comes, the copy is
    /// kept as read: a read still under way is not an empty clipboard.
    #[test]
    fn a_read_left_hanging_frees_the_loop_and_is_kept_when_it_answers() {
        let board = FakeBoard::new(1, "قديم");
        let mut l = Loop::new(board.clone());
        board.write("نسخة ينتظر macOS جوابها", None);
        let release = board.hold_next_read();

        let started = Instant::now();
        assert_eq!(l.tick(), "reading");
        let waited = started.elapsed();
        assert!(
            waited >= LOOK_WAIT && waited < HELD_AT_MOST / 2,
            "{waited:?}: the loop waited a while, then went on"
        );
        assert!(
            texts(&l.store).is_empty(),
            "nothing kept, and nothing lost yet"
        );

        let counts = board.count_reads.load(Ordering::SeqCst);
        assert_eq!(l.tick(), "reading");
        assert_eq!(
            board.count_reads.load(Ordering::SeqCst),
            counts,
            "nothing touched beside it"
        );
        let (wrote_tx, wrote_rx) = mpsc::channel();
        let (going_tx, going_rx) = mpsc::channel();
        let writer = {
            let (b, own) = (board.clone(), l.own.clone());
            std::thread::spawn(move || {
                let _ = going_tx.send(());
                let count = own.write(|| Some(b.write("ما كتبه رفّ", None)));
                let _ = wrote_tx.send(());
                count
            })
        };
        // Timed from the moment the writer is under way, so a thread slow to
        // start cannot pass for one held at the gate.
        going_rx.recv().unwrap();
        assert!(
            wrote_rx.recv_timeout(BLOCKED_FOR).is_err(),
            "رفّ wrote beside a read"
        );

        release.send(()).unwrap();
        assert_eq!(
            writer.join().unwrap(),
            Some(3),
            "and went in once the look let go"
        );
        let mut after = l.tick();
        for _ in 0..200 {
            if after != "reading" {
                break;
            }
            std::thread::sleep(MS(5));
            after = l.tick();
        }
        assert_eq!(after, "captured, own", "the copy as read, then رفّ's write");
        assert_eq!(texts(&l.store), ["نسخة ينتظر macOS جوابها"]);
        assert_eq!(l.watch.last, 3);
    }

    /// The user chose «سماح» for رفّ under «اللصق من تطبيقات أخرى», and macOS
    /// answers so: the state clears on the next quiet tick, not at the next
    /// copy — and macOS stops being asked at every tick once it has.
    #[test]
    fn the_state_clears_once_macos_reads_freely_without_waiting_for_a_copy() {
        let board = FakeBoard::new(1, "قديم");
        board.answer(PasteAccess::Asks);
        let mut l = Loop::new(board.clone());
        board.write("نسخة", None);
        assert_eq!(l.tick(), "withheld");
        assert!(l.permission.needed());
        let asked = board.access_asks.load(Ordering::SeqCst);
        assert_eq!(l.tick(), "unchanged");
        assert!(
            board.access_asks.load(Ordering::SeqCst) > asked,
            "asked again while it stands"
        );
        board.answer(PasteAccess::Allowed);
        assert_eq!(l.tick(), "unchanged");
        assert!(!l.permission.needed(), "cleared with no copy made");
        let asked = board.access_asks.load(Ordering::SeqCst);
        assert_eq!(l.tick(), "unchanged");
        assert_eq!(
            board.access_asks.load(Ordering::SeqCst),
            asked,
            "no longer asked"
        );
        board.write("بعد الإذن", None);
        assert_eq!(l.tick(), "captured");
        assert_eq!(texts(&l.store), ["بعد الإذن"]);
    }

    /// The state follows what macOS answers, and says when it changes.
    #[test]
    fn the_permission_state_follows_the_answer_and_says_when_it_changes() {
        let permission = PastePermission::new();
        let notes: Vec<_> = [
            PasteAccess::Allowed,
            PasteAccess::Asks,
            PasteAccess::Refused,
            PasteAccess::NotAskedYet,
            PasteAccess::Allowed,
        ]
        .into_iter()
        .map(|access| (permission.note(access), permission.needed()))
        .collect();
        assert_eq!(
            notes,
            [
                (false, false),
                (true, true),
                (false, true),
                (true, false),
                (false, false)
            ]
        );
    }

    /// A look runs on a thread of its own, never the loop's. (In a pool of its
    /// own too: `the_loop_never_waits_on_a_read_without_a_limit` holds it to
    /// `in_pool`, which `what_a_tick_autoreleases_is_freed_when_the_tick_ends`
    /// shows draining on a thread like this one.)
    #[test]
    fn a_look_runs_on_a_thread_of_its_own() {
        let here = std::thread::current().id();
        let looking = Looking::start(|| std::thread::current().id());
        let Waited::Done(there) = looking.wait(HELD_AT_MOST) else {
            panic!("no answer");
        };
        assert_ne!(there, here, "not on the loop's thread");
    }

    /// A look that panics, at once or after the loop has gone on, panics on
    /// the loop's thread when it is waited for — where `supervise` counts it,
    /// as when the look ran there.
    #[test]
    fn a_look_that_panics_on_its_thread_panics_on_the_loops() {
        use std::panic::{catch_unwind, AssertUnwindSafe};
        let at_once = catch_unwind(AssertUnwindSafe(|| {
            Looking::<()>::start(|| panic!("a look that fails badly")).wait(HELD_AT_MOST)
        }));
        assert!(at_once.is_err());

        let looking = Looking::<()>::start(|| {
            std::thread::sleep(LOOK_WAIT);
            panic!("a look that fails late");
        });
        let Waited::Reading(looking) = looking.wait(Duration::ZERO) else {
            panic!("answered at once");
        };
        let late = catch_unwind(AssertUnwindSafe(|| looking.wait(HELD_AT_MOST)));
        assert!(late.is_err());
    }

    /// A copy whose read panics is seen, as it was when the poll read it
    /// itself: the next tick does not look at it again, so one bad copy is
    /// one incident for `supervise`, not three in a row and capture given up.
    #[test]
    fn a_look_that_panics_is_not_looked_at_again() {
        use std::panic::{catch_unwind, AssertUnwindSafe};
        let board = FakeBoard::new(1, "قديم");
        let mut l = Loop::new(board.clone());
        board.write("نسخة تُسقط قراءتها", None);
        *board.on_read.lock().unwrap() = Some(Box::new(|| panic!("a read that fails badly")));
        assert!(catch_unwind(AssertUnwindSafe(|| l.tick())).is_err());
        assert_eq!(l.tick(), "unchanged", "not looked at again");
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 1);
        board.write("النسخة التالية", None);
        assert_eq!(l.tick(), "captured", "and the next copy is");
        assert_eq!(texts(&l.store), ["النسخة التالية"]);
    }

    /// Capture turned off, or a pause begun, while macOS waited on the user:
    /// the answer that comes after is not kept, though it was copied before.
    /// A skip set meanwhile is for the copy after this one, so this one is.
    #[test]
    fn an_answer_after_capture_was_turned_off_or_paused_is_not_kept() {
        type Change = fn(&Loop);
        let changes: [(&str, Change, &str); 4] = [
            ("nothing", |_| {}, "captured"),
            (
                "capture off",
                |l| crate::lock_store(&l.store).settings.capture_enabled = false,
                "dropped",
            ),
            (
                "paused",
                |l| *l.pause.lock().unwrap() = Pause::for_minutes(Some(15)),
                "dropped",
            ),
            (
                "skip next",
                |l| *l.pause.lock().unwrap() = Pause::SkipNext,
                "captured",
            ),
        ];
        for (meanwhile, change, expected) in changes {
            let board = FakeBoard::new(1, "قديم");
            let mut l = Loop::new(board.clone());
            board.write("نسخة قبل التغيير", None);
            let release = board.hold_next_read();
            assert_eq!(l.tick(), "reading", "{meanwhile}");
            change(&l);
            release.send(()).unwrap();
            let mut after = l.tick();
            for _ in 0..200 {
                if after != "reading" {
                    break;
                }
                std::thread::sleep(MS(5));
                after = l.tick();
            }
            assert_eq!(after, expected, "{meanwhile}");
        }
    }

    /// A read that has not come back is told to the log once, past
    /// `LOOK_OVERDUE`, and never again for the same look.
    #[test]
    fn a_look_past_the_overdue_mark_is_told_once() {
        let mut looking = Looking::start(|| ());
        let started = looking.started;
        assert!(!looking.overdue(started + LOOK_OVERDUE - MS(1)));
        assert!(looking.overdue(started + LOOK_OVERDUE));
        assert!(!looking.overdue(started + LOOK_OVERDUE * 2), "once");
    }

    /// Risk 1 (§١١), in `poll_once` itself: a look still reading is waited for
    /// before anything else touches the pasteboard, and every look is handed
    /// to a thread of its own and waited for `LOOK_WAIT`, never longer.
    #[test]
    fn the_loop_never_waits_on_a_read_without_a_limit() {
        let src = include_str!("monitor.rs");
        let poll = &src[src.find("fn poll_once(").unwrap()..src.find("fn settle(").unwrap()];
        let pending = poll
            .find("watch.looking.take()")
            .expect("the look in flight");
        let glance = poll.find("macos::change_count()").expect("the glance");
        assert!(pending < glance, "the look in flight first");
        let call = ["look", "("].concat();
        let looks: Vec<_> = poll
            .match_indices(call.as_str())
            .map(|(at, _)| at)
            .collect();
        assert_eq!(looks.len(), 1, "one look");
        let handed = poll.find("Looking::start(").expect("handed off");
        let waited = poll
            .find("looking.wait(LOOK_WAIT)")
            .expect("waited for a while");
        assert!(handed < looks[0] && looks[0] < waited);
        let seen = poll
            .find("watch.last = glance;")
            .expect("seen as it is handed off");
        assert!(seen < handed, "a look that panics is not looked at again");
        assert!(
            poll.contains("settle(app, watch, looked, true)")
                && poll.contains("settle(app, watch, looked, false)"),
            "an answer on a later tick is told apart"
        );
        let settle = &src[src.find("fn settle(").unwrap()..src.find("fn look(").unwrap()];
        let kept = settle.find("capture_reading(").unwrap();
        let checked = settle
            .find("late && !still_capturing(")
            .expect("checked again");
        assert!(checked < kept, "before it is kept");
        let start = &src[src.find("fn start(look:").unwrap()..];
        let start = &start[..start.find("\n    }\n").unwrap()];
        assert!(
            start.contains("std::thread::spawn(") && start.contains("in_pool(look)"),
            "on a thread of its own, in a pool of its own"
        );
    }

    fn front(at: Instant, bundle: &str) -> macos::Activation {
        macos::Activation {
            at,
            app: macos::FrontApp {
                bundle_id: bundle.into(),
                ..Default::default()
            },
        }
    }

    const MS: fn(u64) -> Duration = Duration::from_millis;

    /// 007 ج1: the previous poll was slow — an image capture, or a wait at the
    /// gate — so 750ms passed between two looks, not 350. The copy was made in
    /// the password manager early in that span, and the user had switched away
    /// before the later part of it. A fixed 350ms window looked only at the
    /// later part, saw Terminal, and stored the copy.
    #[test]
    fn the_exclusion_window_reaches_back_to_the_previous_look() {
        let t0 = Instant::now();
        let mut watch = Watch::from(5, t0);
        let (before, after) = (t0 + MS(750), t0 + MS(751));
        let window = watch.notice(6, before, after).expect("the count moved");
        assert!(window >= after - t0, "{window:?}");

        let log = vec![
            front(t0, "com.apple.Safari"),
            front(t0 + MS(100), "com.agilebits.onepassword7"),
            front(t0 + MS(200), "com.apple.Terminal"),
        ];
        let excluded = vec!["com.agilebits.onepassword7".to_string()];
        assert!(macos::window_has_excluded(&log, &excluded, after, window));
    }

    /// A look that finds nothing moves the start of the next window, and the
    /// window never shrinks below the sleep between two looks.
    #[test]
    fn the_window_starts_at_the_last_look_and_never_falls_below_the_sleep() {
        let t0 = Instant::now();
        let mut watch = Watch::from(5, t0);
        assert_eq!(watch.notice(5, t0 + MS(400), t0 + MS(401)), None);
        let window = watch.notice(6, t0 + MS(1_200), t0 + MS(1_201)).unwrap();
        assert!(window >= MS(801) && window < MS(1_201), "{window:?}");

        let mut quick = Watch::from(5, t0);
        assert_eq!(
            quick.notice(6, t0 + MS(10), t0 + MS(11)),
            Some(SOURCE_WINDOW)
        );
    }

    fn empty_store() -> (std::path::PathBuf, Mutex<Store>) {
        let dir = std::env::temp_dir().join(format!("raff-ownwrite-{}", uuid::Uuid::new_v4()));
        let mut store = Store::load(dir.clone());
        // An install that has said yes; before that, nothing is kept (consent).
        store.settings.capture_enabled = true;
        (dir, Mutex::new(store))
    }

    fn texts(store: &Mutex<Store>) -> Vec<String> {
        let guard = store.lock().unwrap();
        guard.history.iter().map(|i| i.text.clone()).collect()
    }

    /// Window 1, as the audit reproduced it: «لصق كنص عادي» of a rich row,
    /// and a poll landing after the clear, before the count is recorded. It
    /// used to capture رفّ's write: the row lost its HTML and RTF, jumped to
    /// the top, was credited to the poll's front app, and counted a copy —
    /// and a pending «تجاهل النسخة التالية» was spent on رفّ's write.
    #[test]
    fn a_poll_during_raffs_write_waits_for_the_record_and_skips_it() {
        let (dir, store) = empty_store();
        let rich = ClipReading {
            before: 1,
            after: 1,
            clip: macos::RawClip {
                text: Some("نص منسق".into()),
                html: Some("<b>نص منسق</b>".into()),
                rtf: Some(b"{\\rtf1 synthetic}".to_vec()),
                ..Default::default()
            },
            memory_app: None,
            source: rules().source,
        };
        assert!(capture_reading(&store, rich));
        assert!(capture_reading(&store, reading(2, 2, "later")));
        let board = FakeBoard::new(2, "later");
        let own = Arc::new(OwnWrites::new());
        let pause = Mutex::new(Pause::SkipNext);
        let mut last = 2;

        let (cleared_tx, cleared_rx) = mpsc::channel();
        let (polled_tx, polled_rx) = mpsc::channel::<()>();
        let polled_mid_write = Arc::new(AtomicBool::new(false));
        let writer = {
            let (board, own, polled_mid_write) =
                (board.clone(), own.clone(), polled_mid_write.clone());
            std::thread::spawn(move || {
                own.write(|| {
                    let count = board.write("نص منسق", None);
                    cleared_tx.send(()).unwrap();
                    // The poll's turn, between the clear and the record.
                    let polled = polled_rx.recv_timeout(BLOCKED_FOR).is_ok();
                    polled_mid_write.store(polled, Ordering::SeqCst);
                    Some(count)
                })
            })
        };
        cleared_rx.recv().unwrap();
        let outcome = poll(&board, &own, &pause, &store, &mut last);
        let _ = polled_tx.send(());
        assert_eq!(writer.join().unwrap(), Some(3));

        assert!(
            !polled_mid_write.load(Ordering::SeqCst),
            "the poll looked at a half-done write"
        );
        assert_eq!(outcome, "own");
        assert_eq!(
            board.clip_reads.load(Ordering::SeqCst),
            0,
            "رفّ's write was not even read"
        );
        {
            let guard = store.lock().unwrap();
            assert_eq!(texts_of(&guard), ["later", "نص منسق"], "nothing moved");
            let row = guard.history.iter().find(|i| i.text == "نص منسق").unwrap();
            assert!(
                row.html.is_some() && row.rtf.is_some(),
                "the rich parts are kept"
            );
            assert_eq!(row.source_app_bundle_id, "com.apple.Safari");
            assert_eq!(row.copy_count, 1);
        }
        assert_eq!(
            *pause.lock().unwrap(),
            Pause::SkipNext,
            "the skip is still the user's"
        );

        // The user's next copy is the one skipped, unread.
        board.write("سرّ", None);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "skipped");
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 0);
        assert_eq!(*pause.lock().unwrap(), Pause::Off);
        assert_eq!(texts(&store), ["later", "نص منسق"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    fn texts_of(store: &Store) -> Vec<&str> {
        store.history.iter().map(|i| i.text.as_str()).collect()
    }

    /// Window 2: the poll has decided the change is the user's and is about
    /// to read it when رفّ writes. That write used to land between the check
    /// and the read, so رفّ's content was stored as the user's copy.
    #[test]
    fn raffs_write_during_a_poll_waits_until_the_poll_has_read() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(3, "نسخة المستخدم");
        let own = Arc::new(OwnWrites::new());
        let pause = Mutex::new(Pause::Off);
        let mut last = 2;

        let wrote_mid_poll = Arc::new(AtomicBool::new(false));
        let (writer_tx, writer_rx) = mpsc::channel();
        {
            let (b, own, wrote_mid_poll) = (board.clone(), own.clone(), wrote_mid_poll.clone());
            // Read 1 is the poll's glance, outside the gate; read 2 the count
            // it decides on; read 3 opens the bracket around the read, after
            // the ownership check.
            board.at_count_read(3, move || {
                let (done_tx, done_rx) = mpsc::channel();
                let writer = std::thread::spawn(move || {
                    let count = own.write(|| Some(b.write("ما كتبه رفّ", None)));
                    let _ = done_tx.send(());
                    count
                });
                wrote_mid_poll.store(done_rx.recv_timeout(BLOCKED_FOR).is_ok(), Ordering::SeqCst);
                writer_tx.send(writer).unwrap();
            });
        }
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert!(
            !wrote_mid_poll.load(Ordering::SeqCst),
            "رفّ wrote inside the poll"
        );
        assert_eq!(
            texts(&store),
            ["نسخة المستخدم"],
            "the user's copy, not رفّ's"
        );

        assert_eq!(writer_rx.recv().unwrap().join().unwrap(), Some(4));
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "own");
        assert_eq!(texts(&store), ["نسخة المستخدم"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Window 2 with «تجاهل النسخة التالية» pending: the skip belongs to the
    /// user's copy the poll is deciding on, never to رفّ's write behind it.
    #[test]
    fn a_skip_is_spent_on_the_users_copy_not_on_raffs_write_behind_it() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(3, "سرّ");
        let own = Arc::new(OwnWrites::new());
        let pause = Mutex::new(Pause::SkipNext);
        let mut last = 2;

        let (writer_tx, writer_rx) = mpsc::channel();
        {
            let (b, own) = (board.clone(), own.clone());
            // Read 2: the gate is already held, the count not yet read.
            board.at_count_read(2, move || {
                let writer =
                    std::thread::spawn(move || own.write(|| Some(b.write("ما كتبه رفّ", None))));
                std::thread::sleep(BLOCKED_FOR);
                writer_tx.send(writer).unwrap();
            });
        }
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "skipped");
        assert_eq!(last, 3, "the poll decided on the user's copy");
        assert_eq!(
            board.clip_reads.load(Ordering::SeqCst),
            0,
            "the secret was never read"
        );
        assert_eq!(*pause.lock().unwrap(), Pause::Off);

        assert_eq!(writer_rx.recv().unwrap().join().unwrap(), Some(4));
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "own");
        board.write("نسخة لاحقة", None);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["نسخة لاحقة"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Another app's copy landing after رفّ's write, before the poll: the
    /// pasteboard holds the other app's, which is captured, and the record of
    /// رفّ's write is spent rather than left to name a later change.
    #[test]
    fn a_copy_after_raffs_write_is_captured_and_spends_the_record() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(2, "قديم");
        let own = OwnWrites::new();
        let pause = Mutex::new(Pause::Off);
        let mut last = 2;

        assert_eq!(own.write(|| Some(board.write("ما كتبه رفّ", None))), Some(3));
        board.write("من تطبيق آخر", None);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["من تطبيق آخر"]);
        assert_eq!(*own.hold(), None, "the record is spent");

        // And رفّ's next write is still recognised.
        own.write(|| Some(board.write("ما كتبه رفّ", None)));
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "own");
        let _ = std::fs::remove_dir_all(dir);
    }

    /// 007 ج1 alongside the gate: the loop state changes when a window starts,
    /// not what the gate decides. رفّ's write is still recognised and spent,
    /// a copy landing mid-look is still left to the next poll — and that poll
    /// judges it over a window reaching back to the look that left it.
    #[test]
    fn the_watch_keeps_the_gates_outcomes_and_covers_what_a_look_left() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(2, "قديم");
        let own = OwnWrites::new();
        let pause = Mutex::new(Pause::Off);
        let t0 = Instant::now();
        let mut watch = Watch::from(2, t0);
        let at = |ms| t0 + MS(ms);

        own.write(|| Some(board.write("ما كتبه رفّ", None)));
        let (found, window) = poll_at(&board, &own, &pause, &store, &mut watch, at(400));
        assert_eq!((found, window), ("own", Some(MS(400))));
        assert_eq!(*own.hold(), None, "the record is spent");
        let unchanged = poll_at(&board, &own, &pause, &store, &mut watch, at(750));
        assert_eq!(unchanged, ("unchanged", None));

        board.write("أولى", None);
        {
            let b = board.clone();
            board.at_count_read(3, move || {
                b.write("ثانية", None);
            });
        }
        let (found, window) = poll_at(&board, &own, &pause, &store, &mut watch, at(1_100));
        assert_eq!((found, window), ("moved", Some(MS(350))));
        let (found, window) = poll_at(&board, &own, &pause, &store, &mut watch, at(1_600));
        assert_eq!(found, "captured");
        assert_eq!(window, Some(MS(500)), "from the look that left it");
        assert_eq!(texts(&store), ["ثانية"]);
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 1);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// Another app's copy landing between the count a poll decided on and its
    /// read: what is there now was never checked (a pause, the exclusions),
    /// so it is left to the next poll, which checks it and stores it.
    #[test]
    fn a_copy_landing_mid_poll_is_left_to_the_next_poll() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(3, "أولى");
        let own = OwnWrites::new();
        let pause = Mutex::new(Pause::Off);
        let mut last = 2;
        {
            let b = board.clone();
            board.at_count_read(3, move || {
                b.write("ثانية", None);
            });
        }
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "moved");
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 0);
        assert_eq!(last, 3);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["ثانية"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A copy landing between the poll's glance and its look: the rules were
    /// gathered for the glance (who was in front, the exclusions), so the new
    /// change is left to the next poll, which gathers them for it. Nothing is
    /// read, and a pending skip is not spent on it.
    #[test]
    fn a_copy_landing_before_the_look_is_judged_by_its_own_rules() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(3, "أولى");
        let own = OwnWrites::new();
        let pause = Mutex::new(Pause::SkipNext);
        let mut last = 2;
        {
            let b = board.clone();
            // Read 2: the count the look decides on.
            board.at_count_read(2, move || {
                b.write("ثانية", None);
            });
        }
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "moved");
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 0);
        assert_eq!(*pause.lock().unwrap(), Pause::SkipNext);
        assert_eq!(last, 3, "the new change is not marked as seen");
        // The next poll takes it up with its own rules: it is the user's next
        // copy, so the skip goes to it, unread.
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "skipped");
        assert_eq!(board.clip_reads.load(Ordering::SeqCst), 0);
        board.write("ثالثة", None);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["ثالثة"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// H7: two of رفّ's writes before one poll. The pasteboard holds only the
    /// second, the record names only the second, and the poll skips it; the
    /// first was never there to be captured. A copy made after is captured.
    #[test]
    fn two_own_writes_before_one_poll_are_skipped_and_the_next_copy_is_not() {
        let (dir, store) = empty_store();
        let board = FakeBoard::new(40, "قديم");
        let own = OwnWrites::new();
        let pause = Mutex::new(Pause::Off);
        let mut last = 40;
        own.write(|| Some(board.write("أولى", None)));
        own.write(|| Some(board.write("ثانية", None)));
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "own");
        board.write("نسخة المستخدم", None);
        assert_eq!(poll(&board, &own, &pause, &store, &mut last), "captured");
        assert_eq!(texts(&store), ["نسخة المستخدم"]);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// A write that fails records nothing, and a stale record never makes a
    /// later change look like رفّ's.
    #[test]
    fn a_rejected_write_records_nothing() {
        let own = OwnWrites::new();
        assert_eq!(own.write(|| None), None);
        assert_eq!(*own.hold(), None);
    }

    /// The gate survives a panic inside a write: the capture loop and the next
    /// copy keep working instead of panicking on a poisoned lock.
    #[test]
    fn a_panic_inside_a_write_does_not_wedge_the_gate() {
        let own = Arc::new(OwnWrites::new());
        let panicked = {
            let own = own.clone();
            std::thread::spawn(move || own.write(|| panic!("a write that fails badly")))
        }
        .join();
        assert!(panicked.is_err());
        assert_eq!(own.write(|| Some(7)), Some(7));
        assert_eq!(*own.hold(), Some(7));
    }

    fn reading(before: isize, after: isize, text: &str) -> ClipReading {
        ClipReading {
            before,
            after,
            clip: macos::RawClip {
                text: Some(text.into()),
                ..Default::default()
            },
            memory_app: None,
            source: macos::FrontApp::default(),
        }
    }

    /// A PNG whose IHDR declares `w`×`h`. Only the header is well-formed —
    /// that is the whole point: nothing must ever decode it.
    fn png_header_declaring(w: u32, h: u32) -> Vec<u8> {
        fn crc32(bytes: &[u8]) -> u32 {
            let mut crc = 0xffff_ffffu32;
            for byte in bytes {
                crc ^= *byte as u32;
                for _ in 0..8 {
                    crc = if crc & 1 != 0 {
                        (crc >> 1) ^ 0xedb8_8320
                    } else {
                        crc >> 1
                    };
                }
            }
            !crc
        }

        let mut ihdr = b"IHDR".to_vec();
        ihdr.extend_from_slice(&w.to_be_bytes());
        ihdr.extend_from_slice(&h.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]); // 8-bit truecolour, no interlace

        let mut out = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
        out.extend_from_slice(&13u32.to_be_bytes());
        out.extend_from_slice(&ihdr);
        out.extend_from_slice(&crc32(&ihdr).to_be_bytes());
        // An empty IDAT: the header reader stops at the first one, so this is
        // the shortest well-formed file that still declares w×h — and it is
        // exactly the shape of the payload that lies about its size.
        out.extend_from_slice(&0u32.to_be_bytes());
        out.extend_from_slice(b"IDAT");
        out.extend_from_slice(&crc32(b"IDAT").to_be_bytes());
        out
    }

    fn image_reading(png: Vec<u8>) -> ClipReading {
        ClipReading {
            before: 7,
            after: 7,
            clip: macos::RawClip {
                png: Some(png),
                ..Default::default()
            },
            memory_app: None,
            source: macos::FrontApp::default(),
        }
    }

    /// IMP-02 أ, measured (image_lock_probe): a 5K screenshot kept the store
    /// locked 40–150 ms while its picture and thumbnail were written — the
    /// panel opening meanwhile waited on `get_state`, on the main thread. The
    /// files are written before the lock is taken for the capture.
    #[test]
    fn a_picture_is_written_with_the_store_unlocked() {
        let src = include_str!("monitor.rs");
        let image =
            &src[src.find("fn capture_image(").unwrap()..src.find("fn decode_capture(").unwrap()];
        let apply = &image[image.find("capture_and_persist(store_lock").unwrap()..];
        let apply = &apply[..apply.find("\n    });").unwrap()];
        let first_write = image.find("write_image_files(").unwrap();
        assert!(
            first_write < image.find("capture_and_persist(store_lock").unwrap(),
            "written first"
        );
        // Under the lock only when the copy that made a write unnecessary
        // vanished in between: the one fallback.
        assert_eq!(apply.matches("write_image_files(").count(), 1, "{apply}");
        assert!(!apply.contains("std::fs::write"));
    }

    /// The same picture captured by something else while this one's files
    /// were being written: the capture lands on that row, and the files
    /// written for nothing are taken back.
    #[test]
    fn files_written_ahead_for_a_picture_already_there_are_taken_back() {
        let dir = std::env::temp_dir().join(format!("raff-ahead-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir.clone()));
        let png = encode_png(&image::DynamicImage::new_rgba8(12, 9)).unwrap();
        let images = dir.join(crate::storage::IMAGES_DIR);
        let decoded = image::load_from_memory(&png).unwrap();

        let landed = capture_image(
            &store,
            png.clone(),
            decoded,
            macos::FrontApp::default(),
            || {
                // Between the write ahead and the capture: the same picture lands.
                assert!(capture_reading(&store, image_reading(png.clone())));
            },
        );
        assert!(landed);
        let guard = store.lock().unwrap();
        assert_eq!(guard.history.len(), 1, "one row for the picture");
        let named: Vec<String> = guard
            .history
            .iter()
            .flat_map(|i| i.image_file.iter().chain(i.thumb_file.iter()).cloned())
            .collect();
        let on_disk: Vec<String> = std::fs::read_dir(&images)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .collect();
        assert_eq!(
            on_disk.len(),
            named.len(),
            "no orphan left: {on_disk:?} vs {named:?}"
        );
        assert!(named.iter().all(|f| images.join(f).exists()));
        drop(guard);
        let _ = std::fs::remove_dir_all(dir);
    }

    /// The fallback: the picture was stored when asked first, so nothing was
    /// written ahead — then its file went before the capture. It is written
    /// under the lock, and the row points at a file that is there.
    #[test]
    fn a_copy_gone_between_the_two_looks_is_written_under_the_lock() {
        let dir = std::env::temp_dir().join(format!("raff-fallback-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir.clone()));
        let png = encode_png(&image::DynamicImage::new_rgba8(12, 9)).unwrap();
        let images = dir.join(crate::storage::IMAGES_DIR);
        assert!(capture_reading(&store, image_reading(png.clone())));
        let first = store.lock().unwrap().history[0].image_file.clone().unwrap();

        let decoded = image::load_from_memory(&png).unwrap();
        let landed = capture_image(&store, png, decoded, macos::FrontApp::default(), || {
            std::fs::remove_file(images.join(&first)).unwrap();
        });
        assert!(landed);
        let guard = store.lock().unwrap();
        assert_eq!(guard.history.len(), 1);
        let healed = guard.history[0].image_file.clone().unwrap();
        assert_ne!(healed, first);
        assert!(images.join(&healed).exists(), "written, under the lock");
        drop(guard);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn recopying_an_image_whose_file_vanished_writes_it_again() {
        let dir = std::env::temp_dir().join(format!("raff-heal-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir.clone()));
        let png = encode_png(&image::DynamicImage::new_rgba8(12, 9)).unwrap();

        assert!(capture_reading(&store, image_reading(png.clone())));
        let images = dir.join(crate::storage::IMAGES_DIR);
        let stored = {
            let guard = store.lock().unwrap();
            guard.history[0].image_file.clone().unwrap()
        };

        // The file goes away underneath the row — a botched sync, a manual
        // clean-up. The metadata still names it.
        std::fs::remove_file(images.join(&stored)).unwrap();

        // Copying the very same image again is the user's only lever.
        assert!(capture_reading(&store, image_reading(png)));

        let guard = store.lock().unwrap();
        assert_eq!(
            guard.history.len(),
            1,
            "it is still one row, not a duplicate"
        );
        let healed = guard.history[0].image_file.clone().unwrap();
        assert!(
            images.join(&healed).exists(),
            "the row points at a file that is actually there again"
        );
    }

    fn solid_png(w: u32, h: u32, rgba: [u8; 4]) -> Vec<u8> {
        let pixels = image::RgbaImage::from_pixel(w, h, image::Rgba(rgba));
        encode_png(&image::DynamicImage::ImageRgba8(pixels)).unwrap()
    }

    #[test]
    fn a_pinned_image_without_a_fingerprint_keeps_its_own_picture() {
        let dir = std::env::temp_dir().join(format!("raff-hashless-test-{}", uuid::Uuid::new_v4()));
        let images = dir.join(crate::storage::IMAGES_DIR);
        std::fs::create_dir_all(&images).unwrap();

        // An older pinned row with no fingerprint, under the label every
        // 100×100 image gets.
        let original = solid_png(100, 100, [200, 30, 30, 255]);
        std::fs::write(images.join("legacy.png"), &original).unwrap();
        std::fs::write(
            dir.join(crate::storage::PINNED_FILE),
            r#"[{"id":"legacy","type":"image","text":"صورة 100×100","imageFile":"legacy.png","sourceAppBundleId":"com.apple.Preview","sourceApp":"Preview","createdAt":100,"isPinned":true,"pinnedOrder":0,"copyCount":1,"pasteCount":0,"lastUsedAt":100}]"#,
        )
        .unwrap();
        let store = Mutex::new(Store::load(dir.clone()));

        // A different picture of the same size, copied twice.
        let other = solid_png(100, 100, [30, 30, 200, 255]);
        assert!(capture_reading(&store, image_reading(other.clone())));
        assert!(capture_reading(&store, image_reading(other.clone())));

        let check = |store: &Store, when: &str| {
            assert_eq!(store.pinned.len(), 1, "{when}");
            assert_eq!(
                store.pinned[0].image_file.as_deref(),
                Some("legacy.png"),
                "{when}: the pinned row still points at its own picture"
            );
            assert_eq!(
                std::fs::read(images.join("legacy.png")).unwrap(),
                original,
                "{when}: and that picture is still on disk, unchanged"
            );
            assert_eq!(
                store.history.len(),
                1,
                "{when}: the new picture is one row of its own"
            );
            let file = store.history[0].image_file.clone().unwrap();
            assert_eq!(std::fs::read(images.join(file)).unwrap(), other, "{when}");
        };
        check(&store.lock().unwrap(), "after the copies");
        drop(store);

        // A clean load runs orphan collection: both files must still count.
        check(&Store::load(dir.clone()), "after reload");
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn the_pixel_budget_is_decided_from_the_header_alone() {
        let side = (MAX_IMAGE_PIXELS as f64).sqrt() as u32 + 1_000;
        let oversized = png_header_declaring(side, side);
        let ordinary = png_header_declaring(1_600, 1_000);

        // Neither of these carries one byte of pixel data — they differ only
        // in what the header claims. Accepting the second and refusing the
        // first is what proves the decision is taken from the header, before
        // any buffer is sized to the declared dimensions.
        assert!(!fits_pixel_budget(&oversized, image::ImageFormat::Png));
        assert!(fits_pixel_budget(&ordinary, image::ImageFormat::Png));
    }

    #[test]
    fn an_image_within_the_pixel_budget_is_still_captured() {
        let dir = std::env::temp_dir().join(format!("raff-pixels-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir.clone()));
        let png = encode_png(&image::DynamicImage::new_rgba8(8, 8)).unwrap();

        assert!(capture_reading(&store, image_reading(png)));
        assert_eq!(store.lock().unwrap().history.len(), 1);
    }

    #[test]
    fn a_pasteboard_that_changed_mid_read_is_not_stored() {
        let dir = std::env::temp_dir().join(format!("raff-race-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir.clone()));

        assert!(!capture_reading(&store, reading(41, 42, "كلمة مرور")));

        assert!(store.lock().unwrap().history.is_empty());
        assert!(!dir.join(crate::storage::HISTORY_FILE).exists());
        assert_eq!(
            std::fs::read_dir(dir.join(crate::storage::IMAGES_DIR))
                .map(|d| d.count())
                .unwrap_or(0),
            0
        );
    }

    #[test]
    fn a_settled_pasteboard_is_still_stored() {
        let dir = std::env::temp_dir().join(format!("raff-race-test-{}", uuid::Uuid::new_v4()));
        let store = Mutex::new(Store::load(dir));

        assert!(capture_reading(&store, reading(42, 42, "نصّ عادي")));
        assert_eq!(store.lock().unwrap().history.len(), 1);
    }

    /// IMP-02 أ's measurement: what a 5K screenshot keeps the store locked
    /// for today — the picture written, its thumbnail made and written, all
    /// inside `capture_and_persist`'s `apply`. Run in release:
    /// `cargo test --release image_lock_probe -- --ignored --nocapture`.
    #[test]
    #[ignore = "a measurement, run by hand in release"]
    fn image_lock_probe() {
        let (w, h) = (5120u32, 2880u32);
        let mut seed = 7u32;
        let pixels: Vec<u8> = (0..w * h * 4)
            .map(|i| {
                seed = seed.wrapping_mul(1_103_515_245).wrapping_add(12_345);
                // A screenshot is mostly flat with detail: noise on every 8th byte.
                if i % 8 == 0 {
                    (seed >> 16) as u8
                } else {
                    200
                }
            })
            .collect();
        let decoded =
            image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(w, h, pixels).unwrap());
        let png = encode_png(&decoded).unwrap();
        let dir = std::env::temp_dir().join(format!("raff-image-probe-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut held: Vec<f64> = (0..5)
            .map(|n| {
                let began = std::time::Instant::now();
                std::fs::write(dir.join(format!("{n}.png")), &png).unwrap();
                write_thumbnail(&dir, format!("{n}.thumb.png"), &decoded).unwrap();
                began.elapsed().as_secs_f64() * 1000.0
            })
            .collect();
        held.sort_by(f64::total_cmp);
        println!(
            "image_lock_probe: png={} bytes, held median={:.1}ms min={:.1}ms max={:.1}ms",
            png.len(),
            held[2],
            held[0],
            held[4]
        );
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn retina_thumbnail_fits_without_cropping() {
        let wide = image::DynamicImage::new_rgba8(1000, 100);
        let wide_thumb = wide.thumbnail(THUMB_MAX_W, THUMB_MAX_H);
        assert_eq!(wide_thumb.dimensions(), (128, 13));

        let tall = image::DynamicImage::new_rgba8(100, 1000);
        let tall_thumb = tall.thumbnail(THUMB_MAX_W, THUMB_MAX_H);
        assert_eq!(tall_thumb.dimensions(), (8, 80));

        let square = image::DynamicImage::new_rgba8(800, 800);
        let square_thumb = square.thumbnail(THUMB_MAX_W, THUMB_MAX_H);
        assert_eq!(square_thumb.dimensions(), (80, 80));
    }

    #[test]
    fn thumbnail_filename_is_returned_only_after_a_successful_write() {
        let root = std::env::temp_dir().join(format!("raff-thumb-test-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let source = image::DynamicImage::new_rgba8(640, 480);

        let name = "preview.thumb.png".to_string();
        assert_eq!(write_thumbnail(&root, name.clone(), &source), Some(name));
        let decoded = image::open(root.join("preview.thumb.png")).unwrap();
        assert_eq!(decoded.dimensions(), (107, 80));

        let missing_parent = root.join("missing");
        assert_eq!(
            write_thumbnail(&missing_parent, "never-written.png".into(), &source),
            None
        );
    }
}
