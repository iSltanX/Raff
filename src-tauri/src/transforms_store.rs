//! The custom transforms' definitions (phase 3.5, feature 07): a name, an
//! optional shortcut (⌃⌥1–9 in the panel) and steps in order, each of which
//! can be turned off. They run in the panel, in JavaScript, on the item's
//! whole text (`src/js/transforms/engine.js`); Rust only keeps them, in
//! `transforms.json` beside the history, apart from `settings.json`, and
//! checks them by the same rules as `definitionError` there.
//!
//! No text a transform worked on is ever written here: a definition is its
//! name, shortcut and steps alone.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

/// The file, in the data folder.
pub const FILE: &str = "transforms.json";
/// What every window hears when the list changes.
pub const CHANGED_EVENT: &str = "raff://transforms-changed";
/// A list that breaks the rules below.
pub const INVALID: &str = "raff/transforms-invalid";

pub const MAX_TRANSFORMS: usize = 50;
pub const MAX_STEPS: usize = 20;
pub const MAX_NAME_CHARS: usize = 60;
const MAX_ID_CHARS: usize = 64;

/// The steps engine.js runs: six of the seven «لصق محوَّلًا» transforms (the
/// layout fix needs the system's key tables) and the book cleanup's.
pub const STEPS: [&str; 11] = [
    "tashkeel",
    "tatweel",
    "collapse-spaces",
    "punct-spaces",
    "arabize-punct",
    "join-lines",
    "page-numbers",
    "latin-digits",
    "hindi-digits",
    "bidi-marks",
    "steady",
];

const fn yes() -> bool {
    true
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Step {
    pub step: String,
    #[serde(default = "yes")]
    pub enabled: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Definition {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub shortcut: Option<u8>,
    pub steps: Vec<Step>,
}

#[derive(Serialize, Deserialize, Default)]
struct File {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    transforms: Vec<Definition>,
}

/// The list as checked and trimmed, or `INVALID`.
pub fn validate(list: Vec<Definition>) -> Result<Vec<Definition>, String> {
    if list.len() > MAX_TRANSFORMS {
        return Err(INVALID.into());
    }
    let mut out: Vec<Definition> = Vec::with_capacity(list.len());
    for def in list {
        let name = def.name.trim().to_owned();
        let id_ok = !def.id.is_empty()
            && def.id.chars().count() <= MAX_ID_CHARS
            && def
                .id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
        let name_ok = !name.is_empty() && name.chars().count() <= MAX_NAME_CHARS;
        let steps_ok = !def.steps.is_empty()
            && def.steps.len() <= MAX_STEPS
            && def.steps.iter().all(|s| STEPS.contains(&s.step.as_str()));
        let shortcut_ok = def.shortcut.is_none_or(|n| (1..=9).contains(&n));
        let unique = out.iter().all(|other| {
            other.id != def.id
                && other.name != name
                && (def.shortcut.is_none() || other.shortcut != def.shortcut)
        });
        if !(id_ok && name_ok && steps_ok && shortcut_ok && unique) {
            return Err(INVALID.into());
        }
        out.push(Definition { name, ..def });
    }
    Ok(out)
}

/// Reads the file. A missing one is an empty list; one that does not parse,
/// or breaks the rules, is set aside (`transforms.json.unreadable`) and the
/// list starts empty, rather than be overwritten by the next save.
pub fn read(dir: &Path) -> Vec<Definition> {
    let path = dir.join(FILE);
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    match serde_json::from_slice::<File>(&bytes)
        .map_err(|_| ())
        .and_then(|file| validate(file.transforms).map_err(|_| ()))
    {
        Ok(list) => list,
        Err(()) => {
            let aside = dir.join(format!("{FILE}.unreadable"));
            let _ = fs::rename(&path, &aside);
            eprintln!(
                "raff: {}",
                crate::i18n::tf("transforms.set_aside", &[("file", &FILE)])
            );
            Vec::new()
        }
    }
}

/// Writes the list beside the file, flushed, then in its place.
pub fn write(dir: &Path, list: &[Definition]) -> Result<(), String> {
    use std::io::Write;
    let bytes = serde_json::to_vec_pretty(&File {
        version: 1,
        transforms: list.to_vec(),
    })
    .map_err(|_| crate::commands::err::SAVE_FAILED.to_owned())?;
    let path = dir.join(FILE);
    let tmp = dir.join(format!("{FILE}.tmp"));
    let _ = fs::create_dir_all(dir);
    fs::File::create(&tmp)
        .and_then(|mut file| {
            file.write_all(&bytes)?;
            file.sync_all()
        })
        .and_then(|_| fs::rename(&tmp, &path))
        .map_err(|_| {
            let _ = fs::remove_file(&tmp);
            crate::commands::err::SAVE_FAILED.to_owned()
        })
}

/// The list in memory, and where it is kept.
pub struct TransformsState {
    dir: PathBuf,
    list: Mutex<Vec<Definition>>,
}

impl TransformsState {
    pub fn open(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
            list: Mutex::new(read(dir)),
        }
    }

    pub fn list(&self) -> Vec<Definition> {
        self.list.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Reads, changes and writes the list under one hold of its lock, so a
    /// save in between is not lost (5.3's import merges this way). Writes
    /// only when `change` changed it.
    pub fn update<T>(
        &self,
        change: impl FnOnce(&[Definition]) -> (Vec<Definition>, T),
    ) -> Result<T, String> {
        let mut held = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let (next, out) = change(&held);
        let next = validate(next)?;
        if next != *held {
            write(&self.dir, &next)?;
            *held = next;
        }
        Ok(out)
    }

    /// Checks `list`, writes it, and only then holds it.
    pub fn replace(&self, list: Vec<Definition>) -> Result<Vec<Definition>, String> {
        let list = validate(list)?;
        let mut held = self.list.lock().unwrap_or_else(|e| e.into_inner());
        write(&self.dir, &list)?;
        *held = list.clone();
        Ok(list)
    }
}

/// The saved transforms, in the order the user left them.
#[tauri::command]
pub fn list_transforms(
    window: tauri::WebviewWindow,
    state: State<'_, TransformsState>,
) -> Result<Vec<Definition>, String> {
    crate::access::require(&window, "list_transforms")?;
    Ok(state.list())
}

/// Replaces the whole list (Settings' editor); answers with it as saved.
#[tauri::command]
pub fn save_transforms(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, TransformsState>,
    transforms: Vec<Definition>,
) -> Result<Vec<Definition>, String> {
    crate::access::require(&window, "save_transforms")?;
    let saved = state.replace(transforms)?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn def(id: &str, name: &str, shortcut: Option<u8>, steps: &[&str]) -> Definition {
        Definition {
            id: id.into(),
            name: name.into(),
            shortcut,
            steps: steps
                .iter()
                .map(|s| Step {
                    step: (*s).into(),
                    enabled: true,
                })
                .collect(),
        }
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "raff-transforms-{tag}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_steps_are_the_ones_engine_js_runs() {
        let engine = include_str!("../../src/js/transforms/engine.js");
        let block = &engine[engine.find("export const STEPS").unwrap()..];
        let block = &block[..block.find("].map(").unwrap()];
        let ids: Vec<&str> = block
            .split("id: '")
            .skip(1)
            .map(|rest| &rest[..rest.find('\'').unwrap()])
            .collect();
        assert_eq!(ids, STEPS.to_vec());
        assert!(!STEPS.contains(&"layout"));
    }

    #[test]
    fn a_list_is_checked_and_trimmed() {
        let ok = validate(vec![def("a", "  name  ", Some(1), &["tashkeel"])]).unwrap();
        assert_eq!(ok[0].name, "name");
        let bad = [
            vec![def("a", " ", None, &["tashkeel"])],
            vec![def("a", "n", None, &[])],
            vec![def("a", "n", None, &["layout"])],
            vec![def("a", "n", Some(0), &["tashkeel"])],
            vec![def("a", "n", Some(10), &["tashkeel"])],
            vec![def("", "n", None, &["tashkeel"])],
            vec![def("a b", "n", None, &["tashkeel"])],
            vec![def(
                "a",
                &"x".repeat(MAX_NAME_CHARS + 1),
                None,
                &["tashkeel"],
            )],
            vec![def("a", "n", None, &["tashkeel"; MAX_STEPS + 1])],
            vec![
                def("a", "n", None, &["tashkeel"]),
                def("a", "m", None, &["tashkeel"]),
            ],
            vec![
                def("a", "n", None, &["tashkeel"]),
                def("b", "n", None, &["tashkeel"]),
            ],
            vec![
                def("a", "n", Some(2), &["tashkeel"]),
                def("b", "m", Some(2), &["tashkeel"]),
            ],
        ];
        for list in bad {
            assert_eq!(validate(list.clone()), Err(INVALID.to_owned()), "{list:?}");
        }
        let many: Vec<_> = (0..=MAX_TRANSFORMS)
            .map(|i| def(&format!("t{i}"), &format!("n{i}"), None, &["tashkeel"]))
            .collect();
        assert!(validate(many).is_err());
        // Two without a shortcut do not clash.
        assert!(validate(vec![
            def("a", "n", None, &["tashkeel"]),
            def("b", "m", None, &["tatweel"]),
        ])
        .is_ok());
    }

    #[test]
    fn the_list_round_trips_through_its_own_file() {
        let dir = temp_dir("round");
        let state = TransformsState::open(&dir);
        assert!(state.list().is_empty());
        let mut publish = def("p", "publish", Some(1), &["tashkeel", "tatweel"]);
        publish.steps[1].enabled = false;
        state.replace(vec![publish.clone()]).unwrap();
        assert!(dir.join(FILE).exists());
        assert!(!dir.join("settings.json").exists(), "a file of its own");
        assert_eq!(TransformsState::open(&dir).list(), vec![publish]);
        // A refused list changes nothing, on disk or in memory.
        assert!(state.replace(vec![def("x", "", None, &[])]).is_err());
        assert_eq!(TransformsState::open(&dir).list().len(), 1);
        assert_eq!(state.list().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn an_unreadable_file_is_set_aside_not_overwritten() {
        let dir = temp_dir("bad");
        fs::write(dir.join(FILE), b"{ not json").unwrap();
        assert!(TransformsState::open(&dir).list().is_empty());
        assert!(dir.join(format!("{FILE}.unreadable")).exists());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_step_without_enabled_reads_as_on() {
        let file: File = serde_json::from_str(
            r#"{"version":1,"transforms":[{"id":"a","name":"n","steps":[{"step":"tashkeel"}]}]}"#,
        )
        .unwrap();
        assert!(file.transforms[0].steps[0].enabled);
        assert_eq!(file.transforms[0].shortcut, None);
    }
}
