//! «الرفوف»' engine (م-ر٢، §٨.٣): a copy to rack n and a paste from it, with
//! the system clipboard given back as it was — what the lab proved in ت-٤
//! (zero wrong pastes, zero lost copies), moved into رفّ under `OwnWrites`.
//!
//! **Copy** (the gate held from the snapshot to the restore): checks that
//! touch no pasteboard ← the keys let go ← the session ← [gate: snapshot S,
//! C0, the front app unchanged, ⌘C, the count moves, 40 ms settle → C1, the
//! front app still the one pressed in, read R between two counts, S back if
//! the count is still C1] ← no secret enters a rack ← the rack.
//!
//! **Paste:** an empty rack is refused first ← checks ← keys ← session ←
//! [gate: S, the rack written → C1] ← ⌘V into the app pressed in ←
//! `AwaitingRestore{S, C1, gen}` ← 400 ms (+50 per MB; a late first read of
//! the lazy promise lengthens it, never shortens it) ← [gate: S if the
//! generation and C1 still hold].
//!
//! The session (from the lab's `session.rs`): one operation at a time and no
//! queue (`PasteTicket`'s lesson) — a press waits 250 ms for a busy one, then
//! is dropped; a press during `AwaitingRestore` takes the pending snapshot
//! (the user's clipboard) and never a fresh one, unless the user copied since
//! (review ٣). The guard (`Turn`) puts the session right whichever way an
//! operation ends, a panic included. Lock order: the session, then the gate,
//! then the store; the racks' lock alone, after them all.
//!
//! **What remains, known:** a foreign write in the 40–500 ms between ⌘C and
//! the read — Universal Clipboard from another device, say — would be read
//! into the rack: the app in front and a still count are checked, but a real
//! app marks nothing of its own, so the lab's guard has no product form. And
//! a quit by signal (`kill`) is not flushed: only رفّ's own quit is.
//!
//! **A locked rack** (المرحلة ١٣ب): a copy is sealed as it lands, never
//! asking, and its text is never said («••••»). A paste opens it first —
//! the owner is asked once per session, and a cancel touches nothing — then
//! goes out as any paste does, marked `ConcealedType` and `TransientType`, and
//! is cleared after `wipe_after` if nothing was written since (ت١٠٩).
//!
//! The lab's fourteen review fixes come with their tests: the deferred
//! deadline (١), the user's copy between pastes (٣), a failed restore called
//! a failure (٤), the pending restore flushed at quit (٥), the provider kept
//! alive and forgotten (٧), a declared type with no data (٨), a secret never
//! read (١٢), a thread that cannot start (١٣), the timer count under a panic
//! (١٤). The lab's guards that only fit a lab (its sentinel, its own target
//! process) have no place here; in their stead the password field fails
//! closed (١٥) and a single huge type is measured before it is copied (١٦).

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, OnceLock};
use std::time::{Duration, Instant};

use objc2::rc::Retained;
use objc2_app_kit::NSPasteboard;

use crate::i18n::{plural, t, tf};
use crate::locked_rack::Error as LockError;
use crate::macos::{FocusedField, FrontApp, PasteAccess, KEY_C, KEY_V};
use crate::monitor::OwnWrites;
use crate::pb_snapshot::{self as pb, Budget, Provider, SnapError, Snapshot};
use crate::racks::{RackContent, RackStore, LOCKED_GLIMPSE};
use crate::storage::RackKind;

// ─── The session ─────────────────────────────────────────────────────────────

/// How long a new press waits for a busy session before it is dropped.
pub const BUSY_WAIT: Duration = Duration::from_millis(250);

enum State<S> {
    Idle,
    Busy,
    Awaiting { snap: S, c1: isize, gen: u64 },
}

struct Inner<S> {
    state: State<S>,
    gen: u64,
}

pub struct Session<S> {
    inner: Mutex<Inner<S>>,
    freed: Condvar,
    /// The generation whose snapshot the running operation inherited and has
    /// not used yet (0: none). Atomic, not under the lock: it is read while
    /// the gate is held, and the order is the session, then the gate.
    carried: AtomicU64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
    Busy,
}

/// What came of a restore's deadline.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Deadline {
    /// Same generation, count still C1: S written back.
    Restored,
    /// Same generation, the count moved: the user wrote after us, kept.
    Kept,
    /// Another generation, or nothing waiting: nothing to do.
    Stale,
    /// An operation that inherited this generation's snapshot is still
    /// deciding: the timer asks again shortly (review ١).
    Deferred,
    /// Same generation and C1, but the write failed: the rack's content is
    /// still on the clipboard.
    Failed,
}

#[cfg(test)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Idle,
    Busy,
    Awaiting,
}

impl<S> Session<S> {
    pub const fn new() -> Self {
        Self {
            inner: Mutex::new(Inner {
                state: State::Idle,
                gen: 0,
            }),
            freed: Condvar::new(),
            carried: AtomicU64::new(0),
        }
    }

    fn lock(&self) -> MutexGuard<'_, Inner<S>> {
        // A panic inside an operation does not make every press after it one:
        // the guard puts the state right in its `Drop`.
        self.inner
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    #[cfg(test)]
    pub fn phase(&self) -> Phase {
        match self.lock().state {
            State::Idle => Phase::Idle,
            State::Busy => Phase::Busy,
            State::Awaiting { .. } => Phase::Awaiting,
        }
    }

    /// Starts an operation, waiting up to `wait` if one is running.
    pub fn begin(&self, wait: Duration) -> Result<Turn<'_, S>, Refused> {
        let started = Instant::now();
        let mut inner = self.lock();
        loop {
            match std::mem::replace(&mut inner.state, State::Busy) {
                State::Idle => {
                    return Ok(Turn {
                        session: self,
                        snap: None,
                        carried: None,
                        settled: false,
                    })
                }
                State::Awaiting { snap, c1, gen } => {
                    self.carried.store(gen, Ordering::SeqCst);
                    return Ok(Turn {
                        session: self,
                        snap: Some(snap),
                        carried: Some(Carried { c1, gen }),
                        settled: false,
                    });
                }
                State::Busy => {
                    let waited = started.elapsed();
                    if waited >= wait {
                        return Err(Refused::Busy);
                    }
                    inner = self
                        .freed
                        .wait_timeout(inner, wait - waited)
                        .unwrap_or_else(|poisoned| poisoned.into_inner())
                        .0;
                }
            }
        }
    }

    /// The generation a restore waits on, if one does.
    pub fn awaiting_gen(&self) -> Option<u64> {
        match self.lock().state {
            State::Awaiting { gen, .. } => Some(gen),
            _ => None,
        }
    }

    /// Called at a restore's deadline. `restore` is shown the snapshot and C1
    /// and says what it did, or `None` when it could not try now — the gate
    /// is taken (review ٥) — and the wait stays as it was, to be asked again.
    /// It runs with the session locked, so no operation starts in the middle
    /// of it; it must not wait on anything, the gate included.
    pub fn on_deadline(
        &self,
        gen: u64,
        restore: impl FnOnce(&S, isize) -> Option<Deadline>,
    ) -> Deadline {
        let mut inner = self.lock();
        let outcome = match &inner.state {
            State::Awaiting { gen: g, snap, c1 } if *g == gen => restore(snap, *c1),
            State::Busy if self.carried.load(Ordering::SeqCst) == gen => return Deadline::Deferred,
            _ => return Deadline::Stale,
        };
        let Some(outcome) = outcome else {
            return Deadline::Deferred;
        };
        // Dropped here, and overwritten as it goes.
        inner.state = State::Idle;
        drop(inner);
        self.freed.notify_all();
        outcome
    }
}

struct Carried {
    c1: isize,
    gen: u64,
}

/// The running operation. Holds no lock: the session is `Busy` while it lives.
pub struct Turn<'a, S> {
    session: &'a Session<S>,
    snap: Option<S>,
    carried: Option<Carried>,
    settled: bool,
}

impl<S> Turn<'_, S> {
    #[cfg(test)]
    pub fn has_pending(&self) -> bool {
        self.carried.is_some()
    }

    pub fn pending_c1(&self) -> Option<isize> {
        self.carried.as_ref().map(|c| c.c1)
    }

    /// The pending snapshot if there is one, else what `take` takes now.
    pub fn snapshot_or<E>(&mut self, take: impl FnOnce() -> Result<S, E>) -> Result<&S, E> {
        if self.snap.is_none() {
            self.snap = Some(take()?);
        }
        Ok(self.snap.as_ref().expect("just set"))
    }

    /// Takes the snapshot to restore it itself: the earlier wait does not
    /// come back after this.
    pub fn take_snapshot(&mut self) -> Option<S> {
        if self.carried.take().is_some() {
            self.session.carried.store(0, Ordering::SeqCst);
        }
        self.snap.take()
    }

    /// The paste sent ⌘V: the session waits to restore, under a new
    /// generation, which the timer is given.
    pub fn await_restore(mut self, snap: S, c1: isize) -> u64 {
        let mut inner = self.session.lock();
        inner.gen += 1;
        let gen = inner.gen;
        inner.state = State::Awaiting { snap, c1, gen };
        self.settled = true;
        self.snap = None;
        if self.carried.take().is_some() {
            self.session.carried.store(0, Ordering::SeqCst);
        }
        gen
    }
}

impl<S> Drop for Turn<'_, S> {
    fn drop(&mut self) {
        if self.settled {
            return;
        }
        let mut inner = self.session.lock();
        self.session.carried.store(0, Ordering::SeqCst);
        inner.state = match (self.snap.take(), self.carried.take()) {
            // Inherited and unused: the wait comes back with its generation,
            // and its timer finds it.
            (Some(snap), Some(Carried { c1, gen })) => State::Awaiting { snap, c1, gen },
            // Our own snapshot, nothing written yet, or none: dropped (and
            // overwritten as it goes).
            _ => State::Idle,
        };
        drop(inner);
        self.session.freed.notify_all();
    }
}

// ─── What the engine needs from رفّ and the Mac ──────────────────────────────

/// The settings and state a rack operation is judged by, read before the
/// session is taken, so nothing under the gate waits on the store.
#[derive(Clone, Debug)]
pub struct Rules {
    pub enabled: bool,
    pub count: u8,
    pub capture_enabled: bool,
    /// A pause on now. «تجاهل النسخة التالية» is not one here: it is about the
    /// next copy the user makes, and a rack's copy gives the clipboard back.
    pub paused: bool,
    pub excluded_apps: Vec<String>,
    /// The apps kept in memory alone (4.1): what is copied in one goes on a
    /// temporary rack or queue alone.
    pub memory_apps: Vec<String>,
    /// «أعد حافظة النظام كما كانت».
    pub restore: bool,
    /// «لا تحفظ ما يشبه مفتاحًا سريًا» (IMP-10): what looks like a key is
    /// not copied to a rack either, now that the racks are on disk.
    pub skip_secrets: bool,
    /// «بلا استعادة» (ت١١٠): a paste into one of these leaves the rack's
    /// content on the clipboard.
    pub no_restore_apps: Vec<String>,
}

impl Default for Rules {
    fn default() -> Self {
        Self {
            enabled: true,
            count: 3,
            capture_enabled: true,
            paused: false,
            excluded_apps: Vec::new(),
            memory_apps: Vec::new(),
            restore: true,
            skip_secrets: false,
            no_restore_apps: Vec::new(),
        }
    }
}

/// Everything the engine touches outside itself: the system's in the app, a
/// fake in the tests.
pub trait Platform: Send + Sync + 'static {
    /// The pasteboard, or `None` in a test run of رفّ (ت٤٨).
    fn board(&self) -> Option<Retained<NSPasteboard>>;
    fn front(&self) -> FrontApp;
    fn wait_released(&self, key: Option<u16>, cap: Duration) -> Result<Duration, Duration>;
    /// ⌘ with `key`, as a hand presses it, in the frontmost app.
    fn post_cmd(&self, key: u16) -> bool;
    fn ax_trusted(&self) -> bool;
    fn focused_field(&self) -> FocusedField;
    fn paste_access(&self) -> PasteAccess;
    fn rules(&self) -> Rules;
    /// One of `apps` held the front at some moment since `since` (4.1), as
    /// the capture judges its window. None by default: the tests' platform
    /// has no activations.
    fn memory_app_since(&self, apps: &[String], since: Instant) -> Option<String> {
        let _ = (apps, since);
        None
    }
    fn panel_shown(&self) -> bool;
    fn gate(&self) -> &OwnWrites;
    fn racks(&self) -> &RackStore;
}

#[derive(Clone, Copy, Debug)]
pub struct Config {
    /// How long to wait for the user's keys to be let go.
    pub release_cap: Duration,
    /// How long ⌘C has to move the count.
    pub copy_wait: Duration,
    /// How long the count must hold still to be C1.
    pub settle: Duration,
    pub paste_min: Duration,
    pub per_mb: Duration,
    pub paste_cap: Duration,
    /// Added to a late first read of the promise.
    pub grace: Duration,
    /// A paste's content is a lazy promise.
    pub lazy: bool,
    pub budget: Budget,
    /// A restored secret is cleared after this, if nothing was written since
    /// (ت١٠٩).
    pub wipe_after: Duration,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            release_cap: Duration::from_millis(1000),
            copy_wait: Duration::from_millis(500),
            settle: Duration::from_millis(40),
            paste_min: Duration::from_millis(400),
            per_mb: Duration::from_millis(50),
            paste_cap: Duration::from_millis(1500),
            grace: Duration::from_millis(150),
            lazy: true,
            budget: Budget::default(),
            wipe_after: Duration::from_secs(60),
        }
    }
}

/// Why an operation did not happen, said with its reason and its step.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Why {
    RacksOff,
    NoSuchRack(u8),
    Empty(u8),
    /// A queue rack already holds its most (المرحلة ١٣).
    QueueFull(u8),
    ClipboardOff,
    NoAccessibility,
    SecureField,
    FieldUnknown,
    PasteDenied,
    Paused,
    CaptureOff,
    Excluded,
    /// The app is kept in memory alone (4.1) and the rack is written to
    /// disk: a temporary rack or queue alone takes its copy.
    MemoryOnly(u8),
    KeysHeld,
    Busy,
    Snapshot(SnapError),
    FrontChanged,
    NotSent,
    NothingCopied,
    Moved,
    Concealed,
    WriteFailed,
    RestoreFailed,
    /// The owner dismissed the confirmation to open a locked rack.
    LockCancelled,
    /// The owner could not be confirmed.
    LockNotConfirmed,
    /// A locked rack sealed on another Mac, a restored copy, or under keys
    /// this Mac no longer holds: it opens nowhere here.
    LockedElsewhere(u8),
    /// A locked rack whose sealed bytes or keys changed on disk.
    LockDamaged(u8),
    /// This Mac's Secure Enclave would not open a key raff had checked.
    LockUnusable(u8),
    /// No Secure Enclave here: a locked rack takes nothing.
    LockUnavailable,
    /// Anything else about a locked rack.
    LockFailed,
}

/// The rack asked for holds nothing (`paste_from_rack`, المرحلة ١٢).
pub const RACK_EMPTY: &str = "raff/rack-empty";
/// The racks need Accessibility, and it is not granted (ت١١١).
pub const NEEDS_ACCESSIBILITY: &str = "raff/needs-accessibility";

/// A locked rack's refusal, said for rack `n`. A confirmation the system
/// withdrew reads as dismissed: nothing was pasted either way.
fn locked_why(n: u8, err: LockError) -> Why {
    match err {
        LockError::Cancelled | LockError::NeedsConfirmation => Why::LockCancelled,
        LockError::NotConfirmed => Why::LockNotConfirmed,
        LockError::OtherDevice => Why::LockedElsewhere(n),
        LockError::Damaged => Why::LockDamaged(n),
        LockError::KeyUnusable => Why::LockUnusable(n),
        LockError::Unavailable => Why::LockUnavailable,
        LockError::Bridge { code, message } => {
            // The bridge's words, never a secret (`LockedRack.swift`).
            crate::startup_trace::mark_with(|| {
                format!("RACK locked n={n} bridge {code}: {message}")
            });
            Why::LockFailed
        }
    }
}

impl Why {
    /// The reason and its step, in the language in use.
    pub fn say(&self) -> String {
        self.say_as(&|n| n.to_string())
    }

    /// The same, with each rack called what `label` calls it — its name
    /// beside its number (3.2).
    pub fn say_as(&self, label: &dyn Fn(u8) -> String) -> String {
        let (key, rack) = match self {
            Why::RacksOff => ("racks.why.off", None),
            Why::NoSuchRack(n) => ("racks.why.no_such_rack", Some(n)),
            Why::Empty(n) => ("racks.why.empty", Some(n)),
            Why::QueueFull(n) => {
                let max = plural("racks.count.items", crate::storage::MAX_QUEUE as u64);
                return tf("racks.why.queue_full", &[("n", &label(*n)), ("max", &max)]);
            }
            Why::ClipboardOff => ("racks.why.clipboard_off", None),
            // ت١١١: dropped after an update, or never granted — the one
            // step that covers both.
            Why::NoAccessibility => ("racks.why.no_accessibility", None),
            Why::SecureField => ("racks.why.secure_field", None),
            Why::FieldUnknown => ("racks.why.field_unknown", None),
            Why::PasteDenied => ("racks.why.paste_denied", None),
            Why::Paused => ("racks.why.paused", None),
            Why::CaptureOff => ("racks.why.capture_off", None),
            Why::Excluded => ("racks.why.excluded", None),
            Why::MemoryOnly(n) => ("racks.why.memory_only", Some(n)),
            Why::KeysHeld => ("racks.why.keys_held", None),
            Why::Busy => ("racks.why.busy", None),
            Why::Snapshot(SnapError::FilePromise) => ("racks.why.file_promise", None),
            Why::Snapshot(SnapError::OverBytes | SnapError::OverTime) => {
                ("racks.why.clipboard_too_big", None)
            }
            Why::Snapshot(_) => ("racks.why.snapshot_failed", None),
            Why::FrontChanged => ("racks.why.front_changed", None),
            Why::NotSent => ("racks.why.not_sent", None),
            Why::NothingCopied => ("racks.why.nothing_copied", None),
            Why::Moved => ("racks.why.moved", None),
            Why::Concealed => ("racks.why.concealed", None),
            Why::WriteFailed => ("racks.why.write_failed", None),
            Why::RestoreFailed => ("racks.why.restore_failed", None),
            Why::LockCancelled => ("racks.why.lock_cancelled", None),
            Why::LockNotConfirmed => ("racks.why.lock_not_confirmed", None),
            Why::LockedElsewhere(n) => ("racks.why.locked_elsewhere", Some(n)),
            Why::LockDamaged(n) => ("racks.why.lock_damaged", Some(n)),
            Why::LockUnusable(n) => ("racks.why.lock_unusable", Some(n)),
            Why::LockUnavailable => ("racks.why.lock_unavailable", None),
            Why::LockFailed => ("racks.why.lock_failed", None),
        };
        match rack {
            // No such rack has no name: its number alone.
            Some(n) if matches!(self, Why::NoSuchRack(_)) => tf(key, &[("n", n)]),
            Some(n) => tf(key, &[("n", &label(*n))]),
            None => t(key).to_string(),
        }
    }

    /// The code a page words it by (`paste_from_rack`): the four the panel
    /// asks about before anything moves, and «تعذّر اللصق» for the rest.
    pub fn code(&self) -> &'static str {
        match self {
            Why::RacksOff => crate::racks::RACKS_OFF,
            Why::NoSuchRack(_) => crate::racks::NO_SUCH_RACK,
            Why::Empty(_) => RACK_EMPTY,
            Why::QueueFull(_) => crate::racks::QUEUE_FULL,
            Why::NoAccessibility => NEEDS_ACCESSIBILITY,
            Why::ClipboardOff => crate::commands::err::CLIPBOARD_OFF,
            Why::LockCancelled => crate::racks::LOCK_CANCELLED,
            Why::LockNotConfirmed => crate::racks::LOCK_NOT_CONFIRMED,
            Why::LockedElsewhere(_) => crate::racks::LOCKED_ELSEWHERE,
            Why::LockDamaged(_) => crate::racks::LOCKED_DAMAGED,
            Why::LockUnavailable => crate::racks::LOCKED_UNAVAILABLE,
            Why::MemoryOnly(_) => crate::capture_policy::MEMORY_ONLY_RACK,
            _ => crate::commands::err::PASTE_FAILED,
        }
    }

    /// A state the user chose (a pause, capture off, an excluded app) is a
    /// warning; everything else is a failure.
    pub fn is_warning(&self) -> bool {
        matches!(
            self,
            Why::Paused | Why::CaptureOff | Why::Excluded | Why::MemoryOnly(_) | Why::LockCancelled
        )
    }
}

/// What a rack operation came to, for the HUD, VoiceOver, the menu-bar glyph
/// and the windows.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Event {
    Copied {
        n: u8,
        glimpse: String,
        /// A queue's count after the copy; `None` for the other racks.
        left: Option<usize>,
    },
    Pasted {
        n: u8,
        glimpse: String,
        /// A queue's count left after the paste; `None` for the other racks.
        left: Option<usize>,
    },
    Failed {
        paste: bool,
        n: u8,
        why: Why,
    },
    /// The panel is shown, so the shortcut is the panel's to answer: it puts
    /// the selected row on the rack (المرحلة ١٢). No ⌘C or ⌘V is sent.
    PanelKey {
        paste: bool,
        n: u8,
    },
}

/// How many characters of a rack's content the HUD and VoiceOver say (§٧.٢).
pub const GLIMPSE: usize = 40;

/// A shortcut's press: when, which key to wait for, and who was in front.
#[derive(Clone, Debug)]
pub struct Press {
    pub at: Instant,
    pub key: Option<u16>,
    pub front: FrontApp,
}

/// What an operation did, for the tests and the trace.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Done {
    Copied,
    Pasted,
    Panel,
}

type Listener = Box<dyn Fn(Event) + Send + Sync>;

/// Lowers the timer count whichever way the timer ends (review ١٤).
struct TimerDone<'a>(&'a Mutex<usize>, &'a Condvar);

impl Drop for TimerDone<'_> {
    fn drop(&mut self) {
        let mut n = self.0.lock().unwrap_or_else(|p| p.into_inner());
        *n = n.saturating_sub(1);
        self.1.notify_all();
    }
}

pub struct Engine<P: Platform> {
    pub platform: P,
    config: Mutex<Config>,
    session: Session<Snapshot>,
    listener: Mutex<Option<Listener>>,
    timers: Mutex<usize>,
    timers_done: Condvar,
    /// The last lazy promise, alive while it may be read (review ٧).
    provider: Mutex<Option<Retained<Provider>>>,
    /// Counts a restored secret left, each to clear once its time comes.
    wipes: Mutex<Vec<isize>>,
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

fn ms(d: Duration) -> f64 {
    d.as_secs_f64() * 1000.0
}

impl<P: Platform> Engine<P> {
    pub fn new(platform: P, config: Config) -> Arc<Self> {
        Arc::new(Self {
            platform,
            config: Mutex::new(config),
            session: Session::new(),
            listener: Mutex::new(None),
            timers: Mutex::new(0),
            timers_done: Condvar::new(),
            provider: Mutex::new(None),
            wipes: Mutex::new(Vec::new()),
        })
    }

    pub fn on_event(&self, f: impl Fn(Event) + Send + Sync + 'static) {
        *lock(&self.listener) = Some(Box::new(f));
    }

    fn emit(&self, event: Event) {
        if let Some(f) = lock(&self.listener).as_ref() {
            f(event);
        }
    }

    fn cfg(&self) -> Config {
        *lock(&self.config)
    }

    #[cfg(test)]
    pub fn phase(&self) -> Phase {
        self.session.phase()
    }

    /// Waits for every restore timer to end.
    #[cfg(test)]
    pub fn wait_restores(&self, cap: Duration) -> bool {
        let started = Instant::now();
        let mut n = lock(&self.timers);
        while *n > 0 {
            let left = cap.saturating_sub(started.elapsed());
            if left.is_zero() {
                return false;
            }
            n = self
                .timers_done
                .wait_timeout(n, left)
                .unwrap_or_else(|p| p.into_inner())
                .0;
        }
        true
    }

    /// At quit: what is pending is given back now, and a restored secret
    /// waiting to be cleared is cleared now, so neither a rack's content nor a
    /// password outlives رفّ on the clipboard (review ٥).
    pub fn flush(self: &Arc<Self>) {
        if let (Some(gen), Some(board)) = (self.session.awaiting_gen(), self.platform.board()) {
            // On the main thread at quit: the gate is tried, never waited on,
            // for a second at most.
            let started = Instant::now();
            while self.restore_now(gen, &board) == Deadline::Deferred
                && started.elapsed() < Duration::from_secs(1)
            {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        self.session_ended();
        // رفّ quits: what is in memory alone goes now, overwritten, with a
        // temporary queue's undo memory (3.2).
        self.platform.racks().wipe_temporary();
    }

    /// The screen locked, the Mac is going to sleep, another user switched in
    /// or the user is logging out: a locked paste or a restored password
    /// waiting on the clipboard for its minute goes now — sleep does not
    /// count towards that minute (RA-015). Only if nothing was written since,
    /// as at its time.
    pub fn session_ended(&self) {
        let pending = std::mem::take(&mut *lock(&self.wipes));
        for count in pending {
            self.clear_if(count);
        }
    }

    /// The deadline of generation `gen`, if the gate is free now.
    fn restore_now(self: &Arc<Self>, gen: u64, board: &NSPasteboard) -> Deadline {
        self.session.on_deadline(gen, |snap, c1| {
            let mut held = self.platform.gate().try_hold()?;
            Some(self.restore_if(board, snap, c1, &mut held))
        })
    }

    /// A promise left on the clipboard when S could not come back: written
    /// out as plain data first, so a paste from it is not empty once the
    /// promise forgets (review ٤). Only if the count is still the promise's.
    fn settle_promise(self: &Arc<Self>, board: &NSPasteboard, provider: &Provider, c1: isize) {
        let mut held = self.platform.gate().hold();
        let mut secret_left = None;
        if board.changeCount() == c1 {
            let item = Wiped(provider.payload());
            if let Some(count) = pb::write_marked(board, std::slice::from_ref(&item.0)) {
                *held = Some(count);
                // A locked rack's content stays marked, and goes in its time.
                if item.0.iter().any(|(t, _)| t == pb::CONCEALED) {
                    secret_left = Some(count);
                }
            }
        }
        drop(held);
        provider.forget();
        if let Some(count) = secret_left {
            self.schedule_wipe(count);
        }
    }

    /// Gives S back under the held gate if the count is still C1, trying the
    /// write twice; a restored secret is cleared later (ت١٠٩).
    fn restore_if(
        self: &Arc<Self>,
        board: &NSPasteboard,
        snap: &Snapshot,
        c1: isize,
        held: &mut MutexGuard<'_, Option<isize>>,
    ) -> Deadline {
        if board.changeCount() != c1 {
            return Deadline::Kept;
        }
        for _ in 0..2 {
            if let Some(c2) = pb::restore(board, snap) {
                **held = Some(c2);
                if snap.secret {
                    self.schedule_wipe(c2);
                }
                return Deadline::Restored;
            }
        }
        Deadline::Failed
    }

    /// A restored secret: the password manager would have cleared it, but our
    /// restore moved the count, so it may not. رفّ clears it after
    /// `wipe_after`, only if nothing was written since (ت١٠٩).
    fn schedule_wipe(self: &Arc<Self>, count: isize) {
        lock(&self.wipes).push(count);
        let me = Arc::clone(self);
        let wait = self.cfg().wipe_after;
        let spawned = std::thread::Builder::new()
            .name("rack-wipe".into())
            .spawn(move || {
                std::thread::sleep(wait);
                let still = {
                    let mut wipes = lock(&me.wipes);
                    let before = wipes.len();
                    wipes.retain(|c| *c != count);
                    wipes.len() != before
                };
                if still {
                    objc2::rc::autoreleasepool(|_| me.clear_if(count));
                }
            });
        if spawned.is_err() {
            // No thread to wait in: left for quitting to clear.
            eprintln!("raff: a restored secret will be cleared at quit");
        }
    }

    /// Clears the clipboard under the gate if its count is still `count`.
    fn clear_if(&self, count: isize) {
        let Some(board) = self.platform.board() else {
            return;
        };
        let mut held = self.platform.gate().hold();
        if board.changeCount() == count {
            *held = Some(board.clearContents());
        }
    }

    /// The pending snapshot is out of date: the user copied after our paste
    /// (review ٣). It is dropped, and a fresh one is taken.
    fn drop_stale_inheritance(&self, turn: &mut Turn<'_, Snapshot>, board: &NSPasteboard) {
        if turn
            .pending_c1()
            .is_some_and(|c1| board.changeCount() != c1)
        {
            drop(turn.take_snapshot());
        }
    }

    /// The rack number and the switch.
    fn rack_ok(rules: &Rules, n: u8) -> Result<(), Why> {
        if !rules.enabled {
            return Err(Why::RacksOff);
        }
        if n == 0 || n > rules.count.min(crate::storage::MAX_RACKS) {
            return Err(Why::NoSuchRack(n));
        }
        Ok(())
    }

    /// How many a queue rack holds, `None` for any other kind.
    fn queue_count(&self, n: u8) -> Option<usize> {
        let racks = self.platform.racks();
        crate::rack_queue::is_queue(racks.kind_of(n)).then(|| racks.queued(n))
    }

    fn board(&self) -> Result<Retained<NSPasteboard>, Why> {
        self.platform.board().ok_or(Why::ClipboardOff)
    }

    /// Accessibility, asked before anything that needs it, so a missing
    /// permission is named as itself (review ٦) — dropped after an update
    /// or never granted (ت١١١).
    fn trusted(&self) -> Result<(), Why> {
        if self.platform.ax_trusted() {
            Ok(())
        } else {
            Err(Why::NoAccessibility)
        }
    }

    /// The checks every operation makes before it touches anything, then
    /// waiting for the keys to be let go.
    fn ready(&self, press: &Press, cfg: &Config) -> Result<Duration, Why> {
        if self.platform.paste_access().withholds() {
            return Err(Why::PasteDenied);
        }
        self.platform
            .wait_released(press.key, cfg.release_cap)
            .map_err(|_| Why::KeysHeld)
    }

    // ─── Copy ────────────────────────────────────────────────────────────

    pub fn copy(self: &Arc<Self>, n: u8, press: Press) -> Result<Done, Why> {
        let outcome = self.copy_inner(n, &press);
        match &outcome {
            Ok(Done::Panel) => self.emit(Event::PanelKey { paste: false, n }),
            Ok(_) => {}
            Err(why) => {
                crate::startup_trace::mark_with(|| format!("RACK copy n={n} refused: {why:?}"));
                self.emit(Event::Failed {
                    paste: false,
                    n,
                    why: why.clone(),
                });
            }
        }
        outcome
    }

    fn copy_inner(self: &Arc<Self>, n: u8, press: &Press) -> Result<Done, Why> {
        let rules = self.platform.rules();
        Self::rack_ok(&rules, n)?;
        if self.platform.panel_shown() {
            return Ok(Done::Panel);
        }
        // A full queue refuses before anything is sent or the clipboard touched.
        if self.platform.racks().is_full(n) {
            return Err(Why::QueueFull(n));
        }
        let locked = self.platform.racks().kind_of(n) == RackKind::Locked;
        // So does a locked rack on a Mac that cannot seal.
        if locked && !self.platform.racks().locked_available() {
            return Err(Why::LockUnavailable);
        }
        self.trusted()?;
        // A copy reads what is selected: whatever holds capture back holds
        // this back too (ت١٠٧).
        if !rules.capture_enabled {
            return Err(Why::CaptureOff);
        }
        if rules.paused {
            return Err(Why::Paused);
        }
        if rules.excluded_apps.contains(&press.front.bundle_id) {
            return Err(Why::Excluded);
        }
        // An app kept in memory alone in front since the press (4.1, as the
        // capture judges its window): a rack written to disk refuses it
        // before anything is sent.
        if !crate::capture_policy::rack_takes_memory(self.platform.racks().kind_of(n))
            && (rules.memory_apps.contains(&press.front.bundle_id)
                || self
                    .platform
                    .memory_app_since(&rules.memory_apps, press.at)
                    .is_some())
        {
            return Err(Why::MemoryOnly(n));
        }
        let board = self.board()?;
        let cfg = self.cfg();
        match self.platform.focused_field() {
            FocusedField::Secure => return Err(Why::SecureField),
            FocusedField::Unknown => return Err(Why::FieldUnknown),
            FocusedField::Other => {}
        }
        let released = self.ready(press, &cfg)?;
        let after_release = Instant::now();
        let mut turn = self
            .session
            .begin(BUSY_WAIT)
            .map_err(|Refused::Busy| Why::Busy)?;

        let read = {
            let mut held = self.platform.gate().hold();
            self.drop_stale_inheritance(&mut turn, &board);
            // Not even read when it will not be given back (review ٨). A
            // locked rack's copy is always taken back off the clipboard:
            // left there, the capture loop would keep it as text (RA-001).
            if rules.restore || locked {
                turn.snapshot_or(|| pb::take(&board, &cfg.budget).map_err(Why::Snapshot))?;
            }
            let c0 = board.changeCount();
            if self.platform.front().pid != press.front.pid {
                return Err(Why::FrontChanged);
            }
            let sent_at = Instant::now();
            if !self.platform.post_cmd(KEY_C) {
                return Err(Why::NotSent);
            }
            // The count moves once the app has copied: a look every 10 ms.
            let mut last = c0;
            while sent_at.elapsed() < cfg.copy_wait {
                last = board.changeCount();
                if last != c0 {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            if last == c0 {
                return Err(Why::NothingCopied);
            }
            // Still for `settle`: that count is C1.
            let settling = Instant::now();
            loop {
                std::thread::sleep(cfg.settle);
                let now = board.changeCount();
                if now == last || settling.elapsed() > cfg.copy_wait {
                    break;
                }
                last = now;
            }
            let c1 = last;
            // From here the app's copy is on the clipboard: whatever ends the
            // copy now gives the user's back first (review ٢), if it is
            // still C1 — a later write is the user's.
            let mut give_back = |turn: &mut Turn<'_, Snapshot>, why: Why| match turn.take_snapshot()
            {
                Some(snap) if self.restore_if(&board, &snap, c1, &mut held) == Deadline::Failed => {
                    Why::RestoreFailed
                }
                _ => why,
            };
            // Before a byte of it is read: the app in front is still the one
            // pressed in.
            if self.platform.front().pid != press.front.pid {
                return Err(give_back(&mut turn, Why::FrontChanged));
            }
            let before = board.changeCount();
            let read = pb::read_rack(&board, &cfg.budget);
            let after = board.changeCount();
            if before != c1 || after != c1 {
                return Err(give_back(&mut turn, Why::Moved));
            }
            if let Why::RestoreFailed = give_back(&mut turn, Why::Moved) {
                return Err(Why::RestoreFailed);
            }
            read
        };
        // Past the gate: no secret enters a rack.
        if read.concealed {
            return Err(Why::Concealed);
        }
        let content = RackContent::from_pasteboard(&read, &press.front, crate::storage::now_ms())
            .ok_or(Why::NothingCopied)?;
        // «لا تحفظ ما يشبه مفتاحًا سريًا» keeps it off the racks as it does
        // off the history: the racks are on disk now (review ٢). Not off a
        // locked rack, which keeps nothing as text: it is where one goes.
        if rules.skip_secrets
            && !locked
            && content.png.is_none()
            && crate::secrets::looks_like_secret(&content.text)
        {
            return Err(Why::Concealed);
        }
        let glimpse = if locked {
            LOCKED_GLIMPSE.to_string()
        } else {
            content.glimpse(GLIMPSE)
        };
        drop(turn);
        self.platform
            .racks()
            .put(n, content)
            .map_err(|code| match code {
                crate::racks::QUEUE_FULL => Why::QueueFull(n),
                crate::racks::LOCKED_UNAVAILABLE => Why::LockUnavailable,
                crate::racks::LOCK_FAILED => Why::LockFailed,
                _ => Why::NoSuchRack(n),
            })?;
        let left = self.queue_count(n);
        // Settings saved meanwhile may have taken this rack away: what no
        // window shows does not stay (ت١١٦، review ١٢). Saving empties
        // those racks too (`RackStore::keep`); one of the two catches it.
        let now = self.platform.rules();
        if let Err(why) = Self::rack_ok(&now, n) {
            let _ = self.platform.racks().clear(n);
            return Err(why);
        }
        crate::startup_trace::mark_with(|| {
            format!(
                "RACK copy n={n} release_ms={:.1} engine_ms={:.1} total_ms={:.1}",
                ms(released),
                ms(after_release.elapsed()),
                ms(press.at.elapsed())
            )
        });
        self.emit(Event::Copied { n, glimpse, left });
        Ok(Done::Copied)
    }

    // ─── Paste ───────────────────────────────────────────────────────────

    pub fn paste(self: &Arc<Self>, n: u8, press: Press) -> Result<Done, Why> {
        self.paste_with(n, press, false)
    }

    /// What a paste from rack `n` would be refused for, asked before
    /// anything moves — the panel hides itself only once this passes, and
    /// words the refusal itself: nothing is said or touched here. In the
    /// order the panel expects (المرحلة ١٢).
    pub fn check_paste(&self, n: u8) -> Result<(), Why> {
        Self::rack_ok(&self.platform.rules(), n)?;
        if !self.platform.racks().holds(n) {
            return Err(Why::Empty(n));
        }
        // A locked rack that cannot open here says so before the panel moves.
        if let Some((_, sealed)) = self.platform.racks().get_sealed(n) {
            self.platform
                .racks()
                .sealed_state(&sealed)
                .map_err(|err| locked_why(n, err))?;
        }
        self.trusted()
    }

    /// A locked rack's content, opened: refused first if it cannot open
    /// here, then the owner asked if the session needs it — before the
    /// session, the gate or the clipboard, so a cancel touches nothing.
    fn open_locked(&self, n: u8) -> Result<(String, RackContent), Why> {
        let racks = self.platform.racks();
        let (id, sealed) = racks.get_sealed(n).ok_or(Why::Empty(n))?;
        racks
            .sealed_state(&sealed)
            .map_err(|err| locked_why(n, err))?;
        // What would refuse anyway refuses before the owner is asked.
        self.trusted()?;
        self.board()?;
        let secret = racks
            .open_sealed(&sealed)
            .map_err(|err| locked_why(n, err))?;
        let content =
            RackContent::from_sealed_bytes(secret.as_bytes()).ok_or(Why::LockDamaged(n))?;
        Ok((id, content))
    }

    /// A paste from rack `n`, its text alone when `plain` («لصق كنص عادي»).
    pub fn paste_with(self: &Arc<Self>, n: u8, press: Press, plain: bool) -> Result<Done, Why> {
        let outcome = self.paste_inner(n, &press, plain);
        match &outcome {
            Ok(Done::Panel) => self.emit(Event::PanelKey { paste: true, n }),
            Ok(_) => {}
            Err(why) => {
                crate::startup_trace::mark_with(|| format!("RACK paste n={n} refused: {why:?}"));
                self.emit(Event::Failed {
                    paste: true,
                    n,
                    why: why.clone(),
                });
            }
        }
        outcome
    }

    fn paste_inner(self: &Arc<Self>, n: u8, press: &Press, plain: bool) -> Result<Done, Why> {
        let mut rules = self.platform.rules();
        Self::rack_ok(&rules, n)?;
        if self.platform.panel_shown() {
            return Ok(Done::Panel);
        }
        // An empty rack is refused first, before anything is asked or touched.
        let locked = self.platform.racks().kind_of(n) == RackKind::Locked;
        let (entry, content) = if locked {
            let opened = self.open_locked(n)?;
            // The owner may have taken a while: the settings are the ones of
            // now, not of the press (review ٨).
            rules = self.platform.rules();
            Self::rack_ok(&rules, n)?;
            opened
        } else {
            self.platform.racks().get_first(n).ok_or(Why::Empty(n))?
        };
        let glimpse = if locked {
            LOCKED_GLIMPSE.to_string()
        } else {
            content.glimpse(GLIMPSE)
        };
        let mut item = if plain {
            content.to_plain_item()
        } else {
            content.to_item()
        };
        drop(content);
        // A password manager's mark: clipboard managers keep none of it, and
        // it is cleared in its time (ت١٠٩). `TransientType` comes with every
        // write of رفّ's.
        if locked {
            item.push((pb::CONCEALED.into(), Vec::new()));
        }
        let item = Wiped(item);
        let bytes: usize = item.0.iter().map(|(_, d)| d.len()).sum();
        self.trusted()?;
        let board = self.board()?;
        let cfg = self.cfg();
        let released = self.ready(press, &cfg)?;
        let after_release = Instant::now();
        let restore = rules.restore && !rules.no_restore_apps.contains(&press.front.bundle_id);
        let mut turn = self
            .session
            .begin(BUSY_WAIT)
            .map_err(|Refused::Busy| Why::Busy)?;
        // A promise only when it will be taken back: one left on the
        // clipboard would have to outlive every later paste of it.
        let provider = (cfg.lazy && restore).then(|| Provider::new(item.0.clone()));
        let forget = |p: &Option<Retained<Provider>>| {
            if let Some(p) = p {
                p.forget();
            }
        };

        let c1 = {
            let mut held = self.platform.gate().hold();
            self.drop_stale_inheritance(&mut turn, &board);
            if restore {
                if let Err(why) =
                    turn.snapshot_or(|| pb::take(&board, &cfg.budget).map_err(Why::Snapshot))
                {
                    forget(&provider);
                    return Err(why);
                }
            }
            if self.platform.front().pid != press.front.pid {
                forget(&provider);
                return Err(Why::FrontChanged);
            }
            let written = match &provider {
                Some(p) => pb::write_promised(&board, p),
                None => pb::write_marked(&board, std::slice::from_ref(&item.0)),
            };
            let Some(c1) = written else {
                forget(&provider);
                return Err(Why::WriteFailed);
            };
            *held = Some(c1);
            c1
        };
        // Whatever happens next — the restore, «بلا استعادة», a failure — a
        // locked rack's content still on the clipboard at `wipe_after` goes,
        // unless something was written since.
        if locked {
            self.schedule_wipe(c1);
        }
        if let Some(p) = &provider {
            *lock(&self.provider) = Some(p.clone());
        }

        // ⌘V only into the app the press was made in; else S comes back now.
        // Timed before it is sent: the app reads as the key goes down.
        let sent_at = Instant::now();
        let sent = self.platform.front().pid == press.front.pid && self.platform.post_cmd(KEY_V);
        if !sent {
            let back = turn.take_snapshot().map(|snap| {
                let mut held = self.platform.gate().hold();
                self.restore_if(&board, &snap, c1, &mut held)
            });
            if let Some(p) = &provider {
                if back == Some(Deadline::Failed) {
                    self.settle_promise(&board, p, c1);
                } else {
                    p.forget();
                }
            }
            return Err(if back == Some(Deadline::Failed) {
                Why::RestoreFailed
            } else {
                Why::NotSent
            });
        }
        crate::startup_trace::mark_with(|| {
            format!(
                "RACK paste n={n} release_ms={:.1} engine_to_cmdv_ms={:.1} total_to_cmdv_ms={:.1}",
                ms(released),
                ms(after_release.elapsed()),
                ms(press.at.elapsed())
            )
        });
        // The key is sent: a queue lets go of the item that was pasted — if it
        // is still the first, so a copy added meanwhile stays.
        let left = self.platform.racks().finish_paste(n, &entry);
        self.emit(Event::Pasted { n, glimpse, left });
        if !restore {
            // The rack's content stays, as «بلا استعادة» says. An inherited
            // snapshot goes back to its own timer, which finds the count moved.
            return Ok(Done::Pasted);
        }
        let snap = turn.take_snapshot().expect("taken above");
        let gen = turn.await_restore(snap, c1);
        *lock(&self.timers) += 1;
        let me = Arc::clone(self);
        let mb = u32::try_from(bytes.div_ceil(1024 * 1024)).unwrap_or(u32::MAX);
        let timer_provider = provider.clone();
        let spawned = std::thread::Builder::new()
            .name(format!("rack-restore-{gen}"))
            .spawn(move || {
                objc2::rc::autoreleasepool(|_| {
                    me.restore_after(n, gen, c1, sent_at, mb, timer_provider)
                })
            });
        if spawned.is_err() {
            // No thread for the timer: it waits here, so no wait is ever left
            // without one (review ١٣).
            self.restore_after(n, gen, c1, sent_at, mb, provider);
        }
        Ok(Done::Pasted)
    }

    /// The restore timer: 400 ms plus 50 per MB, lengthened — never shortened
    /// — by a late first read of the promise: `max(min, first_read + grace)`.
    fn restore_after(
        self: &Arc<Self>,
        n: u8,
        gen: u64,
        c1: isize,
        sent_at: Instant,
        mb: u32,
        provider: Option<Retained<Provider>>,
    ) {
        let _done = TimerDone(&self.timers, &self.timers_done);
        let cfg = self.cfg();
        let min = cfg.paste_min + cfg.per_mb.saturating_mul(mb);
        let cap = sent_at + cfg.paste_cap.max(min);
        let mut deadline = sent_at + min;
        loop {
            let now = Instant::now();
            if now < deadline {
                std::thread::sleep(deadline - now);
            }
            let Some(first) = provider.as_ref().and_then(|p| p.first_read()) else {
                break;
            };
            let wanted = (first + cfg.grace).min(cap);
            if wanted > deadline {
                deadline = wanted;
                continue;
            }
            break;
        }
        let board = self.platform.board();
        let outcome = match &board {
            Some(board) => {
                // An inheriting operation still running (review ١), or the
                // gate taken by a capture read (review ٥): asked again until
                // it can be decided. A minute at most; then the wait is left
                // for the next operation to inherit.
                let due = Instant::now();
                loop {
                    let outcome = self.restore_now(gen, board);
                    if outcome != Deadline::Deferred || due.elapsed() > Duration::from_secs(60) {
                        break outcome;
                    }
                    std::thread::sleep(Duration::from_millis(10));
                }
            }
            None => Deadline::Stale,
        };
        if let Some(p) = &provider {
            match (&board, outcome) {
                // The promise may still be on the clipboard: written out
                // first, so it is not left empty (review ٤).
                (Some(board), Deadline::Failed | Deadline::Deferred) => {
                    self.settle_promise(board, p, c1)
                }
                _ => p.forget(),
            }
        }
        crate::startup_trace::mark_with(|| {
            format!(
                "RACK restore n={n} gen={gen} {outcome:?} after_cmdv_ms={:.1}",
                ms(sent_at.elapsed())
            )
        });
        if outcome == Deadline::Failed {
            self.emit(Event::Failed {
                paste: true,
                n,
                why: Why::RestoreFailed,
            });
        }
    }
}

/// A rack's content on its way to the clipboard, overwritten when it goes
/// (review ١٢).
struct Wiped(pb::Item);

impl Drop for Wiped {
    fn drop(&mut self) {
        for (_, d) in self.0.iter_mut() {
            pb::zero(d);
        }
    }
}

// ─── In the app ──────────────────────────────────────────────────────────────

/// The Mac and رفّ's own state.
pub struct SystemPlatform {
    app: tauri::AppHandle,
}

impl Platform for SystemPlatform {
    fn board(&self) -> Option<Retained<NSPasteboard>> {
        crate::macos::rack_pasteboard()
    }
    fn front(&self) -> FrontApp {
        crate::macos::frontmost_app()
    }
    fn wait_released(&self, key: Option<u16>, cap: Duration) -> Result<Duration, Duration> {
        crate::macos::wait_released(key, cap)
    }
    fn post_cmd(&self, key: u16) -> bool {
        crate::macos::send_cmd(key)
    }
    fn ax_trusted(&self) -> bool {
        crate::macos::ax_trusted()
    }
    fn focused_field(&self) -> FocusedField {
        crate::macos::focused_field()
    }
    /// The capture loop's answer, kept under the gate: asking macOS here
    /// would touch the pasteboard outside it (review ٣).
    fn paste_access(&self) -> PasteAccess {
        if crate::monitor::paste_permission_needed() {
            PasteAccess::Asks
        } else {
            PasteAccess::Allowed
        }
    }
    fn rules(&self) -> Rules {
        use tauri::Manager;
        let state = self.app.state::<crate::AppState>();
        let (racks, capture_enabled, excluded_apps, memory_apps, skip_secrets) = {
            let store = crate::lock_store(&state.store);
            (
                store.settings.racks.clone(),
                store.settings.capture_enabled,
                // With the apps whose policy refuses capture (4.1).
                crate::capture_policy::blocked_apps(&store.settings),
                crate::capture_policy::memory_apps(&store.settings),
                store.settings.skip_secrets,
            )
        };
        let paused = crate::lock_pause(&state.pause).holds_capture();
        Rules {
            enabled: racks.enabled,
            count: racks.count,
            capture_enabled,
            paused,
            excluded_apps,
            memory_apps,
            restore: racks.restore_clipboard,
            skip_secrets,
            no_restore_apps: racks.no_restore_apps,
        }
    }
    fn memory_app_since(&self, apps: &[String], since: Instant) -> Option<String> {
        if apps.is_empty() {
            return None;
        }
        let now = Instant::now();
        crate::monitor::memory_app_in_window(
            &crate::macos::activation_snapshot(),
            apps,
            "",
            now,
            now.saturating_duration_since(since),
        )
    }
    fn panel_shown(&self) -> bool {
        crate::panel::is_shown()
    }
    fn gate(&self) -> &OwnWrites {
        use tauri::Manager;
        &self.app.state::<crate::AppState>().inner().own_writes
    }
    fn racks(&self) -> &RackStore {
        use tauri::Manager;
        &self.app.state::<crate::AppState>().inner().racks
    }
}

static ENGINE: OnceLock<Arc<Engine<SystemPlatform>>> = OnceLock::new();

/// How long a rack operation chosen from the menu waits for it to close.
const MENU_SETTLE: Duration = Duration::from_millis(120);

/// Once, at launch: the engine, and where its events go.
pub fn init(app: &tauri::AppHandle) {
    let engine = Engine::new(SystemPlatform { app: app.clone() }, Config::default());
    let handle = app.clone();
    engine.on_event(move |event| crate::hud::on_rack_event(&handle, event));
    let _ = ENGINE.set(engine);
}

/// A rack shortcut or menu item, on the main thread: the press is taken now
/// — who is in front, which key to wait for — and the work goes to a thread
/// of its own at once. The shortcut plugin holds its lock while its handler
/// runs (§٨.٤), and the dance waits on the keys and the target app.
pub fn start(paste: bool, n: u8, key: Option<u16>) {
    let Some(engine) = ENGINE.get().cloned() else {
        return;
    };
    let press = Press {
        at: Instant::now(),
        key,
        front: crate::macos::frontmost_app(),
    };
    let from_menu = key.is_none();
    let spawned = std::thread::Builder::new()
        .name(format!("rack-{}-{n}", if paste { "paste" } else { "copy" }))
        .spawn(move || {
            // From the menu-bar menu: a moment for the menu to finish
            // closing, so its own tracking takes no ⌘ meant for the app
            // (review ١٤).
            if from_menu {
                std::thread::sleep(MENU_SETTLE);
            }
            objc2::rc::autoreleasepool(|_| {
                let _ = if paste {
                    engine.paste(n, press)
                } else {
                    engine.copy(n, press)
                };
            })
        });
    if spawned.is_err() {
        eprintln!("raff: no thread for a rack operation; nothing was done");
    }
}

/// The panel's paste from a rack (المرحلة ١٢): a chip clicked, or a rack's
/// paste shortcut pressed with the panel shown. As a rack's shortcut does,
/// with the panel out of the way first: the refusals are asked before it
/// moves, then the panel hides, the app it was opened over takes the front
/// again, and the engine pastes there. `true` once pasted; `false` when
/// there is no app to paste into (the panel was opened over رفّ itself).
#[tauri::command(async)]
pub async fn paste_from_rack(
    window: tauri::WebviewWindow,
    app: tauri::AppHandle,
    n: u8,
    plain: bool,
) -> Result<bool, String> {
    crate::access::require(&window, "paste_from_rack")?;
    use tauri::Manager;
    let engine = ENGINE
        .get()
        .cloned()
        .ok_or(crate::commands::err::PASTE_FAILED)?;
    engine
        .check_paste(n)
        .map_err(|why| why.code().to_string())?;
    let own = std::process::id() as i32;
    let target = {
        let state = app.state::<crate::AppState>();
        let pid = *crate::lock_previous_app(&state.previous_app);
        pid
    }
    .filter(|pid| *pid > 0 && *pid != own);
    let (tell, done) = std::sync::mpsc::channel();
    let handle = app.clone();
    crate::macos::dispatch_to_main(move || {
        crate::panel::hide(&handle);
        if let Some(pid) = target {
            crate::macos::activate_app(pid);
        }
        let _ = tell.send(());
    });
    let Some(pid) = target else {
        return Ok(false);
    };
    tauri::async_runtime::spawn_blocking(move || {
        let _ = done.recv_timeout(Duration::from_secs(2));
        // As the panel's own paste waits for the app to take the front.
        std::thread::sleep(PANEL_ACTIVATE_DELAY);
        let press = Press {
            at: Instant::now(),
            key: None,
            front: crate::macos::frontmost_app(),
        };
        if press.front.pid != pid {
            return Ok(false);
        }
        objc2::rc::autoreleasepool(|_| engine.paste_with(n, press, plain))
            .map(|done| done == Done::Pasted)
            .map_err(|why| why.code().to_string())
    })
    .await
    .map_err(|_| crate::commands::err::PASTE_FAILED.to_string())?
}

/// How long the app the panel was opened over is given to take the front
/// before ⌘V (paste.rs waits as long).
const PANEL_ACTIVATE_DELAY: Duration = Duration::from_millis(150);

/// The switcher's paste (المرحلة ١٣): rack `n` into `front`, the app that
/// was in front when the switcher opened. The switcher has just let go of
/// the key; the app's window is given the time the panel's paste gives it
/// before ⌘V, and the engine refuses if another app took the front since.
pub fn paste_from_switcher(n: u8, plain: bool, front: FrontApp) {
    let Some(engine) = ENGINE.get().cloned() else {
        return;
    };
    let spawned = std::thread::Builder::new()
        .name(format!("rack-switch-{n}"))
        .spawn(move || {
            std::thread::sleep(PANEL_ACTIVATE_DELAY);
            let press = Press {
                at: Instant::now(),
                key: None,
                front,
            };
            objc2::rc::autoreleasepool(|_| {
                let _ = engine.paste_with(n, press, plain);
            })
        });
    if spawned.is_err() {
        eprintln!("raff: no thread for the switcher's paste; nothing was done");
    }
}

/// The session's end (`rack_wipe::on_lock`): what waits to be wiped off the
/// clipboard goes now, on a thread of its own — the gate may be held by an
/// operation, and the lock's notice comes on the main thread.
pub fn session_ended() {
    let Some(engine) = ENGINE.get().cloned() else {
        return;
    };
    let spawned = std::thread::Builder::new()
        .name("rack-session-ended".into())
        .spawn(move || objc2::rc::autoreleasepool(|_| engine.session_ended()));
    if spawned.is_err() {
        eprintln!("raff: no thread to wipe the clipboard at the lock; left to its time");
    }
}

/// At quit: nothing pending stays on the clipboard.
pub fn flush() {
    if let Some(engine) = ENGINE.get() {
        engine.flush();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::pb_snapshot::testing::{private_board, text, types, write_raw, Private};
    use crate::pb_snapshot::{CONCEALED, TEXT, TRANSIENT};
    use objc2::Message;
    use std::sync::atomic::{AtomicBool, AtomicI32, AtomicUsize};

    // ─── The session (the lab's tests) ───────────────────────────────────

    struct Snap(u32, Arc<AtomicUsize>);
    impl Drop for Snap {
        fn drop(&mut self) {
            self.1.fetch_add(1, Ordering::SeqCst);
        }
    }

    fn snap(id: u32, drops: &Arc<AtomicUsize>) -> Snap {
        Snap(id, drops.clone())
    }

    #[test]
    fn one_operation_at_a_time_and_a_second_press_is_dropped_not_queued() {
        let s: Session<Snap> = Session::new();
        let first = s.begin(BUSY_WAIT).unwrap();
        assert_eq!(s.phase(), Phase::Busy);
        let started = Instant::now();
        let second = s.begin(Duration::from_millis(60));
        let waited = started.elapsed();
        assert_eq!(second.err(), Some(Refused::Busy));
        assert!(waited >= Duration::from_millis(60), "{waited:?}");
        assert!(
            waited < Duration::from_millis(200),
            "then dropped: {waited:?}"
        );
        drop(first);
        assert_eq!(s.phase(), Phase::Idle);
    }

    #[test]
    fn a_waiting_press_runs_when_the_busy_one_ends_within_the_wait() {
        let s: Arc<Session<Snap>> = Arc::new(Session::new());
        let first = s.begin(BUSY_WAIT).unwrap();
        let s2 = s.clone();
        let waiter = std::thread::spawn(move || {
            let started = Instant::now();
            (s2.begin(BUSY_WAIT).is_ok(), started.elapsed())
        });
        std::thread::sleep(Duration::from_millis(80));
        drop(first);
        let (ok, waited) = waiter.join().unwrap();
        assert!(ok);
        assert!(
            waited >= Duration::from_millis(70) && waited < BUSY_WAIT,
            "{waited:?}"
        );
    }

    #[test]
    fn a_paste_waits_for_restore_and_the_timer_restores_only_its_own_generation() {
        let drops = Arc::new(AtomicUsize::new(0));
        let s: Session<Snap> = Session::new();
        let gen = s
            .begin(BUSY_WAIT)
            .unwrap()
            .await_restore(snap(1, &drops), 41);
        assert_eq!(s.phase(), Phase::Awaiting);
        assert_eq!(
            s.on_deadline(gen + 7, |_, _| panic!("a stranger's generation")),
            Deadline::Stale
        );
        let mut seen = None;
        assert_eq!(
            s.on_deadline(gen, |sn, c1| {
                seen = Some((sn.0, c1));
                Some(Deadline::Restored)
            }),
            Deadline::Restored
        );
        assert_eq!(seen, Some((1, 41)));
        assert_eq!(s.phase(), Phase::Idle);
        assert_eq!(drops.load(Ordering::SeqCst), 1);
        assert_eq!(
            s.on_deadline(gen, |_, _| panic!("not twice")),
            Deadline::Stale
        );
    }

    #[test]
    fn a_press_during_awaiting_inherits_the_pending_snapshot_and_takes_no_new_one() {
        let drops = Arc::new(AtomicUsize::new(0));
        let s: Session<Snap> = Session::new();
        let old = s
            .begin(BUSY_WAIT)
            .unwrap()
            .await_restore(snap(1, &drops), 41);
        let mut turn = s.begin(Duration::ZERO).expect("waiting is not busy");
        assert!(turn.has_pending());
        assert_eq!(turn.pending_c1(), Some(41));
        let got = turn
            .snapshot_or(|| -> Result<Snap, ()> { panic!("no fresh snapshot while awaiting") })
            .unwrap()
            .0;
        assert_eq!(got, 1, "the user's own clipboard");
        let sn = turn.take_snapshot().unwrap();
        let new = turn.await_restore(sn, 57);
        assert!(new > old);
        assert_eq!(
            s.on_deadline(old, |_, _| panic!("the old one restores nothing")),
            Deadline::Stale
        );
        assert_eq!(
            s.on_deadline(new, |sn, c1| Some(if sn.0 == 1 && c1 == 57 {
                Deadline::Restored
            } else {
                Deadline::Failed
            })),
            Deadline::Restored
        );
        assert_eq!(drops.load(Ordering::SeqCst), 1, "one snapshot all the way");
    }

    #[test]
    fn an_inherited_snapshot_left_unused_goes_back_to_its_timer() {
        let drops = Arc::new(AtomicUsize::new(0));
        let s: Session<Snap> = Session::new();
        let gen = s
            .begin(BUSY_WAIT)
            .unwrap()
            .await_restore(snap(1, &drops), 41);
        {
            let turn = s.begin(Duration::ZERO).unwrap();
            assert!(turn.has_pending());
        }
        assert_eq!(s.phase(), Phase::Awaiting);
        assert_eq!(drops.load(Ordering::SeqCst), 0);
        assert_eq!(
            s.on_deadline(gen, |_, _| Some(Deadline::Restored)),
            Deadline::Restored
        );
    }

    /// Review ١: the deadline comes while an inheriting operation runs.
    #[test]
    fn a_timer_due_while_an_inheriting_turn_runs_waits_for_it_instead_of_giving_up() {
        let drops = Arc::new(AtomicUsize::new(0));
        let s: Session<Snap> = Session::new();
        let gen = s
            .begin(BUSY_WAIT)
            .unwrap()
            .await_restore(snap(1, &drops), 41);
        let turn = s.begin(Duration::ZERO).unwrap();
        assert_eq!(
            s.on_deadline(gen, |_, _| panic!("not while it runs")),
            Deadline::Deferred
        );
        drop(turn);
        assert_eq!(
            s.on_deadline(gen, |_, _| Some(Deadline::Restored)),
            Deadline::Restored
        );
    }

    #[test]
    fn a_panic_inside_an_operation_leaves_the_session_usable() {
        let s: Arc<Session<Snap>> = Arc::new(Session::new());
        let s2 = s.clone();
        let r = std::thread::spawn(move || {
            let _turn = s2.begin(BUSY_WAIT).unwrap();
            panic!("a fault inside the dance");
        })
        .join();
        assert!(r.is_err());
        assert_eq!(s.phase(), Phase::Idle);
        assert!(s.begin(Duration::ZERO).is_ok());
    }

    // ─── The engine, with a fake app to copy from and paste into ─────────

    /// An app of our own making: ⌘C writes its «selection» to the test's
    /// private pasteboard, ⌘V reads what is there.
    /// The test's private pasteboard, made shareable for the engine's
    /// platform, which must be `Send` and `Sync`.
    struct Board(Retained<NSPasteboard>);
    // SAFETY: the engine reaches it only under the gate, one thread at a
    // time, and a test only while nothing is pending; AppKit's own rule
    // (`macos::test_clipboard::run`) is one user at a time, which holds.
    unsafe impl Send for Board {}
    // SAFETY: as above.
    unsafe impl Sync for Board {}

    struct Fake {
        board: Board,
        front: AtomicI32,
        /// After this many asks of «who is in front?» another app is (-1: never).
        front_switch_after: AtomicI32,
        trusted: AtomicBool,
        field: Mutex<FocusedField>,
        access: Mutex<PasteAccess>,
        held: AtomicBool,
        selection: Mutex<Option<(String, bool)>>,
        pasted: Mutex<Vec<String>>,
        /// The types on the clipboard at each ⌘V.
        pasted_types: Mutex<Vec<Vec<String>>>,
        /// The user copies this right after ⌘V: during the wait to restore.
        user_copy_after_paste: Mutex<Option<String>>,
        rules: Mutex<Rules>,
        /// Settings saved while ⌘C runs: the racks fall to one.
        shrink_on_copy: AtomicBool,
        panel: AtomicBool,
        cmds: AtomicUsize,
        gate: OwnWrites,
        racks: RackStore,
        bundle: String,
    }

    impl Fake {
        fn with_racks(board: &NSPasteboard, racks: RackStore) -> Self {
            Self {
                board: Board(board.retain()),
                front: AtomicI32::new(100),
                front_switch_after: AtomicI32::new(-1),
                trusted: AtomicBool::new(true),
                field: Mutex::new(FocusedField::Other),
                access: Mutex::new(PasteAccess::Allowed),
                held: AtomicBool::new(false),
                selection: Mutex::new(None),
                pasted: Mutex::new(Vec::new()),
                pasted_types: Mutex::new(Vec::new()),
                user_copy_after_paste: Mutex::new(None),
                rules: Mutex::new(Rules::default()),
                shrink_on_copy: AtomicBool::new(false),
                panel: AtomicBool::new(false),
                cmds: AtomicUsize::new(0),
                gate: OwnWrites::new(),
                racks,
                bundle: "com.example.target".into(),
            }
        }

        fn pb(&self) -> Retained<NSPasteboard> {
            self.board.0.clone()
        }

        fn select(&self, s: &str, concealed: bool) {
            *lock(&self.selection) = Some((s.into(), concealed));
        }

        fn rules(&self, f: impl FnOnce(&mut Rules)) {
            f(&mut lock(&self.rules));
        }
    }

    impl Platform for Fake {
        fn board(&self) -> Option<Retained<NSPasteboard>> {
            Some(self.pb())
        }
        fn front(&self) -> FrontApp {
            if self.front_switch_after.load(Ordering::SeqCst) == 0 {
                self.front.store(999, Ordering::SeqCst);
            }
            self.front_switch_after.fetch_sub(1, Ordering::SeqCst);
            FrontApp {
                pid: self.front.load(Ordering::SeqCst),
                name: "Target".into(),
                bundle_id: self.bundle.clone(),
            }
        }
        fn wait_released(&self, _: Option<u16>, cap: Duration) -> Result<Duration, Duration> {
            if self.held.load(Ordering::SeqCst) {
                Err(cap)
            } else {
                Ok(Duration::ZERO)
            }
        }
        fn post_cmd(&self, key: u16) -> bool {
            self.cmds.fetch_add(1, Ordering::SeqCst);
            match key {
                KEY_C => {
                    if self.shrink_on_copy.load(Ordering::SeqCst) {
                        lock(&self.rules).count = 1;
                    }
                    if let Some((s, concealed)) = lock(&self.selection).clone() {
                        let mut item = vec![(TEXT.to_string(), s.into_bytes())];
                        if concealed {
                            item.push((CONCEALED.into(), Vec::new()));
                        }
                        write_raw(&self.pb(), &[item]);
                    }
                }
                KEY_V => {
                    lock(&self.pasted).push(text(&self.pb()).unwrap_or_default());
                    lock(&self.pasted_types).push(types(&self.pb()));
                    if let Some(user) = lock(&self.user_copy_after_paste).take() {
                        write_raw(&self.pb(), &[vec![(TEXT.into(), user.into_bytes())]]);
                    }
                }
                _ => {}
            }
            true
        }
        fn ax_trusted(&self) -> bool {
            self.trusted.load(Ordering::SeqCst)
        }
        fn focused_field(&self) -> FocusedField {
            *lock(&self.field)
        }
        fn paste_access(&self) -> PasteAccess {
            *lock(&self.access)
        }
        fn rules(&self) -> Rules {
            lock(&self.rules).clone()
        }
        fn panel_shown(&self) -> bool {
            self.panel.load(Ordering::SeqCst)
        }
        fn gate(&self) -> &OwnWrites {
            &self.gate
        }
        fn racks(&self) -> &RackStore {
            &self.racks
        }
    }

    fn quick() -> Config {
        Config {
            paste_min: Duration::from_millis(60),
            per_mb: Duration::from_millis(10),
            paste_cap: Duration::from_millis(300),
            grace: Duration::from_millis(30),
            lazy: false,
            wipe_after: Duration::from_millis(80),
            ..Config::default()
        }
    }

    struct Rig {
        p: Private,
        e: Arc<Engine<Fake>>,
        events: Arc<Mutex<Vec<Event>>>,
    }

    fn rig(cfg: Config) -> Rig {
        rig_with_racks(cfg, RackStore::new())
    }

    fn rig_with_racks(cfg: Config, racks: RackStore) -> Rig {
        let p = private_board();
        let e = Engine::new(Fake::with_racks(&p.board, racks), cfg);
        let events = Arc::new(Mutex::new(Vec::new()));
        let seen = events.clone();
        e.on_event(move |event| lock(&seen).push(event));
        Rig { p, e, events }
    }

    impl Rig {
        fn press(&self) -> Press {
            Press {
                at: Instant::now(),
                key: Some(19),
                front: self.e.platform.front(),
            }
        }
        fn user(&self, s: &str) -> isize {
            write_raw(&self.p.board, &[vec![(TEXT.into(), s.as_bytes().to_vec())]])
        }
        fn clip(&self) -> Option<String> {
            text(&self.p.board)
        }
        fn rack_text(&self, n: u8) -> Option<String> {
            self.e.platform.racks.get(n).map(|c| c.text.clone())
        }
        fn put(&self, n: u8, s: &str) {
            let read = pb::Read {
                item: vec![(TEXT.into(), s.as_bytes().to_vec())],
                concealed: false,
            };
            let source = FrontApp::default();
            self.e
                .platform
                .racks
                .put(n, RackContent::from_pasteboard(&read, &source, 1).unwrap())
                .unwrap();
        }
        fn cmds(&self) -> usize {
            self.e.platform.cmds.load(Ordering::SeqCst)
        }
        /// The capture loop's poll, as `monitor::look` judges a change.
        fn poll_sees_own(&self) -> bool {
            let count = self.p.board.changeCount();
            self.e.platform.gate.hold().take() == Some(count)
        }
    }

    #[test]
    fn copy_puts_the_selection_on_the_rack_and_gives_back_the_users_clipboard() {
        let r = rig(quick());
        r.user("RAFF-USER-0");
        r.e.platform.select("RAFF-COPY-0", false);
        assert_eq!(r.e.copy(2, r.press()), Ok(Done::Copied));
        assert_eq!(r.rack_text(2).as_deref(), Some("RAFF-COPY-0"));
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-USER-0"),
            "the clipboard as it was"
        );
        assert!(
            r.poll_sees_own(),
            "the capture loop sees our restore, reads nothing"
        );
        assert_eq!(r.e.phase(), Phase::Idle);
        assert_eq!(
            lock(&r.events)[0],
            Event::Copied {
                n: 2,
                glimpse: "RAFF-COPY-0".into(),
                left: None,
            }
        );
    }

    #[test]
    fn no_selection_means_nothing_copied_and_the_clipboard_untouched() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-1");
        assert_eq!(r.e.copy(1, r.press()), Err(Why::NothingCopied));
        assert_eq!(r.p.board.changeCount(), c, "not written");
        assert!(r.e.platform.racks.get(1).is_none());
    }

    /// Review ٢ (المرحلة ١٣): «لا تحفظ ما يشبه مفتاحًا سريًا» holds for a
    /// rack's copy too — the racks are on disk now — and the user's
    /// clipboard is given back all the same.
    #[test]
    fn a_copy_that_looks_like_a_key_is_refused_when_asked() {
        let r = rig(quick());
        r.user("RAFF-USER-S");
        let key =
            "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaA\n-----END OPENSSH PRIVATE KEY-----";
        r.e.platform.rules(|rules| rules.skip_secrets = true);
        r.e.platform.select(key, false);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::Concealed));
        assert!(r.e.platform.racks.get(1).is_none());
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-S"));
        // Off, as it is by default: copied as anything else.
        r.e.platform.rules(|rules| rules.skip_secrets = false);
        r.e.platform.select(key, false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
    }

    #[test]
    fn a_secret_never_enters_a_rack_but_the_clipboard_is_still_given_back() {
        let r = rig(quick());
        r.user("RAFF-USER-2");
        r.e.platform.select("hunter2", true);
        assert_eq!(r.e.copy(3, r.press()), Err(Why::Concealed));
        assert!(r.e.platform.racks.get(3).is_none());
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-2"));
    }

    /// المرحلة ١٣: rack 1 as a queue.
    fn queue_on_rack_one(r: &Rig) {
        let settings = crate::storage::RackSettings {
            kinds: vec![crate::storage::RackKind::Queue],
            ..Default::default()
        };
        r.e.platform.racks.configure(&settings);
    }

    #[test]
    fn a_copy_to_a_queue_is_added_at_its_end_and_says_how_many() {
        let r = rig(quick());
        queue_on_rack_one(&r);
        r.user("RAFF-USER-Q");
        for (i, word) in ["RAFF-Q-1", "RAFF-Q-2"].into_iter().enumerate() {
            r.e.platform.select(word, false);
            assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
            assert_eq!(r.e.platform.racks.queued(1), i + 1);
        }
        assert_eq!(
            r.rack_text(1).as_deref(),
            Some("RAFF-Q-1"),
            "the first stays first"
        );
        let events = lock(&r.events);
        assert!(
            matches!(
                events[1],
                Event::Copied {
                    n: 1,
                    left: Some(2),
                    ..
                }
            ),
            "{events:?}"
        );
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-Q"));
    }

    #[test]
    fn a_full_queue_refuses_a_copy_before_any_key_is_sent() {
        let r = rig(quick());
        queue_on_rack_one(&r);
        for i in 0..crate::storage::MAX_QUEUE {
            r.put(1, &format!("RAFF-FULL-{i}"));
        }
        let c = r.user("RAFF-USER-F");
        r.e.platform.select("one more", false);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::QueueFull(1)));
        assert_eq!(r.cmds(), 0, "no ⌘C");
        assert_eq!(r.p.board.changeCount(), c, "the clipboard untouched");
        assert_eq!(r.e.platform.racks.queued(1), crate::storage::MAX_QUEUE);
        assert_eq!(
            r.rack_text(1).as_deref(),
            Some("RAFF-FULL-0"),
            "nothing dropped"
        );
        assert!(matches!(
            lock(&r.events).last(),
            Some(Event::Failed {
                why: Why::QueueFull(1),
                paste: false,
                ..
            })
        ));
        assert!(Why::QueueFull(1).say().contains("20"));
    }

    #[test]
    fn a_paste_from_a_queue_sends_the_first_and_then_lets_it_go() {
        let r = rig(quick());
        queue_on_rack_one(&r);
        r.user("RAFF-USER-P");
        r.put(1, "RAFF-FIRST");
        r.put(1, "RAFF-SECOND");
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.e.platform.racks.queued(1), 1);
        assert_eq!(r.rack_text(1).as_deref(), Some("RAFF-SECOND"));
        assert!(matches!(
            lock(&r.events).last(),
            Some(Event::Pasted {
                n: 1,
                left: Some(1),
                ..
            })
        ));
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.e.platform.racks.queued(1), 0);
        assert_eq!(r.e.paste(1, r.press()), Err(Why::Empty(1)));
    }

    #[test]
    fn a_paste_that_is_not_sent_leaves_the_queue_whole() {
        let r = rig(quick());
        queue_on_rack_one(&r);
        r.put(1, "RAFF-KEPT");
        // The app in front is not the one pressed in by the time ⌘V is due.
        let press = r.press();
        r.e.platform.front_switch_after.store(1, Ordering::SeqCst);
        assert_eq!(r.e.paste(1, press), Err(Why::NotSent));
        assert_eq!(r.e.platform.racks.queued(1), 1);
    }

    #[test]
    fn a_normal_rack_keeps_what_was_pasted_from_it() {
        let r = rig(quick());
        r.put(1, "RAFF-STAYS");
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.rack_text(1).as_deref(), Some("RAFF-STAYS"));
        assert!(matches!(
            lock(&r.events).last(),
            Some(Event::Pasted { left: None, .. })
        ));
    }

    /// ت١٢٥: a secret is stopped past the gate, before a rack, so it never
    /// reaches what the disk writer is given — and nothing is written.
    #[test]
    fn a_secret_is_never_written_to_the_racks_folder() {
        let dir = std::env::temp_dir().join(format!("raff-rack-secret-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let racks = RackStore::open(&dir, &crate::storage::RackSettings::default());
        let r = rig_with_racks(quick(), racks);
        r.user("RAFF-USER-S");
        r.e.platform.select("RAFF-SECRET-hunter2", true);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::Concealed));
        r.e.platform.select("RAFF-PUBLIC", false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
        let mut seen = String::new();
        for entry in std::fs::read_dir(dir.join("racks")).unwrap().flatten() {
            seen.push_str(&String::from_utf8_lossy(
                &std::fs::read(entry.path()).unwrap(),
            ));
        }
        assert!(seen.contains("RAFF-PUBLIC"), "what may be kept is kept");
        assert!(!seen.contains("hunter2"), "a secret never");
        // And in the source: the secret is refused before the rack's `put`.
        let src = include_str!("rack_session.rs");
        let copy = &src[src.find("fn copy_inner(").unwrap()..];
        let copy = &copy[..copy.find("\n    }\n").unwrap()];
        assert!(copy.find("read.concealed").unwrap() < copy.find(".put(n, content)").unwrap());
        let _ = std::fs::remove_dir_all(dir);
    }

    /// ت١٠٧: the restore snapshot lives in `rack_session` and `pb_snapshot`
    /// and nothing there reaches the racks' folder; nor does the folder's
    /// writer take anything of theirs.
    #[test]
    fn the_restore_snapshot_never_reaches_the_racks_folder() {
        for (name, src) in [
            ("rack_session.rs", include_str!("rack_session.rs")),
            ("pb_snapshot.rs", include_str!("pb_snapshot.rs")),
        ] {
            let production = src.split("\n#[cfg(test)]\nmod ").next().unwrap();
            for disk in [
                "rack_disk",
                "racks.json",
                "fs::write",
                "File::create",
                "persist(",
            ] {
                assert!(!production.contains(disk), "{name}: {disk}");
            }
        }
        let disk = include_str!("rack_disk.rs");
        let disk = disk.split("\n#[cfg(test)]\nmod ").next().unwrap();
        for snapshot in ["pb_snapshot", "Snapshot", "rack_session"] {
            assert!(!disk.contains(snapshot), "rack_disk.rs: {snapshot}");
        }
        let racks = include_str!("racks.rs");
        let racks = racks.split("\n#[cfg(test)]\nmod ").next().unwrap();
        // It reads what a rack's copy read (`pb_snapshot::Read`), never the
        // user's own clipboard taken for the restore (`Snapshot`, `take`).
        assert!(!racks.contains("Snapshot") && !racks.contains("pb_snapshot::take"));
    }

    #[test]
    fn a_changed_front_app_stops_before_any_key() {
        let r = rig(quick());
        r.user("RAFF-USER-3");
        r.e.platform.select("x", false);
        let press = r.press();
        r.e.platform.front.store(555, Ordering::SeqCst);
        assert_eq!(r.e.copy(1, press), Err(Why::FrontChanged));
        assert_eq!(r.cmds(), 0);
    }

    #[test]
    fn held_keys_and_missing_trust_refuse_without_touching_anything() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-4");
        r.e.platform.select("x", false);
        r.e.platform.held.store(true, Ordering::SeqCst);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::KeysHeld));
        r.e.platform.held.store(false, Ordering::SeqCst);
        r.e.platform.trusted.store(false, Ordering::SeqCst);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::NoAccessibility));
        r.put(1, "r");
        assert_eq!(r.e.paste(1, r.press()), Err(Why::NoAccessibility));
        assert_eq!(r.p.board.changeCount(), c);
        assert_eq!(r.cmds(), 0);
    }

    /// REPORT-2 §٤ (observation ١٥): where Accessibility cannot say what has
    /// the focus, no ⌘C is sent. The lab let it through.
    #[test]
    fn the_password_field_check_fails_closed() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-5");
        r.e.platform.select("x", false);
        *lock(&r.e.platform.field) = FocusedField::Secure;
        assert_eq!(r.e.copy(1, r.press()), Err(Why::SecureField));
        *lock(&r.e.platform.field) = FocusedField::Unknown;
        assert_eq!(r.e.copy(1, r.press()), Err(Why::FieldUnknown));
        assert_eq!(r.cmds(), 0, "no ⌘C either way");
        assert_eq!(r.p.board.changeCount(), c);
        // A paste is not a read: a password field may take one (ت١٠٧).
        r.put(1, "RAFF-RACK-5");
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
    }

    /// ت١٠٧: a pause, capture turned off and an excluded app stop a copy to
    /// the racks; a paste from them still works.
    #[test]
    fn a_pause_capture_off_and_an_excluded_app_stop_a_copy_but_not_a_paste() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-6");
        r.e.platform.select("x", false);
        r.put(2, "RAFF-RACK-6");
        type Case = (fn(&mut Rules), Why);
        let cases: [Case; 3] = [
            (|rules| rules.paused = true, Why::Paused),
            (|rules| rules.capture_enabled = false, Why::CaptureOff),
            (
                |rules| rules.excluded_apps = vec!["com.example.target".into()],
                Why::Excluded,
            ),
        ];
        for (set, why) in cases {
            r.e.platform.rules(|rules| *rules = Rules::default());
            r.e.platform.rules(set);
            assert_eq!(r.e.copy(1, r.press()), Err(why.clone()), "{why:?}");
            assert!(why.is_warning());
            assert_eq!(r.cmds(), 0, "{why:?}: no ⌘C");
            assert_eq!(r.p.board.changeCount(), c);
        }
        r.e.platform.rules(|rules| rules.paused = true);
        assert_eq!(
            r.e.paste(2, r.press()),
            Ok(Done::Pasted),
            "a paste still works"
        );
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(*lock(&r.e.platform.pasted), ["RAFF-RACK-6"]);
        assert_eq!(
            Why::Paused.say(),
            "الالتقاط موقوف، فلا يُنسخ شيء إلى الرفوف. استأنفه من قائمة رفّ."
        );
    }

    /// 4.1 (Sultan's decision): a copy from an app kept in memory alone goes
    /// on a temporary rack or queue alone; a rack written to disk refuses it
    /// before ⌘C is sent, with the panel's own code.
    #[test]
    fn a_memory_app_copies_to_a_temporary_rack_alone() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-M");
        r.e.platform.select("رسالة في الذاكرة", false);
        r.e.platform
            .rules(|rules| rules.memory_apps = vec!["com.example.target".into()]);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::MemoryOnly(1)));
        assert_eq!(r.cmds(), 0, "no ⌘C");
        assert_eq!(r.p.board.changeCount(), c);
        assert!(r.e.platform.racks.get(1).is_none());
        assert_eq!(
            Why::MemoryOnly(1).code(),
            crate::capture_policy::MEMORY_ONLY_RACK
        );
        assert!(Why::MemoryOnly(1).is_warning());
        for kind in [
            crate::storage::RackKind::Temporary,
            crate::storage::RackKind::TemporaryQueue,
        ] {
            r.e.platform.racks.configure(&crate::storage::RackSettings {
                kinds: vec![kind],
                ..Default::default()
            });
            assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied), "{kind:?}");
        }
        r.e.platform
            .racks
            .configure(&crate::storage::RackSettings::default());
        r.e.platform.rules(|rules| *rules = Rules::default());
    }

    #[test]
    fn the_racks_off_or_a_rack_past_the_count_is_refused_first() {
        let r = rig(quick());
        r.e.platform.rules(|rules| rules.enabled = false);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::RacksOff));
        r.e.platform.rules(|rules| *rules = Rules::default());
        assert_eq!(r.e.copy(4, r.press()), Err(Why::NoSuchRack(4)));
        assert_eq!(r.e.paste(0, r.press()), Err(Why::NoSuchRack(0)));
        assert_eq!(r.cmds(), 0);
    }

    /// ت-٤ اللوحة: with the panel shown, the shortcut is the panel's — it
    /// puts the selected row on the rack — and no key is sent.
    #[test]
    fn with_the_panel_shown_the_shortcut_is_handed_to_it() {
        let r = rig(quick());
        r.e.platform.panel.store(true, Ordering::SeqCst);
        r.put(1, "x");
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Panel));
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Panel));
        assert_eq!(r.cmds(), 0);
        assert_eq!(
            *lock(&r.events),
            [
                Event::PanelKey { paste: false, n: 1 },
                Event::PanelKey { paste: true, n: 1 }
            ]
        );
    }

    #[test]
    fn a_withheld_clipboard_refuses_before_the_dance() {
        let r = rig(quick());
        r.e.platform.select("x", false);
        *lock(&r.e.platform.access) = PasteAccess::Asks;
        assert_eq!(r.e.copy(1, r.press()), Err(Why::PasteDenied));
        assert_eq!(r.cmds(), 0);
    }

    #[test]
    fn paste_puts_the_rack_into_the_app_then_gives_back_the_clipboard() {
        let r = rig(quick());
        r.user("RAFF-USER-7");
        r.put(1, "RAFF-RACK-1");
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.e.phase(), Phase::Awaiting);
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(*lock(&r.e.platform.pasted), ["RAFF-RACK-1"]);
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-7"));
        assert!(r.poll_sees_own());
        assert_eq!(r.e.phase(), Phase::Idle);
    }

    #[test]
    fn a_user_copy_during_the_wait_is_kept() {
        let r = rig(quick());
        r.user("RAFF-USER-8");
        r.put(2, "RAFF-RACK-2");
        *lock(&r.e.platform.user_copy_after_paste) = Some("RAFF-NEWCOPY-8".into());
        r.e.paste(2, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-NEWCOPY-8"),
            "the user's copy stays"
        );
    }

    #[test]
    fn an_empty_rack_is_refused_first_without_touching_anything() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-9");
        r.e.platform.trusted.store(false, Ordering::SeqCst);
        assert_eq!(
            r.e.paste(3, r.press()),
            Err(Why::Empty(3)),
            "empty before trust"
        );
        assert_eq!(r.p.board.changeCount(), c);
        assert_eq!(r.cmds(), 0);
        assert_eq!(Why::Empty(3).say(), "الرفّ 3 فارغ.");
    }

    #[test]
    fn a_second_paste_during_the_wait_inherits_the_users_clipboard_and_restores_it_once() {
        let r = rig(quick());
        r.user("RAFF-USER-10");
        r.put(1, "RAFF-RACK-A");
        r.put(2, "RAFF-RACK-B");
        r.e.paste(1, r.press()).unwrap();
        r.e.paste(2, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(*lock(&r.e.platform.pasted), ["RAFF-RACK-A", "RAFF-RACK-B"]);
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-USER-10"),
            "no rack content left"
        );
    }

    #[test]
    fn a_copy_during_the_wait_gives_back_the_users_clipboard_not_the_rack() {
        let r = rig(quick());
        r.user("RAFF-USER-11");
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        r.e.platform.select("RAFF-COPY-11", false);
        assert_eq!(r.e.copy(3, r.press()), Ok(Done::Copied));
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-11"));
        assert_eq!(r.rack_text(3).as_deref(), Some("RAFF-COPY-11"));
        assert_eq!(r.e.phase(), Phase::Idle);
    }

    /// «أعد حافظة النظام كما كانت» off, or a «بلا استعادة» app (ت١١٠): the
    /// rack's content stays, as in Keyboard Maestro, and the user's
    /// clipboard is not even read.
    #[test]
    fn without_restore_or_in_a_no_restore_app_the_rack_stays_on_the_clipboard() {
        for setting in [
            |rules: &mut Rules| rules.restore = false,
            |rules: &mut Rules| rules.no_restore_apps = vec!["com.example.target".into()],
        ] {
            let r = rig(quick());
            r.user("RAFF-USER-12");
            r.put(1, "RAFF-RACK-12");
            r.e.platform.rules(setting);
            assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
            assert_eq!(r.e.phase(), Phase::Idle, "nothing waits to restore");
            assert!(r.e.wait_restores(Duration::from_millis(200)));
            assert_eq!(r.clip().as_deref(), Some("RAFF-RACK-12"));
        }
    }

    #[test]
    fn a_front_change_after_the_rack_is_written_restores_at_once_and_sends_no_cmd_v() {
        let r = rig(quick());
        r.user("RAFF-USER-13");
        r.put(1, "RAFF-RACK-1");
        let press = r.press();
        // The ask under the gate finds the app; the one before ⌘V does not.
        r.e.platform.front_switch_after.store(1, Ordering::SeqCst);
        assert_eq!(r.e.paste(1, press), Err(Why::NotSent));
        assert_eq!(r.cmds(), 0, "no ⌘V into another app");
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-USER-13"),
            "given back at once"
        );
        assert_eq!(r.e.phase(), Phase::Idle);
    }

    #[test]
    fn a_lazy_rack_is_delivered_when_read_and_forgotten_after() {
        let r = rig(Config {
            lazy: true,
            ..quick()
        });
        r.user("RAFF-USER-14");
        r.put(2, "RAFF-RACK-LAZY");
        r.e.paste(2, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(*lock(&r.e.platform.pasted), ["RAFF-RACK-LAZY"]);
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-14"));
        let provider = lock(&r.e.provider).clone().unwrap();
        assert!(
            provider.types().is_empty(),
            "the promise keeps nothing after"
        );
    }

    /// Review ١ end to end: a paste waits, a copy inherits its snapshot and
    /// fails after the timer came due. The user's clipboard must come back.
    #[test]
    fn a_timer_due_during_a_failing_inheriting_copy_still_restores() {
        let r = rig(Config {
            copy_wait: Duration::from_millis(250),
            ..quick()
        });
        r.user("RAFF-USER-15");
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        // No selection: ⌘C writes nothing, the copy fails after 250 ms, and
        // the 60 ms timer came due well before.
        assert_eq!(r.e.copy(2, r.press()), Err(Why::NothingCopied));
        assert!(r.e.wait_restores(Duration::from_secs(3)));
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-USER-15"),
            "no rack content left"
        );
        assert_eq!(r.e.phase(), Phase::Idle);
    }

    /// Review ٣: the user copies after our paste, then pastes again before
    /// the timer: the old S is not inherited.
    #[test]
    fn a_user_copy_between_two_pastes_is_what_comes_back() {
        let r = rig(Config {
            paste_min: Duration::from_millis(300),
            ..quick()
        });
        r.user("RAFF-USER-16");
        r.put(1, "RAFF-RACK-A");
        r.put(2, "RAFF-RACK-B");
        r.e.paste(1, r.press()).unwrap();
        r.user("RAFF-NEWCOPY-16");
        r.e.paste(2, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(3)));
        assert_eq!(r.clip().as_deref(), Some("RAFF-NEWCOPY-16"));
    }

    #[test]
    fn flush_gives_back_what_is_pending_at_once() {
        let r = rig(Config {
            paste_min: Duration::from_millis(500),
            ..quick()
        });
        r.user("RAFF-USER-17");
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        r.e.flush();
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-17"));
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(r.e.phase(), Phase::Idle);
    }

    /// ت١٠٩, tested with a made-up secret's mark on a private pasteboard: a
    /// restored password is cleared after `wipe_after` if nothing was
    /// written since — and only then.
    #[test]
    fn a_restored_secret_is_cleared_after_its_time_only_if_nothing_was_written() {
        let r = rig(quick());
        write_raw(
            &r.p.board,
            &[vec![
                (TEXT.into(), b"RAFF-SECRET".to_vec()),
                (CONCEALED.into(), Vec::new()),
            ]],
        );
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(r.clip().as_deref(), Some("RAFF-SECRET"), "given back first");
        assert!(types(&r.p.board).iter().any(|t| t == CONCEALED));
        // Waited on, not slept: a busy machine may run the wipe late.
        let started = Instant::now();
        while r.clip().is_some() && started.elapsed() < Duration::from_secs(3) {
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(r.clip(), None, "cleared once its time came");
        assert!(r.poll_sees_own(), "رفّ's clear is not a copy");
        // One private pasteboard at a time: this one goes before the next.
        drop(r);

        // A copy after the restore is never cleared.
        let r = rig(quick());
        write_raw(
            &r.p.board,
            &[vec![
                (TEXT.into(), b"RAFF-SECRET".to_vec()),
                (CONCEALED.into(), Vec::new()),
            ]],
        );
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        r.user("RAFF-USER-AFTER");
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-AFTER"));
        drop(r);

        // And a clipboard without the mark is never cleared.
        let r = rig(quick());
        r.user("RAFF-PLAIN");
        r.put(1, "RAFF-RACK-1");
        r.e.paste(1, r.press()).unwrap();
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        std::thread::sleep(Duration::from_millis(250));
        assert_eq!(r.clip().as_deref(), Some("RAFF-PLAIN"));
    }

    // ─── The independent review ─────────────────────────────────────────

    /// Review ٢: the app in front changes after ⌘C, so nothing goes on the
    /// rack — and the user's own clipboard must still come back.
    #[test]
    fn a_front_change_after_cmd_c_still_gives_back_the_users_clipboard() {
        let r = rig(quick());
        r.user("RAFF-USER-30");
        r.e.platform.select("RAFF-COPY-30", false);
        let press = r.press();
        // The ask before ⌘C finds the app; the one after it does not.
        r.e.platform.front_switch_after.store(1, Ordering::SeqCst);
        assert_eq!(r.e.copy(1, press), Err(Why::FrontChanged));
        assert!(r.e.platform.racks.get(1).is_none());
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-30"), "given back");
    }

    /// Review ٦: without the permission, the reason is the permission —
    /// not a field Accessibility could not see.
    #[test]
    fn without_accessibility_the_reason_is_the_permission_not_the_field() {
        let r = rig(quick());
        r.e.platform.trusted.store(false, Ordering::SeqCst);
        *lock(&r.e.platform.field) = FocusedField::Unknown;
        assert_eq!(r.e.copy(1, r.press()), Err(Why::NoAccessibility));
    }

    /// Review ٨: with «أعد حافظة النظام» off, a copy does not read the
    /// user's clipboard at all — a file on it is no reason to refuse.
    #[test]
    fn a_copy_without_restore_does_not_read_the_users_clipboard() {
        let r = rig(quick());
        write_raw(
            &r.p.board,
            &[vec![(
                "com.apple.pasteboard.promised-file-url".into(),
                b"y".to_vec(),
            )]],
        );
        r.e.platform.rules(|rules| rules.restore = false);
        r.e.platform.select("RAFF-COPY-31", false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
        assert_eq!(r.rack_text(1).as_deref(), Some("RAFF-COPY-31"));
        assert_eq!(r.clip().as_deref(), Some("RAFF-COPY-31"), "left as copied");
    }

    /// Review ١٢ (ت١١٦): the racks fall to one while a copy to rack 2 runs.
    /// What no window shows does not stay in memory.
    #[test]
    fn a_copy_to_a_rack_the_settings_just_removed_keeps_nothing() {
        let r = rig(quick());
        r.user("RAFF-USER-32");
        r.e.platform.select("RAFF-COPY-32", false);
        r.e.platform.shrink_on_copy.store(true, Ordering::SeqCst);
        assert_eq!(r.e.copy(2, r.press()), Err(Why::NoSuchRack(2)));
        assert!(r.e.platform.racks.get(2).is_none());
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-32"));
    }

    /// Review ٥: a restore that waits for the gate — a capture read held up
    /// by a slow app — does not hold the session meanwhile, so nothing else
    /// waits on it without a limit; it restores once the gate is free.
    #[test]
    fn a_restore_waiting_for_the_gate_does_not_hold_the_session() {
        let r = rig(quick());
        r.user("RAFF-USER-33");
        r.put(1, "RAFF-RACK-33");
        r.e.paste(1, r.press()).unwrap();
        let held = r.e.platform.gate.hold();
        // Past the 60 ms deadline, with the gate held here.
        std::thread::sleep(Duration::from_millis(150));
        let e = Arc::clone(&r.e);
        let (tell, answer) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = tell.send(e.phase());
        });
        let phase = answer.recv_timeout(Duration::from_millis(200));
        drop(held);
        assert_eq!(phase, Ok(Phase::Awaiting), "the session answers at once");
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-33"));
    }

    // ─── The panel's paste from a rack (المرحلة ١٢) ──────────────────────

    /// Clicking a rack's chip in the panel asks before anything moves: the
    /// panel words the refusals, in this order, and nothing is touched.
    #[test]
    fn a_paste_the_panel_asks_for_is_refused_in_order_before_anything_moves() {
        let r = rig(quick());
        let c = r.user("RAFF-USER-40");
        r.e.platform.trusted.store(false, Ordering::SeqCst);
        r.e.platform.rules(|rules| rules.enabled = false);
        assert_eq!(r.e.check_paste(1), Err(Why::RacksOff));
        r.e.platform.rules(|rules| *rules = Rules::default());
        assert_eq!(r.e.check_paste(4), Err(Why::NoSuchRack(4)));
        assert_eq!(r.e.check_paste(1), Err(Why::Empty(1)));
        r.put(1, "RAFF-RACK-40");
        assert_eq!(r.e.check_paste(1), Err(Why::NoAccessibility));
        r.e.platform.trusted.store(true, Ordering::SeqCst);
        assert_eq!(r.e.check_paste(1), Ok(()));
        assert_eq!(r.cmds(), 0);
        assert_eq!(r.p.board.changeCount(), c, "nothing touched");
        assert!(
            lock(&r.events).is_empty(),
            "nothing said: the panel says it"
        );
        // The codes the panel words.
        assert_eq!(Why::RacksOff.code(), crate::racks::RACKS_OFF);
        assert_eq!(Why::NoSuchRack(4).code(), crate::racks::NO_SUCH_RACK);
        assert_eq!(Why::Empty(1).code(), RACK_EMPTY);
        assert_eq!(Why::NoAccessibility.code(), NEEDS_ACCESSIBILITY);
        assert_eq!(Why::Busy.code(), crate::commands::err::PASTE_FAILED);
    }

    /// «الصق كنص عادي» from a rack: the text alone goes to the app.
    #[test]
    fn a_plain_paste_from_a_rack_writes_the_text_alone() {
        let r = rig(quick());
        r.user("RAFF-USER-41");
        let read = pb::Read {
            item: vec![
                (TEXT.into(), b"RAFF-RACK-41".to_vec()),
                (pb::HTML.into(), b"<b>RAFF-RACK-41</b>".to_vec()),
            ],
            concealed: false,
        };
        r.e.platform
            .racks
            .put(
                1,
                RackContent::from_pasteboard(&read, &FrontApp::default(), 1).unwrap(),
            )
            .unwrap();
        assert_eq!(r.e.paste_with(1, r.press(), true), Ok(Done::Pasted));
        assert_eq!(r.e.paste_with(1, r.press(), false), Ok(Done::Pasted));
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        let seen = lock(&r.e.platform.pasted_types).clone();
        assert!(
            !seen[0].iter().any(|t| t == pb::HTML),
            "plain: {:?}",
            seen[0]
        );
        assert!(seen[1].iter().any(|t| t == pb::HTML), "rich: {:?}", seen[1]);
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-41"));
    }

    /// The criterion's shape in-process: 200 cycles of copies and pastes,
    /// with the user copying during a wait now and then and pastes that
    /// overlap, against the fake app on a private pasteboard. No wrong
    /// paste, no lost copy, and the clipboard is the user's after each.
    #[test]
    fn two_hundred_cycles_without_a_wrong_paste_or_a_lost_copy() {
        let r = rig(Config {
            paste_min: Duration::from_millis(20),
            paste_cap: Duration::from_millis(100),
            settle: Duration::from_millis(5),
            ..quick()
        });
        let mut expected_pastes = Vec::new();
        for i in 0..200u32 {
            let n = (i % 3) as u8 + 1;
            let user = format!("RAFF-USER-{i}");
            r.user(&user);
            match i % 5 {
                0 | 1 => {
                    let copy = format!("RAFF-COPY-{i}");
                    r.e.platform.select(&copy, false);
                    assert_eq!(r.e.copy(n, r.press()), Ok(Done::Copied), "cycle {i}");
                    assert_eq!(r.rack_text(n), Some(copy), "cycle {i}");
                    assert_eq!(r.clip().as_deref(), Some(user.as_str()), "cycle {i}");
                }
                2 => {
                    let want = r.rack_text(n).unwrap_or_else(|| {
                        r.put(n, &format!("RAFF-RACK-{n}"));
                        format!("RAFF-RACK-{n}")
                    });
                    expected_pastes.push(want);
                    r.e.paste(n, r.press()).unwrap();
                    assert!(r.e.wait_restores(Duration::from_secs(2)));
                    assert_eq!(r.clip().as_deref(), Some(user.as_str()), "cycle {i}");
                }
                3 => {
                    // The user copies during the wait: that copy stays.
                    let want = r.rack_text(n).unwrap_or_else(|| {
                        r.put(n, &format!("RAFF-RACK-{n}"));
                        format!("RAFF-RACK-{n}")
                    });
                    expected_pastes.push(want);
                    let newer = format!("RAFF-NEWER-{i}");
                    *lock(&r.e.platform.user_copy_after_paste) = Some(newer.clone());
                    r.e.paste(n, r.press()).unwrap();
                    assert!(r.e.wait_restores(Duration::from_secs(2)));
                    assert_eq!(r.clip(), Some(newer), "cycle {i}: the user's copy is kept");
                }
                _ => {
                    // Two pastes close together: the second inherits.
                    let m = n % 3 + 1;
                    for k in [n, m] {
                        let want = r.rack_text(k).unwrap_or_else(|| {
                            r.put(k, &format!("RAFF-RACK-{k}"));
                            format!("RAFF-RACK-{k}")
                        });
                        expected_pastes.push(want);
                        r.e.paste(k, r.press()).unwrap();
                    }
                    assert!(r.e.wait_restores(Duration::from_secs(2)));
                    assert_eq!(r.clip().as_deref(), Some(user.as_str()), "cycle {i}");
                }
            }
            assert_eq!(r.e.phase(), Phase::Idle, "cycle {i}");
        }
        assert_eq!(
            *lock(&r.e.platform.pasted),
            expected_pastes,
            "no wrong paste"
        );
        let failures = lock(&r.events)
            .iter()
            .filter(|e| matches!(e, Event::Failed { .. }))
            .count();
        assert_eq!(failures, 0);
    }

    #[test]
    fn every_reason_is_said_in_both_languages_with_its_number_in_123() {
        use crate::i18n::{set_lang, Language};
        assert_eq!(Why::Empty(2).say(), "الرفّ 2 فارغ.");
        assert!(Why::NoSuchRack(4).say().contains('4'));
        let reasons = [
            Why::RacksOff,
            Why::NoSuchRack(4),
            Why::Paused,
            Why::CaptureOff,
            Why::Excluded,
            Why::MemoryOnly(2),
            Why::Snapshot(SnapError::FilePromise),
            Why::Snapshot(SnapError::OverBytes),
            Why::ClipboardOff,
            Why::NoAccessibility,
            Why::SecureField,
            Why::FieldUnknown,
            Why::PasteDenied,
            Why::KeysHeld,
            Why::Busy,
            Why::Snapshot(SnapError::Moved),
            Why::FrontChanged,
            Why::NotSent,
            Why::NothingCopied,
            Why::Moved,
            Why::Concealed,
            Why::WriteFailed,
            Why::RestoreFailed,
            Why::LockCancelled,
            Why::LockNotConfirmed,
            Why::LockedElsewhere(9),
            Why::LockDamaged(9),
            Why::LockUnusable(9),
            Why::LockUnavailable,
            Why::LockFailed,
        ];
        for language in [Language::Ar, Language::En] {
            set_lang(language);
            for why in &reasons {
                let said = why.say();
                assert!(said.ends_with('.'), "{said}");
                // Two lines of the HUD at most: it clamps there (hud.css).
                assert!(
                    said.chars().count() <= 72,
                    "{} {said}",
                    said.chars().count()
                );
                assert!(
                    !said.chars().any(|c| ('\u{0660}'..='\u{0669}').contains(&c)),
                    "{said}"
                );
            }
        }
        set_lang(Language::En);
        assert_eq!(Why::Empty(2).say(), "Rack 2 is empty.");
    }

    // ─── The locked rack (المرحلة ١٣ب) ───────────────────────────────────

    use crate::locked_rack::fake::FakeEnclave;
    use crate::locked_rack::{Error as LockError, REASON_OPEN};
    use crate::rack_locked::testing::vault;
    use crate::racks::LOCKED_GLIMPSE;
    use crate::storage::{RackKind, RackSettings};

    const LOCKED_SECRET: &str = "RAFF-13B-PASTE-SENTINEL";

    fn locked_settings() -> RackSettings {
        RackSettings {
            kinds: vec![RackKind::Locked],
            ..RackSettings::default()
        }
    }

    fn locked_rig(fake: &FakeEnclave, cfg: Config) -> Rig {
        let racks = RackStore::new().with_vault(vault(fake));
        racks.configure(&locked_settings());
        rig_with_racks(cfg, racks)
    }

    fn glimpses(r: &Rig) -> Vec<String> {
        lock(&r.events)
            .iter()
            .filter_map(|e| match e {
                Event::Copied { glimpse, .. } | Event::Pasted { glimpse, .. } => {
                    Some(glimpse.clone())
                }
                _ => None,
            })
            .collect()
    }

    #[test]
    fn a_paste_from_a_locked_rack_asks_once_and_goes_out_marked_secret() {
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        r.put(1, LOCKED_SECRET);
        assert!(fake.asked().is_empty(), "locking never asks");
        assert_eq!(r.rack_text(1), None, "no plain copy leaves the store");
        r.user("RAFF-USER-L");
        assert_eq!(r.e.check_paste(1), Ok(()));
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(
            lock(&r.e.platform.pasted).last().map(String::as_str),
            Some(LOCKED_SECRET)
        );
        let marks = lock(&r.e.platform.pasted_types).last().cloned().unwrap();
        assert!(marks.iter().any(|t| t == CONCEALED), "{marks:?}");
        assert!(marks.iter().any(|t| t == TRANSIENT), "{marks:?}");
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-L"));
        // The session opens it again without asking.
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(fake.asked(), [REASON_OPEN]);
        // The HUD and VoiceOver are never told what it holds.
        assert_eq!(glimpses(&r), [LOCKED_GLIMPSE, LOCKED_GLIMPSE]);
        assert!(r.rack_text(1).is_none());
        assert_eq!(fake.bad_blobs(), 0);
    }

    #[test]
    fn a_locked_paste_left_on_the_clipboard_is_wiped_unless_the_user_copied() {
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        r.put(1, LOCKED_SECRET);
        r.e.platform.rules(|rules| rules.restore = false);
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.clip().as_deref(), Some(LOCKED_SECRET), "left, as asked");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(r.clip(), None, "wiped after its time (ت١٠٩)");
        // A copy of the user's after the paste is theirs: it stays.
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        r.user("RAFF-USER-AFTER");
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-AFTER"));
    }

    /// RA-015: a screen lock, sleep or a switch of user ends the session at
    /// once — and a locked paste left on the clipboard with it, not a minute
    /// later (sleep does not count towards that minute). A copy of the
    /// user's since is theirs, and stays.
    #[test]
    fn the_session_ending_wipes_a_locked_paste_left_on_the_clipboard_now() {
        let fake = FakeEnclave::new();
        let mut cfg = quick();
        cfg.wipe_after = Duration::from_secs(30);
        let r = locked_rig(&fake, cfg);
        r.put(1, LOCKED_SECRET);
        r.e.platform.rules(|rules| rules.restore = false);
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert_eq!(r.clip().as_deref(), Some(LOCKED_SECRET));
        r.e.session_ended();
        assert_eq!(r.clip(), None, "wiped at the lock");
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        r.user("RAFF-USER-RA015");
        r.e.session_ended();
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-RA015"));
    }

    #[test]
    fn a_cancelled_confirmation_pastes_nothing_and_leaves_the_clipboard() {
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        r.put(1, LOCKED_SECRET);
        let before = r.user("RAFF-USER-C");
        fake.answer_next(Err(LockError::Cancelled));
        assert_eq!(r.e.paste(1, r.press()), Err(Why::LockCancelled));
        assert_eq!(r.cmds(), 0, "no key was sent");
        assert_eq!(
            r.p.board.changeCount(),
            before,
            "the clipboard was not touched"
        );
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-C"));
        fake.answer_next(Err(LockError::NotConfirmed));
        assert_eq!(r.e.paste(1, r.press()), Err(Why::LockNotConfirmed));
        assert_eq!(r.p.board.changeCount(), before);
    }

    #[test]
    fn a_locked_rack_from_elsewhere_is_refused_before_anyone_is_asked() {
        let dir = std::env::temp_dir().join(format!("raff-rs-locked-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let other = FakeEnclave::another_mac();
        RackStore::open_full(&dir, &locked_settings(), false, Some(vault(&other)))
            .put(
                1,
                RackContent::from_pasteboard(
                    &pb::Read {
                        item: vec![(TEXT.into(), LOCKED_SECRET.as_bytes().to_vec())],
                        concealed: false,
                    },
                    &FrontApp::default(),
                    1,
                )
                .unwrap(),
            )
            .unwrap();
        let fake = FakeEnclave::new();
        let racks = RackStore::open_full(&dir, &locked_settings(), false, Some(vault(&fake)));
        let r = rig_with_racks(quick(), racks);
        let before = r.user("RAFF-USER-E");
        assert_eq!(r.e.check_paste(1), Err(Why::LockedElsewhere(1)));
        assert_eq!(r.e.paste(1, r.press()), Err(Why::LockedElsewhere(1)));
        assert!(fake.asked().is_empty());
        assert!(fake.calls().is_empty());
        assert_eq!(r.p.board.changeCount(), before);
        let _ = std::fs::remove_dir_all(dir);
    }

    #[test]
    fn a_copy_to_a_locked_rack_is_sealed_and_never_said() {
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        // «لا تحفظ ما يشبه مفتاحًا سريًا» is about keeping secrets as text: a
        // locked rack is where one may go.
        r.e.platform.rules(|rules| rules.skip_secrets = true);
        let key = "ghp_RAFF13BLOCKEDRACKSENTINEL0123456789ab";
        assert!(crate::secrets::looks_like_secret(key));
        r.user("RAFF-USER-K");
        r.e.platform.select(key, false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
        assert!(r.e.platform.racks.holds(1));
        assert!(r.rack_text(1).is_none());
        assert_eq!(glimpses(&r), [LOCKED_GLIMPSE]);
        assert_eq!(r.clip().as_deref(), Some("RAFF-USER-K"));
        assert!(fake.asked().is_empty(), "adding never asks");
        // What a password manager marks is still not taken.
        r.e.platform.select("RAFF-MARKED", true);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::Concealed));
    }

    /// RA-001: with «أعد حافظة النظام» off, what the app in front copied for
    /// a locked rack is still taken back off the clipboard: left there, the
    /// capture loop would write it into the history as text.
    #[test]
    fn a_copy_to_a_locked_rack_never_stays_on_the_clipboard_even_without_restore() {
        const SECRET: &str = "RAFF-RA001-LOCKED-COPY-SENTINEL";
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        r.e.platform.rules(|rules| rules.restore = false);
        r.user("RAFF-USER-RA001");
        r.e.platform.select(SECRET, false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
        assert!(r.e.platform.racks.holds(1), "sealed on the rack");
        assert!(r.rack_text(1).is_none());
        assert_eq!(
            r.clip().as_deref(),
            Some("RAFF-USER-RA001"),
            "the user's clipboard given back, the secret gone from it"
        );
        assert!(
            r.poll_sees_own(),
            "the capture loop sees our restore, reads nothing"
        );
        // A rack that is not locked still leaves the copy, as asked.
        r.e.platform.racks.configure(&RackSettings::default());
        r.e.platform.select("RAFF-RA001-PLAIN", false);
        assert_eq!(r.e.copy(1, r.press()), Ok(Done::Copied));
        assert_eq!(r.clip().as_deref(), Some("RAFF-RA001-PLAIN"));
    }

    #[test]
    fn without_a_secure_enclave_a_copy_to_a_locked_rack_says_why() {
        let fake = FakeEnclave::unavailable();
        let r = locked_rig(&fake, quick());
        r.e.platform.select("RAFF-NO-SE", false);
        assert_eq!(r.e.copy(1, r.press()), Err(Why::LockUnavailable));
        assert!(!r.e.platform.racks.holds(1));
    }

    /// Review ٨: the rules are read again once the owner answered — a
    /// setting saved while the dialog was up is the one the paste follows.
    #[test]
    fn a_locked_paste_follows_the_rules_as_they_are_after_the_dialog() {
        let fake = FakeEnclave::new();
        let r = locked_rig(&fake, quick());
        r.put(1, LOCKED_SECRET);
        r.user("RAFF-USER-R");
        let e = r.e.clone();
        fake.during_next_dialog(move || e.platform.rules(|rules| rules.restore = false));
        assert_eq!(r.e.paste(1, r.press()), Ok(Done::Pasted));
        assert!(r.e.wait_restores(Duration::from_secs(2)));
        assert_eq!(
            r.clip().as_deref(),
            Some(LOCKED_SECRET),
            "«أعد حافظة النظام» was turned off during the dialog"
        );
        // And a rack taken away meanwhile is refused.
        r.e.platform.rules(|rules| rules.restore = true);
        r.e.platform.racks.end_locked_session();
        let e = r.e.clone();
        fake.during_next_dialog(move || e.platform.rules(|rules| rules.enabled = false));
        assert_eq!(r.e.paste(1, r.press()), Err(Why::RacksOff));
    }
}
