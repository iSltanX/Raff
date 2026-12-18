//! «الرفّ المقفل» (phase 13b, ت١٢٨ وت١٢٩): a rack's content sealed under a
//! Secure Enclave key, opened once per unlocked session.
//!
//! Two keys live in this Mac's Secure Enclave, one for each position of
//! «اطلب التأكيد قبل الفتح»:
//! - `Mode::Confirm` (on, the default): the key needs its owner, Touch ID
//!   first and the login password or an Apple Watch otherwise. One
//!   confirmation opens every locked rack until the screen locks, the Mac
//!   sleeps, another user switches in, or the user logs out.
//! - `Mode::Silent` (off): the key opens without asking, but is still bound
//!   to this Mac: a backup, another Mac or a copied file reads nothing.
//!
//! Sealing needs the public key alone, so locking a rack and adding to a
//! locked rack never ask. Opening decrypts on demand (7–26 ms in the spike)
//! into a `Secret` that wipes itself: nothing stays decrypted in memory.
//!
//! Only `Enclave::confirm` puts a dialog in front of the owner, and the
//! engine calls it in two places: the first open of a session, and turning
//! «اطلب التأكيد قبل الفتح» off. Every other path uses a context that may not
//! ask, so no dialog appears where raff did not decide to show one.
//!
//! What reaches the Secure Enclave (after the SEP panic of 2026-12-02,
//! docs/internal/evidence/2026-12-02-sep-panic/DIAGNOSIS.md):
//! - Only a key record raff checked first, in Rust (`KeyPair::verify`): a
//!   SHA-256 over the record, and the Mac it was made on. The SEP accepted a
//!   blob with a byte flipped, and malformed blobs panicked it, so a damaged
//!   or foreign blob is told apart here and never handed over.
//! - One call at a time (`LockedRack::sep`).
//!
//! `rack_locked.rs` wires them in: the keys in `racks/locked/`, the paste
//! path, the «الرفوف» tab and the panel. The tests use a fake enclave.

#[path = "locked_rack_bridge.rs"]
pub mod bridge;
#[cfg(test)]
#[path = "locked_rack_fake.rs"]
pub(crate) mod fake;

use sha2::{Digest, Sha256};
use std::fmt;
use std::sync::atomic::{compiler_fence, AtomicU64, Ordering};
use std::sync::{Mutex, MutexGuard, PoisonError};

/// What the system's dialog says raff is trying to do. macOS puts it after
/// the app's name ("Raff is trying to …"), so each is a verbal noun phrase.
/// One confirmation opens every locked rack until the session ends, hence
/// the plural.
/// Each is a catalog key (i18n.rs): the bridge words it as the dialog opens.
pub const REASON_OPEN: &str = "system.auth.open_locked";
pub const REASON_TURN_OFF: &str = "system.auth.turn_off_confirm";

/// Which key seals an item: the position of «اطلب التأكيد قبل الفتح».
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mode {
    /// On: opening needs the owner, once per session.
    Confirm,
    /// Off: opens without asking; still sealed, still bound to this Mac.
    Silent,
}

/// This Mac as a locked rack knows it: a SHA-256 of its IOPlatformUUID, so a
/// key record never holds the hardware id itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DeviceId(pub [u8; 32]);

impl DeviceId {
    pub fn from_platform_uuid(uuid: &str) -> DeviceId {
        DeviceId(
            Sha256::new()
                .chain_update(b"raff-locked-rack/device\0")
                .chain_update(uuid.as_bytes())
                .finalize()
                .into(),
        )
    }
}

/// A new key as the Secure Enclave hands it back.
pub struct RawKey {
    pub blob: Vec<u8>,
    pub public: Vec<u8>,
}

/// A key record: what raff keeps for each key, and checks before the blob
/// goes anywhere near the Secure Enclave.
#[derive(Clone, PartialEq, Eq)]
pub struct KeyPair {
    /// The private key, wrapped by this Mac's Secure Enclave: useless elsewhere.
    pub blob: Vec<u8>,
    /// The public key (raw P-256, 64 bytes), kept when the key was made.
    /// Sealing needs nothing else, and opening uses it instead of asking a
    /// key built from the blob, which CryptoKit answers with a `try!`.
    pub public: Vec<u8>,
    /// The Mac whose Secure Enclave made the key.
    pub device: DeviceId,
    /// SHA-256 over the mode, the device, the public key and the blob.
    pub digest: [u8; 32],
}

impl KeyPair {
    pub fn new(mode: Mode, device: DeviceId, raw: RawKey) -> KeyPair {
        let digest = KeyPair::digest_of(mode, &device, &raw.public, &raw.blob);
        KeyPair {
            blob: raw.blob,
            public: raw.public,
            device,
            digest,
        }
    }

    fn digest_of(mode: Mode, device: &DeviceId, public: &[u8], blob: &[u8]) -> [u8; 32] {
        let mode = match mode {
            Mode::Confirm => 1u8,
            Mode::Silent => 2,
        };
        Sha256::new()
            .chain_update(b"raff-locked-rack/key\0")
            .chain_update([mode])
            .chain_update(device.0)
            .chain_update((public.len() as u32).to_le_bytes())
            .chain_update(public)
            .chain_update(blob)
            .finalize()
            .into()
    }

    /// Which key sealed an item: the public key's first 8 bytes. Public, so
    /// keeping it beside the sealed bytes gives nothing away, and it tells a
    /// rack sealed under other keys without asking the owner first.
    pub fn id(&self) -> [u8; 8] {
        let mut id = [0; 8];
        let n = self.public.len().min(8);
        id[..n].copy_from_slice(&self.public[..n]);
        id
    }
}

/// Sizes only: a record's bytes have no business in a log.
impl fmt::Debug for KeyPair {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(
            f,
            "KeyPair {{ blob: {} bytes, public: {} bytes }}",
            self.blob.len(),
            self.public.len()
        )
    }
}

pub use record::Verified;

/// `verify` and `Verified` live apart, so that `verify` alone can make a
/// `Verified`: not the bridge, the fake or the tests, which are not inside
/// this module and cannot reach its private field.
mod record {
    use super::{DeviceId, Error, KeyPair, Mode};

    /// A key record `KeyPair::verify` accepted for this Mac and this mode.
    /// The bridge takes nothing else: a blob raff did not check cannot reach
    /// the Secure Enclave, whatever calls it.
    #[derive(Clone, Copy)]
    pub struct Verified<'a>(&'a KeyPair);

    impl<'a> Verified<'a> {
        pub fn key(&self) -> &'a KeyPair {
            self.0
        }
    }

    impl KeyPair {
        /// Whether this record may go to the Secure Enclave as `mode`'s key
        /// on the Mac `here`. Pure Rust, before any call into the bridge:
        /// - `Damaged`: the record changed since it was made, or it is the
        ///   other mode's key (two files swapped would open silently what
        ///   should ask).
        /// - `OtherDevice`: an intact record from another Mac, or a restored
        ///   copy.
        ///
        /// It guards against damage and against records from elsewhere.
        /// Someone who can rewrite the user's files can also recompute the
        /// digest, but could as well call CryptoKit from their own program.
        pub fn verify(&self, mode: Mode, here: &DeviceId) -> Result<Verified<'_>, Error> {
            // A raw P-256 public key is 64 bytes, and a key without a blob is no key.
            if self.public.len() != 64 || self.blob.is_empty() {
                return Err(Error::Damaged);
            }
            if KeyPair::digest_of(mode, &self.device, &self.public, &self.blob) != self.digest {
                return Err(Error::Damaged);
            }
            if self.device != *here {
                return Err(Error::OtherDevice);
            }
            Ok(Verified(self))
        }
    }
}

/// Both key records, created together once per installation.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Keyring {
    pub confirm: KeyPair,
    pub silent: KeyPair,
}

impl Keyring {
    pub fn key(&self, mode: Mode) -> &KeyPair {
        match mode {
            Mode::Confirm => &self.confirm,
            Mode::Silent => &self.silent,
        }
    }
}

/// A locked rack's content, sealed. Holds nothing readable.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Sealed {
    pub mode: Mode,
    /// `KeyPair::id` of the key that sealed it.
    pub key_id: [u8; 8],
    /// The ephemeral public key, then the AES-GCM box (see `lr_encrypt`).
    pub data: Vec<u8>,
}

/// A decrypted secret: wiped when dropped, never printed.
pub struct Secret(Vec<u8>);

impl Secret {
    pub(crate) fn new(bytes: Vec<u8>) -> Secret {
        Secret(bytes)
    }

    pub fn as_bytes(&self) -> &[u8] {
        &self.0
    }

    pub fn as_str(&self) -> Option<&str> {
        std::str::from_utf8(&self.0).ok()
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        wipe(&mut self.0);
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(••••)")
    }
}

/// Overwrites `bytes` with zeros in a way the optimiser may not drop.
pub fn wipe(bytes: &mut [u8]) {
    for b in bytes.iter_mut() {
        // SAFETY: `b` is a valid, exclusive reference into the slice.
        unsafe { std::ptr::write_volatile(b, 0) };
    }
    compiler_fence(Ordering::SeqCst);
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Error {
    /// No Secure Enclave, or no way to confirm the owner: the feature is hidden.
    Unavailable,
    /// The owner, raff or the system dismissed the confirmation, or the Mac
    /// locked while it was up: nothing is pasted, the clipboard is untouched.
    Cancelled,
    /// The owner could not be confirmed.
    NotConfirmed,
    /// Locked on another Mac, or a restored copy: «قُفل هذا الرفّ على جهاز آخر»
    /// with «أفرغ». Its content cannot be recovered here. Said on raff's own
    /// evidence alone (the record's device, or a rack sealed under keys raff
    /// does not hold), never on a refusal from the Secure Enclave.
    OtherDevice,
    /// This Mac's Secure Enclave would not open a key record that passed
    /// raff's check. Not "another Mac": raff cannot tell why.
    KeyUnusable,
    /// A key record or sealed bytes changed since they were written.
    Damaged,
    /// The context may not ask, or no longer opens anything.
    NeedsConfirmation,
    /// Anything else the bridge reported, for diagnostics. Never a secret.
    Bridge { code: i32, message: String },
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unavailable => f.write_str("no Secure Enclave, or no way to confirm the owner"),
            Error::Cancelled => f.write_str("the confirmation was dismissed"),
            Error::NotConfirmed => f.write_str("the owner could not be confirmed"),
            Error::OtherDevice => f.write_str("locked on another Mac"),
            Error::KeyUnusable => f.write_str("the Secure Enclave would not open the key"),
            Error::Damaged => f.write_str("the locked rack's data is damaged"),
            Error::NeedsConfirmation => f.write_str("the owner must confirm again"),
            Error::Bridge { code, message } => write!(f, "locked rack bridge {code}: {message}"),
        }
    }
}

impl std::error::Error for Error {}

/// The Secure Enclave as the engine sees it: `bridge::SecureEnclave` on a
/// Mac, `fake::FakeEnclave` in tests.
pub trait Enclave: Send + Sync {
    /// An LAContext: confirmed by the owner, or one that may not ask. Equal
    /// when it is the same context.
    type Context: Clone + PartialEq + Send + Sync;

    fn available(&self) -> bool;
    /// Never asks. Reaches the Secure Enclave.
    fn create_key(&self, mode: Mode) -> Result<RawKey, Error>;
    /// Needs the public key alone. Never asks, and never reaches the SEP.
    fn encrypt(&self, public: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, Error>;
    /// Reaches the Secure Enclave, so it takes only a record `verify` accepted.
    fn decrypt(
        &self,
        key: Verified<'_>,
        sealed: &[u8],
        ctx: &Self::Context,
    ) -> Result<Secret, Error>;
    /// `interactive == false`: a context that fails instead of asking.
    fn context(&self, interactive: bool) -> Self::Context;
    /// Asks the owner and waits for the answer. Never on the main thread.
    fn confirm(&self, ctx: &Self::Context, reason: &'static str) -> Result<(), Error>;
    /// Ends what the context opened; a dialog it has up closes.
    fn invalidate(&self, ctx: &Self::Context);
}

/// Why the session ended. Every one ends it the same way; the kind is for
/// diagnostics.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum LockEvent {
    ScreenLocked,
    Sleep,
    UserSwitched,
    LoggingOut,
}

impl LockEvent {
    /// The codes `lr_watch_lock` sends. An unknown code reads as a locked
    /// screen: ending a session costs one confirmation, keeping one is a leak.
    pub fn from_code(code: i32) -> LockEvent {
        match code {
            2 => LockEvent::Sleep,
            3 => LockEvent::UserSwitched,
            4 => LockEvent::LoggingOut,
            _ => LockEvent::ScreenLocked,
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The engine: seals, opens within a session, moves items between the keys.
pub struct LockedRack<E: Enclave> {
    enclave: E,
    keys: Keyring,
    /// This Mac: a key record from another one never reaches the SEP.
    here: DeviceId,
    /// Every call that reaches the Secure Enclave, one at a time.
    sep: Mutex<()>,
    /// The context the owner confirmed, until the session ends.
    session: Mutex<Option<E::Context>>,
    /// The context of the dialog that is up, so the session's end closes it.
    pending: Mutex<Option<E::Context>>,
    /// Counts ended sessions, so an answer given while the Mac locked is not kept.
    ended: AtomicU64,
    /// One dialog at a time: a second paste waits for the first answer.
    asking: Mutex<()>,
}

impl<E: Enclave> LockedRack<E> {
    /// Makes both keys, the first time. Never asks.
    pub fn create(enclave: E, here: DeviceId) -> Result<LockedRack<E>, Error> {
        if !enclave.available() {
            return Err(Error::Unavailable);
        }
        // One after the other, before the engine exists: nothing else can be
        // inside the Secure Enclave on its behalf yet.
        let make = |mode: Mode| -> Result<KeyPair, Error> {
            let raw = enclave.create_key(mode)?;
            if raw.public.len() != 64 || raw.blob.is_empty() {
                return Err(Error::Bridge {
                    code: -1,
                    message: format!(
                        "a new key came back with {} public and {} blob bytes",
                        raw.public.len(),
                        raw.blob.len()
                    ),
                });
            }
            Ok(KeyPair::new(mode, here, raw))
        };
        let keys = Keyring {
            confirm: make(Mode::Confirm)?,
            silent: make(Mode::Silent)?,
        };
        Ok(LockedRack::new(enclave, keys, here))
    }

    /// Kept keys. Nothing is checked or touched until they are used.
    pub fn new(enclave: E, keys: Keyring, here: DeviceId) -> LockedRack<E> {
        LockedRack {
            enclave,
            keys,
            here,
            sep: Mutex::new(()),
            session: Mutex::new(None),
            pending: Mutex::new(None),
            ended: AtomicU64::new(0),
            asking: Mutex::new(()),
        }
    }

    pub fn keys(&self) -> &Keyring {
        &self.keys
    }

    /// Whether both key records may be used here, without touching the
    /// Secure Enclave. `OtherDevice` means they came from another Mac or a
    /// restored copy; `Damaged`, that they changed on disk.
    pub fn check(&self) -> Result<(), Error> {
        self.key(Mode::Confirm)?;
        self.key(Mode::Silent).map(|_| ())
    }

    /// Never asks: sealing needs the public key alone.
    pub fn seal(&self, mode: Mode, plaintext: &[u8]) -> Result<Sealed, Error> {
        let key = self.key(mode)?.key();
        Ok(Sealed {
            mode,
            key_id: key.id(),
            data: self.enclave.encrypt(&key.public, plaintext)?,
        })
    }

    /// `Silent` never asks. `Confirm` asks once per session; a cancelled or
    /// failed confirmation returns its error and keeps no session.
    pub fn open(&self, sealed: &Sealed) -> Result<Secret, Error> {
        let key = self.key_for(sealed)?;
        if sealed.mode == Mode::Silent {
            let ctx = self.enclave.context(false);
            return self.with_sep(|| self.enclave.decrypt(key, &sealed.data, &ctx));
        }
        // Every step below measures against this one moment: a lock after it
        // ends this paste, and no dialog of it goes up on the locked screen.
        let ended = self.ended.load(Ordering::SeqCst);
        let (ctx, fresh) = self.confirmed(ended)?;
        let opened = self.with_sep(|| self.enclave.decrypt(key, &sealed.data, &ctx));
        if self.ended.load(Ordering::SeqCst) != ended {
            // The Mac locked in the middle of this paste: it ends here, and
            // nothing is asked on the locked screen. A secret already opened
            // is wiped as it drops.
            return Err(Error::Cancelled);
        }
        match opened {
            // The system ended the session on its own: confirm once more.
            Err(Error::NeedsConfirmation) if !fresh => {
                self.forget(&ctx);
                let (ctx, _) = self.confirmed(ended)?;
                self.with_sep(|| self.enclave.decrypt(key, &sealed.data, &ctx))
            }
            other => other,
        }
    }

    /// Moves every item to `to`'s key when «اطلب التأكيد قبل الفتح» changes.
    /// All or nothing: on an error nothing comes back, and the caller keeps
    /// what it had. Turning it on (`to == Confirm`) never asks.
    ///
    /// Turning it off asks the owner once, always, even within an open
    /// session and with nothing locked (ت١٢٩): dropping the protection takes
    /// its owner, not whoever finds the Mac unlocked.
    pub fn reseal(&self, items: &[Sealed], to: Mode) -> Result<Vec<Sealed>, Error> {
        // A record that is damaged or from elsewhere is refused before
        // anyone is asked.
        self.key(to)?;
        for item in items {
            self.key_for(item)?;
        }
        let ended = self.ended.load(Ordering::SeqCst);
        let ctx = match to {
            Mode::Silent => {
                let _one_dialog = lock(&self.asking);
                self.ask(REASON_TURN_OFF, ended)?
            }
            Mode::Confirm => self.enclave.context(false),
        };
        let moved = items
            .iter()
            .map(|item| {
                if item.mode == to {
                    return Ok(item.clone());
                }
                let key = self.key_for(item)?;
                let secret = self.with_sep(|| self.enclave.decrypt(key, &item.data, &ctx))?;
                if to == Mode::Silent && self.ended.load(Ordering::SeqCst) != ended {
                    // A lock while the protection was being dropped stops it:
                    // the owner's answer belonged to a session that is over.
                    return Err(Error::Cancelled);
                }
                self.seal(to, secret.as_bytes())
            })
            .collect();
        if to == Mode::Silent {
            // That confirmation was for this change alone.
            self.enclave.invalidate(&ctx);
        }
        moved
    }

    /// The screen locked, the Mac is going to sleep, another user switched
    /// in, or the user is logging out: the next open asks again.
    pub fn end_session(&self) {
        let mut session = lock(&self.session);
        self.ended.fetch_add(1, Ordering::SeqCst);
        if let Some(ctx) = session.take() {
            self.enclave.invalidate(&ctx);
        }
        // A dialog still up closes with the session, instead of waiting on
        // a locked screen for an answer that would be refused anyway.
        if let Some(ctx) = lock(&self.pending).as_ref() {
            self.enclave.invalidate(ctx);
        }
    }

    #[cfg(test)]
    pub fn session_open(&self) -> bool {
        lock(&self.session).is_some()
    }

    /// `mode`'s key record, once it passed `verify`.
    fn key(&self, mode: Mode) -> Result<Verified<'_>, Error> {
        self.keys.key(mode).verify(mode, &self.here)
    }

    /// The key that sealed `sealed`, verified, or `OtherDevice` when raff
    /// does not hold it.
    fn key_for(&self, sealed: &Sealed) -> Result<Verified<'_>, Error> {
        let key = self.key(sealed.mode)?;
        if key.key().id() == sealed.key_id {
            Ok(key)
        } else {
            Err(Error::OtherDevice)
        }
    }

    /// The system ended this context on its own: drop it if it is still the
    /// session's, and leave alone one a newer confirmation put there.
    fn forget(&self, ctx: &E::Context) {
        let mut session = lock(&self.session);
        if session.as_ref() == Some(ctx) {
            session.take();
            self.enclave.invalidate(ctx);
        }
    }

    /// Every call that reaches the Secure Enclave goes through here, one at
    /// a time: two pastes at once never meet inside it.
    fn with_sep<T>(&self, f: impl FnOnce() -> T) -> T {
        let _sep = lock(&self.sep);
        f()
    }

    /// One dialog in front of the owner, unless the session ended since
    /// `ended` was read. While it is up, `pending` holds its context, so the
    /// session's end closes it; an answer that comes after the end is refused.
    ///
    /// `pending` is set before `ended` is read again, and `end_session` bumps
    /// `ended` before it reads `pending`: whichever comes second sees the
    /// other, so a lock never leaves a dialog up on the locked screen.
    fn ask(&self, reason: &'static str, ended: u64) -> Result<E::Context, Error> {
        let ctx = self.enclave.context(true);
        *lock(&self.pending) = Some(ctx.clone());
        let answer = if self.ended.load(Ordering::SeqCst) == ended {
            self.enclave.confirm(&ctx, reason)
        } else {
            Err(Error::Cancelled)
        };
        lock(&self.pending).take();
        if self.ended.load(Ordering::SeqCst) != ended {
            self.enclave.invalidate(&ctx);
            return Err(Error::Cancelled);
        }
        answer.map(|()| ctx)
    }

    /// The session's context, asking the owner if there is none. `true`
    /// when the owner was asked just now. `ended` is the caller's moment: a
    /// lock since then, even while this paste waited for another's dialog,
    /// cancels it rather than asking on the locked screen.
    fn confirmed(&self, ended: u64) -> Result<(E::Context, bool), Error> {
        if let Some(ctx) = lock(&self.session).clone() {
            return Ok((ctx, false));
        }
        let _one_dialog = lock(&self.asking);
        // Another paste may have been confirmed while this one waited.
        if let Some(ctx) = lock(&self.session).clone() {
            return Ok((ctx, false));
        }
        let ctx = self.ask(REASON_OPEN, ended)?;
        let mut session = lock(&self.session);
        if self.ended.load(Ordering::SeqCst) != ended {
            // The Mac locked as the answer came: it belongs to a session
            // that is over.
            drop(session);
            self.enclave.invalidate(&ctx);
            return Err(Error::Cancelled);
        }
        *session = Some(ctx.clone());
        Ok((ctx, true))
    }
}

#[cfg(test)]
#[path = "locked_rack_tests.rs"]
mod tests;
