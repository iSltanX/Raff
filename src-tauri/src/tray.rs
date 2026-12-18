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
//! «الطائر الحائم», 20 × 16 pt (canvas «الطائر الحائم»): the shadda of «المدّ»,
//! the copy mark, hovering over a plank while capturing; landed while paused;
//! landed, faded and slashed while turned off — the slash says it, not the
//! fade alone, because macOS already dims status items on inactive displays;
//! landed askew with «!» when the capture loop has failed. A missing
//! Accessibility permission does not touch the glyph: it never stops saving,
//! and the icon must not say so.
//!
//! Between states the bird moves (pause 280 ms, resume 360, off and fault
//! 580): every frame is drawn at run time from bird.rs at 60 fps (ت٩٧), so a
//! change that interrupts another starts from the pose on screen. Nothing
//! loops: the timer runs only while the bird moves. Reduce Motion is read
//! from the system and followed, and changes the pose at once. The four
//! bundled images are the resting states, drawn by the same geometry
//! (scripts/bird-geometry.mjs), shown if CoreGraphics ever refuses a frame.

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

use crate::bird::{plan, render_image, Cue, Mode, Pose, Timeline};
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

/// The bird's resting pose for each state.
pub fn mode_for(glyph: Glyph) -> Mode {
    match glyph {
        Glyph::Capturing => Mode::Run,
        Glyph::Paused => Mode::Paused,
        Glyph::Off => Mode::Off,
        Glyph::Fault => Mode::Fault,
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

        /// One frame of the bird's motion (the animation timer).
        #[unsafe(method(birdFrame:))]
        fn bird_frame(&self, _timer: Option<&AnyObject>) {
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
    bird: RefCell<Bird>,
    _capture_menu: Retained<NSMenu>,
    _racks_menu: Retained<NSMenu>,
    target: Retained<StatusTarget>,
}

impl Native {
    /// The bundled resting image of a mode, for when no frame can be drawn.
    fn rest(&self, mode: Mode) -> &NSImage {
        &self.rests[rest_index(mode)]
    }
}

/// Where a mode's image sits among the bundled four.
fn rest_index(mode: Mode) -> usize {
    match mode {
        Mode::Run => 0,
        Mode::Paused => 1,
        Mode::Off => 2,
        Mode::Fault => 3,
    }
}

/// The bird on screen: where it rests, where it is, and the motion under way.
struct Bird {
    mode: Mode,
    pose: Pose,
    motion: Option<(Timeline, Instant)>,
    shown: Option<Pose>,
    timer: Option<Retained<NSTimer>>,
    reduce_motion: bool,
}

/// What a frame of the loop decided: the pose for now, whether it differs
/// from the one on screen, and whether the bird has come to rest.
struct Frame {
    pose: Pose,
    changed: bool,
    still: bool,
}

impl Bird {
    /// At rest in `mode`, as shown at launch.
    fn new(mode: Mode, reduce_motion: bool) -> Bird {
        let pose = mode.rest();
        Bird {
            mode,
            pose,
            motion: None,
            shown: Some(pose),
            timer: None,
            reduce_motion,
        }
    }

    /// Plans the motion for `cue` from the pose on screen.
    fn start(&mut self, cue: Cue, now: Instant) {
        let (motion, mode) = plan(&self.pose, self.mode, cue, self.reduce_motion);
        self.mode = mode;
        self.motion = Some((motion, now));
    }

    /// The frame at `now`. The motion is dropped once it has ended, so the
    /// next frame finds the bird still and the timer can stop.
    fn advance(&mut self, now: Instant) -> Frame {
        let (pose, still) = match &self.motion {
            Some((motion, since)) => {
                let elapsed = now.saturating_duration_since(*since).as_secs_f64() * 1000.0;
                let total = motion.total_ms();
                (motion.at(elapsed.min(total)), elapsed >= total)
            }
            None => (self.pose, true),
        };
        self.pose = pose;
        if still {
            self.motion = None;
        }
        let changed = self.shown != Some(pose);
        self.shown = Some(pose);
        Frame {
            pose,
            changed,
            still,
        }
    }

    /// Reduce Motion changed. Turned on mid-motion, the bird goes straight to
    /// where the motion was taking it; true when that needs drawing.
    fn set_reduce_motion(&mut self, on: bool) -> bool {
        self.reduce_motion = on;
        if !on {
            return false;
        }
        match self.motion.take() {
            Some((motion, _)) => {
                self.pose = motion.end();
                true
            }
            None => false,
        }
    }
}

/// Frames a second while the bird moves (ت٩٧).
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
const GLYPH: NSSize = NSSize::new(20.0, 16.0);

fn template(mtm: MainThreadMarker, bytes: &'static [u8]) -> Retained<NSImage> {
    let data = NSData::with_bytes(bytes);
    let image = NSImage::initWithData(mtm.alloc(), &data).expect("bundled tray glyph decodes");
    image.setTemplate(true);
    image.setSize(GLYPH);
    image
}

/// One frame of the bird, a template image AppKit colours for the menu bar.
fn frame(mtm: MainThreadMarker, pose: &Pose) -> Option<Retained<NSImage>> {
    let cg = render_image(pose, 2)?;
    let image = NSImage::initWithCGImage_size(mtm.alloc(), &cg, GLYPH);
    image.setTemplate(true);
    Some(image)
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
    // The state known at launch is where the bird starts: it is shown, not
    // flown to.
    let mode = mode_for(current_glyph());
    let pose = mode.rest();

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
        let first = frame(mtm, &pose);
        button.setImage(Some(first.as_deref().unwrap_or(&rests[rest_index(mode)])));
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
                rack_paste,
                rack_copy,
            },
            titled: titled.take(),
            rests,
            bird: RefCell::new(Bird::new(mode, reduce_motion())),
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
            // Only a change of state moves the bird; the tooltip alone (the
            // permission) leaves it where it is.
            let mode = mode_for(glyph);
            if native.bird.borrow().mode != mode {
                start(native, mtm, Cue::Mode(mode));
            }
        });
    });
}

/// Starts the motion for `cue` from the pose on screen.
fn start(native: &Native, mtm: MainThreadMarker, cue: Cue) {
    native.bird.borrow_mut().start(cue, Instant::now());
    ensure_timer(native);
    draw(native, mtm);
}

/// The frame timer, in the common modes so the bird keeps moving while the
/// menu is open. One at most; it stops when the motion ends.
fn ensure_timer(native: &Native) {
    let mut bird = native.bird.borrow_mut();
    if bird.timer.is_some() {
        return;
    }
    // SAFETY: the target implements `birdFrame:` and lives for the whole
    // process; the timer is invalidated when the motion ends.
    let timer = unsafe {
        NSTimer::timerWithTimeInterval_target_selector_userInfo_repeats(
            1.0 / FPS,
            &native.target,
            sel!(birdFrame:),
            None,
            true,
        )
    };
    // Frames are timed from `Instant`, so nothing drifts; no tolerance keeps
    // a 280 ms move from being coalesced into fewer frames.
    timer.setTolerance(0.0);
    // SAFETY: the main run loop, and Foundation's constant mode.
    unsafe { NSRunLoop::mainRunLoop().addTimer_forMode(&timer, NSRunLoopCommonModes) };
    bird.timer = Some(timer);
}

fn tick(mtm: MainThreadMarker) {
    NATIVE.with(|cell| {
        if let Some(native) = cell.get() {
            draw(native, mtm);
        }
    });
}

/// Shows the motion's frame for now, if it differs from the one on screen,
/// and stops the timer once the bird is still.
fn draw(native: &Native, mtm: MainThreadMarker) {
    let (
        Frame {
            pose,
            changed,
            still,
        },
        mode,
    ) = {
        let mut bird = native.bird.borrow_mut();
        (bird.advance(Instant::now()), bird.mode)
    };
    if changed {
        if let Some(button) = native.item.button(mtm) {
            let image = frame(mtm, &pose);
            button.setImage(Some(image.as_deref().unwrap_or(native.rest(mode))));
        }
    }
    if still {
        if let Some(timer) = native.bird.borrow_mut().timer.take() {
            timer.invalidate();
        }
    }
}

/// Reduce Motion changed. Turned on mid-motion, the bird goes straight to
/// where the motion was taking it.
fn note_reduce_motion(mtm: MainThreadMarker) {
    let reduce = reduce_motion();
    NATIVE.with(|cell| {
        let Some(native) = cell.get() else { return };
        let redraw = native.bird.borrow_mut().set_reduce_motion(reduce);
        if redraw {
            draw(native, mtm);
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
            let labels: Vec<String> = (1..=crate::storage::MAX_RACKS)
                .map(|n| state.racks.label(n))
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

/// The rack's tooth in the glyph (ت-٣): a copy lights it, a paste takes from
/// it. From any thread; drawn on the main one.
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

    /// The frame loop, without AppKit: each state change runs its approved
    /// length at most, then the bird is still and stays so — the timer has
    /// nothing left to draw.
    #[test]
    fn the_loop_runs_a_change_to_its_end_and_then_rests() {
        use std::time::Duration;
        let t0 = Instant::now();
        let at = |ms: u64| t0 + Duration::from_millis(ms);
        let mut bird = Bird::new(Mode::Run, false);
        let idle = bird.advance(t0);
        assert!(idle.still && !idle.changed, "at rest nothing is drawn");

        bird.start(Cue::Mode(Mode::Paused), t0);
        let mid = bird.advance(at(140));
        assert!(!mid.still && mid.changed);
        assert!(mid.pose.gap < Pose::RUN.gap && mid.pose.gap > Pose::PAUSED.gap);
        let end = bird.advance(at(280));
        assert!(end.still && end.pose == Pose::PAUSED);
        assert!(bird.motion.is_none());
        let after = bird.advance(at(1000));
        assert!(after.still && !after.changed && after.pose == Pose::PAUSED);
    }

    #[test]
    fn an_interrupted_change_carries_on_from_the_pose_on_screen() {
        use std::time::Duration;
        let t0 = Instant::now();
        let mut bird = Bird::new(Mode::Run, false);
        bird.start(Cue::Mode(Mode::Paused), t0);
        let shown = bird.advance(t0 + Duration::from_millis(140)).pose;
        bird.start(Cue::Mode(Mode::Run), t0 + Duration::from_millis(140));
        let next = bird.advance(t0 + Duration::from_millis(140));
        assert_eq!(next.pose, shown, "no jump when the resume takes over");
        assert!(!next.changed);
        assert_eq!(bird.mode, Mode::Run);
        let end = bird.advance(t0 + Duration::from_millis(140 + 360));
        assert!(end.still && end.pose == Pose::RUN);
    }

    #[test]
    fn reduce_motion_snaps_and_cuts_a_motion_short() {
        use std::time::Duration;
        let t0 = Instant::now();
        let mut bird = Bird::new(Mode::Run, false);
        bird.start(Cue::Mode(Mode::Off), t0);
        bird.advance(t0 + Duration::from_millis(100));
        assert!(
            bird.set_reduce_motion(true),
            "mid-motion: straight to its end"
        );
        let now = bird.advance(t0 + Duration::from_millis(100));
        assert!(now.still && now.changed && now.pose == Pose::OFF);
        assert!(!bird.set_reduce_motion(true), "at rest: nothing to redraw");

        bird.start(Cue::Mode(Mode::Run), t0);
        assert_eq!(bird.advance(t0 + Duration::from_millis(49)).pose, Pose::OFF);
        let snapped = bird.advance(t0 + Duration::from_millis(50));
        assert_eq!(snapped.pose, Pose::RUN, "the change at once, at 50 ms");
        assert!(bird.advance(t0 + Duration::from_millis(100)).still);
    }

    #[test]
    fn every_state_has_its_own_bundled_glyph() {
        for bytes in [
            &include_bytes!("../icons/tray.png")[..],
            &include_bytes!("../icons/tray-paused.png")[..],
            &include_bytes!("../icons/tray-off.png")[..],
            &include_bytes!("../icons/tray-fault.png")[..],
        ] {
            assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
            // 40×32 @2x of the 20×16 pt template.
            assert_eq!(u32::from_be_bytes(bytes[16..20].try_into().unwrap()), 40);
            assert_eq!(u32::from_be_bytes(bytes[20..24].try_into().unwrap()), 32);
        }
    }

    /// Each state rests in its own pose, and the bundled image of that state
    /// is the frame the renderer draws for it: a change of state ends on the
    /// picture the fallback would show.
    #[test]
    fn each_state_rests_in_the_pose_its_bundled_image_shows() {
        let bundled = [
            (Glyph::Capturing, &include_bytes!("../icons/tray.png")[..]),
            (
                Glyph::Paused,
                &include_bytes!("../icons/tray-paused.png")[..],
            ),
            (Glyph::Off, &include_bytes!("../icons/tray-off.png")[..]),
            (Glyph::Fault, &include_bytes!("../icons/tray-fault.png")[..]),
        ];
        let mut modes = std::collections::HashSet::new();
        for (glyph, bytes) in bundled {
            let mode = mode_for(glyph);
            modes.insert(mode);
            let png = image::load_from_memory(bytes).unwrap().to_rgba8();
            let drawn = crate::bird::geom::render_rgba(&mode.rest(), 2);
            let diff: u64 = png
                .pixels()
                .zip(drawn.rgba.chunks(4))
                .map(|(a, b)| u64::from(a.0[3].abs_diff(b[3])))
                .sum();
            let mean = diff as f64 / (40.0 * 32.0);
            assert!(mean < 1.5, "{glyph:?}: mean alpha difference {mean:.3}");
        }
        assert_eq!(modes.len(), 4);
    }
}
