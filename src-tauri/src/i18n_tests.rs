use super::*;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tauri::Listener;

const ARABIC_CATEGORIES: [&str; 6] = ["zero", "one", "two", "few", "many", "other"];
const ENGLISH_CATEGORIES: [&str; 2] = ["one", "other"];

fn is_hindi_digit(c: char) -> bool {
    ('\u{0660}'..='\u{0669}').contains(&c) || ('\u{06F0}'..='\u{06F9}').contains(&c)
}

fn is_arabic(c: char) -> bool {
    ('\u{0600}'..='\u{06FF}').contains(&c)
}

/// The `{name}`s a text holds.
fn variables(text: &str) -> BTreeSet<String> {
    text.split('{')
        .skip(1)
        .filter_map(|part| part.split_once('}'))
        .map(|(name, _)| name.to_string())
        .collect()
}

/// Every key of a language with its words, and no key in two files.
fn keys(files: &[(&str, &str)]) -> BTreeMap<String, Value> {
    let mut all = BTreeMap::new();
    for (file, text) in files {
        let entries: BTreeMap<String, Value> = serde_json::from_str(text).unwrap();
        let namespace = file.trim_end_matches(".json");
        for (key, value) in entries {
            assert!(
                key.starts_with(&format!("{namespace}.")),
                "{file}: {key} is outside its namespace"
            );
            assert!(all.insert(key.clone(), value).is_none(), "{key} twice");
        }
    }
    all
}

#[test]
fn both_languages_have_the_same_keys_variables_and_plural_categories() {
    let (ar, en) = (keys(AR_FILES), keys(EN_FILES));
    assert_eq!(
        ar.keys().collect::<Vec<_>>(),
        en.keys().collect::<Vec<_>>(),
        "a key in one language only"
    );
    for (key, arabic) in &ar {
        let english = &en[key];
        match (arabic, english) {
            (Value::String(a), Value::String(e)) => {
                assert!(!a.trim().is_empty() && !e.trim().is_empty(), "{key} empty");
                assert_eq!(variables(a), variables(e), "{key}");
            }
            (Value::Object(a), Value::Object(e)) => {
                for (forms, categories) in [(a, &ARABIC_CATEGORIES[..]), (e, &ENGLISH_CATEGORIES)] {
                    let found: BTreeSet<&str> = forms.keys().map(String::as_str).collect();
                    assert_eq!(found, categories.iter().copied().collect(), "{key}");
                    for text in forms.values() {
                        let text = text.as_str().expect("a plural form is text");
                        assert!(!text.is_empty(), "{key} empty");
                        assert!(variables(text).iter().all(|v| v == "n"), "{key}");
                    }
                }
            }
            _ => panic!("{key} is a plural in one language only"),
        }
    }
}

/// «123» in both languages, and no Arabic letter left in the English words.
#[test]
fn the_catalogs_write_numbers_123_and_english_in_english() {
    for (files, language) in [(AR_FILES, "ar"), (EN_FILES, "en")] {
        for (file, text) in files {
            assert!(!text.chars().any(is_hindi_digit), "{language}/{file}");
            if language == "en" {
                assert!(!text.chars().any(is_arabic), "en/{file} holds Arabic");
            }
        }
    }
}

#[test]
fn plurals_follow_each_language_and_write_123() {
    set_lang(Language::Ar);
    for (n, said) in [
        (0, "لا عناصر"),
        (1, "عنصر واحد"),
        (2, "عنصران"),
        (3, "3 عناصر"),
        (11, "11 عنصرًا"),
        (100, "100 عنصر"),
        (103, "103 عناصر"),
    ] {
        assert_eq!(plural("racks.count.items", n), said, "{n}");
    }
    set_lang(Language::En);
    for (n, said) in [(0, "0 items"), (1, "1 item"), (2, "2 items")] {
        assert_eq!(plural("racks.count.items", n), said, "{n}");
    }
}

#[test]
fn a_value_with_braces_is_left_as_it_is() {
    set_lang(Language::En);
    assert_eq!(
        tf(
            "switcher.line_glimpse",
            &[
                ("n", &2),
                ("glimpse", &"{position}"),
                ("position", &"1 of 2")
            ],
        ),
        "Rack 2, {position}, 1 of 2"
    );
    assert_eq!(t("no.such.key"), "no.such.key");
}

#[test]
fn the_menu_bar_and_the_hud_speak_english() {
    set_lang(Language::En);
    let menu = keys(EN_FILES)
        .into_keys()
        .filter(|key| key.starts_with("tray.menu."))
        .count();
    assert_eq!(menu, 16, "every fixed item of the menu has its words");
    let tray = include_str!("tray.rs");
    let tray = tray.split("\n#[cfg(test)]\nmod tests").next().unwrap();
    for key in keys(EN_FILES)
        .into_keys()
        .filter(|key| key.starts_with("tray.menu."))
    {
        assert!(tray.contains(&format!("\"{key}\"")), "{key} has no item");
    }
    let message = crate::hud::message(&crate::rack_session::Event::Copied {
        n: 2,
        glimpse: "مرحبًا".into(),
        left: Some(3),
    })
    .unwrap();
    assert_eq!(message.title, "On rack 2, holding 3");
    assert_eq!(message.detail, "مرحبًا", "the content stays the user's");
    assert_eq!(
        crate::hud::chord_prompt_message(true).title,
        "Paste from a rack: choose its number"
    );
    assert_eq!(
        crate::tray::status_text(crate::tray::Glyph::Capturing, &Default::default()),
        "Raff is saving what you copy"
    );
}

#[test]
fn the_language_changed_event_goes_out_once_and_only_on_a_change() {
    let app = tauri::test::mock_app();
    let heard = Arc::new(AtomicUsize::new(0));
    let count = heard.clone();
    app.listen_any(CHANGED_EVENT, move |event| {
        assert_eq!(event.payload(), r#"{"language":"en"}"#);
        count.fetch_add(1, Ordering::SeqCst);
    });
    let handle = app.handle();
    assert!(!language_changed(handle, Language::Ar, Language::Ar));
    assert_eq!(heard.load(Ordering::SeqCst), 0);
    assert!(language_changed(handle, Language::Ar, Language::En));
    assert_eq!(heard.load(Ordering::SeqCst), 1);
    assert_eq!(lang(), Language::En);
    assert_eq!(window_title("settings"), "Raff Settings");
}

/// `update_settings` reaches the event through one call, after the settings
/// are persisted, and the menu bar is worded again with it.
#[test]
fn saving_the_settings_tells_a_language_change_in_one_place() {
    let commands = include_str!("commands.rs");
    let commands = commands.split("\n#[cfg(test)]\nmod tests").next().unwrap();
    assert_eq!(commands.matches("language_changed(").count(), 1);
    let apply = &commands[commands.find("fn apply_settings(").unwrap()..];
    let persisted = apply.find("update_settings_persisted").unwrap();
    let told = apply.find("language_changed(").unwrap();
    let relocalized = apply.find("tray::relocalize()").unwrap();
    assert!(persisted < told && told < relocalized);
}

#[test]
fn a_kept_label_is_shown_in_the_language_in_use() {
    set_lang(Language::En);
    assert_eq!(shown_image_label("صورة 1440×900"), "Image 1440×900");
    assert_eq!(shown_image_label("صورة العائلة"), "صورة العائلة");
    assert_eq!(shown_source("نسخة احتياطية", ""), "Backup");
    assert_eq!(shown_source("نسخة احتياطية", "com.app"), "نسخة احتياطية");
    assert_eq!(shown_source("Notes", ""), "Notes");
    set_lang(Language::Ar);
    assert_eq!(shown_image_label("Image 10×20"), "صورة 10×20");
    assert_eq!(shown_source("Backup", ""), "نسخة احتياطية");
}

/// Old settings without `language` read as Arabic, and it travels there and
/// back; an unknown value costs nothing else in the file.
#[test]
fn settings_from_before_the_language_read_arabic() {
    use crate::storage::{Settings, SettingsPatch};
    let old: Settings = serde_json::from_str(r#"{"historyLimit": 200}"#).unwrap();
    assert_eq!((old.language, old.history_limit), (Language::Ar, 200));
    let unknown: Settings = serde_json::from_str(r#"{"language": "fr"}"#).unwrap();
    assert_eq!(unknown.language, Language::Ar);
    let patch: SettingsPatch = serde_json::from_str(r#"{"language": "en"}"#).unwrap();
    let next = patch.applied_to(&old);
    assert_eq!(next.language, Language::En);
    let json = serde_json::to_value(&next).unwrap();
    assert_eq!(json["language"], "en");
    let back: Settings = serde_json::from_value(json).unwrap();
    assert_eq!(back, next);
    assert!(serde_json::from_str::<SettingsPatch>(r#"{"language": "fr"}"#).is_err());
}

/// The words live in `locales/`: no Arabic is written into the code رفّ
/// runs, and no number is turned into Arabic-Indic digits. The exceptions
/// are the text tools that work on Arabic letters themselves.
#[test]
fn rust_writes_no_words_or_digits_of_its_own() {
    fn visit(dir: &std::path::Path, files: &mut Vec<std::path::PathBuf>) {
        for entry in std::fs::read_dir(dir).unwrap() {
            let path = entry.unwrap().path();
            if path.is_dir() {
                visit(&path, files);
            } else if path.extension().is_some_and(|e| e == "rs") {
                files.push(path);
            }
        }
    }
    let mut files = Vec::new();
    visit(
        &std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut found = Vec::new();
    for path in files {
        let name = path.file_name().unwrap().to_string_lossy().into_owned();
        if name == "tests.rs" || name.ends_with("_tests.rs") {
            continue;
        }
        let source = std::fs::read_to_string(&path).unwrap();
        let production = source.split("\n#[cfg(test)]\nmod ").next().unwrap();
        for (number, line) in production.lines().enumerate() {
            let code = line.split("//").next().unwrap();
            // A string or a character with Arabic in it, or a digit's code.
            let written = code.contains("0x0660")
                || code
                    .split(['"', '\''])
                    .skip(1)
                    .step_by(2)
                    .any(|quoted| quoted.chars().any(is_arabic));
            let letters_at_work =
                name == "paste_arabic.rs" || (name == "storage.rs" && code.contains('\''));
            if written && !letters_at_work {
                found.push(format!("{name}:{}: {}", number + 1, line.trim()));
            }
        }
    }
    assert!(found.is_empty(), "{found:#?}");
}

/// A backup from before the language keeps the one in use; one that says
/// its language brings it.
#[test]
fn importing_a_backup_without_a_language_keeps_the_one_in_use() {
    let backup = |settings: &str| {
        format!(
            r#"{{"format":"{}","version":{},"exportedAt":0,"settings":{settings},"pinned":[]}}"#,
            crate::backup::FORMAT,
            crate::backup::VERSION
        )
    };
    set_lang(Language::En);
    let read = |settings: &str| {
        crate::backup::parse(backup(settings).as_bytes(), |_| Ok(()))
            .unwrap()
            .settings
            .language
    };
    assert_eq!(read("{}"), Language::En);
    assert_eq!(read(r#"{"language":"ar"}"#), Language::Ar);
}

/// The welcome may set the language; the panel may not.
#[test]
fn the_language_is_set_from_settings_and_the_welcome_alone() {
    let patch = crate::storage::SettingsPatch {
        language: Some(Language::En),
        ..Default::default()
    };
    assert!(crate::access::patch_allowed("settings", &patch));
    assert!(crate::access::patch_allowed("firstrun", &patch));
    assert!(!crate::access::patch_allowed("panel", &patch));
}
