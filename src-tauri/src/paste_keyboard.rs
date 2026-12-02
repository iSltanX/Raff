//! «بتصحيح التخطيط» (phase 10): the tables that turn what was typed on one
//! keyboard layout into what the same keys type on the other.
//!
//! The tables are read from the layouts enabled on this Mac, not written by
//! hand: «Arabic» and «Arabic – PC» differ on some fifteen keys (ة ى ط ظ ذ د
//! ر ز و ء لا…), so a fixed table is right for one of them only. Reading them
//! only asks the system what each key types (Text Input Sources and
//! `UCKeyTranslate`); no setting is changed and no key is pressed.

use std::collections::HashMap;
use std::ffi::c_void;
use std::time::Duration;

use core_foundation::array::{CFArrayGetCount, CFArrayGetValueAtIndex, CFArrayRef};
use core_foundation::base::{Boolean, CFRelease, TCFType};
use core_foundation::boolean::CFBoolean;
use core_foundation::data::{CFDataGetBytePtr, CFDataRef};
use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
use core_foundation::string::{CFString, CFStringRef};

/// One key, and whether ⇧ is held with it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct Key {
    pub code: u16,
    pub shift: bool,
}

/// What a layout types on each key.
pub type KeyTable = Vec<(Key, String)>;

/// The ANSI keys that type text: the number row, the three letter rows.
const KEYS: [u16; 47] = [
    50, 18, 19, 20, 21, 23, 22, 26, 28, 25, 29, 27, 24, // ` 1–0 - =
    12, 13, 14, 15, 17, 16, 32, 34, 31, 35, 33, 30, 42, // q–p [ ] \
    0, 1, 2, 3, 5, 4, 38, 40, 37, 41, 39, // a–l ; '
    6, 7, 8, 9, 11, 45, 46, 43, 47, 44, // z–m , . /
];

/// Both directions between a Latin layout and an Arabic one.
pub struct LayoutMap {
    /// A Latin character to what its key types on the Arabic layout.
    to_arabic: HashMap<char, String>,
    /// By first character: what the Arabic layout types, longest first (a
    /// key may type two, «لا»), and the Latin character of that key.
    to_latin: HashMap<char, Vec<(Vec<char>, char)>>,
}

impl LayoutMap {
    /// Pairs the two tables key by key. Only keys that type something of the
    /// Arabic layout's own are paired: where both type «.» or «'», there is
    /// nothing to correct, and punctuation in a mixed text stays put. A
    /// character two keys type maps back to the key without ⇧. The number
    /// keys pair one way only: Latin digits stay Latin in Arabic text, while
    /// ١٢٣ typed for an English text become 123.
    pub fn from_tables(latin: &[(Key, String)], arabic: &[(Key, String)]) -> Self {
        let arabic: HashMap<Key, &str> = arabic.iter().map(|(k, s)| (*k, s.as_str())).collect();
        let mut pairs: Vec<(Key, char, &str)> = latin
            .iter()
            .filter_map(|(key, typed)| {
                let mut chars = typed.chars();
                let c = chars.next()?;
                if chars.next().is_some() || c.is_control() {
                    return None;
                }
                Some((*key, c, *arabic.get(key)?))
            })
            .collect();
        pairs.sort_by_key(|(key, ..)| (key.shift, key.code));

        let mut to_arabic = HashMap::new();
        let mut to_latin: HashMap<char, Vec<(Vec<char>, char)>> = HashMap::new();
        for (_, latin, typed) in pairs {
            if typed.is_empty() || typed.is_ascii() || typed.chars().any(char::is_control) {
                continue;
            }
            if !latin.is_ascii_digit() {
                to_arabic.entry(latin).or_insert_with(|| typed.to_string());
            }
            let seq: Vec<char> = typed.chars().collect();
            let bucket = to_latin.entry(seq[0]).or_default();
            if !bucket.iter().any(|(s, _)| *s == seq) {
                bucket.push((seq, latin));
            }
        }
        for bucket in to_latin.values_mut() {
            bucket.sort_by_key(|(seq, _)| std::cmp::Reverse(seq.len()));
        }
        Self {
            to_arabic,
            to_latin,
        }
    }

    /// Converts towards the script fewer of the text's letters are in: more
    /// Latin letters than Arabic ones means Arabic typed on the Latin layout.
    /// What has no key on the other side (spaces, digits towards Arabic,
    /// other scripts) stays.
    pub fn convert(&self, text: &str) -> String {
        let latin = text.chars().filter(char::is_ascii_alphabetic).count();
        let arabic = text
            .chars()
            .filter(|&c| super::arabic::is_arabic_letter(c))
            .count();
        if latin == 0 && arabic == 0 {
            return text.to_string();
        }
        if latin > arabic {
            return text
                .chars()
                .map(|c| {
                    self.to_arabic
                        .get(&c)
                        .cloned()
                        .unwrap_or_else(|| c.to_string())
                })
                .collect();
        }
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::with_capacity(text.len());
        let mut i = 0;
        while i < chars.len() {
            let found = self
                .to_latin
                .get(&chars[i])
                .and_then(|bucket| bucket.iter().find(|(seq, _)| chars[i..].starts_with(seq)));
            match found {
                Some((seq, latin)) => {
                    out.push(*latin);
                    i += seq.len();
                }
                None => {
                    out.push(chars[i]);
                    i += 1;
                }
            }
        }
        out
    }
}

#[allow(non_upper_case_globals)]
#[link(name = "Carbon", kind = "framework")]
extern "C" {
    static kTISPropertyInputSourceType: CFStringRef;
    static kTISTypeKeyboardLayout: CFStringRef;
    static kTISPropertyInputSourceID: CFStringRef;
    static kTISPropertyInputSourceIsSelected: CFStringRef;
    static kTISPropertyInputSourceIsASCIICapable: CFStringRef;
    static kTISPropertyInputSourceLanguages: CFStringRef;
    static kTISPropertyUnicodeKeyLayoutData: CFStringRef;
    fn TISCreateInputSourceList(
        properties: CFDictionaryRef,
        include_all_installed: Boolean,
    ) -> CFArrayRef;
    fn TISGetInputSourceProperty(source: *const c_void, key: CFStringRef) -> *const c_void;
    fn LMGetKbdType() -> u8;
    fn UCKeyTranslate(
        layout: *const c_void,
        virtual_key_code: u16,
        key_action: u16,
        modifier_key_state: u32,
        keyboard_type: u32,
        key_translate_options: u32,
        dead_key_state: *mut u32,
        max_string_length: usize,
        actual_string_length: *mut usize,
        unicode_string: *mut u16,
    ) -> i32;
}

const KEY_ACTION_DOWN: u16 = 0;
const NO_DEAD_KEYS: u32 = 1;
/// `shiftKey >> 8`, as `UCKeyTranslate` takes modifiers.
const SHIFT: u32 = 2;

/// One input source, valid while the list it came from is.
struct Source(*const c_void);

impl Source {
    fn property(&self, key: CFStringRef) -> *const c_void {
        // SAFETY: the source is alive (its list is), and the property is a
        // get-rule reference the source owns.
        unsafe { TISGetInputSourceProperty(self.0, key) }
    }

    fn flag(&self, key: CFStringRef) -> bool {
        let value = self.property(key);
        // SAFETY: these properties are CFBooleans, owned by the source.
        !value.is_null() && bool::from(unsafe { CFBoolean::wrap_under_get_rule(value as _) })
    }

    fn id(&self) -> String {
        let value = self.property(unsafe { kTISPropertyInputSourceID });
        if value.is_null() {
            return String::new();
        }
        // SAFETY: the id is a CFString owned by the source.
        unsafe { CFString::wrap_under_get_rule(value as CFStringRef) }.to_string()
    }

    fn is_arabic(&self) -> bool {
        let languages = self.property(unsafe { kTISPropertyInputSourceLanguages }) as CFArrayRef;
        if languages.is_null() {
            return false;
        }
        // SAFETY: a CFArray of CFStrings owned by the source.
        let count = unsafe { CFArrayGetCount(languages) };
        (0..count).any(|i| {
            let lang = unsafe { CFArrayGetValueAtIndex(languages, i) } as CFStringRef;
            !lang.is_null() && unsafe { CFString::wrap_under_get_rule(lang) } == "ar"
        })
    }

    fn table(&self) -> Option<KeyTable> {
        let data = self.property(unsafe { kTISPropertyUnicodeKeyLayoutData }) as CFDataRef;
        if data.is_null() {
            return None;
        }
        // SAFETY: the layout data is a CFData owned by the source; its bytes
        // are a `UCKeyboardLayout` and live as long as it does.
        let layout = unsafe { CFDataGetBytePtr(data) } as *const c_void;
        let kind = u32::from(unsafe { LMGetKbdType() });
        let mut table = Vec::with_capacity(KEYS.len() * 2);
        for shift in [false, true] {
            for code in KEYS {
                let mut dead = 0u32;
                let mut buf = [0u16; 8];
                let mut len = 0usize;
                // SAFETY: the buffer and its length agree; dead keys are off.
                let status = unsafe {
                    UCKeyTranslate(
                        layout,
                        code,
                        KEY_ACTION_DOWN,
                        if shift { SHIFT } else { 0 },
                        kind,
                        NO_DEAD_KEYS,
                        &mut dead,
                        buf.len(),
                        &mut len,
                        buf.as_mut_ptr(),
                    )
                };
                if status == 0 {
                    table.push((
                        Key { code, shift },
                        String::from_utf16_lossy(&buf[..len.min(buf.len())]),
                    ));
                }
            }
        }
        Some(table)
    }
}

/// Text Input Sources aborts the process when two threads read it at once
/// (seen running the tests in parallel); one reader at a time.
static READING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Runs `f` over the keyboard layouts: the enabled ones, or every installed one.
fn with_layouts<R>(all_installed: bool, f: impl FnOnce(&[Source]) -> R) -> R {
    let _one = READING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    // SAFETY: the keys are the framework's constants; the list is a
    // create-rule array released below, after `f` is done with its sources.
    unsafe {
        let filter = CFDictionary::from_CFType_pairs(&[(
            CFString::wrap_under_get_rule(kTISPropertyInputSourceType),
            CFString::wrap_under_get_rule(kTISTypeKeyboardLayout).as_CFType(),
        )]);
        let list =
            TISCreateInputSourceList(filter.as_concrete_TypeRef(), Boolean::from(all_installed));
        if list.is_null() {
            return f(&[]);
        }
        let sources: Vec<Source> = (0..CFArrayGetCount(list))
            .map(|i| Source(CFArrayGetValueAtIndex(list, i)))
            .collect();
        let result = f(&sources);
        drop(sources);
        CFRelease(list as _);
        result
    }
}

fn table_by_id(id: &str) -> Option<KeyTable> {
    with_layouts(true, |sources| {
        sources
            .iter()
            .find(|s| s.id() == id)
            .and_then(Source::table)
    })
}

/// The tables of two installed layouts, by id: the shared vectors name the
/// layouts they were typed on.
#[cfg(test)]
pub fn map_for_ids(latin: &str, arabic: &str) -> Option<LayoutMap> {
    Some(LayoutMap::from_tables(
        &table_by_id(latin)?,
        &table_by_id(arabic)?,
    ))
}

/// The pair this Mac types with: the Arabic layout and the Latin one that
/// are enabled, the one in use first. With no Arabic layout enabled, Apple's
/// «Arabic»; with no Latin one, «ABC» or «U.S.».
fn build_current() -> Result<LayoutMap, String> {
    let (arabic, latin) = with_layouts(false, |sources| {
        let pick = |arabic: bool| {
            let fits = |s: &&Source| {
                if arabic {
                    s.is_arabic()
                } else {
                    !s.is_arabic() && s.flag(unsafe { kTISPropertyInputSourceIsASCIICapable })
                }
            };
            let selected = sources
                .iter()
                .filter(fits)
                .find(|s| s.flag(unsafe { kTISPropertyInputSourceIsSelected }));
            selected
                .or_else(|| sources.iter().find(fits))
                .and_then(Source::table)
        };
        (pick(true), pick(false))
    });
    let arabic = arabic.or_else(|| table_by_id("com.apple.keylayout.Arabic"));
    let latin = latin
        .or_else(|| table_by_id("com.apple.keylayout.ABC"))
        .or_else(|| table_by_id("com.apple.keylayout.US"));
    match (latin, arabic) {
        (Some(latin), Some(arabic)) => Ok(LayoutMap::from_tables(&latin, &arabic)),
        _ => Err("keyboard layouts: no Latin and Arabic pair to read".into()),
    }
}

/// How long a paste waits for the main thread to read the layouts.
const MAIN_PATIENCE: Duration = Duration::from_millis(1500);

/// The current pair's tables. Read on the main thread: Text Input Sources
/// asks for it on recent macOS. Through libdispatch, as the paste flow's own
/// hops are (`macos::dispatch_to_main`), and given up on after a while
/// rather than holding the paste.
pub fn current_map() -> Result<LayoutMap, String> {
    if crate::macos::is_main_thread() {
        return build_current();
    }
    let (tx, rx) = std::sync::mpsc::channel();
    crate::macos::dispatch_to_main(move || {
        let _ = tx.send(build_current());
    });
    rx.recv_timeout(MAIN_PATIENCE)
        .map_err(|_| "keyboard layouts: the main thread did not answer".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(code: u16, shift: bool) -> Key {
        Key { code, shift }
    }

    fn tables() -> (KeyTable, KeyTable) {
        let latin = vec![
            (key(4, false), "h".into()),
            (key(5, false), "g".into()),
            (key(11, false), "b".into()),
            (key(47, false), ".".into()),
            (key(18, false), "1".into()),
            (key(4, true), "H".into()),
        ];
        let arabic = vec![
            (key(4, false), "ا".into()),
            (key(5, false), "ل".into()),
            (key(11, false), "لا".into()),
            (key(47, false), ".".into()),
            (key(18, false), "١".into()),
            (key(4, true), "ا".into()),
        ];
        (latin, arabic)
    }

    #[test]
    fn a_two_letter_key_reads_back_as_one_key() {
        let (latin, arabic) = tables();
        let map = LayoutMap::from_tables(&latin, &arabic);
        assert_eq!(map.convert("لا ال"), "b hg", "longest first");
        assert_eq!(map.convert("bhg"), "لاال");
    }

    #[test]
    fn the_key_without_shift_wins_a_character_two_keys_type() {
        let (latin, arabic) = tables();
        let map = LayoutMap::from_tables(&latin, &arabic);
        assert_eq!(map.convert("ا"), "h", "not H");
    }

    #[test]
    fn digits_go_one_way_and_shared_punctuation_stays() {
        let (latin, arabic) = tables();
        let map = LayoutMap::from_tables(&latin, &arabic);
        assert_eq!(
            map.convert("hg 1."),
            "ال 1.",
            "Latin digits stay in Arabic text"
        );
        assert_eq!(map.convert("ال ١."), "hg 1.", "١ typed for English is 1");
    }

    #[test]
    fn a_text_without_letters_is_left_alone() {
        let (latin, arabic) = tables();
        let map = LayoutMap::from_tables(&latin, &arabic);
        assert_eq!(map.convert("١٢٣ — 456"), "١٢٣ — 456");
    }

    /// This Mac's own pair reads (off the main thread here, as a test runs;
    /// on it in the app).
    #[test]
    fn the_enabled_pair_reads() {
        let map = build_current().expect("a pair");
        assert_eq!(
            map.convert("hgsghl"),
            "السلام",
            "ا ل س م sit on the same keys in Apple's Arabic layouts"
        );
    }
}
