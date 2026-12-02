//! رفّ's global shortcuts: one registry for all of them, changed by
//! difference, and the checks a shortcut meets before it is taken from every
//! app on the Mac (م-ر١، المرحلة ٩).
//!
//! - **By difference, as one transaction.** Changing one shortcut unregisters
//!   that one and registers its replacement; the others are not touched. If
//!   any new one cannot be registered, the ones just registered are released
//!   and the old set stays exactly as it was. The panel's shortcut used to be
//!   set by `unregister_all` and a fresh registration, which would wipe every
//!   rack's shortcut whenever the panel's changed (§٨.٤).
//! - **Conflicts, three ways** (ت-١، ت٩٩): an exclusive trial registration,
//!   released at once, finds what the system holds; a known list finds what
//!   it cannot — app shortcuts, and ⌃⇧⌘3, which the trial lets through; and a
//!   warning names what is taken but still allowed (⌥ alone, VoiceOver).
//!   Refusals and warnings are codes: the pages own the words.
//! - **The racks are live** (المرحلة ١١): their shortcuts are registered with
//!   the panel's, checked against it, and answered by the rack engine
//!   (`rack_session`). One saved before they were live that repeats the
//!   panel's is left out at launch, the panel keeping its own, and Settings
//!   says which (`rack_shortcuts_off`): the way in is never lost to a rack.
//!
//! Registration happens on the main thread, where the commands and the
//! plugin's own handler run.

use std::collections::{BTreeMap, BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

use crate::storage::{RackSettings, Settings};

/// Whether the racks' shortcuts are registered and checked against the
/// panel's: since the rack engine can answer them (المرحلة ١١).
pub const RACKS_LIVE: bool = true;

// ─── Combos ──────────────────────────────────────────────────────────────────

/// Modifiers, in macOS order: ⌃ ⌥ ⇧ ⌘.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Mods(u8);

impl Mods {
    pub const NONE: Mods = Mods(0);
    pub const CMD: Mods = Mods(1);
    pub const SHIFT: Mods = Mods(2);
    pub const OPT: Mods = Mods(4);
    pub const CTRL: Mods = Mods(8);

    pub const fn with(self, other: Mods) -> Mods {
        Mods(self.0 | other.0)
    }

    pub const fn has(self, other: Mods) -> bool {
        self.0 & other.0 == other.0
    }
}

/// A shortcut as رفّ compares it: the same keys are the same shortcut,
/// however the accelerator spells them.
#[derive(Clone, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct Combo {
    mods: Mods,
    /// Lowercase, as the recorder writes it: `v`, `1`, `space`, `f6`.
    key: String,
}

impl Combo {
    pub fn new(mods: Mods, key: &str) -> Self {
        Self {
            mods,
            key: key.to_ascii_lowercase(),
        }
    }

    /// Reads an accelerator (`shift+super+v`, `Cmd+KeyV`, `ctrl+alt+Digit1`),
    /// or `None` when it names an unknown modifier or no key.
    pub fn parse(accel: &str) -> Option<Self> {
        let parts: Vec<String> = accel
            .split('+')
            .map(|part| part.trim().to_ascii_lowercase())
            .collect();
        let (key, names) = parts.split_last()?;
        let modifier = |name: &str| match name {
            // On macOS «CmdOrCtrl» is ⌘, as in the plugin.
            "super" | "cmd" | "command" | "meta" | "cmdorctrl" | "cmdorcontrol"
            | "commandorctrl" | "commandorcontrol" => Some(Mods::CMD),
            "ctrl" | "control" => Some(Mods::CTRL),
            "alt" | "option" => Some(Mods::OPT),
            "shift" => Some(Mods::SHIFT),
            _ => None,
        };
        let mut mods = Mods::NONE;
        for name in names {
            mods = mods.with(modifier(name)?);
        }
        // `ctrl+alt+shift` names no key.
        if modifier(key).is_some() {
            return None;
        }
        let one = |rest: &str, kind: fn(&char) -> bool| {
            let mut chars = rest.chars();
            matches!((chars.next(), chars.next()), (Some(c), None) if kind(&c))
        };
        let key = match (key.strip_prefix("key"), key.strip_prefix("digit")) {
            (Some(letter), _) if one(letter, char::is_ascii_alphabetic) => letter,
            (_, Some(digit)) if one(digit, char::is_ascii_digit) => digit,
            _ => key,
        };
        (!key.is_empty()).then(|| Self::new(mods, key))
    }

    /// The accelerator the plugin registers: `ctrl+alt+shift+super+key`.
    pub fn accel(&self) -> String {
        let mut out = String::new();
        for (m, name) in [
            (Mods::CTRL, "ctrl+"),
            (Mods::OPT, "alt+"),
            (Mods::SHIFT, "shift+"),
            (Mods::CMD, "super+"),
        ] {
            if self.mods.has(m) {
                out.push_str(name);
            }
        }
        out.push_str(&self.key);
        out
    }

    /// Whether the recorder could have written the key (`hotkeyFromEvent` in
    /// logic.js): a letter, a digit, F1–F24 or Space. The racks' shortcuts
    /// hold to it; the panel's keeps whatever the plugin took before.
    pub fn recordable(&self) -> bool {
        let key = self.key.as_str();
        let single = key.len() == 1
            && (key.as_bytes()[0].is_ascii_lowercase() || key.as_bytes()[0].is_ascii_digit());
        let function = key
            .strip_prefix('f')
            .filter(|n| !n.starts_with('0'))
            .and_then(|n| n.parse::<u8>().ok())
            .is_some_and(|n| (1..=24).contains(&n));
        single || function || key == "space"
    }

    /// No ⌘, ⌃ or ⌥: ⇧ alone only capitalises.
    fn lacks_modifier(&self) -> bool {
        !(self.mods.has(Mods::CMD) || self.mods.has(Mods::CTRL) || self.mods.has(Mods::OPT))
    }

    pub fn mods(&self) -> Mods {
        self.mods
    }

    pub fn key(&self) -> &str {
        &self.key
    }
}

// ─── Actions and issues ──────────────────────────────────────────────────────

/// What a shortcut does.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(tag = "kind", content = "n", rename_all = "camelCase")]
pub enum Action {
    /// Opens or closes the panel.
    Panel,
    /// «انسخ إلى الرفّ ن».
    Copy(u8),
    /// «الصق من الرفّ ن».
    Paste(u8),
    /// «الوتر» (المرحلة ١٣): ⌃⌥C, then a rack's digit, copies to it.
    ChordCopy,
    /// ⌃⌥V, then a rack's digit, pastes from it; held, it opens the
    /// switcher.
    ChordPaste,
    /// The chord's digits and Esc: registered without a modifier, for a
    /// moment, through Carbon (`chord.rs`), and removed whole.
    ChordDigit(u8),
    ChordCancel,
}

impl Action {
    /// The chord's layer alone may go without a modifier.
    fn may_lack_modifier(self) -> bool {
        matches!(self, Action::ChordDigit(_) | Action::ChordCancel)
    }
}

/// Why a shortcut is refused, or what it takes that it should not. Codes and
/// keys only; the pages word them.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Issue {
    // Refused.
    /// Another of رفّ's shortcuts already has it.
    Duplicate { accel: String, with: Action },
    /// No ⌘, ⌃ or ⌥: it would take a letter from all typing.
    NoModifier { accel: String },
    /// ⌘ with an edit or window key every app relies on.
    Reserved { accel: String },
    /// The exclusive trial failed: the system holds it.
    System { accel: String, status: i32 },
    // Allowed, with a warning.
    /// ⌥ alone, or ⌥⇧: it types «¡» and its kin. ت-١ (ب٢): no Sequoia
    /// refusal on 27.2.1, so a warning and not a refusal.
    OptionOnly { accel: String },
    /// ⌃⌥ is VoiceOver's modifier, and VoiceOver is on (ت٩٤).
    VoiceOver { accel: String },
    /// A common app, or the system, uses it: `app` names which.
    KnownApp { accel: String, app: &'static str },
}

impl Issue {
    pub fn refuses(&self) -> bool {
        matches!(
            self,
            Issue::Duplicate { .. }
                | Issue::NoModifier { .. }
                | Issue::Reserved { .. }
                | Issue::System { .. }
        )
    }

    /// The error code a refusal crosses IPC as; `None` for a warning.
    pub fn code(&self) -> Option<&'static str> {
        use crate::commands::err;
        match self {
            Issue::Duplicate { .. } => Some(err::HOTKEY_TAKEN),
            Issue::NoModifier { .. } => Some(err::HOTKEY_NEEDS_MODIFIER),
            Issue::Reserved { .. } => Some(err::HOTKEY_SHARED),
            Issue::System { .. } => Some(err::HOTKEY_UNAVAILABLE),
            Issue::OptionOnly { .. } | Issue::VoiceOver { .. } | Issue::KnownApp { .. } => None,
        }
    }
}

/// ⌘ with these is an edit or window command every app relies on. The
/// recorder's own ⌘V, pressed to paste into a field, once became the shortcut
/// (live UI audit, issue 1).
const EDIT_KEYS: [&str; 7] = ["c", "v", "x", "a", "z", "q", "w"];
/// And these switch apps and open Spotlight: refused for the racks, as in the
/// prototype, and for the panel's shortcut too since the racks went live
/// (ت١١٧).
const SYSTEM_KEYS: [&str; 2] = ["tab", "space"];

fn reserved(combo: &Combo) -> bool {
    combo.mods == Mods::CMD
        && (EDIT_KEYS.contains(&combo.key()) || SYSTEM_KEYS.contains(&combo.key()))
}

/// What a known app or the system does with `combo`, as a code, or `None`.
/// A small list on purpose: the exclusive trial cannot see these.
pub fn known_app(combo: &Combo) -> Option<&'static str> {
    let cmd = Mods::CMD;
    let shift_cmd = Mods::SHIFT.with(Mods::CMD);
    let ctrl_shift_cmd = Mods::CTRL.with(shift_cmd);
    let digit = combo.key().len() == 1 && combo.key().as_bytes()[0].is_ascii_digit();
    match (combo.mods, combo.key()) {
        (m, "y") if m == cmd => Some("safari-history"),
        (m, "u") if m == cmd => Some("underline"),
        (m, "b") if m == cmd => Some("bold"),
        (m, "i") if m == cmd => Some("italic"),
        (m, _) if m == cmd && digit => Some("tab-switching"),
        (m, "3" | "4" | "5") if m == shift_cmd => Some("screenshot"),
        // The trial registers it without complaint, and macOS takes it first
        // (المرحلة ٢، ت٩٩).
        (m, "3" | "4") if m == ctrl_shift_cmd => Some("screenshot-to-clipboard"),
        _ => None,
    }
}

/// Every issue in `wanted`, each with the action whose shortcut has it. A
/// duplicate is named on both sides, so whichever of the two changed is
/// refused.
pub fn validate(wanted: &[(Action, Combo)], voiceover: bool) -> Vec<(Action, Issue)> {
    let mut out = Vec::new();
    for (i, (action, combo)) in wanted.iter().enumerate() {
        let accel = || combo.accel();
        for (j, (other, theirs)) in wanted.iter().enumerate() {
            if i != j && theirs == combo {
                out.push((
                    *action,
                    Issue::Duplicate {
                        accel: accel(),
                        with: *other,
                    },
                ));
            }
        }
        if combo.lacks_modifier() && !action.may_lack_modifier() {
            out.push((*action, Issue::NoModifier { accel: accel() }));
        }
        if reserved(combo) {
            out.push((*action, Issue::Reserved { accel: accel() }));
        }
        if combo.mods == Mods::OPT || combo.mods == Mods::OPT.with(Mods::SHIFT) {
            out.push((*action, Issue::OptionOnly { accel: accel() }));
        }
        if voiceover && combo.mods.has(Mods::CTRL.with(Mods::OPT)) {
            out.push((*action, Issue::VoiceOver { accel: accel() }));
        }
        if let Some(app) = known_app(combo) {
            out.push((
                *action,
                Issue::KnownApp {
                    accel: accel(),
                    app,
                },
            ));
        }
    }
    out
}

// ─── What is wanted ──────────────────────────────────────────────────────────

/// The racks' shortcuts, rack by rack: paste, then copy. One that does not
/// read (a hand-edited file; a patch is checked first) is left out.
fn rack_shortcuts(racks: &RackSettings) -> Vec<(Action, Combo)> {
    let mut out = Vec::new();
    for n in 1..=racks.count.min(crate::storage::MAX_RACKS) {
        let keys = racks.shortcuts_for(n);
        for (action, accel) in [(Action::Paste(n), keys.paste), (Action::Copy(n), keys.copy)] {
            match Combo::parse(&accel) {
                Some(combo) => out.push((action, combo)),
                None => eprintln!("raff: rack {n}'s shortcut does not read; left out"),
            }
        }
    }
    out
}

/// «الوتر والمبدّل» (المرحلة ١٣): ⌃⌥V pastes, ⌃⌥C copies, each then a rack's
/// digit; on ⌃⌥, not ⌥⌘, which Chrome's developer tools and Finder's «move»
/// already take (REPORT-2). After the racks' own, so one saved on these keys
/// before the chord came keeps them.
fn chord_shortcuts(racks: &RackSettings) -> Vec<(Action, Combo)> {
    if !racks.chord {
        return Vec::new();
    }
    let ctrl_opt = Mods::CTRL.with(Mods::OPT);
    vec![
        (Action::ChordPaste, Combo::new(ctrl_opt, "v")),
        (Action::ChordCopy, Combo::new(ctrl_opt, "c")),
    ]
}

/// The sets checked against each other. Until the racks are live, and while
/// they are off, the panel's shortcut stands alone and the racks' are checked
/// among themselves.
fn groups(settings: &Settings, racks_live: bool) -> Vec<Vec<(Action, Combo)>> {
    let panel: Vec<_> = Combo::parse(&settings.hotkey)
        .map(|combo| (Action::Panel, combo))
        .into_iter()
        .collect();
    let racks = rack_shortcuts(&settings.racks);
    if racks_live && settings.racks.enabled {
        vec![panel
            .into_iter()
            .chain(racks)
            .chain(chord_shortcuts(&settings.racks))
            .collect()]
    } else {
        vec![panel, racks]
    }
}

/// The first group: everything once the racks are live and on, else the
/// panel's shortcut alone — the racks wait for their engine, or are off.
///
/// A combo asked twice keeps its first: the panel's before any rack's, a
/// rack's paste before its copy. That is the shortcut saved before the racks
/// were live which repeats the panel's — the rule now refuses it in Settings,
/// but a file from before has it — and it costs that rack alone, not every
/// rack with it (المرحلة ٩، «للمراحل التالية»).
fn wanted_with(settings: &Settings, racks_live: bool) -> Vec<(Action, Combo)> {
    let mut seen = BTreeSet::new();
    groups(settings, racks_live)
        .swap_remove(0)
        .into_iter()
        .filter(|(action, combo)| {
            let first = seen.insert(combo.clone());
            if !first {
                eprintln!("raff: {action:?} repeats {} and is left out", combo.accel());
            }
            first
        })
        .collect()
}

/// The racks' shortcuts `settings` asks for that are not registered now:
/// left out at launch for repeating the panel's, or refused by macOS.
/// Settings names them on their cards.
pub fn rack_shortcuts_off(settings: &Settings) -> Vec<Action> {
    if !(RACKS_LIVE && settings.racks.enabled) {
        return Vec::new();
    }
    let live: BTreeSet<Action> = lock(&ACTIONS).values().copied().collect();
    // The chord's two with them: Settings names the one a rack kept.
    rack_shortcuts(&settings.racks)
        .into_iter()
        .chain(chord_shortcuts(&settings.racks))
        .map(|(action, _)| action)
        .filter(|action| !live.contains(action))
        .collect()
}

/// The shortcuts `settings` registers.
pub fn wanted(settings: &Settings) -> Vec<(Action, Combo)> {
    wanted_with(settings, RACKS_LIVE)
}

fn refusal_with(old: &Settings, new: &Settings, racks_live: bool) -> Option<&'static str> {
    let before: HashMap<Action, Combo> = groups(old, racks_live).concat().into_iter().collect();
    groups(new, racks_live).iter().find_map(|group| {
        let now: HashMap<Action, &Combo> = group.iter().map(|(a, c)| (*a, c)).collect();
        validate(group, false)
            .into_iter()
            .filter(|(action, issue)| {
                issue.refuses() && before.get(action) != now.get(action).copied()
            })
            .find_map(|(_, issue)| issue.code())
    })
}

/// The first refusal the shortcuts in `new` meet, as the code the pages word.
/// Only a shortcut this change sets is weighed: one saved before these rules
/// must not stand in the way of every other setting.
pub fn refusal(old: &Settings, new: &Settings) -> Option<&'static str> {
    refusal_with(old, new, RACKS_LIVE)
}

/// The issues `combo` would meet as `action`'s shortcut, beside the others
/// `settings` holds.
fn check_with(
    settings: &Settings,
    action: Action,
    combo: &Combo,
    racks_live: bool,
    voiceover: bool,
) -> Vec<Issue> {
    // A rack past the count is checked as if the count reached it, beside
    // the racks in use (review ٥).
    let mut settings = settings.clone();
    if let Action::Copy(n) | Action::Paste(n) = action {
        settings.racks.count = settings.racks.count.max(n);
    }
    let mut group = groups(&settings, racks_live)
        .into_iter()
        .find(|group| group.iter().any(|(a, _)| *a == action))
        .unwrap_or_default();
    match group.iter_mut().find(|(a, _)| *a == action) {
        Some(entry) => entry.1 = combo.clone(),
        None => group.push((action, combo.clone())),
    }
    validate(&group, voiceover)
        .into_iter()
        .filter(|(a, _)| *a == action)
        .map(|(_, issue)| issue)
        .collect()
}

// ─── The registry ────────────────────────────────────────────────────────────

/// Where shortcuts are registered: the plugin in the app, a fake in tests.
pub trait Backend {
    fn register(&mut self, combo: &Combo) -> Result<(), String>;
    fn unregister(&mut self, combo: &Combo) -> Result<(), String>;
    /// An exclusive registration released at once: `Err(status)` when the
    /// system already holds `combo`.
    fn trial(&mut self, combo: &Combo) -> Result<(), i32>;
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Diff {
    pub added: Vec<Combo>,
    pub removed: Vec<Combo>,
    pub kept: Vec<Combo>,
}

#[derive(Debug, PartialEq, Eq)]
pub enum ApplyError {
    /// Two actions asked for one combo: nothing was changed.
    Duplicate(Combo),
    /// The backend would not register it: nothing was changed.
    Unavailable(Combo, String),
}

pub struct Registry<B: Backend> {
    pub backend: B,
    live: BTreeMap<Combo, Action>,
    /// Combos that would not unregister: still held, with no action. Tried
    /// again on every apply, and taken back if wanted again.
    orphans: BTreeSet<Combo>,
}

impl<B: Backend> Registry<B> {
    pub fn new(backend: B) -> Self {
        Self {
            backend,
            live: BTreeMap::new(),
            orphans: BTreeSet::new(),
        }
    }

    /// Lets go of `combo`, or keeps it as an orphan if it will not go.
    fn release(&mut self, combo: &Combo) {
        match self.backend.unregister(combo) {
            Ok(()) => {
                self.orphans.remove(combo);
            }
            Err(e) => {
                // A key taken from every app: said in the log, and tried
                // again on the next apply.
                eprintln!("raff: could not unregister {}: {e}", combo.accel());
                self.orphans.insert(combo.clone());
            }
        }
    }

    /// What is registered, and for what.
    pub fn live(&self) -> &BTreeMap<Combo, Action> {
        &self.live
    }

    /// What would not unregister and is still held (the chord's guard
    /// counts it).
    pub fn orphans(&self) -> &BTreeSet<Combo> {
        &self.orphans
    }

    /// Makes the registered set exactly `wanted`, with the fewest changes.
    /// A failure leaves everything as it was.
    pub fn apply(&mut self, wanted: &[(Action, Combo)]) -> Result<Diff, ApplyError> {
        let mut want = BTreeMap::new();
        for (action, combo) in wanted {
            if want.insert(combo.clone(), *action).is_some() {
                return Err(ApplyError::Duplicate(combo.clone()));
            }
        }
        // Orphans no longer wanted: another try at letting them go.
        let stale: Vec<Combo> = self
            .orphans
            .iter()
            .filter(|c| !want.contains_key(*c))
            .cloned()
            .collect();
        for combo in &stale {
            self.release(combo);
        }
        let mut added = Vec::new();
        let mut adopted = Vec::new();
        let new: Vec<Combo> = want
            .keys()
            .filter(|c| !self.live.contains_key(*c))
            .cloned()
            .collect();
        for combo in new {
            // Still held from before: its handler finds the action by combo.
            if self.orphans.remove(&combo) {
                adopted.push(combo);
                continue;
            }
            if let Err(why) = self.backend.register(&combo) {
                self.orphans.extend(adopted);
                for fresh in &added {
                    self.release(fresh);
                }
                return Err(ApplyError::Unavailable(combo, why));
            }
            added.push(combo);
        }
        let removed: Vec<Combo> = self
            .live
            .keys()
            .filter(|c| !want.contains_key(*c))
            .cloned()
            .collect();
        for combo in &removed {
            self.release(combo);
        }
        added.extend(adopted);
        let kept = want
            .keys()
            .filter(|c| self.live.contains_key(*c))
            .cloned()
            .collect();
        // An action may move to a combo that stays registered: only the
        // table changes.
        self.live = want;
        Ok(Diff {
            added,
            removed,
            kept,
        })
    }

    /// The exclusive trial, for a combo not already رفّ's own.
    pub fn trial_exclusive(&mut self, combo: &Combo) -> Result<(), i32> {
        if self.live.contains_key(combo) {
            return Ok(());
        }
        self.backend.trial(combo)
    }
}

// ─── In the app ──────────────────────────────────────────────────────────────

/// The plugin registers; Carbon runs the exclusive trial, which the plugin
/// has no option for.
pub struct Plugin {
    app: tauri::AppHandle,
}

impl Backend for Plugin {
    fn register(&mut self, combo: &Combo) -> Result<(), String> {
        use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
        let shortcut: Shortcut = combo.accel().parse().map_err(|e| format!("{e}"))?;
        let pressed = combo.clone();
        self.app
            .global_shortcut()
            .on_shortcut(shortcut, move |app, _shortcut, event| {
                // The release too: ⌃⌥V's tells its repeat from a new press.
                dispatch(app, &pressed, event.state() == ShortcutState::Pressed);
            })
            .map_err(|e| e.to_string())
    }

    fn unregister(&mut self, combo: &Combo) -> Result<(), String> {
        use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};
        let shortcut: Shortcut = combo.accel().parse().map_err(|e| format!("{e}"))?;
        self.app
            .global_shortcut()
            .unregister(shortcut)
            .map_err(|e| e.to_string())
    }

    fn trial(&mut self, combo: &Combo) -> Result<(), i32> {
        carbon::exclusive_trial(combo)
    }
}

static REGISTRY: std::sync::OnceLock<std::sync::Mutex<Registry<Plugin>>> =
    std::sync::OnceLock::new();

/// Combo → action for the handler, published after each apply. Apart from
/// the registry: the handler runs inside the plugin's lock, and the registry
/// holds its own while it calls into the plugin.
static ACTIONS: std::sync::Mutex<BTreeMap<Combo, Action>> = std::sync::Mutex::new(BTreeMap::new());

fn lock<T>(mutex: &std::sync::Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Once, at launch, before the first `apply`.
pub fn init(app: &tauri::AppHandle) {
    let _ = REGISTRY.set(std::sync::Mutex::new(Registry::new(Plugin {
        app: app.clone(),
    })));
}

/// Makes رفّ's registered shortcuts exactly `wanted`. On the main thread.
/// An error leaves the ones registered before as they were.
pub fn apply(wanted: &[(Action, Combo)]) -> Result<(), String> {
    let registry = REGISTRY.get().ok_or("the shortcuts are not set up yet")?;
    let mut registry = lock(registry);
    match registry.apply(wanted) {
        Ok(_) => {
            *lock(&ACTIONS) = registry.live().clone();
            Ok(())
        }
        Err(ApplyError::Duplicate(combo)) => Err(format!("{} asked twice", combo.accel())),
        Err(ApplyError::Unavailable(combo, why)) => Err(format!("{}: {why}", combo.accel())),
    }
}

/// At launch: everything `wanted`, less what macOS will not register — each
/// such shortcut is left out alone and the rest tried again, so the way in
/// is never lost with a rack's, nor every rack with one. A shortcut saved
/// before these rules is registered as saved.
fn launch<B: Backend>(
    registry: &mut Registry<B>,
    wanted: &[(Action, Combo)],
) -> Result<(), String> {
    let mut wanted = wanted.to_vec();
    let mut left_out = Vec::new();
    // Each round leaves one out, so this ends.
    for _ in 0..=wanted.len() {
        let combo = match registry.apply(&wanted) {
            Ok(_) => break,
            Err(ApplyError::Unavailable(combo, why)) => {
                eprintln!("raff: {} could not be registered: {why}", combo.accel());
                combo
            }
            Err(ApplyError::Duplicate(combo)) => combo,
        };
        wanted.retain(|(_, c)| *c != combo);
        left_out.push(combo.accel());
    }
    if left_out.is_empty() {
        Ok(())
    } else {
        Err(format!("left out: {}", left_out.join(", ")))
    }
}

pub fn register_at_launch(wanted: &[(Action, Combo)]) {
    let Some(registry) = REGISTRY.get() else {
        return;
    };
    let mut registry = lock(registry);
    if let Err(err) = launch(&mut registry, wanted) {
        eprintln!("raff: hotkey registration failed: {err}");
    }
    *lock(&ACTIONS) = registry.live().clone();
}

/// A press or release of one of رفّ's shortcuts, on the main thread inside
/// the plugin's lock: nothing here registers through the plugin.
fn dispatch(app: &tauri::AppHandle, combo: &Combo, pressed: bool) {
    let Some(action) = lock(&ACTIONS).get(combo).copied() else {
        return;
    };
    let repeat = match action {
        Action::ChordPaste => crate::chord::note_v(pressed),
        _ if !pressed => return,
        _ => false,
    };
    if !pressed {
        return;
    }
    // The key to wait for, beside the modifiers, before ⌘C or ⌘V is sent.
    let key = || key_code_of(combo.key());
    use crate::chord::Route;
    match crate::chord::route(action, crate::switcher::is_open(), repeat) {
        Route::Panel => crate::panel::toggle(app),
        // Handed to a thread of its own at once (`rack_session::start`):
        // the plugin holds its lock while this runs. A chord waiting for
        // its digit ends first: its digits are not left taken.
        Route::Rack { paste, n } => {
            crate::chord::interrupt();
            crate::rack_session::start(paste, n, key());
        }
        // The layer is registered from the main queue, after this returns.
        Route::Start(kind) => crate::chord::start(kind),
        Route::Pick(n) => crate::switcher::pick(n),
        Route::Next => crate::switcher::next(),
        Route::Ignore => {}
    }
}

/// The virtual key a hand presses for `key` (`1`, `v`, `escape`), for the
/// engine to wait for it to be let go.
pub fn key_code_of(key: &str) -> Option<u16> {
    carbon::key_code(key).and_then(|code| u16::try_from(code).ok())
}

/// What a page asks a shortcut be checked for.
#[derive(Deserialize, Clone, Copy, Debug)]
#[serde(tag = "kind", content = "n", rename_all = "camelCase")]
pub enum Target {
    Panel,
    Copy(u8),
    Paste(u8),
}

/// «كشف التعارض» for a shortcut being recorded: the refusals and warnings it
/// would meet beside رفّ's other shortcuts — VoiceOver's among them while it
/// is on (ت٩٤) — then the exclusive trial if nothing refused it. Settings
/// words them. Sync, so on the main thread, where Carbon registers.
#[tauri::command]
pub fn check_hotkey(
    window: tauri::WebviewWindow,
    state: tauri::State<crate::AppState>,
    accel: String,
    target: Target,
) -> Result<Vec<Issue>, String> {
    crate::access::require(&window, "check_hotkey")?;
    let action = match target {
        Target::Panel => Action::Panel,
        Target::Copy(n) | Target::Paste(n) if !(1..=crate::storage::MAX_RACKS).contains(&n) => {
            return Err(crate::racks::NO_SUCH_RACK.into());
        }
        Target::Copy(n) => Action::Copy(n),
        Target::Paste(n) => Action::Paste(n),
    };
    let combo = Combo::parse(&accel).ok_or(crate::commands::err::HOTKEY_UNAVAILABLE)?;
    let settings = crate::lock_store(&state.store).settings.clone();
    let voiceover = crate::macos::voiceover_enabled();
    let mut issues = check_with(&settings, action, &combo, RACKS_LIVE, voiceover);
    if !issues.iter().any(Issue::refuses) {
        let trial = match REGISTRY.get() {
            Some(registry) => lock(registry).trial_exclusive(&combo),
            None => Ok(()),
        };
        if let Err(status) = trial {
            issues.insert(
                0,
                Issue::System {
                    accel: combo.accel(),
                    status,
                },
            );
        }
    }
    Ok(issues)
}

pub(crate) use carbon::{install_layer_handler, Layer};

/// The exclusive trial through Carbon, which the plugin wraps without that
/// option (ت-١ أ); and the chord's layer, which Carbon registers itself
/// (المرحلة ١٣).
mod carbon {
    use std::collections::HashMap;
    use std::ffi::c_void;
    use std::sync::OnceLock;

    use super::{Backend, Combo, Mods};

    #[repr(C)]
    #[derive(Clone, Copy)]
    struct EventHotKeyID {
        signature: u32,
        id: u32,
    }

    #[link(name = "Carbon", kind = "framework")]
    extern "C" {
        fn RegisterEventHotKey(
            code: u32,
            mods: u32,
            id: EventHotKeyID,
            target: *mut c_void,
            options: u32,
            out: *mut *mut c_void,
        ) -> i32;
        fn UnregisterEventHotKey(hotkey: *mut c_void) -> i32;
        fn GetApplicationEventTarget() -> *mut c_void;
        fn InstallEventHandler(
            target: *mut c_void,
            handler: Handler,
            // ItemCount: `unsigned long` (MacTypes.h).
            count: usize,
            kinds: *const EventTypeSpec,
            user: *mut c_void,
            out: *mut *mut c_void,
        ) -> i32;
        fn GetEventParameter(
            event: *mut c_void,
            name: u32,
            kind: u32,
            actual_kind: *mut u32,
            size: usize,
            actual_size: *mut usize,
            out: *mut c_void,
        ) -> i32;
    }

    #[repr(C)]
    struct EventTypeSpec {
        class: u32,
        kind: u32,
    }

    type Handler = extern "C" fn(*mut c_void, *mut c_void, *mut c_void) -> i32;

    /// The chord's own: the plugin's handler never sees these, and this one
    /// passes every other on.
    const LAYER_SIGNATURE: u32 = u32::from_be_bytes(*b"RFCH");
    const KEYBOARD: u32 = u32::from_be_bytes(*b"keyb");
    const HOTKEY_PRESSED: u32 = 5;
    const DIRECT_OBJECT: u32 = u32::from_be_bytes(*b"----");
    const HOTKEY_ID: u32 = u32::from_be_bytes(*b"hkid");
    /// eventNotHandledErr: the next handler — the plugin's — takes it.
    const NOT_HANDLED: i32 = -9874;

    /// The chord's digits and Esc, registered by Carbon directly: not
    /// exclusive, released one by one, never all at once.
    #[derive(Default)]
    pub(crate) struct Layer {
        held: HashMap<Combo, (usize, u32)>,
        next: u32,
    }

    impl Layer {
        /// Which of the layer's keys hot key `id` is.
        pub(crate) fn combo_for(&self, id: u32) -> Option<Combo> {
            self.held
                .iter()
                .find(|(_, (_, held))| *held == id)
                .map(|(combo, _)| combo.clone())
        }
    }

    impl Backend for Layer {
        fn register(&mut self, combo: &Combo) -> Result<(), String> {
            let code = key_code(combo.key()).ok_or_else(|| format!("{}: no key", combo.accel()))?;
            self.next = self.next.wrapping_add(1).max(1);
            let id = self.next;
            let mut hotkey: *mut c_void = std::ptr::null_mut();
            // SAFETY: the application's event target lives as long as the
            // process, and `hotkey` is filled with a reference kept until
            // `unregister`. On the main thread (`chord.rs`).
            let status = unsafe {
                RegisterEventHotKey(
                    code,
                    carbon_mods(combo.mods()),
                    EventHotKeyID {
                        signature: LAYER_SIGNATURE,
                        id,
                    },
                    GetApplicationEventTarget(),
                    0,
                    &mut hotkey,
                )
            };
            if status != 0 || hotkey.is_null() {
                return Err(format!("{}: {status}", combo.accel()));
            }
            self.held.insert(combo.clone(), (hotkey as usize, id));
            Ok(())
        }

        fn unregister(&mut self, combo: &Combo) -> Result<(), String> {
            let Some((hotkey, _)) = self.held.get(combo).copied() else {
                return Ok(());
            };
            // SAFETY: `hotkey` came from `RegisterEventHotKey` and has not
            // been released.
            let status = unsafe { UnregisterEventHotKey(hotkey as *mut c_void) };
            if status != 0 {
                return Err(format!("{}: {status}", combo.accel()));
            }
            self.held.remove(combo);
            Ok(())
        }

        fn trial(&mut self, _: &Combo) -> Result<(), i32> {
            Ok(())
        }
    }

    static ON_LAYER: OnceLock<fn(u32)> = OnceLock::new();

    extern "C" fn on_hotkey(_next: *mut c_void, event: *mut c_void, _user: *mut c_void) -> i32 {
        let mut id = EventHotKeyID {
            signature: 0,
            id: 0,
        };
        // SAFETY: `event` is a live Carbon event for the length of the
        // call, and `id` is the size asked for.
        let status = unsafe {
            GetEventParameter(
                event,
                DIRECT_OBJECT,
                HOTKEY_ID,
                std::ptr::null_mut(),
                std::mem::size_of::<EventHotKeyID>(),
                std::ptr::null_mut(),
                (&mut id as *mut EventHotKeyID).cast(),
            )
        };
        if status != 0 || id.signature != LAYER_SIGNATURE {
            return NOT_HANDLED;
        }
        if let Some(on_layer) = ON_LAYER.get() {
            // A panic must not cross into Carbon.
            let _ = std::panic::catch_unwind(|| on_layer(id.id));
        }
        0
    }

    /// On the main thread, after the plugin's own handler: Carbon asks the
    /// handler installed last first, and the plugin's takes every hot key it
    /// is shown. `false` if Carbon would not install it; called again then.
    pub(crate) fn install_layer_handler(on_layer: fn(u32)) -> bool {
        // Its caller asks once it took (`chord.rs`), and again only after a
        // refusal: the callback stays the first one given.
        let _ = ON_LAYER.set(on_layer);
        let kinds = [EventTypeSpec {
            class: KEYBOARD,
            kind: HOTKEY_PRESSED,
        }];
        // SAFETY: a static `extern "C"` handler, and the list lives for the
        // whole call.
        let status = unsafe {
            InstallEventHandler(
                GetApplicationEventTarget(),
                on_hotkey,
                1,
                kinds.as_ptr(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            )
        };
        status == 0
    }

    /// Not the plugin's: an event that arrives in the instant the trial
    /// holds the combo matches nothing it registered.
    const SIGNATURE: u32 = u32::from_be_bytes(*b"RFTR");
    const EXCLUSIVE: u32 = 1;

    /// Carbon's modifier bits: cmdKey, shiftKey, optionKey, controlKey.
    fn carbon_mods(mods: Mods) -> u32 {
        [
            (Mods::CMD, 1 << 8),
            (Mods::SHIFT, 1 << 9),
            (Mods::OPT, 1 << 11),
            (Mods::CTRL, 1 << 12),
        ]
        .into_iter()
        .filter(|(m, _)| mods.has(*m))
        .map(|(_, bit)| bit)
        .sum()
    }

    /// The ANSI virtual key for what the recorder writes: a letter, a digit,
    /// a function key, Space — and Tab, refused before it gets here.
    pub(super) fn key_code(key: &str) -> Option<u32> {
        const LETTERS: [u32; 26] = [
            0, 11, 8, 2, 14, 3, 5, 4, 34, 38, 40, 37, 46, 45, 31, 35, 12, 15, 1, 17, 32, 9, 13, 7,
            16, 6,
        ];
        const DIGITS: [u32; 10] = [29, 18, 19, 20, 21, 23, 22, 26, 28, 25];
        const F_KEYS: [u32; 20] = [
            122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111, 105, 107, 113, 106, 64, 79, 80,
            90,
        ];
        let single = |set: &[u32], first: u8| {
            let b = key.as_bytes();
            (b.len() == 1)
                .then(|| b[0].checked_sub(first))
                .flatten()
                .and_then(|i| set.get(usize::from(i)).copied())
        };
        match key {
            "space" => Some(49),
            "tab" => Some(48),
            // The chord's own Esc (المرحلة ١٣).
            "escape" => Some(53),
            _ if key.len() == 1 && key.as_bytes()[0].is_ascii_lowercase() => single(&LETTERS, b'a'),
            _ if key.len() == 1 && key.as_bytes()[0].is_ascii_digit() => single(&DIGITS, b'0'),
            _ => key
                .strip_prefix('f')
                .and_then(|n| n.parse::<usize>().ok())
                .and_then(|n| n.checked_sub(1))
                .and_then(|i| F_KEYS.get(i).copied()),
        }
    }

    /// Registers `combo` exclusively and releases it at once. A key it
    /// cannot name is not tried: registration will answer for it.
    pub(super) fn exclusive_trial(combo: &Combo) -> Result<(), i32> {
        let Some(code) = key_code(combo.key()) else {
            return Ok(());
        };
        let mut hotkey: *mut c_void = std::ptr::null_mut();
        // SAFETY: the application's event target lives as long as the
        // process, and `hotkey` is filled with a reference released below.
        let status = unsafe {
            RegisterEventHotKey(
                code,
                carbon_mods(combo.mods()),
                EventHotKeyID {
                    signature: SIGNATURE,
                    id: 1,
                },
                GetApplicationEventTarget(),
                EXCLUSIVE,
                &mut hotkey,
            )
        };
        if status != 0 || hotkey.is_null() {
            return Err(status);
        }
        // SAFETY: `hotkey` came from `RegisterEventHotKey` just above.
        let released = unsafe { UnregisterEventHotKey(hotkey) };
        if released != 0 {
            // Held exclusively until رفّ quits: the log says so (review ٦).
            eprintln!(
                "raff: the trial could not release {} ({released})",
                combo.accel()
            );
        }
        Ok(())
    }
}

/// The chord's layer: digits 1–9 and Esc, without a modifier (المرحلة ١٣).
#[cfg_attr(not(test), allow(dead_code))]
pub fn chord_layer() -> Vec<(Action, Combo)> {
    let mut layer: Vec<_> = (1..=9u8)
        .map(|n| {
            (
                Action::ChordDigit(n),
                Combo::new(Mods::NONE, &n.to_string()),
            )
        })
        .collect();
    layer.push((Action::ChordCancel, Combo::new(Mods::NONE, "escape")));
    layer
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::RackShortcuts;

    /// A backend that records what happens, and fails where it is told to.
    #[derive(Default)]
    struct Fake {
        ops: Vec<String>,
        fail: Vec<Combo>,
        /// Will not unregister.
        stuck: Vec<Combo>,
        system: Vec<Combo>,
        held: Vec<Combo>,
    }

    impl Backend for Fake {
        fn register(&mut self, combo: &Combo) -> Result<(), String> {
            if self.fail.contains(combo) {
                return Err("taken".into());
            }
            // As the plugin: a combo it holds is not registered twice.
            if self.held.contains(combo) {
                return Err("already registered".into());
            }
            self.ops.push(format!("+{}", combo.accel()));
            self.held.push(combo.clone());
            Ok(())
        }
        fn unregister(&mut self, combo: &Combo) -> Result<(), String> {
            if self.stuck.contains(combo) {
                return Err("busy".into());
            }
            self.ops.push(format!("-{}", combo.accel()));
            self.held.retain(|c| c != combo);
            Ok(())
        }
        fn trial(&mut self, combo: &Combo) -> Result<(), i32> {
            if self.system.contains(combo) {
                return Err(-9878);
            }
            Ok(())
        }
    }

    const CA: Mods = Mods::CTRL.with(Mods::OPT);
    const CAS: Mods = CA.with(Mods::SHIFT);

    fn c(accel: &str) -> Combo {
        Combo::parse(accel).unwrap_or_else(|| panic!("{accel} parses"))
    }

    /// The panel's default and three racks at the defaults (ت١١٢).
    fn defaults() -> Vec<(Action, Combo)> {
        let mut v = vec![(Action::Panel, c("shift+super+v"))];
        for n in 1..=3u8 {
            v.push((Action::Paste(n), Combo::new(CA, &n.to_string())));
            v.push((Action::Copy(n), Combo::new(CAS, &n.to_string())));
        }
        v
    }

    fn settings_with(edit: impl FnOnce(&mut Settings)) -> Settings {
        let mut s = Settings::default();
        edit(&mut s);
        s
    }

    #[test]
    fn an_accelerator_reads_the_same_however_it_is_spelled() {
        let v = Combo::new(Mods::SHIFT.with(Mods::CMD), "v");
        for accel in [
            "shift+super+v",
            "Super+Shift+V",
            "cmd+shift+KeyV",
            "Command + Shift + v",
            "CmdOrCtrl+Shift+V",
        ] {
            assert_eq!(Combo::parse(accel), Some(v.clone()), "{accel}");
        }
        assert_eq!(c("ctrl+alt+Digit1"), Combo::new(CA, "1"));
        assert_eq!(c("ctrl+alt+shift+1").accel(), "ctrl+alt+shift+1");
        assert_eq!(c("super+shift+v").accel(), "shift+super+v");
        assert_eq!(c("Super+F6").key(), "f6");
        assert_eq!(c("alt+space").key(), "space");
        // A key the recorder never writes still reads: a panel shortcut saved
        // that way is the plugin's to register. A rack's is refused
        // (`recordable`, `RackSettings::check`).
        assert_eq!(c("ctrl+keyboard").key(), "keyboard");
        for bad in ["", "ctrl+", "hyper+v", "ctrl++v"] {
            assert_eq!(Combo::parse(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn changing_one_shortcut_touches_only_that_one() {
        let mut r = Registry::new(Fake::default());
        r.apply(&defaults()).unwrap();
        assert_eq!(r.backend.ops.len(), 7);
        r.backend.ops.clear();
        let mut next = defaults();
        next[3].1 = c("super+y"); // لصق ٢ ← ⌘Y (مثال سلطان)
        let d = r.apply(&next).unwrap();
        assert_eq!(d.added, vec![c("super+y")]);
        assert_eq!(d.removed, vec![Combo::new(CA, "2")]);
        assert_eq!(d.kept.len(), 6);
        assert_eq!(
            r.backend.ops,
            ["+super+y", "-ctrl+alt+2"],
            "one in, one out"
        );
    }

    #[test]
    fn changing_the_panel_shortcut_leaves_every_rack_registered() {
        let mut r = Registry::new(Fake::default());
        r.apply(&defaults()).unwrap();
        r.backend.ops.clear();
        let mut next = defaults();
        next[0].1 = c("alt+super+v");
        r.apply(&next).unwrap();
        assert_eq!(r.backend.ops, ["+alt+super+v", "-shift+super+v"]);
        assert_eq!(r.backend.held.len(), 7);
    }

    #[test]
    fn a_failed_registration_leaves_the_old_set_untouched() {
        let mut r = Registry::new(Fake::default());
        r.apply(&defaults()).unwrap();
        let before = r.live().clone();
        let mut next = defaults();
        next[1].1 = c("ctrl+5");
        next[2].1 = c("ctrl+6");
        r.backend.fail.push(c("ctrl+6"));
        assert_eq!(
            r.apply(&next),
            Err(ApplyError::Unavailable(c("ctrl+6"), "taken".into()))
        );
        assert_eq!(r.live(), &before);
        assert_eq!(r.backend.held.len(), 7, "ctrl+5 was released again");
        assert!(!r.backend.held.contains(&c("ctrl+5")));
    }

    #[test]
    fn an_action_moves_to_another_combo_without_a_registration() {
        let mut r = Registry::new(Fake::default());
        r.apply(&defaults()).unwrap();
        r.backend.ops.clear();
        // Paste and copy of rack 1 trade places.
        let mut next = defaults();
        let (paste, copy) = (next[1].1.clone(), next[2].1.clone());
        next[1].1 = copy;
        next[2].1 = paste;
        r.apply(&next).unwrap();
        assert!(r.backend.ops.is_empty(), "{:?}", r.backend.ops);
        assert_eq!(r.live()[&Combo::new(CA, "1")], Action::Copy(1));
    }

    #[test]
    fn two_actions_on_one_combo_change_nothing() {
        let mut r = Registry::new(Fake::default());
        let mut wanted = defaults();
        wanted[2].1 = wanted[1].1.clone();
        assert_eq!(
            r.apply(&wanted),
            Err(ApplyError::Duplicate(Combo::new(CA, "1")))
        );
        assert!(r.backend.ops.is_empty());
    }

    #[test]
    fn the_chord_layer_comes_and_goes_without_touching_the_racks() {
        let mut r = Registry::new(Fake::default());
        let base = defaults();
        r.apply(&base).unwrap();
        let with: Vec<_> = base.iter().cloned().chain(chord_layer()).collect();
        let d = r.apply(&with).unwrap();
        assert_eq!(d.added.len(), 10);
        let d = r.apply(&base).unwrap();
        assert_eq!(d.removed.len(), 10);
        for n in 1..=9 {
            assert!(
                !r.live()
                    .contains_key(&Combo::new(Mods::NONE, &n.to_string())),
                "no digit stays taken"
            );
        }
        assert_eq!(r.backend.held.len(), 7);
    }

    fn chord_actions(wanted: &[(Action, Combo)]) -> Vec<(Action, Combo)> {
        wanted
            .iter()
            .filter(|(a, _)| matches!(a, Action::ChordCopy | Action::ChordPaste))
            .cloned()
            .collect()
    }

    /// المرحلة ١٣: with the racks live and on, and the chord on, ⌃⌥V and ⌃⌥C
    /// are registered beside the panel's and the racks' shortcuts.
    #[test]
    fn the_chord_starts_on_ctrl_option_v_and_c() {
        let s = Settings::default();
        assert_eq!(
            chord_actions(&wanted_with(&s, true)),
            [
                (Action::ChordPaste, Combo::new(CA, "v")),
                (Action::ChordCopy, Combo::new(CA, "c")),
            ]
        );
        for off in [
            settings_with(|s| s.racks.chord = false),
            settings_with(|s| s.racks.enabled = false),
        ] {
            assert!(chord_actions(&wanted_with(&off, true)).is_empty());
        }
        assert!(
            chord_actions(&wanted_with(&s, false)).is_empty(),
            "not before the racks are live"
        );
    }

    /// The chord's keys are رفّ's like any other: a rack cannot take them
    /// while the chord is on, and may once it is off.
    #[test]
    fn a_rack_cannot_take_the_chords_keys() {
        let old = Settings::default();
        let new = settings_with(|s| s.racks.shortcuts[0].paste = "ctrl+alt+v".into());
        assert_eq!(
            refusal_with(&old, &new, true),
            Some(crate::commands::err::HOTKEY_TAKEN)
        );
        let issues = check_with(&old, Action::Paste(1), &Combo::new(CA, "v"), true, false);
        assert!(
            issues.contains(&Issue::Duplicate {
                accel: "ctrl+alt+v".into(),
                with: Action::ChordPaste,
            }),
            "{issues:?}"
        );
        let free = settings_with(|s| s.racks.chord = false);
        let issues = check_with(&free, Action::Paste(1), &Combo::new(CA, "v"), true, false);
        assert!(issues.iter().all(|i| !i.refuses()), "{issues:?}");
    }

    /// A rack's shortcut saved on ⌃⌥V before the chord came keeps it: the
    /// chord steps aside at launch, not the rack.
    #[test]
    fn a_rack_saved_on_the_chords_keys_keeps_them() {
        let s = settings_with(|s| s.racks.shortcuts[0].paste = "ctrl+alt+v".into());
        let w = wanted_with(&s, true);
        assert!(w.contains(&(Action::Paste(1), Combo::new(CA, "v"))));
        assert!(!w.iter().any(|(a, _)| *a == Action::ChordPaste));
        assert!(w.contains(&(Action::ChordCopy, Combo::new(CA, "c"))));
    }

    #[test]
    fn the_chords_actions_cross_ipc_by_their_own_names() {
        assert_eq!(
            serde_json::to_value(Action::ChordPaste).unwrap(),
            serde_json::json!({ "kind": "chordPaste" })
        );
        assert_eq!(
            serde_json::to_value(Action::ChordCopy).unwrap(),
            serde_json::json!({ "kind": "chordCopy" })
        );
    }

    #[test]
    fn an_exclusive_trial_finds_system_shortcuts_and_leaves_nothing_registered() {
        let mut r = Registry::new(Fake::default());
        r.backend.system.push(c("ctrl+1"));
        assert_eq!(r.trial_exclusive(&c("ctrl+1")), Err(-9878));
        assert_eq!(r.trial_exclusive(&c("ctrl+alt+1")), Ok(()));
        assert!(r.backend.held.is_empty());
        // رفّ's own shortcut is not a conflict with itself.
        r.apply(&defaults()).unwrap();
        r.backend.system.push(c("shift+super+v"));
        assert_eq!(r.trial_exclusive(&c("shift+super+v")), Ok(()));
    }

    #[test]
    fn duplicates_bare_keys_and_reserved_are_refused() {
        let refused = |wanted: &[(Action, Combo)]| -> Vec<Issue> {
            validate(wanted, false)
                .into_iter()
                .map(|(_, i)| i)
                .filter(Issue::refuses)
                .collect()
        };
        let dup = refused(&[
            (Action::Paste(1), c("ctrl+alt+1")),
            (Action::Paste(2), c("ctrl+alt+1")),
        ]);
        assert_eq!(dup.len(), 2, "named on both sides: {dup:?}");
        assert!(matches!(
            &dup[0],
            Issue::Duplicate {
                with: Action::Paste(2),
                ..
            }
        ));
        for bare in ["1", "shift+1", "shift+space"] {
            assert_eq!(
                refused(&[(Action::Copy(1), c(bare))]),
                [Issue::NoModifier {
                    accel: c(bare).accel()
                }],
                "{bare}"
            );
        }
        for key in ["c", "v", "x", "a", "z", "q", "w", "tab", "space"] {
            let combo = Combo::new(Mods::CMD, key);
            assert_eq!(
                refused(&[(Action::Paste(1), combo.clone())]),
                [Issue::Reserved {
                    accel: combo.accel()
                }],
                "⌘{key} for a rack"
            );
        }
        // ⌘Tab and ⌘Space: refused for the panel's shortcut too since the
        // racks went live (ت١١٧).
        for key in ["tab", "space"] {
            let combo = Combo::new(Mods::CMD, key);
            assert_eq!(
                refused(&[(Action::Panel, combo.clone())]),
                [Issue::Reserved {
                    accel: combo.accel()
                }],
                "⌘{key} for the panel"
            );
        }
        assert!(refused(&[(Action::Panel, c("super+v"))]).len() == 1);
        // With ⇧ or another modifier it is no longer the edit command.
        assert!(refused(&[(Action::Paste(1), c("shift+super+v"))]).is_empty());
        // The chord's own layer may go bare.
        assert!(refused(&chord_layer()).is_empty());
    }

    #[test]
    fn warnings_name_voiceover_option_only_and_common_apps() {
        let w: Vec<Issue> = validate(
            &[
                (Action::Paste(1), c("ctrl+alt+1")),
                (Action::Paste(2), c("alt+2")),
                (Action::Paste(3), c("super+y")),
                (Action::Copy(1), c("alt+shift+1")),
            ],
            true,
        )
        .into_iter()
        .map(|(_, i)| i)
        .collect();
        assert!(w.contains(&Issue::VoiceOver {
            accel: "ctrl+alt+1".into()
        }));
        assert!(w.contains(&Issue::OptionOnly {
            accel: "alt+2".into()
        }));
        assert!(w.contains(&Issue::OptionOnly {
            accel: "alt+shift+1".into()
        }));
        assert!(w.contains(&Issue::KnownApp {
            accel: "super+y".into(),
            app: "safari-history"
        }));
        assert!(w.iter().all(|i| !i.refuses()), "warnings only: {w:?}");
        assert!(w.iter().all(|i| i.code().is_none()));
        // VoiceOver off: no VoiceOver warning.
        assert!(validate(&[(Action::Paste(1), c("ctrl+alt+1"))], false).is_empty());
    }

    #[test]
    fn the_known_list_covers_what_the_trial_cannot_see() {
        assert_eq!(
            known_app(&c("ctrl+shift+super+3")),
            Some("screenshot-to-clipboard")
        );
        assert_eq!(
            known_app(&c("ctrl+shift+super+4")),
            Some("screenshot-to-clipboard")
        );
        for n in ["3", "4", "5"] {
            assert_eq!(
                known_app(&Combo::new(Mods::SHIFT.with(Mods::CMD), n)),
                Some("screenshot")
            );
        }
        assert_eq!(known_app(&c("super+u")), Some("underline"));
        assert_eq!(known_app(&c("super+b")), Some("bold"));
        assert_eq!(known_app(&c("super+i")), Some("italic"));
        assert_eq!(known_app(&c("super+3")), Some("tab-switching"));
        // The defaults (ت١١٢) and VoiceOver's alternative (ت٩٩) are clear.
        for clear in [
            "ctrl+alt+1",
            "ctrl+alt+shift+3",
            "alt+super+1",
            "alt+shift+super+3",
        ] {
            assert_eq!(known_app(&c(clear)), None, "{clear}");
        }
    }

    #[test]
    fn a_refusal_crosses_ipc_as_the_codes_the_pages_already_word() {
        use crate::commands::err;
        let a = || "x".to_string();
        assert_eq!(
            Issue::NoModifier { accel: a() }.code(),
            Some(err::HOTKEY_NEEDS_MODIFIER)
        );
        assert_eq!(
            Issue::Reserved { accel: a() }.code(),
            Some(err::HOTKEY_SHARED)
        );
        assert_eq!(
            Issue::System {
                accel: a(),
                status: -9878
            }
            .code(),
            Some(err::HOTKEY_UNAVAILABLE)
        );
        assert_eq!(
            Issue::Duplicate {
                accel: a(),
                with: Action::Panel
            }
            .code(),
            Some(err::HOTKEY_TAKEN)
        );
        let json = serde_json::to_value(Issue::Duplicate {
            accel: "ctrl+alt+1".into(),
            with: Action::Copy(2),
        })
        .unwrap();
        assert_eq!(
            json,
            serde_json::json!({"kind": "duplicate", "accel": "ctrl+alt+1", "with": {"kind": "copy", "n": 2}})
        );
    }

    #[test]
    fn the_defaults_register_the_panel_and_the_racks() {
        let s = Settings::default();
        assert_eq!(
            wanted_with(&s, false),
            [(Action::Panel, c("shift+super+v"))]
        );
        let live = wanted_with(&s, true);
        // The panel, three racks' two, and the chord's two (المرحلة ١٣).
        assert_eq!(live.len(), 9, "{live:?}");
        assert!(live.contains(&(Action::Paste(1), c("ctrl+alt+1"))));
        assert!(live.contains(&(Action::Copy(3), c("ctrl+alt+shift+3"))));
        assert!(
            !live.iter().any(|(a, _)| *a == Action::Paste(4)),
            "three racks by default"
        );
        // Off: the panel alone, live or not.
        let off = settings_with(|s| s.racks.enabled = false);
        assert_eq!(
            wanted_with(&off, true),
            [(Action::Panel, c("shift+super+v"))]
        );
        // The engine is here (المرحلة ١١): the racks are registered with the
        // panel's shortcut.
        assert_eq!(wanted(&s), wanted_with(&s, true));
        assert_eq!(wanted(&s).len(), 9);
    }

    #[test]
    fn the_racks_count_how_many_are_wanted() {
        let five = settings_with(|s| s.racks.count = 5);
        let live = wanted_with(&five, true);
        assert_eq!(
            live.len(),
            13,
            "the panel, ten for five racks, the chord's two"
        );
        assert!(live.contains(&(Action::Copy(5), c("ctrl+alt+shift+5"))));
    }

    #[test]
    fn until_the_racks_are_live_the_panel_may_take_a_rack_default() {
        let old = Settings::default();
        let new = settings_with(|s| s.hotkey = "ctrl+alt+1".into());
        assert_eq!(refusal_with(&old, &new, false), None, "no visible change");
        assert_eq!(
            refusal_with(&old, &new, true),
            Some(crate::commands::err::HOTKEY_TAKEN),
            "once live, it is taken"
        );
    }

    #[test]
    fn the_racks_are_checked_among_themselves_from_the_start() {
        let old = Settings::default();
        let dup = settings_with(|s| {
            s.racks.shortcuts[1] = RackShortcuts {
                copy: "ctrl+alt+shift+2".into(),
                paste: "ctrl+alt+1".into(),
            }
        });
        assert_eq!(
            refusal_with(&old, &dup, false),
            Some(crate::commands::err::HOTKEY_TAKEN)
        );
        let reserved = settings_with(|s| s.racks.shortcuts[0].paste = "super+space".into());
        assert_eq!(
            refusal_with(&old, &reserved, false),
            Some(crate::commands::err::HOTKEY_SHARED)
        );
    }

    #[test]
    fn only_a_shortcut_being_changed_is_weighed() {
        // Saved before these rules: a duplicate already on disk.
        let old = settings_with(|s| s.racks.shortcuts[1].paste = "ctrl+alt+1".into());
        let new = settings_with(|s| {
            s.racks.shortcuts[1].paste = "ctrl+alt+1".into();
            s.history_limit = 1000;
        });
        assert_eq!(refusal_with(&old, &new, false), None);
        assert_eq!(refusal_with(&old, &new, true), None);
        // Changing rack 1 into rack 2's paste is refused, whichever side moved.
        let base = Settings::default();
        let moved = settings_with(|s| s.racks.shortcuts[0].paste = "ctrl+alt+2".into());
        assert_eq!(
            refusal_with(&base, &moved, false),
            Some(crate::commands::err::HOTKEY_TAKEN)
        );
    }

    #[test]
    fn a_check_runs_the_proposal_beside_the_others() {
        let s = Settings::default();
        assert_eq!(
            check_with(&s, Action::Paste(1), &c("ctrl+alt+2"), false, false),
            [Issue::Duplicate {
                accel: "ctrl+alt+2".into(),
                with: Action::Paste(2)
            }]
        );
        assert_eq!(
            check_with(&s, Action::Paste(2), &c("ctrl+alt+2"), false, false),
            [],
            "its own shortcut again"
        );
        assert_eq!(
            check_with(&s, Action::Copy(1), &c("super+y"), false, false),
            [Issue::KnownApp {
                accel: "super+y".into(),
                app: "safari-history"
            }]
        );
        // The panel beside the racks only once they are live.
        assert_eq!(
            check_with(&s, Action::Panel, &c("ctrl+alt+1"), false, false),
            []
        );
        assert_eq!(
            check_with(&s, Action::Panel, &c("ctrl+alt+1"), true, false).len(),
            1
        );
    }

    #[test]
    fn at_launch_a_rack_that_will_not_register_does_not_cost_the_panel() {
        let mut r = Registry::new(Fake::default());
        r.backend.fail.push(Combo::new(CA, "2"));
        assert_eq!(
            launch(&mut r, &defaults()),
            Err("left out: ctrl+alt+2".into()),
            "said in the log"
        );
        assert_eq!(
            r.live().get(&c("shift+super+v")),
            Some(&Action::Panel),
            "the way in stays"
        );
        // That one alone is left out, not every rack with it.
        assert_eq!(r.live().len(), 6, "{:?}", r.live());
        assert!(!r.live().values().any(|a| *a == Action::Paste(2)));
        assert!(r.live().values().any(|a| *a == Action::Copy(2)));
        // And all of them when all register.
        let mut r = Registry::new(Fake::default());
        assert_eq!(launch(&mut r, &defaults()), Ok(()));
        assert_eq!(r.live().len(), 7);
    }

    /// المرحلة ٩, «للمراحل التالية»: a panel shortcut saved on ⌃⌥1 before the
    /// racks were live keeps the panel, and costs rack 1's paste alone — not
    /// every rack, as a duplicate in one transaction would.
    #[test]
    fn a_panel_shortcut_saved_on_a_racks_default_costs_that_rack_alone() {
        let s = settings_with(|s| s.hotkey = "ctrl+alt+1".into());
        let live = wanted_with(&s, true);
        assert_eq!(live[0], (Action::Panel, c("ctrl+alt+1")), "the panel first");
        assert!(!live.iter().any(|(a, _)| *a == Action::Paste(1)));
        assert!(live.contains(&(Action::Copy(1), c("ctrl+alt+shift+1"))));
        assert_eq!(live.len(), 8, "rack 1's paste alone left out");
        let mut r = Registry::new(Fake::default());
        assert_eq!(launch(&mut r, &live), Ok(()));
        assert_eq!(r.live().len(), 8, "registered whole, no fallback");
        assert_eq!(r.live().get(&c("ctrl+alt+1")), Some(&Action::Panel));
    }

    /// Review ١: a modifier is not a key, and a rack's shortcut holds to the
    /// keys the recorder writes — one the plugin would refuse must not wait
    /// in the file for the engine to find it.
    #[test]
    fn a_modifier_is_not_a_key_and_a_rack_takes_only_recordable_keys() {
        for bad in ["ctrl+alt+shift", "ctrl+super", "alt+option"] {
            assert_eq!(Combo::parse(bad), None, "{bad}");
        }
        for key in ["a", "z", "0", "9", "space", "f1", "f24"] {
            assert!(Combo::new(CA, key).recordable(), "{key}");
        }
        for key in [
            "keyboard", "banana", "tab", "escape", "f0", "f25", "f01", "é",
        ] {
            assert!(!Combo::new(CA, key).recordable(), "{key}");
        }
    }

    /// Review ٢: a combo that would not unregister is not forgotten. It is
    /// tried again on the next apply, and taken back if wanted again — the
    /// plugin still holds it, with a handler that finds its action by combo.
    #[test]
    fn a_combo_that_would_not_unregister_is_tried_again_or_taken_back() {
        let mut r = Registry::new(Fake::default());
        r.apply(&defaults()).unwrap();
        r.backend.stuck.push(c("shift+super+v"));
        let mut moved = defaults();
        moved[0].1 = c("alt+super+v");
        r.apply(&moved).unwrap();
        assert!(r.backend.held.contains(&c("shift+super+v")), "still held");
        // Back to it: taken back, not registered twice.
        r.backend.ops.clear();
        r.apply(&defaults()).unwrap();
        assert_eq!(r.backend.ops, ["-alt+super+v"], "{:?}", r.backend.ops);
        assert_eq!(r.live()[&c("shift+super+v")], Action::Panel);
        // Or let go once it unregisters.
        r.apply(&moved).unwrap();
        r.backend.stuck.clear();
        r.backend.ops.clear();
        r.apply(&moved).unwrap();
        assert_eq!(r.backend.ops, ["-shift+super+v"], "tried again");
        assert!(!r.backend.held.contains(&c("shift+super+v")));
    }

    /// Review ٥: a rack past the count is checked beside the others too.
    #[test]
    fn a_check_for_a_rack_past_the_count_meets_the_racks_in_use() {
        let s = Settings::default();
        assert_eq!(
            check_with(&s, Action::Paste(5), &c("ctrl+alt+1"), false, false),
            [Issue::Duplicate {
                accel: "ctrl+alt+1".into(),
                with: Action::Paste(1)
            }]
        );
    }

    /// The trial names keys as Carbon does (ANSI), for all the recorder writes.
    #[test]
    fn the_trial_names_every_key_the_recorder_writes() {
        use super::carbon::key_code;
        for (key, code) in [
            ("a", 0),
            ("c", 8),
            ("v", 9),
            ("y", 16),
            ("z", 6),
            ("0", 29),
            ("1", 18),
            ("5", 23),
            ("9", 25),
            ("space", 49),
            ("tab", 48),
            ("f1", 122),
            ("f6", 97),
            ("f20", 90),
        ] {
            assert_eq!(key_code(key), Some(code), "{key}");
        }
        for unknown in ["f0", "f21", "keyboard", "é", ""] {
            assert_eq!(key_code(unknown), None, "{unknown:?}: not tried");
        }
        for letter in 'a'..='z' {
            assert!(key_code(&letter.to_string()).is_some(), "{letter}");
        }
    }

    /// Source contract (§١٠): nothing here unregisters everything at once.
    #[test]
    fn nothing_here_unregisters_everything_at_once() {
        for (name, src) in [
            ("hotkeys.rs", include_str!("hotkeys.rs")),
            ("commands.rs", include_str!("commands.rs")),
            ("main.rs", include_str!("main.rs")),
        ] {
            let code: String = src
                .lines()
                .filter(|l| !l.trim_start().starts_with("//"))
                .collect();
            assert!(!code.contains(&["unregister", "_all"].concat()), "{name}");
        }
    }
}
