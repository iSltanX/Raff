//! Menu-bar presence, built directly on NSStatusItem.
//!
//!   * primary click   → toggle the panel
//!   * secondary click → the application menu
//!
//! The status item's own button receives the click through target/action.
//! macOS 27 no longer routes mouse events to overlay subviews inside a status
//! bar button, which is how the generic tray-icon crate listens — there the
//! left click never arrived and the panel could not be opened from the icon.
//! Target/action is the documented AppKit path and behaves the same on every
//! supported macOS release.
//!
//! The glyph says one thing: whether رفّ is saving what you copy. It is
//! «المستندة» (ج٣, Sultan, 18/12/2026), an 18 × 18 pt template: the faa's
//! plank with its end rising into a bookend, the logo's square nuqta on it,
//! and a card leaning on the bookend. Paused, it gives a corner to «‖»; turned
//! off, it is slashed; when the capture loop has failed, «!» takes the corner.
//! A missing Accessibility permission does not touch the glyph: it never
//! stops saving, and the icon must not say so.
//!
//! A state change swaps the picture at once. A rack's copy stands the card
//! up for a moment and a paste lifts the nuqta (ت-٣): five bundled frames
//! each way (src-tauri/icons/tray-motion/, from scripts/brand-geometry.mjs),
//! played at 60 fps by a timer that runs only while they play. Reduce Motion
//! is read from the system and followed: no motion, the picture at rest.

use std::cell::RefCell;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, NSObjectProtocol, Sel};
use objc2::{define_class, msg_send, sel, MainThreadOnly};
use objc2_app_kit::{
    NSApplication, NSControlStateValueOff, NSControlStateValueOn, NSEventMask,
    NSEventModifierFlags, NSEventType, NSImage, NSMenu, NSMenuItem, NSStatusBar, NSStatusItem,
    NSVariableStatusItemLength, NSWorkspace,
    NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification,
};
use objc2_foundation::{
    MainThreadMarker, NSData, NSPoint, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString, NSTimer,
};
use tauri::{AppHandle, Emitter, Manager};

use crate::i18n::{t, tf};
use crate::{commands, macos, panel, Pause};

static APP: OnceLock<AppHandle> = OnceLock::new();

/// The four things the glyph can say, worst first.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Glyph {
    Capturing,
    Paused,
    Off,
    Fault,
}

/// Which glyph wins. A loop that died outranks capture the user turned off,
/// which outranks a pause: each one hides the next from mattering.
pub fn glyph_for(stopped: bool, disabled: bool, paused: bool) -> Glyph {
    if stopped {
        Glyph::Fault
    } else if disabled {
        Glyph::Off
    } else if paused {
        Glyph::Paused
    } else {
        Glyph::Capturing
    }
}

/// The status sentence — one wording for the menu header, the tooltip, the
/// panel strip and Settings (Figma «STATES • One status system» 279:651).
pub fn status_text(glyph: Glyph, pause: &crate::PauseView) -> String {
    let key = match glyph {
        Glyph::Fault => "tray.status.fault",
        Glyph::Off => "tray.status.off",
        Glyph::Paused => match pause.kind {
            "skipNext" => "tray.status.skip_next",
            "timed" => match pause.minutes_left {
                Some(n) => return tf("tray.status.paused_minutes", &[("n", &n)]),
                None => "tray.status.paused",
            },
            "untilRestart" => "tray.status.paused_until_restart",
            _ => "tray.status.paused",
        },
        Glyph::Capturing => "tray.status.capturing",
    };
    t(key).into()
}

define_class!(
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "RaffStatusTarget"]
    struct StatusTarget;

    unsafe impl NSObjectProtocol for StatusTarget {}

    impl StatusTarget {
        #[unsafe(method(statusItemClicked:))]
        fn status_item_clicked(&self, _sender: Option<&AnyObject>) {
            let mtm = MainThreadMarker::from(self);
            let secondary = NSApplication::sharedApplication(mtm)
                .currentEvent()
                .is_some_and(|event| {
                    event.r#type() == NSEventType::RightMouseUp
                        || event.modifierFlags().contains(NSEventModifierFlags::Control)
                });
            if secondary {
                show_menu(mtm);
            } else if let Some(app) = APP.get() {
                crate::startup_trace::mark("TRAY_CLICK_RECEIVED");
                panel::toggle(app);
            }
        }

        #[unsafe(method(openPanel:))]
        fn open_panel(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                panel::show(app);
            }
        }

        #[unsafe(method(skipNextCopy:))]
        fn skip_next_copy(&self, _sender: Option<&AnyObject>) {
            set_pause(Pause::SkipNext);
        }

        #[unsafe(method(pauseFifteen:))]
        fn pause_fifteen(&self, _sender: Option<&AnyObject>) {
            set_pause(Pause::for_minutes(Some(15)));
        }

        #[unsafe(method(pauseHour:))]
        fn pause_hour(&self, _sender: Option<&AnyObject>) {
            set_pause(Pause::for_minutes(Some(60)));
        }

        #[unsafe(method(pauseUntilRestart:))]
        fn pause_until_restart(&self, _sender: Option<&AnyObject>) {
            set_pause(Pause::for_minutes(None));
        }

        #[unsafe(method(resumeCapture:))]
        fn resume_capture(&self, _sender: Option<&AnyObject>) {
            set_pause(Pause::Off);
        }

        /// «وضع العرض» (5.1): on, or off again.
        #[unsafe(method(togglePresentation:))]
        fn toggle_presentation(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                crate::presentation::toggle(app);
            }
        }

        #[unsafe(method(enableCapture:))]
        fn enable_capture(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                if let Err(err) = commands::set_capture_enabled(app, true) {
                    eprintln!("raff: enabling capture from the menu failed: {err}");
                }
            }
        }

        #[unsafe(method(restartApp:))]
        fn restart_app(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                if let Err(err) = crate::relaunch(app, false) {
                    eprintln!("raff: restart from the menu failed: {err}");
                }
            }
        }

        #[unsafe(method(grantAccessibility:))]
        fn grant_accessibility(&self, _sender: Option<&AnyObject>) {
            macos::ax_prompt();
            macos::open_accessibility_pane();
        }

        #[unsafe(method(openSettings:))]
        fn open_settings(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                commands::open_settings_window(app);
            }
        }

        #[unsafe(method(checkUpdates:))]
        fn check_updates(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                crate::updater::request_check_from_menu(app);
            }
        }

        #[unsafe(method(openReport:))]
        fn open_report(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                commands::open_report_window(app);
            }
        }

        #[unsafe(method(openAbout:))]
        fn open_about(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                commands::open_about_window(app);
            }
        }

        #[unsafe(method(quitApp:))]
        fn quit_app(&self, _sender: Option<&AnyObject>) {
            if let Some(app) = APP.get() {
                app.exit(0);
            }
        }

        /// One frame of a rack's motion (the animation timer).
        #[unsafe(method(glyphFrame:))]
        fn glyph_frame(&self, _timer: Option<&AnyObject>) {
            tick(MainThreadMarker::from(self));
        }

        /// The Accessibility display options changed: Reduce Motion may have.
        #[unsafe(method(displayOptionsChanged:))]
        fn display_options_changed(&self, _note: Option<&AnyObject>) {
            note_reduce_motion(MainThreadMarker::from(self));
        }

        /// «الصق من الرفّ ن» or «انسخ إلى الرفّ ن» (ت٩٤): the racks without a
        /// shortcut. The tag says which: n to paste, `COPY_TAG + n` to copy.
        /// The menu never activates رفّ, so the app the user was in is still
        /// in front.
        #[unsafe(method(rackItem:))]
        fn rack_item(&self, sender: Option<&AnyObject>) {
            let Some(item) = sender else { return };
            // SAFETY: the sender of this action is always one of our NSMenuItems.
            let tag: isize = unsafe { msg_send![item, tag] };
            if let Some((paste, n)) = rack_of_tag(tag) {
                crate::rack_session::start(paste, n, None);
            }
        }
    }
);

/// A rack item's tag: n to paste from rack n, `COPY_TAG + n` to copy to it.
const COPY_TAG: isize = 100;

/// A rack item's title: «الصق من الرفّ ن» or «انسخ إلى الرفّ ن».
fn rack_title(paste: bool, n: u8) -> String {
    rack_title_as(paste, &n.to_string())
}

/// The same for a rack called `label` (3.2): «الصق من الرفّ 2 · الردود».
fn rack_title_as(paste: bool, label: &str) -> String {
    let key = if paste {
        "tray.rack.paste"
    } else {
        "tray.rack.copy"
    };
    tf(key, &[("n", &label)])
}

/// A rack item's tag, as `rack_of_tag` reads it back.
fn rack_tag(paste: bool, n: u8) -> isize {
    if paste {
        isize::from(n)
    } else {
        COPY_TAG + isize::from(n)
    }
}

/// «الرفوف» as the settings have them: whether the submenu is hidden, and for
/// each rack there can be, whether it is shown and whether its paste is
/// enabled — a paste from an empty rack would only say so.
fn rack_rows(enabled: bool, count: u8, holds: &[bool]) -> (bool, Vec<(bool, bool)>) {
    let rows = (0..usize::from(crate::storage::MAX_RACKS))
        .map(|i| {
            (
                i < usize::from(count),
                holds.get(i).copied().unwrap_or(false),
            )
        })
        .collect();
    (!enabled, rows)
}

fn rack_of_tag(tag: isize) -> Option<(bool, u8)> {
    let (paste, n) = if tag > COPY_TAG {
        (false, tag - COPY_TAG)
    } else {
        (true, tag)
    };
    let n = u8::try_from(n).ok()?;
    (1..=crate::storage::MAX_RACKS)
        .contains(&n)
        .then_some((paste, n))
}

/// The items whose title, visibility or availability follow the state.
struct MenuItems {
    header: Retained<NSMenuItem>,
    enable_capture: Retained<NSMenuItem>,
    restart: Retained<NSMenuItem>,
    grant: Retained<NSMenuItem>,
    capture: Retained<NSMenuItem>,
    skip_next: Retained<NSMenuItem>,
    fifteen: Retained<NSMenuItem>,
    hour: Retained<NSMenuItem>,
    until_restart: Retained<NSMenuItem>,
    resume: Retained<NSMenuItem>,
    racks: Retained<NSMenuItem>,
    /// «وضع العرض» (5.1), checked while it is on.
    presentation: Retained<NSMenuItem>,
    /// «الصق من الرفّ ن» for every rack there can be, then «انسخ إلى الرفّ ن».
    rack_paste: Vec<Retained<NSMenuItem>>,
    rack_copy: Vec<Retained<NSMenuItem>>,
}

struct Native {
    item: Retained<NSStatusItem>,
    menu: Retained<NSMenu>,
    items: MenuItems,
    /// The items with a fixed title, each with its catalog key.
    titled: Vec<(Retained<NSMenuItem>, &'static str)>,
    rests: [Retained<NSImage>; 4],
    /// The frames between rest and peak of a copy and of a paste.
    copy: [Retained<NSImage>; FRAMES],
    paste: [Retained<NSImage>; FRAMES],
    shelf: RefCell<Shelf>,
    _capture_menu: Retained<NSMenu>,
    _racks_menu: Retained<NSMenu>,
    target: Retained<StatusTarget>,
}

impl Native {
    /// The bundled image of a picture.
    fn image(&self, picture: Picture) -> &NSImage {
        match picture {
            Picture::Rest(glyph) => &self.rests[rest_index(glyph)],
            Picture::Copy(k) => &self.copy[k - 1],
            Picture::Paste(k) => &self.paste[k - 1],
        }
    }
}

/// Where a state's image sits among the bundled four.
fn rest_index(glyph: Glyph) -> usize {
    match glyph {
        Glyph::Capturing => 0,
        Glyph::Paused => 1,
        Glyph::Off => 2,
        Glyph::Fault => 3,
    }
}

/// What a rack did, for the glyph (ت-٣): a copy stands the card up, a paste
/// lifts the nuqta. The number is the rack's; the glyph has one card for all.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Cue {
    Copy(u8),
    Paste(u8),
}

/// What the glyph shows: a state at rest, or frame k (1 to FRAMES, the peak
/// last) of a rack's motion.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Picture {
    Rest(Glyph),
    Copy(usize),
    Paste(usize),
}

/// Frames each way, between rest and peak (brand-geometry.mjs MOTION).
const FRAMES: usize = 5;
/// Up, hold and down, in ms (brand-geometry.mjs MOTION).
const COPY_MS: [f64; 3] = [140.0, 120.0, 240.0];
const PASTE_MS: [f64; 3] = [120.0, 80.0, 200.0];

/// How far into its motion a cue is at `ms`: 0 at rest, FRAMES at its peak;
/// None once it is over. Out quickly, back gently.
fn reach([up, hold, down]: [f64; 3], ms: f64) -> Option<usize> {
    let k = if ms < up {
        let t = ms / up;
        1.0 - (1.0 - t) * (1.0 - t)
    } else if ms < up + hold {
        1.0
    } else if ms < up + hold + down {
        let t = (ms - up - hold) / down;
        let eased = if t < 0.5 {
            2.0 * t * t
        } else {
            1.0 - (-2.0 * t + 2.0).powi(2) / 2.0
        };
        1.0 - eased
    } else {
        return None;
    };
    Some((k * FRAMES as f64).round() as usize)
}

/// The glyph on screen: its state, a rack's motion under way, and the picture
/// shown.
struct Shelf {
    glyph: Glyph,
    motion: Option<(Cue, Instant)>,
    shown: Option<Picture>,
    timer: Option<Retained<NSTimer>>,
    reduce_motion: bool,
}

/// What a frame of the loop decided: the picture for now, whether it differs
/// from the one on screen, and whether the glyph has come to rest.
struct Frame {
    picture: Picture,
    changed: bool,
    still: bool,
}

impl Shelf {
    /// At rest in `glyph`, as shown at launch.
    fn new(glyph: Glyph, reduce_motion: bool) -> Shelf {
        Shelf {
            glyph,
            motion: None,
            shown: Some(Picture::Rest(glyph)),
            timer: None,
            reduce_motion,
        }
    }

    /// A new state: shown at once, and a motion under way is dropped.
    fn set_glyph(&mut self, glyph: Glyph) {
        self.glyph = glyph;
        self.motion = None;
    }

    /// Starts a rack's motion; false when none plays (Reduce Motion, or a
    /// state other than capturing, whose corner the motion would not keep).
    fn start(&mut self, cue: Cue, now: Instant) -> bool {
        if self.reduce_motion || self.glyph != Glyph::Capturing {
            return false;
        }
        self.motion = Some((cue, now));
        true
    }

    /// The frame at `now`. The motion is dropped once it has ended, so the
    /// next frame finds the glyph still and the timer can stop.
    fn advance(&mut self, now: Instant) -> Frame {
        let rest = Picture::Rest(self.glyph);
        let picture = match self.motion {
            Some((cue, since)) => {
                let ms = now.saturating_duration_since(since).as_secs_f64() * 1000.0;
                let (lengths, at): ([f64; 3], fn(usize) -> Picture) = match cue {
                    Cue::Copy(_) => (COPY_MS, Picture::Copy),
                    Cue::Paste(_) => (PASTE_MS, Picture::Paste),
                };
                match reach(lengths, ms) {
                    Some(0) => rest,
                    Some(k) => at(k),
                    None => {
                        self.motion = None;
                        rest
                    }
                }
            }
            None => rest,
        };
        let changed = self.shown != Some(picture);
        self.shown = Some(picture);
        Frame {
            picture,
            changed,
            still: self.motion.is_none(),
        }
    }

    /// Reduce Motion changed. Turned on mid-motion, the glyph goes straight
    /// back to rest; true when that needs drawing.
    fn set_reduce_motion(&mut self, on: bool) -> bool {
        self.reduce_motion = on;
        on && self.motion.take().is_some()
    }
}

/// Frames a second while a motion plays.
const FPS: f64 = 60.0;

/// Applies a pause and lets the icon show it. The state lives in `AppState`,
/// never in the saved settings: it must not outlive the session.
fn set_pause(next: Pause) {
    let Some(app) = APP.get() else { return };
    let state = app.state::<crate::AppState>();
    *crate::lock_pause(&state.pause) = next;
    sync_paused();
    let _ = app.emit("raff://changed", ());
    if let Pause::Until(Some(until)) = next {
        end_when_elapsed(until);
    }
}

/// How often a waiting pause looks at the clock again. `thread::sleep` does
/// not count time the Mac spends asleep any more than `Instant` does, so one
/// long sleep would end the pause only after its whole length *awake*; short
/// steps bring the icon back at most this long after the lid opens.
const PAUSE_RECHECK: std::time::Duration = std::time::Duration::from_secs(30);

/// A timed pause ends on its own: without this the icon and the panel would
/// keep saying «موقوف» until the next copy happened to clear it. Only that
/// exact pause is ended — a newer one, or a resume, leaves nothing to do.
fn end_when_elapsed(until: std::time::SystemTime) {
    std::thread::spawn(move || {
        loop {
            let left = crate::pause_left(until);
            if left.is_zero() {
                break;
            }
            std::thread::sleep(left.min(PAUSE_RECHECK));
        }
        let Some(app) = APP.get() else { return };
        let state = app.state::<crate::AppState>();
        let ended = {
            let mut pause = crate::lock_pause(&state.pause);
            let ended = *pause == Pause::Until(Some(until));
            if ended {
                *pause = Pause::Off;
            }
            ended
        };
        if ended {
            sync_paused();
            let _ = app.emit("raff://changed", ());
        }
    });
}

/// Resumes capture from anywhere (the panel strip, Settings, the menu).
pub fn resume_capture() {
    set_pause(Pause::Off);
}

thread_local! {
    // Lives for the whole process on the main thread; AppKit objects are not Send.
    static NATIVE: std::cell::OnceCell<Native> = const { std::cell::OnceCell::new() };
}

/// The glyph's size in points; its images are drawn at 2×.
const GLYPH: NSSize = NSSize::new(18.0, 18.0);

fn template(mtm: MainThreadMarker, bytes: &'static [u8]) -> Retained<NSImage> {
    let data = NSData::with_bytes(bytes);
    let image = NSImage::initWithData(mtm.alloc(), &data).expect("bundled tray glyph decodes");
    image.setTemplate(true);
    image.setSize(GLYPH);
    image
}

fn reduce_motion() -> bool {
    NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
}

pub fn create(app: &AppHandle) -> tauri::Result<()> {
    let Some(mtm) = MainThreadMarker::new() else {
        return Ok(());
    };
    if APP.set(app.clone()).is_err() {
        return Ok(()); // exactly one status item per process
    }

    let target: Retained<StatusTarget> = unsafe { msg_send![mtm.alloc::<StatusTarget>(), init] };
    let item = NSStatusBar::systemStatusBar().statusItemWithLength(NSVariableStatusItemLength);
    let rests = [
        template(mtm, include_bytes!("../icons/tray.png")),
        template(mtm, include_bytes!("../icons/tray-paused.png")),
        template(mtm, include_bytes!("../icons/tray-off.png")),
        template(mtm, include_bytes!("../icons/tray-fault.png")),
    ];
    let copy = [
        template(mtm, include_bytes!("../icons/tray-motion/copy-1.png")),
        template(mtm, include_bytes!("../icons/tray-motion/copy-2.png")),
        template(mtm, include_bytes!("../icons/tray-motion/copy-3.png")),
        template(mtm, include_bytes!("../icons/tray-motion/copy-4.png")),
        template(mtm, include_bytes!("../icons/tray-motion/copy-5.png")),
    ];
    let paste = [
        template(mtm, include_bytes!("../icons/tray-motion/paste-1.png")),
        template(mtm, include_bytes!("../icons/tray-motion/paste-2.png")),
        template(mtm, include_bytes!("../icons/tray-motion/paste-3.png")),
        template(mtm, include_bytes!("../icons/tray-motion/paste-4.png")),
        template(mtm, include_bytes!("../icons/tray-motion/paste-5.png")),
    ];
    // The state known at launch is the one shown first.
    let glyph = current_glyph();

    // Reduce Motion is read now and followed from here on.
    // SAFETY: the observer is the status target, which lives for the whole
    // process; the notification name is AppKit's constant.
    unsafe {
        NSWorkspace::sharedWorkspace()
            .notificationCenter()
            .addObserver_selector_name_object(
                &target,
                sel!(displayOptionsChanged:),
                Some(NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification),
                None,
            );
    }

    if let Some(button) = item.button(mtm) {
        button.setImage(Some(&rests[rest_index(glyph)]));
        button.setToolTip(Some(&NSString::from_str(t("app.name"))));
        unsafe {
            button.setTarget(Some(&target));
            button.setAction(Some(sel!(statusItemClicked:)));
        }
        button.sendActionOn(NSEventMask::LeftMouseUp | NSEventMask::RightMouseUp);
    }

    let new_item = |title: &str, action: Option<Sel>, key: &str| {
        let item = unsafe {
            NSMenuItem::initWithTitle_action_keyEquivalent(
                mtm.alloc(),
                &NSString::from_str(title),
                action,
                &NSString::from_str(key),
            )
        };
        if action.is_some() {
            unsafe { item.setTarget(Some(&target)) };
        }
        item
    };

    // An item whose title is fixed: named by its catalog key, and kept to
    // be worded again when the language changes (`relocalize`).
    let titled = RefCell::new(Vec::new());
    let fixed = |key: &'static str, action: Option<Sel>, shortcut: &str| {
        let item = new_item(t(key), action, shortcut);
        titled.borrow_mut().push((item.clone(), key));
        item
    };

    // Pausing lives one level down: four choices and the way back.
    let capture_menu = NSMenu::new(mtm);
    capture_menu.setAutoenablesItems(false);
    let skip_next = fixed("tray.menu.skip_next", Some(sel!(skipNextCopy:)), "");
    let fifteen = fixed("tray.menu.pause_15", Some(sel!(pauseFifteen:)), "");
    let hour = fixed("tray.menu.pause_hour", Some(sel!(pauseHour:)), "");
    let until_restart = fixed(
        "tray.menu.pause_until_restart",
        Some(sel!(pauseUntilRestart:)),
        "",
    );
    let resume = fixed("tray.menu.resume", Some(sel!(resumeCapture:)), "");
    for entry in [&skip_next, &fifteen, &hour, &until_restart] {
        capture_menu.addItem(entry);
    }
    capture_menu.addItem(&NSMenuItem::separatorItem(mtm));
    capture_menu.addItem(&resume);

    // «الرفوف» (ت٩٤): every rack, without its shortcut. Racks past the count
    // are hidden when the menu opens.
    let racks_menu = NSMenu::new(mtm);
    racks_menu.setAutoenablesItems(false);
    let rack_item = |title: String, tag: isize| {
        let item = new_item(&title, Some(sel!(rackItem:)), "");
        item.setTag(tag);
        racks_menu.addItem(&item);
        item
    };
    let rack_paste: Vec<_> = (1..=crate::storage::MAX_RACKS)
        .map(|n| rack_item(rack_title(true, n), rack_tag(true, n)))
        .collect();
    racks_menu.addItem(&NSMenuItem::separatorItem(mtm));
    let rack_copy: Vec<_> = (1..=crate::storage::MAX_RACKS)
        .map(|n| rack_item(rack_title(false, n), rack_tag(false, n)))
        .collect();
    let racks = fixed("tray.menu.racks", None, "");
    racks.setSubmenu(Some(&racks_menu));

    let presentation = fixed("presentation.menu", Some(sel!(togglePresentation:)), "");

    let menu = NSMenu::new(mtm);
    menu.setAutoenablesItems(false);
    // A line that says what رفّ is doing right now; it is not a command.
    let header = new_item(
        &status_text(Glyph::Capturing, &Default::default()),
        None,
        "",
    );
    header.setEnabled(false);
    let enable_capture = fixed("tray.menu.enable_capture", Some(sel!(enableCapture:)), "");
    let restart = fixed("tray.menu.restart", Some(sel!(restartApp:)), "");
    let grant = fixed(
        "tray.menu.enable_auto_paste",
        Some(sel!(grantAccessibility:)),
        "",
    );
    let capture = fixed("tray.menu.capture", None, "");
    capture.setSubmenu(Some(&capture_menu));

    menu.addItem(&header);
    menu.addItem(&enable_capture);
    menu.addItem(&restart);
    menu.addItem(&grant);
    menu.addItem(&NSMenuItem::separatorItem(mtm));
    menu.addItem(&fixed("tray.menu.open", Some(sel!(openPanel:)), ""));
    menu.addItem(&NSMenuItem::separatorItem(mtm));
    menu.addItem(&capture);
    menu.addItem(&racks);
    menu.addItem(&presentation);
    menu.addItem(&NSMenuItem::separatorItem(mtm));
    menu.addItem(&fixed("tray.menu.settings", Some(sel!(openSettings:)), ","));
    menu.addItem(&fixed(
        "tray.menu.check_updates",
        Some(sel!(checkUpdates:)),
        "",
    ));
    menu.addItem(&fixed("tray.menu.report", Some(sel!(openReport:)), ""));
    menu.addItem(&fixed("tray.menu.about", Some(sel!(openAbout:)), ""));
    menu.addItem(&NSMenuItem::separatorItem(mtm));
    menu.addItem(&fixed("tray.menu.quit", Some(sel!(quitApp:)), "q"));

    NATIVE.with(|cell| {
        let _ = cell.set(Native {
            item,
            menu,
            items: MenuItems {
                header,
                enable_capture,
                restart,
                grant,
                capture,
                skip_next,
                fifteen,
                hour,
                until_restart,
                resume,
                racks,
                presentation,
                rack_paste,
                rack_copy,
            },
            titled: titled.take(),
            rests,
            copy,
            paste,
            shelf: RefCell::new(Shelf::new(glyph, reduce_motion())),
            _capture_menu: capture_menu,
            _racks_menu: racks_menu,
            target,
        });
    });
    Ok(())
}

static CAPTURE_STOPPED: AtomicBool = AtomicBool::new(false);
static CAPTURE_DISABLED: AtomicBool = AtomicBool::new(false);
static PAUSED: AtomicBool = AtomicBool::new(false);
static PERMISSION_MISSING: AtomicBool = AtomicBool::new(false);
static PASTE_PERMISSION_NEEDED: AtomicBool = AtomicBool::new(false);

/// «يحتاج إذن اللصق» (ت٩٥): macOS asks before every read رفّ makes, or
/// refuses them, so nothing copied is kept. The tooltip says so in place of
/// «رفّ يحفظ ما تنسخه», which would no longer be true.
pub fn note_paste_permission(needed: bool) {
    if PASTE_PERMISSION_NEEDED.swap(needed, Ordering::SeqCst) != needed {
        apply_quiet_state();
    }
}

/// The tooltip: the status sentence — or, while capturing, the paste
/// permission when macOS withholds it — then what a missing Accessibility
/// permission costs.
fn tooltip_for(
    glyph: Glyph,
    pause: &crate::PauseView,
    paste_permission_needed: bool,
    accessibility_missing: bool,
    racks_on: bool,
) -> String {
    let mut tooltip = if paste_permission_needed && glyph == Glyph::Capturing {
        t("tray.tooltip.paste_permission").to_string()
    } else {
        tf(
            "tray.tooltip.status",
            &[("status", &status_text(glyph, pause))],
        )
    };
    if accessibility_missing {
        tooltip.push_str(t(if racks_on {
            "tray.tooltip.auto_paste_and_racks_off"
        } else {
            "tray.tooltip.auto_paste_off"
        }));
    }
    tooltip
}

/// «التجميع أثناء النسخ» (06, 4.1): the count beside the icon while a
/// collection is under way, so it is seen from any app; gone when it ends.
/// In 123 digits, as every number رفّ writes.
pub fn note_collecting(count: Option<usize>) {
    macos::dispatch_to_main(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        NATIVE.with(|cell| {
            let Some(native) = cell.get() else { return };
            let Some(button) = native.item.button(mtm) else {
                return;
            };
            button.setTitle(&NSString::from_str(&collecting_title(count)));
        });
    });
}

/// The words beside the icon: a thin space, then the count.
fn collecting_title(count: Option<usize>) -> String {
    count.map_or_else(String::new, |n| format!("\u{2009}{n}"))
}

/// The language changed (`i18n::language_changed`): every title, the header
/// and the tooltip are worded again. The menu keeps its items.
pub fn relocalize() {
    macos::dispatch_to_main(|| {
        NATIVE.with(|cell| {
            let Some(native) = cell.get() else { return };
            for (item, key) in &native.titled {
                item.setTitle(&NSString::from_str(t(key)));
            }
            let items = &native.items;
            for (n, (paste, copy)) in
                (1..=crate::storage::MAX_RACKS).zip(items.rack_paste.iter().zip(&items.rack_copy))
            {
                paste.setTitle(&NSString::from_str(&rack_title(true, n)));
                copy.setTitle(&NSString::from_str(&rack_title(false, n)));
            }
            refresh_menu(items);
        });
        apply_quiet_state();
    });
}

/// «الرفوف» on, as the settings last said. Kept here, not read from the
/// store: the tooltip is rebuilt from inside commands that hold it.
static RACKS_ON: AtomicBool = AtomicBool::new(false);

fn racks_on() -> bool {
    RACKS_ON.load(Ordering::SeqCst)
}

/// The racks were turned on or off: the tooltip names them with what a
/// missing Accessibility permission costs.
pub fn note_racks_enabled(on: bool) {
    if RACKS_ON.swap(on, Ordering::SeqCst) != on {
        apply_quiet_state();
    }
}

/// The capture loop gave up and will not come back this session.
pub fn note_capture_stopped() {
    if !CAPTURE_STOPPED.swap(true, Ordering::SeqCst) {
        apply_quiet_state();
    }
}

/// The capture setting: the user's own «off» is a state the icon shows.
pub fn note_capture_enabled(enabled: bool) {
    if CAPTURE_DISABLED.swap(!enabled, Ordering::SeqCst) == enabled {
        apply_quiet_state();
    }
}

/// Capture is being held off on purpose, or is not any more — read from the
/// pause itself, so a newer pause set a moment earlier is never overwritten
/// by a stale answer.
pub fn sync_paused() {
    let paused = current_pause().kind != "off";
    if PAUSED.swap(paused, Ordering::SeqCst) != paused {
        apply_quiet_state();
    }
}

/// The current Accessibility answer. It changes the tooltip and the menu,
/// never the glyph.
pub fn note_permission(trusted: bool) {
    if PERMISSION_MISSING.swap(!trusted, Ordering::SeqCst) == trusted {
        apply_quiet_state();
    }
}

fn current_glyph() -> Glyph {
    glyph_for(
        CAPTURE_STOPPED.load(Ordering::SeqCst),
        CAPTURE_DISABLED.load(Ordering::SeqCst),
        PAUSED.load(Ordering::SeqCst),
    )
}

fn current_pause() -> crate::PauseView {
    APP.get()
        .map(|app| {
            let state = app.state::<crate::AppState>();
            let pause = *crate::lock_pause(&state.pause);
            pause.view()
        })
        .unwrap_or_default()
}

/// Reflects the worst standing condition in the menu bar.
fn apply_quiet_state() {
    let glyph = current_glyph();
    // The tooltip is written on state changes only, so it carries no count
    // that would go stale; the menu header is rebuilt on every open.
    let pause = crate::PauseView {
        minutes_left: None,
        ..current_pause()
    };
    let tooltip = tooltip_for(
        glyph,
        &pause,
        PASTE_PERMISSION_NEEDED.load(Ordering::SeqCst),
        PERMISSION_MISSING.load(Ordering::SeqCst),
        racks_on(),
    );
    macos::dispatch_to_main(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        NATIVE.with(|cell| {
            let Some(native) = cell.get() else { return };
            let Some(button) = native.item.button(mtm) else {
                return;
            };
            button.setAlphaValue(1.0);
            button.setToolTip(Some(&NSString::from_str(&tooltip)));
            // Only a change of state redraws; the tooltip alone (the
            // permission) leaves the glyph as it is.
            let changed = {
                let mut shelf = native.shelf.borrow_mut();
                let was = shelf.glyph;
                shelf.set_glyph(glyph);
                was != glyph
            };
            if changed {
                draw(native, mtm);
            }
        });
    });
}

/// Plays a rack's motion, if one may play now.
fn start(native: &Native, mtm: MainThreadMarker, cue: Cue) {
    if native.shelf.borrow_mut().start(cue, Instant::now()) {
        ensure_timer(native);
        draw(native, mtm);
    }
}

/// The frame timer, in the common modes so the motion keeps playing while
/// the menu is open. One at most; it stops when the motion ends.
fn ensure_timer(native: &Native) {
    let mut shelf = native.shelf.borrow_mut();
    if shelf.timer.is_some() {
        return;
    }
    // SAFETY: the target implements `glyphFrame:` and lives for the whole
    // process; the timer is invalidated when the motion ends.
    let timer = unsafe {
        NSTimer::timerWithTimeInterval_target_selector_userInfo_repeats(
            1.0 / FPS,
            &native.target,
            sel!(glyphFrame:),
            None,
            true,
        )
    };
    // Frames are timed from `Instant`, so nothing drifts; no tolerance keeps
    // a short motion from being coalesced into fewer frames.
    timer.setTolerance(0.0);
    // SAFETY: the main run loop, and Foundation's constant mode.
    unsafe { NSRunLoop::mainRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes) };
    shelf.timer = Some(timer);
}

fn tick(mtm: MainThreadMarker) {
    NATIVE.with(|cell| {
        if let Some(native) = cell.get() {
            draw(native, mtm);
        }
    });
}

/// Shows the picture for now, if it differs from the one on screen, and
/// stops the timer once the glyph is still.
fn draw(native: &Native, mtm: MainThreadMarker) {
    let Frame {
        picture,
        changed,
        still,
    } = native.shelf.borrow_mut().advance(Instant::now());
    if changed {
        if let Some(button) = native.item.button(mtm) {
            button.setImage(Some(native.image(picture)));
        }
    }
    if still {
        if let Some(timer) = native.shelf.borrow_mut().timer.take() {
            timer.invalidate();
        }
    }
}

/// Reduce Motion changed. Turned on mid-motion, the glyph goes straight back
/// to rest.
fn note_reduce_motion(_mtm: MainThreadMarker) {
    let reduce = reduce_motion();
    NATIVE.with(|cell| {
        let Some(native) = cell.get() else { return };
        if native.shelf.borrow_mut().set_reduce_motion(reduce) {
            draw(native, _mtm);
        }
    });
}

/// Brings titles, visibility and availability up to date before the menu
/// opens. Items that cannot work right now are disabled, not hidden, so the
/// menu's shape stays the same; the state-specific remedies appear only when
/// they apply.
fn refresh_menu(items: &MenuItems) {
    let glyph = current_glyph();
    let pause = current_pause();
    items
        .header
        .setTitle(&NSString::from_str(&status_text(glyph, &pause)));
    items.enable_capture.setHidden(glyph != Glyph::Off);
    items.restart.setHidden(glyph != Glyph::Fault);
    items
        .grant
        .setHidden(!PERMISSION_MISSING.load(Ordering::SeqCst));
    let can_pause = matches!(glyph, Glyph::Capturing | Glyph::Paused);
    items.capture.setEnabled(can_pause);
    // A timed pause's length is not kept, only its end: the header says how
    // long is left, and only the two open-ended choices carry a checkmark.
    for (entry, kind) in [
        (&items.skip_next, "skipNext"),
        (&items.fifteen, ""),
        (&items.hour, ""),
        (&items.until_restart, "untilRestart"),
    ] {
        entry.setEnabled(can_pause);
        let on = !kind.is_empty() && pause.kind == kind;
        entry.setState(if on {
            NSControlStateValueOn
        } else {
            NSControlStateValueOff
        });
    }
    items.resume.setEnabled(glyph == Glyph::Paused);
    items
        .presentation
        .setState(if crate::presentation::active() {
            NSControlStateValueOn
        } else {
            NSControlStateValueOff
        });
    refresh_racks(items);
}

/// «الرفوف» as the settings have them: hidden when off, the racks in use
/// shown, and a paste from an empty one disabled — it would only say so.
fn refresh_racks(items: &MenuItems) {
    let (enabled, count, holds, labels) = APP
        .get()
        .map(|app| {
            let state = app.state::<crate::AppState>();
            let (enabled, count) = {
                let store = crate::lock_store(&state.store);
                (store.settings.racks.enabled, store.settings.racks.count)
            };
            let holds: Vec<bool> = (1..=crate::storage::MAX_RACKS)
                .map(|n| state.racks.holds(n))
                .collect();
            // Each rack by its name too (3.2): renamed, the menu follows.
            // While presenting (5.1) a rack is its number: its name is the
            // user's own words.
            let presenting = crate::presentation::active();
            let labels: Vec<String> = (1..=crate::storage::MAX_RACKS)
                .map(|n| {
                    if presenting {
                        n.to_string()
                    } else {
                        state.racks.label(n)
                    }
                })
                .collect();
            (enabled, count, holds, labels)
        })
        .unwrap_or((false, 0, Vec::new(), Vec::new()));
    let (hidden, rows) = rack_rows(enabled, count, &holds);
    items.racks.setHidden(hidden);
    for (i, ((paste, copy), (shown, holds))) in items
        .rack_paste
        .iter()
        .zip(&items.rack_copy)
        .zip(rows)
        .enumerate()
    {
        if let Some(label) = labels.get(i) {
            set_title_if(paste, &rack_title_as(true, label));
            set_title_if(copy, &rack_title_as(false, label));
        }
        paste.setHidden(!shown);
        copy.setHidden(!shown);
        paste.setEnabled(holds);
        copy.setEnabled(true);
    }
}

/// A menu item's title, written only when it changed.
fn set_title_if(item: &NSMenuItem, title: &str) {
    if item.title().to_string() != title {
        item.setTitle(&NSString::from_str(title));
    }
}

/// A rack's motion in the glyph (ت-٣): a copy stands the card up, a paste
/// lifts the nuqta. From any thread; drawn on the main one.
pub fn rack_cue(cue: Cue) {
    macos::dispatch_to_main(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        NATIVE.with(|cell| {
            if let Some(native) = cell.get() {
                start(native, mtm, cue);
            }
        });
    });
}

/// Presentation mode turned (5.1): the menu's mark and rack names follow.
pub fn note_presentation() {
    macos::dispatch_to_main(|| {
        NATIVE.with(|cell| {
            if let Some(native) = cell.get() {
                refresh_menu(&native.items);
            }
        });
    });
}

/// The glyph's place on screen (points, bottom-left origin), where the racks'
/// HUD goes under it. Main thread.
pub fn anchor() -> Option<objc2_foundation::NSRect> {
    let mtm = MainThreadMarker::new()?;
    NATIVE.with(|cell| {
        let native = cell.get()?;
        let button = native.item.button(mtm)?;
        Some(button.window()?.frame())
    })
}

fn show_menu(mtm: MainThreadMarker) {
    NATIVE.with(|cell| {
        let Some(native) = cell.get() else { return };
        let Some(button) = native.item.button(mtm) else {
            return;
        };
        // Close the panel first so the menu never stacks over it.
        if let Some(app) = APP.get() {
            panel::hide(app);
            // Fresh permission answer, so the grant item is never stale.
            note_permission(macos::ax_trusted());
        }
        refresh_menu(&native.items);
        let height = button.bounds().size.height;
        let below = if button.isFlipped() {
            height + 6.0
        } else {
            -6.0
        };
        button.highlight(true);
        native.menu.popUpMenuPositioningItem_atLocation_inView(
            None,
            NSPoint::new(0.0, below),
            Some(&button),
        );
        button.highlight(false);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RA-022: «الرفوف» in the menu (ت٩٤(١)) is the way to the racks for
    /// whoever cannot use their shortcuts — VoiceOver users first. Each item
    /// says which rack, and its tag brings back that rack and that action.
    #[test]
    fn the_racks_menu_names_each_rack_and_its_tag_finds_it_again() {
        assert_eq!(rack_title(true, 1), "الصق من الرفّ 1");
        assert_eq!(rack_title(false, 9), "انسخ إلى الرفّ 9");
        for n in 1..=crate::storage::MAX_RACKS {
            for paste in [true, false] {
                assert_eq!(
                    rack_of_tag(rack_tag(paste, n)),
                    Some((paste, n)),
                    "{paste} {n}"
                );
            }
        }
        for tag in [-1, 0, 10, COPY_TAG, COPY_TAG + 10, 1000] {
            assert_eq!(rack_of_tag(tag), None, "{tag}");
        }
    }

    /// RA-022: off, «الرفوف» is gone; on, the racks in use are there, and a
    /// paste from an empty one is greyed — it would only say so.
    #[test]
    fn the_racks_menu_shows_the_racks_in_use_and_greys_an_empty_paste() {
        assert!(rack_rows(false, 3, &[true; 9]).0, "hidden while off");
        let (hidden, rows) = rack_rows(
            true,
            3,
            &[true, false, true, true, false, false, false, false, false],
        );
        assert!(!hidden);
        assert_eq!(rows.len(), usize::from(crate::storage::MAX_RACKS));
        assert_eq!(
            &rows[..4],
            &[(true, true), (true, false), (true, true), (false, true)]
        );
        let (_, none_read) = rack_rows(true, 2, &[]);
        assert_eq!(
            &none_read[..2],
            &[(true, false), (true, false)],
            "nothing known: no paste"
        );
    }

    /// RA-022: the tooltip says «يحتاج إذن اللصق» while capture is meant to
    /// run, and what a missing Accessibility permission costs — the racks
    /// too while they are on.
    #[test]
    fn the_tooltip_says_the_paste_permission_and_what_accessibility_costs() {
        let none = crate::PauseView::default();
        assert_eq!(
            tooltip_for(Glyph::Capturing, &none, true, false, true),
            "رفّ — يحتاج إذن اللصق"
        );
        assert_eq!(
            tooltip_for(Glyph::Off, &none, true, false, true),
            format!("رفّ — {}", status_text(Glyph::Off, &none)),
            "capture off says so, not the permission"
        );
        assert_eq!(
            tooltip_for(Glyph::Capturing, &none, false, true, true),
            format!(
                "رفّ — {} · اللصق التلقائي والرفوف معطّلة",
                status_text(Glyph::Capturing, &none)
            )
        );
        assert!(tooltip_for(Glyph::Capturing, &none, false, true, false)
            .ends_with(" · اللصق التلقائي معطّل"));
        assert!(!tooltip_for(Glyph::Capturing, &none, false, false, true).contains('·'));
    }

    #[test]
    fn a_failed_loop_outranks_everything() {
        assert_eq!(glyph_for(true, true, true), Glyph::Fault);
        assert_eq!(glyph_for(true, false, false), Glyph::Fault);
    }

    #[test]
    fn capture_the_user_turned_off_is_shown_and_outranks_a_pause() {
        assert_eq!(glyph_for(false, true, false), Glyph::Off);
        assert_eq!(glyph_for(false, true, true), Glyph::Off);
    }

    #[test]
    fn a_pause_is_its_own_shape() {
        assert_eq!(glyph_for(false, false, true), Glyph::Paused);
        assert_eq!(glyph_for(false, false, false), Glyph::Capturing);
    }

    #[test]
    fn the_status_sentence_names_the_state_without_mentioning_the_permission() {
        let none = crate::PauseView::default();
        assert_eq!(status_text(Glyph::Capturing, &none), "رفّ يحفظ ما تنسخه");
        assert_eq!(status_text(Glyph::Off, &none), "الالتقاط معطّل من الإعدادات");
        assert!(status_text(Glyph::Fault, &none).contains("أعد تشغيل رفّ"));
        let timed = crate::PauseView {
            kind: "timed",
            minutes_left: Some(12),
            ..Default::default()
        };
        assert_eq!(
            status_text(Glyph::Paused, &timed),
            "الالتقاط موقوف — يُستأنف بعد 12 د"
        );
        for glyph in [Glyph::Capturing, Glyph::Paused, Glyph::Off, Glyph::Fault] {
            assert!(!status_text(glyph, &timed).contains("اللصق"), "{glyph:?}");
        }
    }

    use std::time::Duration;

    /// The frame loop, without AppKit: a copy plays to its peak and back in
    /// its approved length, then the glyph is still and stays so.
    #[test]
    fn a_copy_stands_the_card_up_and_comes_back_to_rest() {
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut shelf = Shelf::new(Glyph::Capturing, false);
        let idle = shelf.advance(t0);
        assert!(idle.still && !idle.changed, "at rest nothing is drawn");

        assert!(shelf.start(Cue::Copy(2), t0));
        let rising = shelf.advance(at(60));
        assert!(!rising.still && rising.changed);
        assert!(matches!(rising.picture, Picture::Copy(k) if k > 0 && k < FRAMES));
        assert_eq!(
            shelf.advance(at(200)).picture,
            Picture::Copy(FRAMES),
            "held at its peak"
        );
        let end = shelf.advance(at(500));
        assert!(end.still && end.picture == Picture::Rest(Glyph::Capturing));
        let after = shelf.advance(at(1000));
        assert!(after.still && !after.changed);
    }

    #[test]
    fn a_paste_lifts_the_nuqta_for_its_own_length() {
        let t0 = Instant::now();
        let mut shelf = Shelf::new(Glyph::Capturing, false);
        assert!(shelf.start(Cue::Paste(1), t0));
        assert_eq!(
            shelf.advance(t0 + Duration::from_millis(150)).picture,
            Picture::Paste(FRAMES)
        );
        assert!(shelf.advance(t0 + Duration::from_millis(400)).still);
    }

    #[test]
    fn no_motion_outside_capture_or_under_reduce_motion() {
        let t0 = Instant::now();
        let mut paused = Shelf::new(Glyph::Paused, false);
        assert!(
            !paused.start(Cue::Copy(1), t0),
            "the pause keeps its corner"
        );
        assert_eq!(paused.advance(t0).picture, Picture::Rest(Glyph::Paused));
        let mut calm = Shelf::new(Glyph::Capturing, true);
        assert!(!calm.start(Cue::Copy(1), t0));
    }

    #[test]
    fn a_state_change_or_reduce_motion_ends_a_motion_at_once() {
        let t0 = Instant::now();
        let mut shelf = Shelf::new(Glyph::Capturing, false);
        shelf.start(Cue::Copy(1), t0);
        shelf.advance(t0 + Duration::from_millis(100));
        shelf.set_glyph(Glyph::Off);
        let now = shelf.advance(t0 + Duration::from_millis(110));
        assert!(now.still && now.changed && now.picture == Picture::Rest(Glyph::Off));

        let mut shelf = Shelf::new(Glyph::Capturing, false);
        shelf.start(Cue::Paste(3), t0);
        shelf.advance(t0 + Duration::from_millis(100));
        assert!(
            shelf.set_reduce_motion(true),
            "mid-motion: straight back to rest"
        );
        let now = shelf.advance(t0 + Duration::from_millis(100));
        assert!(now.still && now.picture == Picture::Rest(Glyph::Capturing));
        assert!(!shelf.set_reduce_motion(true), "at rest: nothing to redraw");
    }

    #[test]
    fn every_state_and_frame_is_a_bundled_36_px_template_of_its_own() {
        let images = [
            &include_bytes!("../icons/tray.png")[..],
            &include_bytes!("../icons/tray-paused.png")[..],
            &include_bytes!("../icons/tray-off.png")[..],
            &include_bytes!("../icons/tray-fault.png")[..],
            &include_bytes!("../icons/tray-motion/copy-1.png")[..],
            &include_bytes!("../icons/tray-motion/copy-5.png")[..],
            &include_bytes!("../icons/tray-motion/paste-1.png")[..],
            &include_bytes!("../icons/tray-motion/paste-5.png")[..],
        ];
        let mut seen = std::collections::HashSet::new();
        for bytes in images {
            assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
            // 36×36 @2x of the 18×18 pt template.
            assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), 36);
            assert_eq!(u32::from_be_bytes(bytes[20..24].try_into().unwrap()), 36);
            assert!(seen.insert(bytes), "each picture is its own");
        }
    }

    #[test]
    fn the_motion_reaches_every_frame_and_ends() {
        let frames: std::collections::BTreeSet<usize> = (0..520)
            .filter_map(|ms| reach(COPY_MS, f64::from(ms)))
            .collect();
        assert_eq!(frames, (0..=FRAMES).collect());
        assert_eq!(reach(COPY_MS, 500.0), None);
        assert_eq!(reach(PASTE_MS, 400.0), None);
    }
}
