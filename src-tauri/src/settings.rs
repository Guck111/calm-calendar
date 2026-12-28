//! Settings window: a separate frameless window, it can be dragged by its header anywhere,
//! including outside the calendar. Opens centered on the main window,
//! closes completely — the next open is centered again and with fresh settings.

use crate::desktop;
use crate::windowing;
use tauri::{AppHandle, Manager, PhysicalPosition, WebviewWindow, WebviewWindowBuilder, Wry};

pub const SETTINGS: &str = "settings";
/// size in logical pixels: the list of sections and one open section;
/// on a short screen the window is shorter, the section scrolls
const SIZE: (f64, f64) = (720.0, 560.0);

/// Sections the window can open on, the same list as in `src/shared/lib/settings-section.ts`
const SECTIONS: [&str; 5] = ["look", "calendar", "reminders", "quick", "help"];

/// what the address of a new window adds for its section; one outside the list adds nothing
fn section_part(section: Option<&str>) -> String {
    section.filter(|s| SECTIONS.contains(s)).map(|s| format!("&section={s}")).unwrap_or_default()
}

/// One at a time: a second click while Windows still makes the window waits and gets that one. Never on the main thread,
/// which makes it
static MAKING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// A window already open is told the section by the page that asks (`settings-section`)
pub fn show(app: &AppHandle, section: Option<&str>) {
    let _making = MAKING.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(w) = app.get_webview_window(SETTINGS) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        desktop::page_opened(app, SETTINGS);
        return;
    }
    let Some(w) = desktop::make(app, SETTINGS, desktop::SECOND_TRY_AFTER, || window(app, section)?.build()) else { return };
    desktop::round_corners(&w);
    if let Some(pos) = app.get_webview_window(desktop::MAIN).and_then(|m| centered(&m, &w)) {
        let _ = w.set_position(pos);
    } else {
        let _ = w.center();
    }
    let _ = w.show();
    let _ = w.set_focus();
}

pub fn window<'a>(app: &'a AppHandle, section: Option<&str>) -> tauri::Result<WebviewWindowBuilder<'a, Wry, AppHandle>> {
    let main = app.get_webview_window(desktop::MAIN);
    let section = section_part(section);
    let builder = WebviewWindowBuilder::new(app, SETTINGS, tauri::WebviewUrl::App(format!("index.html?window=settings{section}").into()))
        .title(crate::desktop::app_title(app))
        .inner_size(SIZE.0, height(main.as_ref()))
        .resizable(false)
        .maximizable(false)
        .minimizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .visible(false);
    // the window belongs to the main one: stays above it and doesn't clutter the taskbar
    match &main {
        Some(main) => builder.parent(main),
        None => Ok(builder),
    }
}

pub fn close(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(SETTINGS) {
        let _ = w.close();
    }
}

/// window height: no taller than the work area of the main window's monitor, with a margin
fn height(main: Option<&WebviewWindow>) -> f64 {
    let work_height = main
        .and_then(|m| m.current_monitor().ok().flatten())
        .map(|m| m.work_area().size.height as f64 / m.scale_factor());
    windowing::settings_height(SIZE.1, work_height)
}

/// centered on the main window, but entirely on its monitor
fn centered(main: &WebviewWindow, w: &WebviewWindow) -> Option<PhysicalPosition<i32>> {
    let monitor = main.current_monitor().ok().flatten();
    Some(windowing::centered(
        main.outer_position().ok()?,
        main.outer_size().ok()?,
        w.outer_size().ok()?,
        monitor.as_ref().map(|m| m.work_area()),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_new_window_opens_on_the_section_asked_for_and_takes_no_other_text_into_its_address() {
        assert_eq!(section_part(Some("calendar")), "&section=calendar");
        for other in [None, Some(""), Some("calendar&window=main"), Some("nowhere")] {
            assert_eq!(section_part(other), "");
        }
    }

    #[test]
    fn the_sections_are_those_of_the_interface() {
        let list = include_str!("../../src/shared/lib/settings-section.ts");
        let quoted = SECTIONS.map(|s| format!("\"{s}\"")).join(", ");
        assert!(list.contains(&format!("SETTINGS_SECTIONS = [{quoted}]")));
    }
}
