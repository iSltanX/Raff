//! The two languages of everything رفّ says from Rust: the menu bar, the HUD
//! and VoiceOver, errors, window titles and the system's dialogs.
//!
//! The words live in `locales/{ar,en}/<namespace>.json`, flat dotted keys
//! with `{name}` variables; a plural is an object of CLDR categories.
//! `build.rs` compiles every file there in, so a new namespace needs no list
//! here. Arabic is the default and what a key missing from English falls
//! back to. Every number is written 123 in both: plain `Display`.
//!
//! The language follows `Settings::language`, mirrored here: words are asked
//! for under the store lock, so [`t`] cannot read the store itself.

use std::collections::HashMap;
use std::fmt::Display;
use std::sync::LazyLock;

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime};

include!(concat!(env!("OUT_DIR"), "/locales.rs"));

/// The event every window hears when the language changes.
pub const CHANGED_EVENT: &str = "language-changed";

/// «اللغة / Language».
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    Ar,
    En,
}

/// `settings.json`'s `language`: a value this رفّ does not know reads as
/// Arabic rather than costing the whole file.
pub fn lenient_language<'de, D: Deserializer<'de>>(d: D) -> Result<Language, D::Error> {
    Ok(Language::deserialize(Value::deserialize(d)?).unwrap_or_default())
}

#[derive(Serialize, Clone)]
struct Changed {
    language: Language,
}

#[cfg(not(test))]
mod current {
    use super::Language;
    use std::sync::atomic::{AtomicBool, Ordering};

    static ENGLISH: AtomicBool = AtomicBool::new(false);

    pub fn get() -> Language {
        if ENGLISH.load(Ordering::SeqCst) {
            Language::En
        } else {
            Language::Ar
        }
    }

    pub fn set(language: Language) {
        ENGLISH.store(language == Language::En, Ordering::SeqCst);
    }
}

/// Each test has a language of its own: they run side by side.
#[cfg(test)]
mod current {
    use super::Language;
    use std::cell::Cell;

    thread_local! {
        static LANGUAGE: Cell<Language> = const { Cell::new(Language::Ar) };
    }

    pub fn get() -> Language {
        LANGUAGE.get()
    }

    pub fn set(language: Language) {
        LANGUAGE.set(language);
    }
}

/// The language in use now.
pub fn lang() -> Language {
    current::get()
}

/// Set from the settings: at launch, and when they change.
pub fn set_lang(language: Language) {
    current::set(language);
}

type Catalog = HashMap<String, Value>;

fn parse(files: &[(&str, &str)]) -> Catalog {
    let mut catalog = Catalog::new();
    for (name, text) in files {
        let entries: Catalog = serde_json::from_str(text)
            .unwrap_or_else(|err| panic!("locales file {name} is not an object: {err}"));
        catalog.extend(entries);
    }
    catalog
}

static ARABIC: LazyLock<Catalog> = LazyLock::new(|| parse(AR_FILES));
static ENGLISH: LazyLock<Catalog> = LazyLock::new(|| parse(EN_FILES));

fn catalog(language: Language) -> &'static Catalog {
    match language {
        Language::Ar => &ARABIC,
        Language::En => &ENGLISH,
    }
}

/// `key`'s entry in `language`, else in Arabic.
fn entry(language: Language, key: &str) -> Option<&'static Value> {
    catalog(language).get(key).or_else(|| {
        if cfg!(debug_assertions) {
            eprintln!("raff: no {language:?} words for {key}");
        }
        ARABIC.get(key)
    })
}

/// The words for `key` in the language in use; the key itself if neither
/// catalog has it.
pub fn t(key: &'static str) -> &'static str {
    entry(lang(), key).and_then(Value::as_str).unwrap_or(key)
}

/// [`t`] with each `{name}` replaced by its value, in one pass: a value that
/// carries braces of its own (a rack's content) is left as it is.
pub fn tf(key: &'static str, args: &[(&str, &dyn Display)]) -> String {
    fill(t(key), args)
}

fn fill(template: &str, args: &[(&str, &dyn Display)]) -> String {
    let mut out = String::with_capacity(template.len());
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let after = &rest[open + 1..];
        let named = after.find('}').and_then(|close| {
            let name = &after[..close];
            args.iter()
                .find(|(n, _)| *n == name)
                .map(|(_, value)| (close, value))
        });
        match named {
            Some((close, value)) => {
                out.push_str(&value.to_string());
                rest = &after[close + 1..];
            }
            None => {
                out.push('{');
                rest = after;
            }
        }
    }
    out.push_str(rest);
    out
}

/// The CLDR plural category of `n`.
fn category(language: Language, n: u64) -> &'static str {
    match language {
        Language::En if n == 1 => "one",
        Language::En => "other",
        Language::Ar => match (n, n % 100) {
            (0, _) => "zero",
            (1, _) => "one",
            (2, _) => "two",
            (_, 3..=10) => "few",
            (_, 11..=99) => "many",
            _ => "other",
        },
    }
}

/// The plural `key` for `n`, with `{n}` replaced.
pub fn plural(key: &'static str, n: u64) -> String {
    let language = lang();
    let form = entry(language, key)
        .and_then(|forms| forms.get(category(language, n)))
        .and_then(Value::as_str)
        .unwrap_or(key);
    fill(form, &[("n", &n)])
}

/// The label a captured picture is kept under.
pub fn image_label(width: u32, height: u32) -> String {
    tf("content.image_label", &[("w", &width), ("h", &height)])
}

/// A picture's kept label in the language in use. It was written in the
/// language of its capture; anything that is not such a label stays as it is.
pub fn shown_image_label(text: &str) -> String {
    let size = [&*ARABIC, &*ENGLISH].into_iter().find_map(|catalog| {
        let prefix = catalog
            .get("content.image_label")?
            .as_str()?
            .split("{w}")
            .next()?;
        let (w, h) = text.strip_prefix(prefix)?.split_once('×')?;
        Some((w.parse::<u32>().ok()?, h.parse::<u32>().ok()?))
    });
    match size {
        Some((w, h)) => image_label(w, h),
        None => text.to_string(),
    }
}

/// The source of a row in the language in use. Only the name رفّ itself
/// writes — a restored row, which no app's bundle id comes with — changes.
pub fn shown_source(source_app: &str, bundle_id: &str) -> String {
    let ours = bundle_id.is_empty()
        && [&*ARABIC, &*ENGLISH].into_iter().any(|catalog| {
            catalog.get("content.backup_source").and_then(Value::as_str) == Some(source_app)
        });
    if ours {
        t("content.backup_source").to_string()
    } else {
        source_app.to_string()
    }
}

/// The title of the window labelled `label`.
pub fn window_title(label: &str) -> &'static str {
    t(match label {
        "settings" => "windows.settings",
        "about" => "windows.about",
        "report" => "windows.report",
        "update" => "windows.update",
        _ => "app.name",
    })
}

/// Titles every open window in the language in use.
pub fn retitle_windows<R: Runtime>(app: &AppHandle<R>) {
    for (label, window) in app.webview_windows() {
        let _ = window.set_title(window_title(&label));
    }
}

/// The settings' language went from `old` to `new`: Rust's own words switch,
/// the open windows are retitled, and every window is told once. Nothing
/// happens when it did not change. The menu bar is the caller's
/// (`tray::relocalize`).
pub fn language_changed<R: Runtime>(app: &AppHandle<R>, old: Language, new: Language) -> bool {
    if old == new {
        return false;
    }
    set_lang(new);
    retitle_windows(app);
    if let Err(err) = app.emit(CHANGED_EVENT, Changed { language: new }) {
        eprintln!("raff: could not tell the windows the language changed: {err}");
    }
    true
}

#[cfg(test)]
#[path = "i18n_tests.rs"]
mod tests;
