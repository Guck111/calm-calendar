//! Where windows open and when they stay hidden. Only numbers here, no windows,
//! so the rules are tested apart from Tauri (desktop.rs, quick.rs and settings.rs apply them).

use crate::desktop::MAIN;
use std::time::{Duration, Instant};
use tauri::{PhysicalPosition, PhysicalRect, PhysicalSize};

/// work area of a monitor: the screen without the taskbar
pub type Area = PhysicalRect<i32, u32>;

/// with this flag the app starts at Windows sign-in: without the main window
pub const HIDDEN_ARG: &str = "--hidden";
/// Windows opens the packaged app again after an update of its package with one of these, as its main window was
const IN_TRAY_ARG: &str = "--in-tray";
const SHOWN_ARG: &str = "--shown";
/// agenda size in logical pixels and the margin from the work area corner
pub const AGENDA_SIZE: (f64, f64) = (340.0, 440.0);
const AGENDA_MARGIN: f64 = 12.0;
/// a click on the tray icon takes focus from the agenda first: the agenda hides, and the same click must not reopen it
const REOPEN_PAUSE: Duration = Duration::from_millis(400);
/// the settings window keeps this margin to the work area height and is never shorter than the minimum, logical pixels
const SETTINGS_MARGIN: f64 = 48.0;
const SETTINGS_MIN_HEIGHT: f64 = 320.0;

/// How the app started: by Windows at sign-in (by the flag of the Run key or by the activation kind of MSIX) or by hand,
/// and whether the main window waits in the tray.
/// The installer of an update restarts the app with the arguments of the old one, and Windows a packaged app updated
/// with `args_after_package_update`: the launch stays the old one's. The window the person updated from is shown, a packaged app's
/// main window as it was
#[derive(Debug, PartialEq)]
pub struct Start {
    pub at_sign_in: bool,
    pub hidden: bool,
}

pub fn start(args: impl Iterator<Item = String>, at_startup: bool, restarted_after_update: bool) -> Start {
    let args: Vec<String> = args.collect();
    let at_sign_in = args.iter().any(|a| a == HIDDEN_ARG) || at_startup;
    let hidden = if args.iter().any(|a| a == IN_TRAY_ARG) {
        true
    } else if args.iter().any(|a| a == SHOWN_ARG) {
        false
    } else {
        at_sign_in && !restarted_after_update
    };
    Start { at_sign_in, hidden }
}

pub fn args_after_package_update(in_tray: bool, at_sign_in: bool) -> String {
    let window = if in_tray { IN_TRAY_ARG } else { SHOWN_ARG };
    if at_sign_in { format!("{HIDDEN_ARG} {window}") } else { window.to_owned() }
}

/// What the focus rule asks of a window
pub trait Focused {
    fn label(&self) -> &str;
    fn is_visible(&self) -> tauri::Result<bool>;
}

/// The main window got focus while it is visible; a visibility Windows did not tell counts as hidden
pub fn opens_main(window: &impl Focused, focused: bool) -> bool {
    window.label() == MAIN && focused && window.is_visible().unwrap_or(false)
}

/// The agenda hid on focus loss a moment ago, so this click is the one that took the focus
pub fn recently_hidden(hidden_at: Option<Instant>, now: Instant) -> bool {
    hidden_at.is_some_and(|at| now.duration_since(at) < REOPEN_PAUSE)
}

fn right_bottom(area: &Area) -> (i32, i32) {
    (area.position.x + area.size.width as i32, area.position.y + area.size.height as i32)
}

/// Bottom right corner of the work area of the monitor with the icon: like system flyouts
pub fn agenda_position(area: &Area, scale: f64) -> PhysicalPosition<i32> {
    let (w, h) = AGENDA_SIZE;
    let (right, bottom) = right_bottom(area);
    PhysicalPosition::new(
        right - ((w + AGENDA_MARGIN) * scale) as i32,
        bottom - ((h + AGENDA_MARGIN) * scale) as i32,
    )
}

/// Upper part of the screen, centered: like Windows search
pub fn quick_position(area: &Area, scale: f64, width: f64) -> PhysicalPosition<i32> {
    let width = (width * scale) as i32;
    PhysicalPosition::new(
        area.position.x + (area.size.width as i32 - width) / 2,
        area.position.y + area.size.height as i32 / 4,
    )
}

/// No taller than the work area of the main window's monitor (logical pixels), with a margin
pub fn settings_height(preferred: f64, work_height: Option<f64>) -> f64 {
    match work_height {
        Some(h) => preferred.min(h - SETTINGS_MARGIN).max(SETTINGS_MIN_HEIGHT),
        None => preferred,
    }
}

/// Centered on the main window, but entirely inside the work area of its monitor
pub fn centered(
    main: PhysicalPosition<i32>,
    main_size: PhysicalSize<u32>,
    own: PhysicalSize<u32>,
    area: Option<&Area>,
) -> PhysicalPosition<i32> {
    let (w, h) = (own.width as i32, own.height as i32);
    let x = main.x + (main_size.width as i32 - w) / 2;
    let y = main.y + (main_size.height as i32 - h) / 2;
    let Some(area) = area else { return PhysicalPosition::new(x, y) };
    let (left, top) = (area.position.x, area.position.y);
    let (right, bottom) = right_bottom(area);
    PhysicalPosition::new(x.clamp(left, (right - w).max(left)), y.clamp(top, (bottom - h).max(top)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::{AGENDA, ALERT, WIDGET};
    use crate::quick::QUICK;
    use crate::settings::SETTINGS;

    fn area(x: i32, y: i32, width: u32, height: u32) -> Area {
        PhysicalRect { position: PhysicalPosition::new(x, y), size: PhysicalSize::new(width, height) }
    }

    fn at(x: i32, y: i32) -> PhysicalPosition<i32> {
        PhysicalPosition::new(x, y)
    }

    fn size(width: u32, height: u32) -> PhysicalSize<u32> {
        PhysicalSize::new(width, height)
    }

    fn args(list: &[&str]) -> impl Iterator<Item = String> {
        list.iter().map(|a| a.to_string()).collect::<Vec<_>>().into_iter()
    }

    #[test]
    fn sign_in_launch_starts_without_the_main_window() {
        assert_eq!(start(args(&["calm.exe", "--hidden"]), false, false), Start { at_sign_in: true, hidden: true });
        assert_eq!(start(args(&["calm.exe"]), true, false), Start { at_sign_in: true, hidden: true });
        assert_eq!(start(args(&["calm.exe", "--hidden-not"]), false, false), Start { at_sign_in: false, hidden: false });
    }

    #[test]
    fn a_restart_by_the_installer_of_an_update_shows_the_window_and_keeps_the_launch_of_the_old_app() {
        assert_eq!(start(args(&["calm.exe", "--hidden"]), false, true), Start { at_sign_in: true, hidden: false });
        assert_eq!(start(args(&["calm.exe"]), true, true), Start { at_sign_in: true, hidden: false });
        assert_eq!(start(args(&["calm.exe"]), false, true), Start { at_sign_in: false, hidden: false });
        assert_eq!(start(args(&["calm.exe"]), false, false), Start { at_sign_in: false, hidden: false });
    }

    #[test]
    fn a_restart_after_an_update_of_the_package_keeps_the_launch_of_the_old_app_and_its_main_window_as_it_was() {
        for (in_tray, at_sign_in) in [(true, false), (true, true), (false, false), (false, true)] {
            let registered = args_after_package_update(in_tray, at_sign_in);
            let restarted = start(std::iter::once("calm.exe".to_owned()).chain(registered.split(' ').map(str::to_owned)), false, false);
            assert_eq!(restarted, Start { at_sign_in, hidden: in_tray }, "{registered}");
        }
    }

    /// A window by its label and what Windows says of its visibility; None: the question failed.
    /// Only the main window may be asked
    struct Shown(&'static str, Option<bool>);

    impl Focused for Shown {
        fn label(&self) -> &str {
            self.0
        }

        fn is_visible(&self) -> tauri::Result<bool> {
            assert_eq!(self.0, MAIN, "the visibility of another window was asked");
            self.1.ok_or(tauri::Error::WindowNotFound)
        }
    }

    #[test]
    fn focus_of_the_visible_main_window_opens_it() {
        assert!(opens_main(&Shown(MAIN, Some(true)), true));
    }

    #[test]
    fn focus_of_the_hidden_main_window_at_a_hidden_start_does_not_open_it() {
        assert!(!opens_main(&Shown(MAIN, Some(false)), true));
    }

    #[test]
    fn focus_of_the_main_window_whose_visibility_is_unknown_does_not_open_it() {
        assert!(!opens_main(&Shown(MAIN, None), true));
    }

    #[test]
    fn focus_loss_of_the_main_window_does_not_open_it() {
        assert!(!opens_main(&Shown(MAIN, Some(true)), false));
    }

    #[test]
    fn focus_of_other_windows_does_not_open_the_main_window() {
        for label in [WIDGET, AGENDA, ALERT, QUICK, SETTINGS] {
            assert!(!opens_main(&Shown(label, Some(true)), true), "{label}");
        }
    }

    #[test]
    fn click_that_hid_the_agenda_does_not_reopen_it() {
        let now = Instant::now();
        assert!(recently_hidden(Some(now), now + Duration::from_millis(399)));
        assert!(!recently_hidden(Some(now), now + Duration::from_millis(400)));
        assert!(!recently_hidden(None, now));
    }

    #[test]
    fn agenda_sits_in_the_bottom_right_corner_of_the_work_area() {
        // 1920×1040 work area at 100%: 340×440 window with a 12 px margin
        assert_eq!(agenda_position(&area(0, 0, 1920, 1040), 1.0), at(1920 - 352, 1040 - 452));
        // second monitor to the left at 150%
        assert_eq!(agenda_position(&area(-2560, 100, 2560, 1400), 1.5), at(-528, 100 + 1400 - 678));
    }

    #[test]
    fn quick_add_opens_centered_a_quarter_from_the_top() {
        assert_eq!(quick_position(&area(0, 0, 1920, 1040), 1.0, 520.0), at(700, 260));
        assert_eq!(quick_position(&area(1920, 40, 2560, 1400), 2.0, 520.0), at(1920 + 760, 40 + 350));
    }

    #[test]
    fn settings_window_fits_short_screens() {
        assert_eq!(settings_height(560.0, None), 560.0);
        assert_eq!(settings_height(560.0, Some(1040.0)), 560.0);
        assert_eq!(settings_height(560.0, Some(600.0)), 552.0);
        assert_eq!(settings_height(560.0, Some(300.0)), 320.0);
    }

    #[test]
    fn settings_open_centered_on_the_main_window() {
        assert_eq!(centered(at(100, 50), size(1200, 800), size(720, 560), None), at(340, 170));
        let screen = area(0, 0, 1920, 1040);
        assert_eq!(centered(at(100, 50), size(1200, 800), size(720, 560), Some(&screen)), at(340, 170));
    }

    #[test]
    fn settings_stay_on_the_screen_when_the_main_window_is_off_it() {
        let screen = area(0, 0, 1920, 1040);
        assert_eq!(centered(at(-900, -500), size(1200, 800), size(720, 560), Some(&screen)), at(0, 0));
        assert_eq!(centered(at(1500, 700), size(1200, 800), size(720, 560), Some(&screen)), at(1200, 480));
        // a window bigger than the screen sticks to its top left corner
        assert_eq!(centered(at(0, 0), size(800, 600), size(2000, 1200), Some(&screen)), at(0, 0));
    }
}
