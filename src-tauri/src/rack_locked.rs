//! «الرفّ المقفل» in رفّ (المرحلة ١٣ب، الخطوة الثانية): the engine of
//! `locked_rack.rs` behind one door the racks hold, `Vault`.
//!
//! - **The keys** are made the first time a rack is locked, never at launch:
//!   a Mac whose owner never locks a rack never reaches its Secure Enclave.
//!   `RackStore` keeps their records in `racks/locked/keys.json`
//!   (`rack_disk.rs`), and hands them back here at launch untouched.
//! - **Sealing** needs the public key alone, so locking a rack and putting
//!   something on a locked one never ask. When the kept records do not pass
//!   raff's own check — another Mac, a restored copy, a damaged file — new
//!   keys are made: what was sealed under the old ones could not open here
//!   anyway, and says so («قُفل هذا الرفّ على جهاز آخر»).
//! - **Opening** asks the owner once per session (ت١٢٩); `end_session` is
//!   called when the screen locks, the Mac sleeps, another user switches in
//!   or the user logs out (`rack_wipe.rs`).
//! - **What reaches the Secure Enclave** is what the engine lets through:
//!   only a key record `KeyPair::verify` accepted, one call at a time
//!   (DIAGNOSIS, 2026-12-02). Nothing here builds, alters or hands over a
//!   blob of its own.

use std::sync::{Arc, Mutex, MutexGuard, OnceLock, PoisonError};

use crate::locked_rack::{DeviceId, Enclave, Error, Keyring, LockedRack, Mode, Sealed, Secret};

/// The locked racks' keys and session, as the racks see them.
pub trait Vault: Send + Sync {
    /// A Secure Enclave and a way to confirm the owner: without them the
    /// feature is hidden.
    fn available(&self) -> bool;
    /// The key records, once made or read back: what `keys.json` holds.
    fn keyring(&self) -> Option<Keyring>;
    /// Records read from `keys.json` at launch. Nothing is checked or
    /// touched until they are used.
    fn install(&self, keys: Keyring);
    /// The key new items are sealed under: «اطلب التأكيد قبل الفتح».
    fn mode(&self) -> Mode;
    fn set_mode(&self, mode: Mode);
    /// Seals under `mode()`'s key. Never asks. Makes the keys when there are
    /// none, or none that may be used here.
    fn seal(&self, plaintext: &[u8]) -> Result<Sealed, Error>;
    /// Whether `sealed` could open here, decided without the Secure Enclave:
    /// `OtherDevice` when raff holds no key it was sealed under, `Damaged`
    /// when the records changed.
    fn check(&self, sealed: &Sealed) -> Result<(), Error>;
    /// Opens `sealed`, asking the owner once per session when it needs them.
    /// Waits for the answer: never on the main thread.
    fn open(&self, sealed: &Sealed) -> Result<Secret, Error>;
    /// Moves `items` to `to`'s key, all or nothing. Turning the confirmation
    /// off (`to == Silent`) asks the owner once, always (ت١٢٩); on never asks.
    fn reseal(&self, items: &[Sealed], to: Mode) -> Result<Vec<Sealed>, Error>;
    /// The screen locked, the Mac is going to sleep, another user switched
    /// in, or the user is logging out: the next open asks again, and a
    /// dialog that is up closes.
    fn end_session(&self);
}

type DeviceFn = Box<dyn Fn() -> Result<DeviceId, Error> + Send + Sync>;

/// The vault over an `Enclave`: this Mac's (`system`), or the fake.
pub struct EnclaveVault<E: Enclave + Clone + 'static> {
    enclave: E,
    /// Reads this Mac's id. Kept once it reads; a failure is not kept, and
    /// is never «another Mac» (review ٦).
    device: DeviceFn,
    here: Mutex<Option<DeviceId>>,
    available: OnceLock<bool>,
    /// Records read back at launch, until this Mac's id lets them become an
    /// engine.
    kept: Mutex<Option<Keyring>>,
    /// The engine over the keys in use. Held only for a moment: never while
    /// keys are made, so a lock's `end_session` is never kept waiting
    /// (review ٢).
    engine: Mutex<Option<Arc<LockedRack<E>>>>,
    /// New keys are made one pair at a time.
    making: Mutex<()>,
    mode: Mutex<Mode>,
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(PoisonError::into_inner)
}

impl<E: Enclave + Clone + 'static> EnclaveVault<E> {
    pub fn new(
        enclave: E,
        device: impl Fn() -> Result<DeviceId, Error> + Send + Sync + 'static,
    ) -> EnclaveVault<E> {
        EnclaveVault {
            enclave,
            device: Box::new(device),
            here: Mutex::new(None),
            available: OnceLock::new(),
            kept: Mutex::new(None),
            engine: Mutex::new(None),
            making: Mutex::new(()),
            mode: Mutex::new(Mode::Confirm),
        }
    }

    fn here(&self) -> Result<DeviceId, Error> {
        if let Some(here) = *lock(&self.here) {
            return Ok(here);
        }
        let here = (self.device)()?;
        *lock(&self.here) = Some(here);
        Ok(here)
    }

    /// The engine over the keys there are: `Ok(None)` when there are none,
    /// an error when there are and this Mac's id does not read now.
    fn engine(&self) -> Result<Option<Arc<LockedRack<E>>>, Error> {
        if let Some(engine) = lock(&self.engine).clone() {
            return Ok(Some(engine));
        }
        let Some(keys) = lock(&self.kept).clone() else {
            return Ok(None);
        };
        let here = self.here()?;
        let mut slot = lock(&self.engine);
        // Another call may have built it, or made new keys, meanwhile.
        if let Some(engine) = slot.clone() {
            return Ok(Some(engine));
        }
        let engine = Arc::new(LockedRack::new(self.enclave.clone(), keys, here));
        *slot = Some(Arc::clone(&engine));
        lock(&self.kept).take();
        Ok(Some(engine))
    }

    /// The engine, with keys that may be used here: the kept ones when they
    /// pass the check, new ones when there are none or they do not — never
    /// over an id that did not read.
    ///
    /// One pair is made at a time (`making`), outside the engine's lock. The
    /// engine they replace cannot reach the Secure Enclave meanwhile: its
    /// records fail `verify` before any call.
    fn usable(&self) -> Result<Arc<LockedRack<E>>, Error> {
        let _one_pair = lock(&self.making);
        if let Some(engine) = self.engine()? {
            match engine.check() {
                Ok(()) => return Ok(engine),
                Err(Error::Damaged | Error::OtherDevice) => {
                    eprintln!("raff: the locked racks' keys are not this Mac's; new ones are made");
                }
                Err(err) => return Err(err),
            }
        }
        if !self.available() {
            return Err(Error::Unavailable);
        }
        let engine = Arc::new(LockedRack::create(self.enclave.clone(), self.here()?)?);
        *lock(&self.engine) = Some(Arc::clone(&engine));
        lock(&self.kept).take();
        Ok(engine)
    }
}

impl<E: Enclave + Clone + 'static> Vault for EnclaveVault<E> {
    fn available(&self) -> bool {
        *self.available.get_or_init(|| self.enclave.available())
    }

    fn keyring(&self) -> Option<Keyring> {
        lock(&self.engine)
            .as_ref()
            .map(|engine| engine.keys().clone())
            .or_else(|| lock(&self.kept).clone())
    }

    fn install(&self, keys: Keyring) {
        *lock(&self.engine) = None;
        *lock(&self.kept) = Some(keys);
    }

    fn mode(&self) -> Mode {
        *lock(&self.mode)
    }

    fn set_mode(&self, mode: Mode) {
        *lock(&self.mode) = mode;
    }

    fn seal(&self, plaintext: &[u8]) -> Result<Sealed, Error> {
        let mode = self.mode();
        self.usable()?.seal(mode, plaintext)
    }

    fn check(&self, sealed: &Sealed) -> Result<(), Error> {
        let Some(engine) = self.engine()? else {
            // No keys at all: whatever this is was sealed elsewhere.
            return Err(Error::OtherDevice);
        };
        engine.check()?;
        let key = engine
            .keys()
            .key(sealed.mode)
            .verify(sealed.mode, &self.here()?)?;
        if key.key().id() == sealed.key_id {
            Ok(())
        } else {
            Err(Error::OtherDevice)
        }
    }

    fn open(&self, sealed: &Sealed) -> Result<Secret, Error> {
        let engine = self.engine()?.ok_or(Error::OtherDevice)?;
        engine.open(sealed)
    }

    fn reseal(&self, items: &[Sealed], to: Mode) -> Result<Vec<Sealed>, Error> {
        self.usable()?.reseal(items, to)
    }

    fn end_session(&self) {
        // The engine's lock alone, for a moment: never the one keys are made
        // under.
        let engine = lock(&self.engine).clone();
        if let Some(engine) = engine {
            engine.end_session();
        }
    }
}

/// This Mac's vault: CryptoKit's Secure Enclave, and the id IOKit gives.
pub fn system() -> Arc<dyn Vault> {
    Arc::new(EnclaveVault::new(
        crate::locked_rack::bridge::SecureEnclave,
        crate::locked_rack::bridge::device_id,
    ))
}

#[cfg(test)]
pub(crate) mod testing {
    //! The vault over the fake enclave, for the racks' and the engine's tests.
    use super::*;
    use crate::locked_rack::fake::FakeEnclave;

    pub fn vault(fake: &FakeEnclave) -> Arc<EnclaveVault<FakeEnclave>> {
        let here = fake.device_id();
        Arc::new(EnclaveVault::new(fake.clone(), move || Ok(here)))
    }
}

#[cfg(test)]
mod tests {
    use super::testing::vault;
    use super::*;
    use crate::locked_rack::fake::FakeEnclave;
    use crate::locked_rack::{REASON_OPEN, REASON_TURN_OFF};

    #[test]
    fn no_key_is_made_until_something_is_locked() {
        let fake = FakeEnclave::new();
        let v = vault(&fake);
        assert!(v.available());
        assert!(v.keyring().is_none());
        assert!(fake.calls().is_empty(), "nothing reached the enclave");
        let sealed = v.seal(b"RAFF-13B-VAULT").unwrap();
        assert_eq!(
            sealed.mode,
            Mode::Confirm,
            "the confirmation is on by default"
        );
        let made = || fake.calls().iter().filter(|c| **c == "create_key").count();
        assert_eq!(made(), 2, "both keys, once");
        assert!(v.keyring().is_some());
        v.seal(b"again").unwrap();
        assert_eq!(made(), 2, "and not again");
        assert!(fake.asked().is_empty(), "sealing never asks");
    }

    #[test]
    fn keys_read_back_open_what_they_sealed_and_ask_once() {
        let fake = FakeEnclave::new();
        let first = vault(&fake);
        let sealed = first.seal(b"RAFF-13B-VAULT").unwrap();
        let keys = first.keyring().unwrap();
        // Another launch: the records come back from disk.
        let second = vault(&fake);
        second.install(keys);
        assert_eq!(second.check(&sealed), Ok(()));
        assert_eq!(second.open(&sealed).unwrap().as_bytes(), b"RAFF-13B-VAULT");
        assert_eq!(second.open(&sealed).unwrap().as_bytes(), b"RAFF-13B-VAULT");
        assert_eq!(fake.asked(), [REASON_OPEN]);
        second.end_session();
        second.open(&sealed).unwrap();
        assert_eq!(fake.asked(), [REASON_OPEN, REASON_OPEN]);
    }

    #[test]
    fn records_from_another_mac_are_told_apart_and_replaced_when_sealing() {
        let other = FakeEnclave::another_mac();
        let there = vault(&other);
        let sealed = there.seal(b"RAFF-13B-ELSEWHERE").unwrap();
        let keys = there.keyring().unwrap();

        let fake = FakeEnclave::new();
        let here = vault(&fake);
        here.install(keys.clone());
        assert_eq!(here.check(&sealed), Err(Error::OtherDevice));
        assert_eq!(here.open(&sealed).err(), Some(Error::OtherDevice));
        assert!(
            fake.calls().is_empty(),
            "a foreign record never reaches the enclave"
        );
        assert_eq!(fake.bad_blobs(), 0);
        // Locking something new here makes keys of this Mac's own.
        let mine = here.seal(b"RAFF-13B-HERE").unwrap();
        assert_ne!(here.keyring().unwrap(), keys);
        assert_eq!(here.check(&mine), Ok(()));
        assert_eq!(
            here.check(&sealed),
            Err(Error::OtherDevice),
            "still not openable"
        );
    }

    #[test]
    fn nothing_kept_means_nothing_opens_and_nothing_is_asked() {
        let fake = FakeEnclave::new();
        let other = vault(&FakeEnclave::new());
        let sealed = other.seal(b"x").unwrap();
        let v = vault(&fake);
        assert_eq!(v.check(&sealed), Err(Error::OtherDevice));
        assert_eq!(v.open(&sealed).err(), Some(Error::OtherDevice));
        assert!(fake.asked().is_empty());
    }

    #[test]
    fn no_secure_enclave_seals_nothing() {
        let fake = FakeEnclave::unavailable();
        let v = vault(&fake);
        assert!(!v.available());
        assert_eq!(v.seal(b"x").err(), Some(Error::Unavailable));
        assert!(fake.calls().is_empty());
    }

    #[test]
    fn the_mode_decides_the_key_and_turning_it_off_asks() {
        let fake = FakeEnclave::new();
        let v = vault(&fake);
        let confirm = v.seal(b"one").unwrap();
        let moved = v
            .reseal(std::slice::from_ref(&confirm), Mode::Silent)
            .unwrap();
        assert_eq!(fake.asked(), [REASON_TURN_OFF]);
        v.set_mode(Mode::Silent);
        assert_eq!(v.seal(b"two").unwrap().mode, Mode::Silent);
        assert_eq!(v.open(&moved[0]).unwrap().as_bytes(), b"one");
        assert_eq!(
            fake.asked(),
            [REASON_TURN_OFF],
            "a silent item opens unasked"
        );
    }

    /// Review ٦: one failed read of this Mac's id is not kept, and is never
    /// «another Mac»: the kept keys are not replaced over it, and the next
    /// use reads the id again.
    #[test]
    fn a_mac_id_that_does_not_read_once_is_not_another_mac() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let fake = FakeEnclave::new();
        let first = vault(&fake);
        let sealed = first.seal(b"RAFF-13B-ID").unwrap();
        let keys = first.keyring().unwrap();
        fake.forget_calls();
        let here = fake.device_id();
        let fails = Arc::new(AtomicBool::new(true));
        let flaky = {
            let fails = fails.clone();
            move || {
                if fails.swap(false, Ordering::SeqCst) {
                    Err(Error::Bridge {
                        code: 99,
                        message: "IOKit".into(),
                    })
                } else {
                    Ok(here)
                }
            }
        };
        let v = EnclaveVault::new(fake.clone(), flaky);
        v.install(keys.clone());
        assert!(matches!(v.check(&sealed), Err(Error::Bridge { .. })));
        assert_eq!(v.check(&sealed), Ok(()), "read again, and it is this Mac");
        assert_eq!(v.keyring(), Some(keys), "the kept keys stayed");
        assert!(!fake.calls().contains(&"create_key"));
        assert_eq!(v.open(&sealed).unwrap().as_bytes(), b"RAFF-13B-ID");
    }

    /// A failed id while sealing does not make new keys either.
    #[test]
    fn sealing_with_an_id_that_does_not_read_makes_no_new_keys() {
        let fake = FakeEnclave::new();
        let first = vault(&fake);
        first.seal(b"x").unwrap();
        let keys = first.keyring().unwrap();
        fake.forget_calls();
        let v = EnclaveVault::new(fake.clone(), || {
            Err(Error::Bridge {
                code: 99,
                message: "IOKit".into(),
            })
        });
        v.install(keys.clone());
        assert!(matches!(v.seal(b"y"), Err(Error::Bridge { .. })));
        assert_eq!(v.keyring(), Some(keys));
        assert!(fake.calls().is_empty());
    }

    /// Review ٢: two first seals at once make one pair of keys, and a lock
    /// while the keys are being made is not held up by it.
    #[test]
    fn first_seals_at_once_make_one_pair_and_a_lock_does_not_wait_for_them() {
        let fake = FakeEnclave::new();
        fake.sep_takes(std::time::Duration::from_millis(150));
        let v = vault(&fake);
        let threads: Vec<_> = (0..4)
            .map(|_| {
                let v = v.clone();
                std::thread::spawn(move || v.seal(b"at once").unwrap())
            })
            .collect();
        std::thread::sleep(std::time::Duration::from_millis(40));
        let t = std::time::Instant::now();
        v.end_session();
        let _ = v.keyring();
        assert!(
            t.elapsed() < std::time::Duration::from_millis(100),
            "the lock waited {:?} for the keys",
            t.elapsed()
        );
        let sealed: Vec<Sealed> = threads.into_iter().map(|t| t.join().unwrap()).collect();
        let made = fake.calls().iter().filter(|c| **c == "create_key").count();
        assert_eq!(made, 2, "one pair");
        assert!(sealed.iter().all(|s| v.check(s).is_ok()));
    }
}
