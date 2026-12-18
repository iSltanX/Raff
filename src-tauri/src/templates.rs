//! Text templates (phase 4.2, feature 12): a pinned text turned into a
//! message with `{fields}` that are filled in when it is used. Rust keeps the
//! definitions — the body with its placeholders and how each field is filled —
//! in `templates.json` beside the history, tied to the pinned item's id, and
//! answers the two values only it can read: the clipboard's text and a normal
//! rack's. The panel fills, shows and pastes (`src/js/templates/`); no value
//! typed or fetched for a use is ever written here.
//!
//! A template whose pinned item was unpinned stays, unlisted, for a pin that
//! comes back; one whose item is gone for good is dropped from the file.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};

use crate::commands::ITEM_TEXT_MAX_CHARS;
use crate::racks::RackStore;
use crate::storage::{ItemKind, RackKind, RackSettings, Store, MAX_RACKS};
use crate::AppState;

/// The file, in the data folder.
pub const FILE: &str = "templates.json";
/// What every window hears when a template changes.
pub const CHANGED_EVENT: &str = "raff://templates-changed";
/// A definition that breaks the rules below.
pub const INVALID: &str = "raff/template-invalid";
/// The item is not a pinned text.
pub const NOT_PINNED: &str = "raff/template-not-pinned";

pub const MAX_TEMPLATES: usize = 200;
pub const MAX_FIELDS: usize = 20;
pub const MAX_NAME_CHARS: usize = 40;
const MAX_ID_CHARS: usize = 64;

/// How a field gets its value when the template is used.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum FieldKind {
    /// Typed by the user.
    #[default]
    Manual,
    /// Today's date, islamic-umalqura.
    HijriDate,
    /// Today's date, Gregorian.
    GregorianDate,
    /// The time now.
    Time,
    /// The clipboard's text at the moment of use.
    Clipboard,
    /// What a normal rack holds.
    Rack,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Field {
    pub name: String,
    #[serde(default)]
    pub kind: FieldKind,
    /// The rack a `Rack` field reads.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rack: Option<u8>,
    /// Whether a date says its year.
    #[serde(default)]
    pub with_year: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Template {
    /// The pinned item it was made from.
    pub item_id: String,
    pub body: String,
    pub fields: Vec<Field>,
}

#[derive(Serialize, Deserialize, Default)]
struct File {
    #[serde(default)]
    version: u32,
    #[serde(default)]
    templates: Vec<Template>,
}

/// The field names in `body`, each once, in the order they first appear — the
/// same as `fieldNames` in `src/js/templates/engine.js`.
pub fn placeholders(body: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    let mut open: Option<String> = None;
    for c in body.chars() {
        match c {
            '{' => open = Some(String::new()),
            '}' => {
                if let Some(raw) = open.take() {
                    let name = raw.trim();
                    if !name.is_empty()
                        && raw.chars().count() <= MAX_NAME_CHARS
                        && !names.iter().any(|n| n == name)
                    {
                        names.push(name.to_owned());
                    }
                }
            }
            '\n' | '\r' => open = None,
            other => {
                if let Some(raw) = open.as_mut() {
                    raw.push(other);
                }
            }
        }
    }
    names
}

/// The definition as checked, or `INVALID`: its fields are exactly the
/// body's placeholders, at least one.
pub fn validate(template: Template) -> Result<Template, String> {
    let invalid = || INVALID.to_owned();
    let id_ok = !template.item_id.is_empty() && template.item_id.chars().count() <= MAX_ID_CHARS;
    let body_ok =
        !template.body.trim().is_empty() && template.body.chars().count() <= ITEM_TEXT_MAX_CHARS;
    let count_ok = !template.fields.is_empty() && template.fields.len() <= MAX_FIELDS;
    if !(id_ok && body_ok && count_ok) {
        return Err(invalid());
    }
    let wanted = placeholders(&template.body);
    let mut seen = HashSet::new();
    let mut fields = Vec::with_capacity(template.fields.len());
    for field in template.fields {
        if !wanted.contains(&field.name) || !seen.insert(field.name.clone()) {
            return Err(invalid());
        }
        let rack = match field.kind {
            FieldKind::Rack => match field.rack {
                Some(n) if (1..=MAX_RACKS).contains(&n) => Some(n),
                _ => return Err(invalid()),
            },
            _ => None,
        };
        let with_year = field.with_year
            && matches!(field.kind, FieldKind::HijriDate | FieldKind::GregorianDate);
        fields.push(Field {
            rack,
            with_year,
            ..field
        });
    }
    if seen.len() != wanted.len() {
        return Err(invalid());
    }
    Ok(Template { fields, ..template })
}

/// Reads the file. A missing one is an empty list; one that does not parse is
/// set aside (`templates.json.unreadable`) rather than overwritten; a single
/// definition that breaks the rules is left out.
pub fn read(dir: &Path) -> Vec<Template> {
    let path = dir.join(FILE);
    let Ok(bytes) = fs::read(&path) else {
        return Vec::new();
    };
    match serde_json::from_slice::<File>(&bytes) {
        Ok(file) => file
            .templates
            .into_iter()
            .filter_map(|t| validate(t).ok())
            .collect(),
        Err(_) => {
            let _ = fs::rename(&path, dir.join(format!("{FILE}.unreadable")));
            eprintln!(
                "raff: {}",
                crate::i18n::tf("templates.set_aside", &[("file", &FILE)])
            );
            Vec::new()
        }
    }
}

/// Writes `value` as JSON beside `dir/name`, flushed, then in its place.
pub(crate) fn write_json<T: Serialize>(dir: &Path, name: &str, value: &T) -> Result<(), String> {
    use std::io::Write;
    let failed = || crate::commands::err::SAVE_FAILED.to_owned();
    let bytes = serde_json::to_vec_pretty(value).map_err(|_| failed())?;
    let tmp = dir.join(format!("{name}.tmp"));
    let _ = fs::create_dir_all(dir);
    fs::File::create(&tmp)
        .and_then(|mut file| {
            file.write_all(&bytes)?;
            file.sync_all()
        })
        .and_then(|_| fs::rename(&tmp, dir.join(name)))
        .map_err(|_| {
            let _ = fs::remove_file(&tmp);
            failed()
        })
}

/// The definitions in memory, and where they are kept.
pub struct TemplatesState {
    dir: PathBuf,
    list: Mutex<Vec<Template>>,
}

impl TemplatesState {
    pub fn open(dir: &Path) -> Self {
        Self {
            dir: dir.to_path_buf(),
            list: Mutex::new(read(dir)),
        }
    }

    pub fn list(&self) -> Vec<Template> {
        self.list.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// Writes the list `change` leaves, and only then holds it.
    fn change(
        &self,
        change: impl FnOnce(&mut Vec<Template>) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut held = self.list.lock().unwrap_or_else(|e| e.into_inner());
        let mut next = held.clone();
        change(&mut next)?;
        if next != *held {
            write_json(
                &self.dir,
                FILE,
                &File {
                    version: 1,
                    templates: next.clone(),
                },
            )?;
            *held = next;
        }
        Ok(())
    }

    /// Adds the template, or replaces the one of the same item.
    pub fn upsert(&self, template: Template) -> Result<Template, String> {
        let template = validate(template)?;
        let saved = template.clone();
        self.change(|list| {
            match list.iter().position(|t| t.item_id == template.item_id) {
                Some(at) => list[at] = template,
                None if list.len() < MAX_TEMPLATES => list.push(template),
                None => return Err(INVALID.to_owned()),
            }
            Ok(())
        })?;
        Ok(saved)
    }

    pub fn remove(&self, item_id: &str) -> Result<(), String> {
        self.change(|list| {
            list.retain(|t| t.item_id != item_id);
            Ok(())
        })
    }

    /// Drops the templates whose item is gone for good. Not while a delete can
    /// still be undone, nor while a layer of the shelf could not be read: an
    /// absent row then says nothing.
    pub fn prune(&self, store: &Store) {
        if store.unreadable_shelf || store.pending_delete_token().is_some() {
            return;
        }
        let _ = self.change(|list| {
            list.retain(|t| store.find(&t.item_id).is_some());
            Ok(())
        });
    }

    /// The templates of items that are pinned now.
    pub fn listed(&self, store: &Store) -> Vec<Template> {
        self.list()
            .into_iter()
            .filter(|t| store.find(&t.item_id).is_some_and(|item| item.is_pinned))
            .collect()
    }
}

/// Whether `id` is a pinned item that has text.
fn pinned_text(store: &Store, id: &str) -> bool {
    store
        .find(id)
        .is_some_and(|item| item.is_pinned && item.kind != ItemKind::Image)
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct RackText {
    pub n: u8,
    pub text: String,
}

/// What a use of a template reads from outside it.
#[derive(Serialize, Debug, Default, PartialEq, Eq)]
pub struct Sources {
    /// Absent when there is none to give: empty, not text, marked secret by
    /// the app that wrote it, or withheld by macOS.
    pub clipboard: Option<String>,
    /// The asked racks that hold text; an empty one is not listed.
    pub racks: Vec<RackText>,
}

/// The clipboard's text, unless an app marked what is there as secret.
fn clipboard_text(concealed: bool, read: impl FnOnce() -> Option<String>) -> Option<String> {
    if concealed {
        return None;
    }
    read().filter(|text| !text.trim().is_empty())
}

/// The text of the asked racks — normal ones alone: a queue, a temporary and
/// a locked rack are never read for a template.
fn rack_texts(racks: &RackStore, settings: &RackSettings, wanted: &[u8]) -> Vec<RackText> {
    let mut out: Vec<RackText> = Vec::new();
    if !settings.enabled {
        return out;
    }
    for &n in wanted {
        if n == 0
            || n > settings.count
            || racks.kind_of(n) != RackKind::Normal
            || out.iter().any(|r| r.n == n)
        {
            continue;
        }
        if let Some(content) = racks.get(n) {
            if content.kind != ItemKind::Image && !content.text.is_empty() {
                out.push(RackText {
                    n,
                    text: content.text.clone(),
                });
            }
        }
    }
    out
}

/// The templates of the pinned items.
#[tauri::command(async)]
pub fn list_templates(
    window: tauri::WebviewWindow,
    state: State<'_, TemplatesState>,
    app_state: State<'_, AppState>,
) -> Result<Vec<Template>, String> {
    crate::access::require(&window, "list_templates")?;
    let store = crate::lock_store(&app_state.store);
    state.prune(&store);
    Ok(state.listed(&store))
}

#[tauri::command(async)]
pub fn save_template(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, TemplatesState>,
    app_state: State<'_, AppState>,
    template: Template,
) -> Result<Template, String> {
    crate::access::require(&window, "save_template")?;
    let saved = {
        let store = crate::lock_store(&app_state.store);
        if !pinned_text(&store, &template.item_id) {
            return Err(NOT_PINNED.into());
        }
        state.upsert(template)?
    };
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(saved)
}

#[tauri::command(async)]
pub fn remove_template(
    window: tauri::WebviewWindow,
    app: AppHandle,
    state: State<'_, TemplatesState>,
    item_id: String,
) -> Result<(), String> {
    crate::access::require(&window, "remove_template")?;
    state.remove(&item_id)?;
    let _ = app.emit(CHANGED_EVENT, ());
    Ok(())
}

/// The values a use of a template takes from the clipboard and the racks,
/// read only when it asks for them.
#[tauri::command(async)]
pub fn template_sources(
    window: tauri::WebviewWindow,
    app_state: State<'_, AppState>,
    clipboard: bool,
    racks: Vec<u8>,
) -> Result<Sources, String> {
    crate::access::require(&window, "template_sources")?;
    let settings = crate::lock_store(&app_state.store).settings.racks.clone();
    let clipboard = if clipboard && !crate::macos::paste_access().withholds() {
        clipboard_text(crate::macos::has_concealed_type(), || {
            crate::macos::read_clip().text
        })
    } else {
        None
    };
    Ok(Sources {
        clipboard,
        racks: rack_texts(&app_state.racks, &settings, &racks),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "raff-templates-{tag}-{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn field(name: &str, kind: FieldKind) -> Field {
        Field {
            name: name.into(),
            kind,
            rack: None,
            with_year: false,
        }
    }

    fn template(id: &str) -> Template {
        Template {
            item_id: id.into(),
            body: "مرحبًا {الاسم}، استلمنا طلبك رقم {رقم الطلب}. {الاسم}".into(),
            fields: vec![
                field("الاسم", FieldKind::Manual),
                field("رقم الطلب", FieldKind::Manual),
            ],
        }
    }

    #[test]
    fn a_repeated_placeholder_is_one_field() {
        assert_eq!(
            placeholders("{الاسم} {رقم الطلب} { الاسم } {} {  } a{b\nc}"),
            vec!["الاسم".to_owned(), "رقم الطلب".to_owned()]
        );
    }

    #[test]
    fn a_definition_names_exactly_the_placeholders_of_its_body() {
        assert!(validate(template("a")).is_ok());
        let mut missing = template("a");
        missing.fields.pop();
        assert_eq!(validate(missing), Err(INVALID.into()));
        let mut extra = template("a");
        extra.fields.push(field("تاريخ", FieldKind::Time));
        assert_eq!(validate(extra), Err(INVALID.into()));
        let mut rack = template("a");
        rack.fields[0].kind = FieldKind::Rack;
        assert_eq!(validate(rack.clone()), Err(INVALID.into()));
        rack.fields[0].rack = Some(2);
        assert!(validate(rack).is_ok());
        let mut empty = template("a");
        empty.body = "لا حقول هنا".into();
        empty.fields.clear();
        assert_eq!(validate(empty), Err(INVALID.into()));
    }

    #[test]
    fn the_file_keeps_the_body_with_its_placeholders() {
        let dir = temp_dir("file");
        let state = TemplatesState::open(&dir);
        state.upsert(template("a")).unwrap();
        assert_eq!(TemplatesState::open(&dir).list(), vec![template("a")]);
        state.remove("a").unwrap();
        assert!(TemplatesState::open(&dir).list().is_empty());
    }

    #[test]
    fn an_unreadable_file_is_set_aside_not_overwritten() {
        let dir = temp_dir("bad");
        fs::write(dir.join(FILE), "not json").unwrap();
        assert!(TemplatesState::open(&dir).list().is_empty());
        assert!(dir.join(format!("{FILE}.unreadable")).exists());
    }

    #[test]
    fn only_a_pinned_items_template_is_listed_and_a_gone_items_is_dropped() {
        let dir = temp_dir("prune");
        let mut store = Store::load(dir.join("shelf"));
        store.capture(
            ItemKind::Text,
            "x".into(),
            None,
            None,
            None,
            None,
            None,
            ("Notes".into(), "com.apple.Notes".into()),
        );
        let id = store.history[0].id.clone();
        let state = TemplatesState::open(&dir);
        state.upsert(template(&id)).unwrap();
        state.upsert(template("gone")).unwrap();
        assert!(state.listed(&store).is_empty(), "not pinned yet");
        assert!(!pinned_text(&store, &id));
        store.set_pin_persisted(&id, true).unwrap();
        assert_eq!(state.listed(&store), vec![template(&id)]);
        assert!(pinned_text(&store, &id));
        state.prune(&store);
        assert_eq!(state.list(), vec![template(&id)]);
        store.set_pin_persisted(&id, false).unwrap();
        state.prune(&store);
        assert_eq!(state.list().len(), 1, "unpinned keeps it for a pin back");
        let token = store.delete_reversible(&id).unwrap();
        state.prune(&store);
        assert_eq!(state.list().len(), 1, "a delete can still be undone");
        store.commit_delete(&token).unwrap();
        state.prune(&store);
        assert!(state.list().is_empty());
    }

    #[test]
    fn a_rack_gives_its_text_only_when_it_is_a_normal_one_in_use() {
        let racks = RackStore::new();
        let settings = RackSettings::default();
        let content = crate::racks::RackContent {
            kind: ItemKind::Text,
            text: "80421".into(),
            html: None,
            rtf: None,
            png: None,
            source_app: String::new(),
            source_app_bundle_id: String::new(),
            placed_at: 0,
        };
        racks.put(1, content).unwrap();
        assert_eq!(
            rack_texts(&racks, &settings, &[1, 1, 2, 0, 9]),
            vec![RackText {
                n: 1,
                text: "80421".into()
            }]
        );
        let off = RackSettings {
            enabled: false,
            ..settings
        };
        assert!(rack_texts(&racks, &off, &[1]).is_empty());
    }

    #[test]
    fn what_an_app_marked_secret_is_never_read() {
        assert_eq!(
            clipboard_text(true, || panic!("read a concealed clipboard")),
            None
        );
        assert_eq!(clipboard_text(false, || Some("  ".into())), None);
        assert_eq!(
            clipboard_text(false, || Some("ref".into())),
            Some("ref".into())
        );
    }
}
