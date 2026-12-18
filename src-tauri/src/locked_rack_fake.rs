//! A stand-in for the Secure Enclave, so the engine's rules are tested with
//! no dialog and no key. It records every call that reaches it, every
//! question it would have asked, and anything the real one must never get:
//! a damaged or foreign blob, or two calls at once.

use super::{DeviceId, Enclave, Error, KeyPair, Mode, RawKey, Secret, Verified};
use std::collections::{HashSet, VecDeque};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

type Hook = Box<dyn FnOnce() + Send>;

/// Every fake key in the test run is a different key.
static KEYS_MADE: AtomicU32 = AtomicU32::new(0);

#[derive(Default)]
struct State {
    /// Which Mac this is: a blob made on one is foreign on another.
    device: u8,
    next_context: u64,
    interactive: HashSet<u64>,
    confirmed: HashSet<u64>,
    invalid: HashSet<u64>,
    /// Scripted answers to the next questions; none left means the owner confirms.
    answers: VecDeque<Result<(), Error>>,
    /// Runs while the next dialog is up (a lock, a second paste).
    during_dialog: Option<Hook>,
    /// Runs inside the next decrypt (a lock in the middle of a paste).
    during_decrypt: Option<Hook>,
    /// Runs as the next context that may ask is made, before its dialog.
    during_context: Option<Hook>,
    /// Every reason a dialog showed, in order.
    asked: Vec<String>,
    /// Dialogs closed from outside while they were up.
    closed_dialogs: usize,
    /// Dialogs the system would have shown on its own: a key that needs the
    /// owner, used with a context nobody confirmed. Must stay 0.
    unasked_dialogs: usize,
    /// Even a confirmed context cannot open a key that needs the owner.
    gate_never_opens: bool,
    /// Every call into the enclave, by name.
    calls: Vec<&'static str>,
    /// Damaged or foreign blobs that reached the enclave. Must stay 0: the
    /// real one accepted a damaged blob, and malformed ones panicked it.
    bad_blobs: usize,
    /// How long a call into the Secure Enclave takes, to make overlaps visible.
    sep_delay: Duration,
    in_flight: usize,
    most_in_flight: usize,
}

#[derive(Clone)]
pub struct FakeEnclave {
    state: Arc<Mutex<State>>,
    available: bool,
}

impl FakeEnclave {
    pub fn new() -> FakeEnclave {
        FakeEnclave {
            state: Arc::new(Mutex::new(State::default())),
            available: true,
        }
    }

    /// No Secure Enclave, or no login password.
    pub fn unavailable() -> FakeEnclave {
        FakeEnclave {
            available: false,
            ..FakeEnclave::new()
        }
    }

    /// Another Mac, with its own Secure Enclave.
    pub fn another_mac() -> FakeEnclave {
        let fake = FakeEnclave::new();
        fake.state().device = 1;
        fake
    }

    /// The id the engine is given for this fake's Mac.
    pub fn device_id(&self) -> DeviceId {
        DeviceId::from_platform_uuid(&format!("FAKE-MAC-{}", self.state().device))
    }

    fn state(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap()
    }

    pub fn answer_next(&self, answer: Result<(), Error>) {
        self.state().answers.push_back(answer);
    }

    pub fn during_next_dialog(&self, hook: impl FnOnce() + Send + 'static) {
        self.state().during_dialog = Some(Box::new(hook));
    }

    pub fn during_next_decrypt(&self, hook: impl FnOnce() + Send + 'static) {
        self.state().during_decrypt = Some(Box::new(hook));
    }

    pub fn during_next_context(&self, hook: impl FnOnce() + Send + 'static) {
        self.state().during_context = Some(Box::new(hook));
    }

    pub fn asked(&self) -> Vec<String> {
        self.state().asked.clone()
    }

    pub fn closed_dialogs(&self) -> usize {
        self.state().closed_dialogs
    }

    pub fn unasked_dialogs(&self) -> usize {
        self.state().unasked_dialogs
    }

    pub fn calls(&self) -> Vec<&'static str> {
        self.state().calls.clone()
    }

    pub fn forget_calls(&self) {
        self.state().calls.clear();
    }

    pub fn bad_blobs(&self) -> usize {
        self.state().bad_blobs
    }

    pub fn most_in_flight(&self) -> usize {
        self.state().most_in_flight
    }

    pub fn sep_takes(&self, delay: Duration) {
        self.state().sep_delay = delay;
    }

    /// The system ends every confirmed context on its own.
    pub fn system_ends_sessions(&self) {
        let mut s = self.state();
        let confirmed: Vec<u64> = s.confirmed.drain().collect();
        s.invalid.extend(confirmed);
    }

    pub fn gate_never_opens(&self) {
        self.state().gate_never_opens = true;
    }

    /// A call into the Secure Enclave itself: counted, and timed so that two
    /// at once would overlap.
    fn sep_call<T>(&self, name: &'static str, f: impl FnOnce(&mut State) -> T) -> T {
        let delay = {
            let mut s = self.state();
            s.calls.push(name);
            s.in_flight += 1;
            s.most_in_flight = s.most_in_flight.max(s.in_flight);
            s.sep_delay
        };
        thread::sleep(delay);
        let mut s = self.state();
        s.in_flight -= 1;
        f(&mut s)
    }
}

// A fake key's blob: [device, needs the owner, 0], then the public key.
const HEADER: usize = 3;

fn mask(bytes: &[u8]) -> Vec<u8> {
    bytes.iter().map(|b| b ^ 0xa5).collect()
}

fn checksum(bytes: &[u8]) -> u8 {
    bytes
        .iter()
        .fold(0u8, |sum, b| sum.wrapping_mul(31).wrapping_add(*b))
}

impl Enclave for FakeEnclave {
    type Context = u64;

    fn available(&self) -> bool {
        self.available
    }

    fn create_key(&self, mode: Mode) -> Result<RawKey, Error> {
        let n = KEYS_MADE.fetch_add(1, Ordering::SeqCst).to_le_bytes();
        self.sep_call("create_key", |s| {
            let public: Vec<u8> = (0..64u8)
                .map(|i| n[usize::from(i % 4)] ^ i.wrapping_mul(37) ^ s.device)
                .collect();
            let mut blob = vec![s.device, u8::from(mode == Mode::Confirm), 0];
            blob.extend_from_slice(&public);
            Ok(RawKey { blob, public })
        })
    }

    fn encrypt(&self, public: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, Error> {
        self.state().calls.push("encrypt");
        let mut sealed = public[..8].to_vec();
        sealed.extend(mask(plaintext));
        sealed.push(checksum(plaintext));
        Ok(sealed)
    }

    fn decrypt(&self, key: Verified<'_>, sealed: &[u8], ctx: &u64) -> Result<Secret, Error> {
        let key: &KeyPair = key.key();
        let hook = self.state().during_decrypt.take();
        if let Some(hook) = hook {
            hook();
        }
        self.sep_call("decrypt", |s| {
            if key.blob.first() != Some(&s.device)
                || key.blob.get(HEADER..) != Some(&key.public[..])
            {
                s.bad_blobs += 1;
                return Err(Error::OtherDevice);
            }
            if key.blob[1] == 1 {
                if s.invalid.contains(ctx) || s.gate_never_opens {
                    return Err(Error::NeedsConfirmation);
                }
                if !s.confirmed.contains(ctx) {
                    if !s.interactive.contains(ctx) {
                        return Err(Error::NeedsConfirmation);
                    }
                    // The real system would put its own dialog up here.
                    s.unasked_dialogs += 1;
                }
            }
            if sealed.len() < 9 || sealed[..8] != key.public[..8] {
                return Err(Error::Damaged);
            }
            let plain = mask(&sealed[8..sealed.len() - 1]);
            if checksum(&plain) != sealed[sealed.len() - 1] {
                return Err(Error::Damaged);
            }
            Ok(Secret::new(plain))
        })
    }

    fn context(&self, interactive: bool) -> u64 {
        let (id, hook) = {
            let mut s = self.state();
            s.calls.push("context");
            s.next_context += 1;
            let id = s.next_context;
            if interactive {
                s.interactive.insert(id);
            }
            (id, s.during_context.take().filter(|_| interactive))
        };
        if let Some(hook) = hook {
            hook();
        }
        id
    }

    fn confirm(&self, ctx: &u64, reason: &'static str) -> Result<(), Error> {
        let hook = {
            let mut s = self.state();
            s.calls.push("confirm");
            if s.invalid.contains(ctx) {
                // An invalidated context asks nothing: LAErrorInvalidContext.
                return Err(Error::NeedsConfirmation);
            }
            s.asked.push(reason.to_string());
            s.during_dialog.take()
        };
        if let Some(hook) = hook {
            hook();
        }
        let mut s = self.state();
        if s.invalid.contains(ctx) {
            // Invalidated while it was up: the system closes the dialog.
            s.closed_dialogs += 1;
            return Err(Error::Cancelled);
        }
        let answer = s.answers.pop_front().unwrap_or(Ok(()));
        if answer.is_ok() {
            s.confirmed.insert(*ctx);
        }
        answer
    }

    fn invalidate(&self, ctx: &u64) {
        let mut s = self.state();
        s.calls.push("invalidate");
        s.confirmed.remove(ctx);
        s.invalid.insert(*ctx);
    }
}
