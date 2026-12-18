//! The encrypted backup's container (5.3): a password, Argon2id, and
//! XChaCha20-Poly1305 around the file `backup.rs` makes. The format, the
//! parameters and why are in `docs/security/backup-encryption.md`; this file
//! is that document in code, and the two change together.
//!
//! Nothing here is a cipher of our own: RustCrypto's `argon2` derives the key
//! and its `chacha20poly1305` seals. What is ours is the envelope — a JSON
//! object whose non-secret header says what it is and how to open it, every
//! field of it bound to the ciphertext as associated data — and the rules for
//! reading one: a field this version does not know, a parameter outside the
//! bounds below, a salt or nonce of the wrong size, and the file is refused
//! before any key is derived.
//!
//! The password is never kept, logged or returned. It arrives in a
//! `Zeroizing` string, the key lives in a `Zeroizing` array, and both are
//! overwritten when the call ends, however it ends.

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine as _;
use chacha20poly1305::aead::AeadInOut;
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use crate::backup::{INVALID, NEWER, TOO_LARGE};

/// What an encrypted file says it is.
pub const FORMAT: &str = "raff-backup-encrypted";
/// The container's own version, apart from the payload's.
pub const VERSION: u32 = 1;
pub const KDF: &str = "argon2id";
/// Argon2 version 0x13, as the header writes it.
pub const KDF_VERSION: u32 = 19;
pub const CIPHER: &str = "xchacha20-poly1305";

pub const SALT_LEN: usize = 16;
pub const NONCE_LEN: usize = 24;
pub const KEY_LEN: usize = 32;
pub const TAG_LEN: usize = 16;

pub const MIN_PASSWORD_CHARS: usize = 8;
pub const MAX_PASSWORD_CHARS: usize = 1024;

/// The password did not open the file — or the file changed after it was
/// written: authenticated encryption cannot tell the two apart.
pub const WRONG_PASSWORD: &str = "raff/backup-wrong-password";
/// A password shorter than `MIN_PASSWORD_CHARS`.
pub const PASSWORD_SHORT: &str = "raff/backup-password-short";
/// A password longer than `MAX_PASSWORD_CHARS`.
pub const PASSWORD_LONG: &str = "raff/backup-password-long";
/// The key could not be derived or the payload not sealed.
pub const SEAL_FAILED: &str = "raff/backup-write-failed";

/// Argon2id's costs: memory in KiB, passes, lanes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct KdfParams {
    pub memory_kib: u32,
    pub iterations: u32,
    pub parallelism: u32,
}

/// What an export writes: RFC 9106 §4's second recommended option.
pub const WRITE_PARAMS: KdfParams = KdfParams {
    memory_kib: 64 * 1024,
    iterations: 3,
    parallelism: 4,
};

/// What a file may ask for. Below: OWASP's floor. Above: twice the memory
/// and twice the passes an export writes — room for a later رفّ to raise
/// them, and no more: a file made to cost seconds per try is refused.
pub const MIN_MEMORY_KIB: u32 = 19 * 1024;
pub const MAX_MEMORY_KIB: u32 = 128 * 1024;
pub const MIN_ITERATIONS: u32 = 2;
pub const MAX_ITERATIONS: u32 = 6;
pub const MIN_PARALLELISM: u32 = 1;
pub const MAX_PARALLELISM: u32 = 8;

impl KdfParams {
    fn readable(&self) -> bool {
        (MIN_MEMORY_KIB..=MAX_MEMORY_KIB).contains(&self.memory_kib)
            && (MIN_ITERATIONS..=MAX_ITERATIONS).contains(&self.iterations)
            && (MIN_PARALLELISM..=MAX_PARALLELISM).contains(&self.parallelism)
    }
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Envelope {
    format: String,
    version: u32,
    kdf: Kdf,
    cipher: Cipher,
    /// The ciphertext followed by its 16-byte tag, base64.
    ciphertext: String,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Kdf {
    algorithm: String,
    version: u32,
    memory_kib: u32,
    iterations: u32,
    parallelism: u32,
    salt: String,
}

#[derive(Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Cipher {
    algorithm: String,
    nonce: String,
}

/// The two fields any version keeps, read before the rest: a file from a
/// later رفّ is told apart from one that is not ours.
#[derive(Deserialize)]
struct Header {
    format: Option<String>,
    version: Option<u32>,
}

/// Whether `bytes` say they are an encrypted backup, of any version. Reads
/// the header only; says nothing of whether it opens.
pub fn is_encrypted(bytes: &[u8]) -> bool {
    serde_json::from_slice::<Header>(bytes)
        .ok()
        .and_then(|h| h.format)
        .is_some_and(|f| f == FORMAT)
}

/// The header as associated data: every field but the ciphertext, one per
/// line, in this order. Changing any of them — the costs above all, which an
/// attacker would lower — fails the tag.
fn associated_data(kdf: &Kdf, cipher: &Cipher) -> Vec<u8> {
    [
        FORMAT.to_owned(),
        VERSION.to_string(),
        kdf.algorithm.clone(),
        kdf.version.to_string(),
        kdf.memory_kib.to_string(),
        kdf.iterations.to_string(),
        kdf.parallelism.to_string(),
        kdf.salt.clone(),
        cipher.algorithm.clone(),
        cipher.nonce.clone(),
    ]
    .join("\n")
    .into_bytes()
}

/// A password an export accepts: 8 to 1024 characters. Counted in
/// characters, not bytes, so an Arabic password is held to the same length.
pub fn check_password(password: &str) -> Result<(), String> {
    let chars = password.chars().count();
    if chars < MIN_PASSWORD_CHARS {
        Err(PASSWORD_SHORT.into())
    } else if chars > MAX_PASSWORD_CHARS {
        Err(PASSWORD_LONG.into())
    } else {
        Ok(())
    }
}

/// Argon2id over the password's UTF-8 bytes (the page sends it NFC), into
/// `key`, which the caller owns: no copy of it is moved out of here.
fn derive_key(
    password: &str,
    salt: &[u8],
    params: KdfParams,
    key: &mut [u8; KEY_LEN],
) -> Result<(), ()> {
    let params = argon2::Params::new(
        params.memory_kib,
        params.iterations,
        params.parallelism,
        Some(KEY_LEN),
    )
    .map_err(|_| ())?;
    // The memory is ours, so it is overwritten when done: the library frees
    // its own blocks without wiping them, and they hold what the key was
    // derived through.
    let mut blocks: Zeroizing<Vec<argon2::Block>> =
        Zeroizing::new(vec![argon2::Block::default(); params.block_count()]);
    let argon = argon2::Argon2::new(argon2::Algorithm::Argon2id, argon2::Version::V0x13, params);
    argon
        .hash_password_into_with_memory(password.as_bytes(), salt, key, &mut blocks[..])
        .map_err(|_| ())
}

/// Seals `plaintext` under `password` with a fresh salt and nonce from the
/// system's generator, at `WRITE_PARAMS`. The file, ready to write.
pub fn seal(plaintext: &[u8], password: &str) -> Result<Vec<u8>, String> {
    let mut salt = [0u8; SALT_LEN];
    let mut nonce = [0u8; NONCE_LEN];
    getrandom::getrandom(&mut salt).map_err(|_| SEAL_FAILED.to_string())?;
    getrandom::getrandom(&mut nonce).map_err(|_| SEAL_FAILED.to_string())?;
    seal_with(plaintext, password, WRITE_PARAMS, &salt, &nonce)
}

/// `seal` with everything given: the test vectors' way in.
pub(crate) fn seal_with(
    plaintext: &[u8],
    password: &str,
    params: KdfParams,
    salt: &[u8; SALT_LEN],
    nonce: &[u8; NONCE_LEN],
) -> Result<Vec<u8>, String> {
    check_password(password)?;
    let kdf = Kdf {
        algorithm: KDF.into(),
        version: KDF_VERSION,
        memory_kib: params.memory_kib,
        iterations: params.iterations,
        parallelism: params.parallelism,
        salt: B64.encode(salt),
    };
    let cipher = Cipher {
        algorithm: CIPHER.into(),
        nonce: B64.encode(nonce),
    };
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    derive_key(password, salt, params, &mut key).map_err(|_| SEAL_FAILED.to_string())?;
    let aead =
        XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| SEAL_FAILED.to_string())?;
    let mut buffer: Vec<u8> = Vec::with_capacity(plaintext.len() + TAG_LEN);
    buffer.extend_from_slice(plaintext);
    let sealed = aead.encrypt_in_place(
        &XNonce::from(*nonce),
        &associated_data(&kdf, &cipher),
        &mut buffer,
    );
    if sealed.is_err() {
        zeroize::Zeroize::zeroize(&mut buffer);
        return Err(SEAL_FAILED.into());
    }
    let envelope = Envelope {
        format: FORMAT.into(),
        version: VERSION,
        kdf,
        cipher,
        ciphertext: B64.encode(&buffer),
    };
    serde_json::to_vec_pretty(&envelope).map_err(|_| SEAL_FAILED.to_string())
}

/// Opens an encrypted file: its plaintext, or why not — `NEWER` for a later
/// container, `INVALID` for one that is not exactly this one (checked before
/// any key is derived), `WRONG_PASSWORD` when the tag does not hold.
pub fn open(bytes: &[u8], password: &str) -> Result<Zeroizing<Vec<u8>>, String> {
    if bytes.len() > crate::backup::MAX_ENCRYPTED_BYTES {
        return Err(TOO_LARGE.into());
    }
    let header: Header = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    if header.format.as_deref() != Some(FORMAT) {
        return Err(INVALID.into());
    }
    match header.version {
        Some(VERSION) => {}
        Some(v) if v > VERSION => return Err(NEWER.into()),
        _ => return Err(INVALID.into()),
    }
    let envelope: Envelope = serde_json::from_slice(bytes).map_err(|_| INVALID.to_string())?;
    let Envelope {
        kdf,
        cipher,
        ciphertext,
        ..
    } = envelope;
    let params = KdfParams {
        memory_kib: kdf.memory_kib,
        iterations: kdf.iterations,
        parallelism: kdf.parallelism,
    };
    let fixed = |text: &str, len: usize| -> Result<Vec<u8>, String> {
        B64.decode(text)
            .ok()
            .filter(|bytes| bytes.len() == len)
            .ok_or_else(|| INVALID.to_string())
    };
    if kdf.algorithm != KDF
        || kdf.version != KDF_VERSION
        || cipher.algorithm != CIPHER
        || !params.readable()
    {
        return Err(INVALID.into());
    }
    let salt = fixed(&kdf.salt, SALT_LEN)?;
    let nonce: [u8; NONCE_LEN] = fixed(&cipher.nonce, NONCE_LEN)?
        .try_into()
        .map_err(|_| INVALID.to_string())?;
    let mut buffer = Zeroizing::new(B64.decode(&ciphertext).map_err(|_| INVALID.to_string())?);
    drop(ciphertext);
    if buffer.len() < TAG_LEN {
        return Err(INVALID.into());
    }
    // After the file's own checks (a damaged or later file says so first),
    // before the derivation: no export writes a longer password.
    if password.chars().count() > MAX_PASSWORD_CHARS {
        return Err(WRONG_PASSWORD.into());
    }
    let mut key = Zeroizing::new([0u8; KEY_LEN]);
    derive_key(password, &salt, params, &mut key).map_err(|_| INVALID.to_string())?;
    let aead = XChaCha20Poly1305::new_from_slice(key.as_ref()).map_err(|_| INVALID.to_string())?;
    aead.decrypt_in_place(
        &XNonce::from(nonce),
        &associated_data(&kdf, &cipher),
        &mut *buffer,
    )
    .map_err(|_| WRONG_PASSWORD.to_string())?;
    Ok(buffer)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The fixed vector, shared with `tests/backup/container-vector.test.mjs`,
    /// which opens it with Node's own Argon2id and ChaCha20-Poly1305.
    const VECTOR: &[u8] = include_bytes!("../../tests/backup/fixtures/container-v1.json");
    const VECTOR_INPUT: &str = include_str!("../../tests/backup/fixtures/container-v1.input.json");

    struct Input {
        password: String,
        salt: [u8; SALT_LEN],
        nonce: [u8; NONCE_LEN],
        params: KdfParams,
        plaintext: String,
    }

    fn input() -> Input {
        let v: serde_json::Value = serde_json::from_str(VECTOR_INPUT).unwrap();
        let hex = |s: &str| -> Vec<u8> {
            (0..s.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap())
                .collect()
        };
        Input {
            password: v["password"].as_str().unwrap().into(),
            salt: hex(v["saltHex"].as_str().unwrap()).try_into().unwrap(),
            nonce: hex(v["nonceHex"].as_str().unwrap()).try_into().unwrap(),
            params: KdfParams {
                memory_kib: v["memoryKib"].as_u64().unwrap() as u32,
                iterations: v["iterations"].as_u64().unwrap() as u32,
                parallelism: v["parallelism"].as_u64().unwrap() as u32,
            },
            plaintext: v["plaintext"].as_str().unwrap().into(),
        }
    }

    /// A small, fast seal for the tests that are not about the costs.
    fn quick(plaintext: &[u8], password: &str) -> Vec<u8> {
        let params = KdfParams {
            memory_kib: MIN_MEMORY_KIB,
            iterations: MIN_ITERATIONS,
            parallelism: 1,
        };
        seal_with(plaintext, password, params, &[7; SALT_LEN], &[9; NONCE_LEN]).unwrap()
    }

    fn edited(file: &[u8], edit: impl FnOnce(&mut serde_json::Value)) -> Vec<u8> {
        let mut v: serde_json::Value = serde_json::from_slice(file).unwrap();
        edit(&mut v);
        serde_json::to_vec(&v).unwrap()
    }

    #[test]
    fn the_fixed_vector_is_what_this_code_writes_and_opens() {
        let i = input();
        let made = seal_with(
            i.plaintext.as_bytes(),
            &i.password,
            i.params,
            &i.salt,
            &i.nonce,
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(made).unwrap(),
            String::from_utf8(VECTOR.to_vec()).unwrap(),
            "the container changed: update the vector and the design document together"
        );
        let opened = open(VECTOR, &i.password).unwrap();
        assert_eq!(opened.as_slice(), i.plaintext.as_bytes());
        assert_eq!(
            i.params, WRITE_PARAMS,
            "the vector pins the costs an export writes"
        );
    }

    /// RFC 9106 §5.3: the library's Argon2id, with the RFC's secret and
    /// associated data (which رفّ itself never uses).
    #[test]
    fn argon2id_meets_rfc_9106() {
        let params = argon2::ParamsBuilder::new()
            .m_cost(32)
            .t_cost(3)
            .p_cost(4)
            .data(argon2::AssociatedData::new(&[4; 12]).unwrap())
            .output_len(32)
            .build()
            .unwrap();
        let argon = argon2::Argon2::new_with_secret(
            &[3; 8],
            argon2::Algorithm::Argon2id,
            argon2::Version::V0x13,
            params,
        )
        .unwrap();
        let mut out = [0u8; 32];
        argon
            .hash_password_into(&[1; 32], &[2; 16], &mut out)
            .unwrap();
        let hex: String = out.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(
            hex,
            "0d640df58d78766c08c037a34a8b53c9d01ef0452d75b65eb52520e96b01e659"
        );
    }

    #[test]
    fn a_wrong_password_opens_nothing() {
        let file = quick(b"secret", "correct horse");
        assert_eq!(open(&file, "correct horsf").unwrap_err(), WRONG_PASSWORD);
        assert_eq!(open(&file, "").unwrap_err(), WRONG_PASSWORD);
        assert_eq!(open(&file, "correct horse").unwrap().as_slice(), b"secret");
    }

    #[test]
    fn a_changed_byte_anywhere_is_caught() {
        let file = quick(b"the shelf", "password-1");
        // The ciphertext itself.
        let flipped = edited(&file, |v| {
            let mut bytes = B64.decode(v["ciphertext"].as_str().unwrap()).unwrap();
            bytes[0] ^= 1;
            v["ciphertext"] = B64.encode(bytes).into();
        });
        assert_eq!(open(&flipped, "password-1").unwrap_err(), WRONG_PASSWORD);
        // The tag.
        let flipped = edited(&file, |v| {
            let mut bytes = B64.decode(v["ciphertext"].as_str().unwrap()).unwrap();
            let last = bytes.len() - 1;
            bytes[last] ^= 0x80;
            v["ciphertext"] = B64.encode(bytes).into();
        });
        assert_eq!(open(&flipped, "password-1").unwrap_err(), WRONG_PASSWORD);
        // The header: a raised cost or another nonce changes the data bound
        // to the tag, as a lowered one would.
        let raised = edited(&file, |v| v["kdf"]["iterations"] = 3.into());
        assert_eq!(open(&raised, "password-1").unwrap_err(), WRONG_PASSWORD);
        let other_nonce = edited(&file, |v| {
            v["cipher"]["nonce"] = B64.encode([1u8; NONCE_LEN]).into()
        });
        assert_eq!(
            open(&other_nonce, "password-1").unwrap_err(),
            WRONG_PASSWORD
        );
    }

    #[test]
    fn a_cut_or_broken_file_is_refused() {
        let file = quick(b"the shelf", "password-1");
        for cut in [1, file.len() / 2, file.len() - 3] {
            assert_eq!(
                open(&file[..cut], "password-1").unwrap_err(),
                INVALID,
                "{cut}"
            );
        }
        let short = edited(&file, |v| {
            v["ciphertext"] = B64.encode([0u8; TAG_LEN - 1]).into()
        });
        assert_eq!(open(&short, "password-1").unwrap_err(), INVALID);
        let not_base64 = edited(&file, |v| v["ciphertext"] = "@@@".into());
        assert_eq!(open(&not_base64, "password-1").unwrap_err(), INVALID);
        let salt = edited(&file, |v| v["kdf"]["salt"] = B64.encode([0u8; 8]).into());
        assert_eq!(open(&salt, "password-1").unwrap_err(), INVALID);
        let nonce = edited(&file, |v| {
            v["cipher"]["nonce"] = B64.encode([0u8; 12]).into()
        });
        assert_eq!(open(&nonce, "password-1").unwrap_err(), INVALID);
        assert_eq!(open(b"not json", "password-1").unwrap_err(), INVALID);
        assert_eq!(open(b"{}", "password-1").unwrap_err(), INVALID);
        assert_eq!(
            open(&vec![b' '; crate::backup::MAX_ENCRYPTED_BYTES + 1], "x").unwrap_err(),
            TOO_LARGE
        );
    }

    /// Costs outside the bounds are refused before any key is derived: a
    /// file cannot ask for gigabytes, nor for less than the floor.
    #[test]
    fn costs_outside_the_bounds_are_refused() {
        let file = quick(b"x", "password-1");
        for (field, value) in [
            ("memoryKib", MAX_MEMORY_KIB + 1),
            ("memoryKib", MIN_MEMORY_KIB - 1),
            ("iterations", MAX_ITERATIONS + 1),
            ("iterations", 1),
            ("parallelism", 0),
            ("parallelism", MAX_PARALLELISM + 1),
        ] {
            let v = edited(&file, |v| v["kdf"][field] = value.into());
            assert_eq!(
                open(&v, "password-1").unwrap_err(),
                INVALID,
                "{field} {value}"
            );
        }
        let v = edited(&file, |v| v["kdf"]["algorithm"] = "argon2i".into());
        assert_eq!(open(&v, "password-1").unwrap_err(), INVALID);
        let v = edited(&file, |v| v["kdf"]["version"] = 16.into());
        assert_eq!(open(&v, "password-1").unwrap_err(), INVALID);
        let v = edited(&file, |v| v["cipher"]["algorithm"] = "aes-256-gcm".into());
        assert_eq!(open(&v, "password-1").unwrap_err(), INVALID);
    }

    #[test]
    fn an_unknown_version_or_field_is_told_apart() {
        let file = quick(b"x", "password-1");
        let later = edited(&file, |v| {
            v["version"] = 2.into();
            v["somethingNew"] = true.into();
        });
        assert_eq!(open(&later, "password-1").unwrap_err(), NEWER);
        let zero = edited(&file, |v| v["version"] = 0.into());
        assert_eq!(open(&zero, "password-1").unwrap_err(), INVALID);
        let extra = edited(&file, |v| v["extra"] = true.into());
        assert_eq!(open(&extra, "password-1").unwrap_err(), INVALID);
        let extra = edited(&file, |v| v["kdf"]["pepper"] = "x".into());
        assert_eq!(open(&extra, "password-1").unwrap_err(), INVALID);
        assert!(is_encrypted(&file));
        assert!(is_encrypted(&later));
    }

    /// An old file is plain JSON of another format: not this container.
    #[test]
    fn an_old_plain_file_is_not_a_container() {
        let old =
            br#"{"format":"raff-backup","version":1,"exportedAt":0,"settings":{},"pinned":[]}"#;
        assert!(!is_encrypted(old));
        assert_eq!(open(old, "password-1").unwrap_err(), INVALID);
    }

    #[test]
    fn passwords_are_held_to_their_length_in_characters() {
        assert_eq!(check_password("1234567").unwrap_err(), PASSWORD_SHORT);
        assert!(check_password("12345678").is_ok());
        assert!(check_password("كلمةسرّية").is_ok(), "9 characters, 18 bytes");
        assert_eq!(
            check_password("كلمةسر").unwrap_err(),
            PASSWORD_SHORT,
            "6 characters, 12 bytes"
        );
        assert!(check_password(&"x".repeat(MAX_PASSWORD_CHARS)).is_ok());
        assert_eq!(
            check_password(&"x".repeat(MAX_PASSWORD_CHARS + 1)).unwrap_err(),
            PASSWORD_LONG,
            "too long is said as such, not as short"
        );
        assert_eq!(seal(b"x", "short").unwrap_err(), PASSWORD_SHORT);
    }

    /// Review of 5.3: a file asking for more than the bounds is refused before
    /// any key is derived — a wrong password still answers `INVALID`, which
    /// it could not if the derivation and the tag had run. And a password no
    /// export could have written is not derived either.
    #[test]
    fn a_costly_file_is_refused_before_any_derivation() {
        let file = quick(b"x", "password-1");
        for (field, value) in [("memoryKib", 128 * 1024 + 1), ("iterations", 7)] {
            let costly = edited(&file, |v| v["kdf"][field] = value.into());
            assert_eq!(
                open(&costly, "a wrong password").unwrap_err(),
                INVALID,
                "{field}"
            );
        }
        let at_the_edge = edited(&file, |v| v["kdf"]["iterations"] = MAX_ITERATIONS.into());
        assert_eq!(
            open(&at_the_edge, "a wrong password").unwrap_err(),
            WRONG_PASSWORD,
            "within the bounds: derived, and the tag says no"
        );
        // A password no export could write: refused, but only after the
        // file's own checks — a later or damaged file says so first.
        let long = "x".repeat(MAX_PASSWORD_CHARS + 1);
        assert_eq!(open(&file, &long).unwrap_err(), WRONG_PASSWORD);
        let later = edited(&file, |v| v["version"] = 2.into());
        assert_eq!(open(&later, &long).unwrap_err(), NEWER);
        let broken = edited(&file, |v| v["cipher"]["nonce"] = "@@".into());
        assert_eq!(open(&broken, &long).unwrap_err(), INVALID);
    }

    /// Two exports of the same content never share a salt or a nonce.
    #[test]
    fn every_seal_draws_its_own_salt_and_nonce() {
        let a: serde_json::Value =
            serde_json::from_slice(&seal(b"x", "password-1").unwrap()).unwrap();
        let b: serde_json::Value =
            serde_json::from_slice(&seal(b"x", "password-1").unwrap()).unwrap();
        assert_ne!(a["kdf"]["salt"], b["kdf"]["salt"]);
        assert_ne!(a["cipher"]["nonce"], b["cipher"]["nonce"]);
        assert_ne!(a["ciphertext"], b["ciphertext"]);
        assert_eq!(a["kdf"]["memoryKib"], WRITE_PARAMS.memory_kib);
    }
}
