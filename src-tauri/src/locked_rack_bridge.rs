//! The real enclave: CryptoKit's Secure Enclave keys and LocalAuthentication,
//! through swift/LockedRack.swift, which build.rs compiles and links.
//!
//! A blob reaches `lr_decrypt` only from a record `KeyPair::verify` accepted,
//! and only under `LockedRack`'s `sep` lock; the bridge itself never checks
//! a blob by handing it to the Secure Enclave.

use super::{DeviceId, Enclave, Error, KeyPair, LockEvent, Mode, RawKey, Secret, Verified};
use std::ffi::{c_char, c_void, CStr, CString};
use std::ptr::{self, NonNull};
use std::sync::OnceLock;

// Mirrors the LR_* codes in swift/LockedRack.swift.
const LR_OK: i32 = 0;
const LR_CANCELLED: i32 = 1;
const LR_NOT_INTERACTIVE: i32 = 2;
const LR_AUTH_FAILED: i32 = 3;
const LR_KEY_UNUSABLE: i32 = 4;
const LR_SEALED_DAMAGED: i32 = 5;
const LR_UNAVAILABLE: i32 = 6;
const LR_CONTEXT_INVALID: i32 = 8;
const LR_OTHER: i32 = 99;

type ErrOut = *mut *mut c_char;

extern "C" {
    fn lr_available() -> bool;
    fn lr_free(p: *mut c_void);
    fn lr_free_secret(p: *mut c_void, len: usize);
    fn lr_create_key(
        confirm: bool,
        blob: *mut *mut u8,
        blob_len: *mut usize,
        public: *mut *mut u8,
        public_len: *mut usize,
        err: ErrOut,
    ) -> i32;
    fn lr_encrypt(
        public: *const u8,
        public_len: usize,
        plaintext: *const u8,
        plaintext_len: usize,
        out: *mut *mut u8,
        out_len: *mut usize,
        err: ErrOut,
    ) -> i32;
    fn lr_platform_uuid(out: *mut *mut u8, out_len: *mut usize, err: ErrOut) -> i32;
    fn lr_decrypt(
        blob: *const u8,
        blob_len: usize,
        public: *const u8,
        public_len: usize,
        sealed: *const u8,
        sealed_len: usize,
        ctx: *mut c_void,
        out: *mut *mut u8,
        out_len: *mut usize,
        err: ErrOut,
    ) -> i32;
    fn lr_context_new(interactive: bool) -> *mut c_void;
    fn lr_context_retain(ctx: *mut c_void);
    fn lr_context_release(ctx: *mut c_void);
    fn lr_context_invalidate(ctx: *mut c_void);
    fn lr_context_evaluate(ctx: *mut c_void, reason: *const c_char, err: ErrOut) -> i32;
    fn lr_watch_lock(callback: extern "C" fn(i32)) -> i32;
}

/// This Mac's Secure Enclave.
#[derive(Clone, Copy)]
pub struct SecureEnclave;

/// A retained LAContext.
pub struct Context(NonNull<c_void>);

// SAFETY: every call that reaches the Secure Enclave with a context runs
// under `LockedRack`'s `sep` lock, one at a time; asking the owner runs under
// its `asking` lock, on a context no one else holds yet. `invalidate` may
// come from the main thread at any moment, which Apple allows: it is how a
// dialog is cancelled. Retain and release are atomic.
unsafe impl Send for Context {}
unsafe impl Sync for Context {}

impl Clone for Context {
    fn clone(&self) -> Context {
        unsafe { lr_context_retain(self.0.as_ptr()) };
        Context(self.0)
    }
}

impl Drop for Context {
    fn drop(&mut self) {
        unsafe { lr_context_release(self.0.as_ptr()) };
    }
}

/// The same LAContext, not an equal one.
impl PartialEq for Context {
    fn eq(&self, other: &Context) -> bool {
        self.0 == other.0
    }
}

/// The bridge's code and message, before they become an `Error`.
type Raw<T> = Result<T, (i32, String)>;

fn error((code, message): (i32, String)) -> Error {
    match code {
        LR_CANCELLED => Error::Cancelled,
        LR_NOT_INTERACTIVE | LR_CONTEXT_INVALID => Error::NeedsConfirmation,
        LR_AUTH_FAILED => Error::NotConfirmed,
        // Not «جهاز آخر»: the record already passed raff's own check.
        LR_KEY_UNUSABLE => Error::KeyUnusable,
        LR_SEALED_DAMAGED => Error::Damaged,
        LR_UNAVAILABLE => Error::Unavailable,
        _ => Error::Bridge { code, message },
    }
}

fn status(code: i32, err: *mut c_char) -> Raw<()> {
    let message = take_message(err);
    if code == LR_OK {
        Ok(())
    } else {
        Err((code, message))
    }
}

fn take_message(p: *mut c_char) -> String {
    if p.is_null() {
        return String::new();
    }
    let message = unsafe { CStr::from_ptr(p) }.to_string_lossy().into_owned();
    unsafe { lr_free(p.cast()) };
    message
}

fn take(p: *mut u8, len: usize) -> Vec<u8> {
    if p.is_null() {
        return Vec::new();
    }
    let bytes = unsafe { std::slice::from_raw_parts(p, len) }.to_vec();
    unsafe { lr_free(p.cast()) };
    bytes
}

fn take_secret(p: *mut u8, len: usize) -> Secret {
    if p.is_null() {
        return Secret::new(Vec::new());
    }
    let bytes = unsafe { std::slice::from_raw_parts(p, len) }.to_vec();
    unsafe { lr_free_secret(p.cast(), len) };
    Secret::new(bytes)
}

/// Takes only a record `KeyPair::verify` accepted: no other blob reaches the
/// Secure Enclave.
fn decrypt_raw(key: Verified<'_>, sealed: &[u8], ctx: &Context) -> Raw<Secret> {
    let key: &KeyPair = key.key();
    let (mut out, mut out_len): (*mut u8, usize) = (ptr::null_mut(), 0);
    let mut err = ptr::null_mut();
    let code = unsafe {
        lr_decrypt(
            key.blob.as_ptr(),
            key.blob.len(),
            key.public.as_ptr(),
            key.public.len(),
            sealed.as_ptr(),
            sealed.len(),
            ctx.0.as_ptr(),
            &mut out,
            &mut out_len,
            &mut err,
        )
    };
    status(code, err)?;
    Ok(take_secret(out, out_len))
}

impl Enclave for SecureEnclave {
    type Context = Context;

    fn available(&self) -> bool {
        unsafe { lr_available() }
    }

    fn create_key(&self, mode: Mode) -> Result<RawKey, Error> {
        let (mut blob, mut blob_len): (*mut u8, usize) = (ptr::null_mut(), 0);
        let (mut public, mut public_len): (*mut u8, usize) = (ptr::null_mut(), 0);
        let mut err = ptr::null_mut();
        let code = unsafe {
            lr_create_key(
                mode == Mode::Confirm,
                &mut blob,
                &mut blob_len,
                &mut public,
                &mut public_len,
                &mut err,
            )
        };
        status(code, err).map_err(error)?;
        Ok(RawKey {
            blob: take(blob, blob_len),
            public: take(public, public_len),
        })
    }

    fn encrypt(&self, public: &[u8], plaintext: &[u8]) -> Result<Vec<u8>, Error> {
        let (mut out, mut out_len): (*mut u8, usize) = (ptr::null_mut(), 0);
        let mut err = ptr::null_mut();
        let code = unsafe {
            lr_encrypt(
                public.as_ptr(),
                public.len(),
                plaintext.as_ptr(),
                plaintext.len(),
                &mut out,
                &mut out_len,
                &mut err,
            )
        };
        status(code, err).map_err(error)?;
        Ok(take(out, out_len))
    }

    fn decrypt(&self, key: Verified<'_>, sealed: &[u8], ctx: &Context) -> Result<Secret, Error> {
        decrypt_raw(key, sealed, ctx).map_err(error)
    }

    fn context(&self, interactive: bool) -> Context {
        let p = unsafe { lr_context_new(interactive) };
        Context(NonNull::new(p).expect("lr_context_new returns a retained LAContext"))
    }

    fn confirm(&self, ctx: &Context, reason: &'static str) -> Result<(), Error> {
        // The system's dialog shows these words: in the interface's language.
        let reason = CString::new(crate::i18n::t(reason)).map_err(|_| Error::Bridge {
            code: LR_OTHER,
            message: "the reason holds a NUL".into(),
        })?;
        let mut err = ptr::null_mut();
        let code = unsafe { lr_context_evaluate(ctx.0.as_ptr(), reason.as_ptr(), &mut err) };
        status(code, err).map_err(error)
    }

    fn invalidate(&self, ctx: &Context) {
        unsafe { lr_context_invalidate(ctx.0.as_ptr()) };
    }
}

type LockHandler = Box<dyn Fn(LockEvent) + Send + Sync>;
static ON_LOCK: OnceLock<LockHandler> = OnceLock::new();

extern "C" fn on_lock(code: i32) {
    if let Some(handler) = ON_LOCK.get() {
        // A panic must not unwind into Swift.
        let event = LockEvent::from_code(code);
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| handler(event)));
    }
}

/// Calls `handler` on the main thread whenever the session should end: the
/// screen locked, the Mac is going to sleep, another user switched in, or
/// the user is logging out. Once per process, after
/// NSApplication runs (raff's setup). `rack_wipe::start` is the one caller:
/// its `on_lock` ends the locked session and empties the temporary racks.
pub fn watch_system_lock(handler: impl Fn(LockEvent) + Send + Sync + 'static) -> Result<(), Error> {
    ON_LOCK.set(Box::new(handler)).map_err(|_| Error::Bridge {
        code: LR_OTHER,
        message: "already watching".into(),
    })?;
    match unsafe { lr_watch_lock(on_lock) } {
        LR_OK => Ok(()),
        code => Err(Error::Bridge {
            code,
            message: "lr_watch_lock".into(),
        }),
    }
}

/// This Mac, hashed (`DeviceId::from_platform_uuid`). Read once, at start:
/// IOKit only, nothing reaches the Secure Enclave.
pub fn device_id() -> Result<DeviceId, Error> {
    let (mut out, mut out_len): (*mut u8, usize) = (ptr::null_mut(), 0);
    let mut err = ptr::null_mut();
    let code = unsafe { lr_platform_uuid(&mut out, &mut out_len, &mut err) };
    status(code, err).map_err(error)?;
    let uuid = take(out, out_len);
    Ok(DeviceId::from_platform_uuid(&String::from_utf8_lossy(
        &uuid,
    )))
}

/// One pass over this Mac's Secure Enclave, never a dialog: every context
/// here may not ask. Every blob it hands the Secure Enclave was made in the
/// same run and reaches it untouched; the only damage it tries is to sealed
/// bytes, which AES-GCM rejects in this process (2026-12-02: never a damaged
/// or foreign blob). The keys live in memory only, and an SE key is not a
/// keychain item, so nothing is left behind.
///
/// Run by hand and once, through the ignored test below; it is not in the
/// shipped build at all.
#[cfg(test)]
pub fn self_check(log: &mut dyn FnMut(&str, String)) -> Result<(), String> {
    use super::LockedRack;
    use std::time::{Instant, SystemTime, UNIX_EPOCH};
    fn expect(ok: bool, what: &str) -> Result<(), String> {
        if ok {
            Ok(())
        } else {
            Err(what.to_string())
        }
    }
    let se = SecureEnclave;
    expect(se.available(), "no Secure Enclave, or no login password")?;
    let here = device_id().map_err(|e| format!("device id: {e}"))?;

    let t = Instant::now();
    let rack = LockedRack::create(SecureEnclave, here).map_err(|e| format!("create: {e}"))?;
    let keys = rack.keys().clone();
    log(
        "keys",
        format!(
            "\"ms\":{},\"confirm_blob\":{},\"silent_blob\":{},\"public\":{}",
            t.elapsed().as_millis(),
            keys.confirm.blob.len(),
            keys.silent.blob.len(),
            keys.confirm.public.len()
        ),
    );
    rack.check().map_err(|e| format!("check: {e}"))?;
    // The keys this run made, through the same check as any other record.
    let confirm_key = keys
        .confirm
        .verify(Mode::Confirm, &here)
        .map_err(|e| format!("verify: {e}"))?;

    let t = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    let secret = format!("RAFF-13B-SENTINEL-{}", t.as_secs());

    // «اطلب التأكيد قبل الفتح» off: seals and opens without asking.
    let t = Instant::now();
    let silent = rack
        .seal(Mode::Silent, secret.as_bytes())
        .map_err(|e| format!("seal: {e}"))?;
    let seal_ms = t.elapsed().as_millis();
    let t = Instant::now();
    let opened = rack
        .open(&silent)
        .map_err(|e| format!("open silent: {e}"))?;
    let matches = opened.as_str() == Some(secret.as_str());
    log(
        "silent",
        format!(
            "\"seal_ms\":{seal_ms},\"open_ms\":{},\"sealed_bytes\":{},\"matches\":{matches}",
            t.elapsed().as_millis(),
            silent.data.len()
        ),
    );
    expect(matches, "the silent item opened to something else")?;
    let readable = silent
        .data
        .windows(secret.len())
        .any(|w| w == secret.as_bytes());
    expect(!readable, "the sealed bytes hold the secret")?;

    // On: sealing still never asks, and a context that may not ask cannot
    // open it. The gate is the Secure Enclave's, not raff's.
    let confirm = rack
        .seal(Mode::Confirm, secret.as_bytes())
        .map_err(|e| format!("seal: {e}"))?;
    let t = Instant::now();
    let gate = decrypt_raw(confirm_key, &confirm.data, &se.context(false)).map(|_| ());
    let (code, message) = gate.clone().err().unwrap_or_default();
    log(
        "confirm.gate",
        format!(
            "\"ms\":{},\"code\":{code},\"error\":{message:?}",
            t.elapsed().as_millis()
        ),
    );
    expect(
        gate.map_err(error) == Err(Error::NeedsConfirmation),
        "the confirm key opened without its owner",
    )?;

    // A context invalidated as a lock invalidates one, then used: which code
    // comes back, so that a session the system ended reads as one. Logged
    // for the record, not asserted (second review, 2026-12-02).
    let dead = se.context(false);
    se.invalidate(&dead);
    let invalidated = decrypt_raw(confirm_key, &confirm.data, &dead).map(|_| ());
    let (code, message) = invalidated.clone().err().unwrap_or_default();
    log(
        "confirm.invalidated",
        format!(
            "\"code\":{code},\"reads_as\":\"{:?}\",\"error\":{message:?}",
            invalidated.map_err(error).err()
        ),
    );

    // Damaged sealed bytes, under the genuine key: AES-GCM says no, here.
    let mut damaged = silent.clone();
    let last = damaged.data.len() - 1;
    damaged.data[last] ^= 0x5a;
    let damaged = rack.open(&damaged).err();
    log("damaged.sealed", format!("\"result\":\"{damaged:?}\""));
    expect(
        damaged == Some(Error::Damaged),
        "damaged sealed bytes opened",
    )?;

    // Turning the option on moves the silent item without asking.
    let moved = rack
        .reseal(std::slice::from_ref(&silent), Mode::Confirm)
        .map_err(|e| format!("reseal: {e}"))?;
    expect(
        moved[0].mode == Mode::Confirm,
        "reseal left the item silent",
    )?;
    let gate = se
        .decrypt(confirm_key, &moved[0].data, &se.context(false))
        .err();
    expect(
        gate == Some(Error::NeedsConfirmation),
        "the moved item opened without its owner",
    )?;

    watch_system_lock(|_| {}).map_err(|e| format!("watch: {e}"))?;
    log("end", "\"ok\":true".into());
    Ok(())
}

#[cfg(test)]
mod tests {
    /// This Mac's Secure Enclave, for real, once and by hand:
    /// `cargo test --manifest-path src-tauri/Cargo.toml locked_rack::bridge -- --ignored --nocapture`
    #[test]
    #[ignore = "this Mac's Secure Enclave; run by hand, once"]
    fn the_secure_enclave_round_trip_never_shows_a_dialog() {
        let mut log = |event: &str, fields: String| eprintln!("{{\"event\":\"{event}\",{fields}}}");
        super::self_check(&mut log).unwrap();
    }

    /// CryptoKit answers `.publicKey` on a key built from a malformed blob
    /// with its own `try!`, which no caller can catch (SEP_P256.swift:273,
    /// 2026-12-02). So `.publicKey` appears only where the key was not built
    /// from a blob: a key just made (`lr_create_key`) and the ephemeral key
    /// of `lr_encrypt`. Anywhere else, helpers included, fails here.
    #[test]
    fn no_key_built_from_a_blob_is_asked_for_its_public_key() {
        let swift = include_str!("../swift/LockedRack.swift");
        let mut parts = swift.split("@_cdecl(");
        let preamble = parts.next().unwrap_or_default();
        assert!(
            !preamble.contains(".publicKey"),
            "a helper reads .publicKey"
        );
        let mut from_a_blob = 0;
        for part in parts {
            let name = part.split('"').nth(1).unwrap_or("?");
            if part.contains("dataRepresentation:") {
                from_a_blob += 1;
            }
            if !["lr_create_key", "lr_encrypt"].contains(&name) {
                assert!(!part.contains(".publicKey"), "{name} reads .publicKey");
            }
        }
        assert!(from_a_blob > 0, "lr_decrypt builds a key from a blob");
    }

    /// «قُفل هذا الرفّ على جهاز آخر» is said on Rust's own evidence alone:
    /// the record's device. A refusal from the Secure Enclave on a record
    /// that passed that check is something else, and must not lead the
    /// owner to empty a rack that may still open (review, 2026-12-02).
    #[test]
    fn no_bridge_code_reads_as_another_mac() {
        for code in -1..=100 {
            assert_ne!(
                super::error((code, String::new())),
                super::Error::OtherDevice,
                "code {code}"
            );
        }
        assert!(matches!(
            super::error((super::LR_OTHER, "x".into())),
            super::Error::Bridge { .. }
        ));
    }

    /// The single native run (2026-12-02) found that an invalidated context
    /// reaches CryptoKit and comes back as "CryptoTokenKit -2:
    /// LAContext.externalizedContext failed", which read as `Bridge`, so a
    /// session the system ended would fail every paste instead of asking
    /// once more. `canEvaluatePolicy` answers -10 (invalidContext) for such a
    /// context, without the Secure Enclave (15-lacontext-invalidated.jsonl):
    /// `lr_decrypt` asks it first, and the context never goes further.
    #[test]
    fn an_invalidated_context_is_told_before_the_secure_enclave() {
        let swift = include_str!("../swift/LockedRack.swift");
        let decrypt = swift
            .split("@_cdecl(\"lr_decrypt\")")
            .nth(1)
            .and_then(|rest| rest.split("@_cdecl(").next())
            .expect("lr_decrypt");
        let told = decrypt
            .find(".invalidContext")
            .expect("lr_decrypt checks the context");
        let built = decrypt
            .find("dataRepresentation:")
            .expect("lr_decrypt builds the key");
        assert!(
            told < built,
            "the context is checked before the key is built"
        );
        assert_eq!(
            super::error((super::LR_CONTEXT_INVALID, String::new())),
            super::Error::NeedsConfirmation
        );
    }
}
