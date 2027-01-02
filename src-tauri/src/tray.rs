//! The tray icon and its menu.
//! Made with the tray-icon crate itself, because tauri's builder has no GUID (tauri-apps/tauri#16007). It has to be the
//! copy of the crate tauri uses: tauri hands the clicks on the icon and on its menu over to the app. Another version of
//! it does not compile here (`try_into` in `picture`).

use std::cell::{Cell, RefCell};
use std::time::{Duration, Instant};

use tauri::tray::{MouseButton, MouseButtonState, TrayIconEvent};
use tauri::{AppHandle, Manager, Resource};
use tray_icon::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tray_icon::{TrayIcon, TrayIconBuilder};

use crate::config::{self, WidgetSettings};
use crate::error::Result;
use crate::{autostart, desktop, i18n, store, tray_mark};

/// Whose icon it is to Windows, which remembers by it that the person put the icon next to the clock. Without it that is
/// the path of the exe, and a Store update changes the path. Only for the Store build: two running copies with one GUID
/// take the icon from each other. Never change it: the icon of everyone would hide once more.
/// Microsoft promises to keep a GUID for a new path only to a signed exe, and ours is not: Windows 10 may refuse it
/// after an update. Refused, the icon goes by the path again: under the arrow, but there
const GUID: u128 = 0xed9e96e4_78be_471b_9c5a_5893f3f61313;

/// Tried first and made only when taken: a refused icon with a GUID takes away the icon of the copy that has it when dropped
fn made_with_guid(is_store_build: bool, is_taken: impl FnOnce(u128) -> bool, make: impl FnOnce(u128) -> bool) -> bool {
    is_store_build && is_taken(GUID) && make(GUID)
}

/// What Windows did not take at the start is offered again until the time is over: the GUID, and an icon by the path that
/// is not there. Whether the icon has the GUID in the end
fn settled(
    time: Duration,
    pause: Duration,
    mut may_offer: impl FnMut() -> bool,
    mut with_guid: impl FnMut() -> bool,
    mut is_there: bool,
    mut add_again: impl FnMut() -> bool,
) -> bool {
    let end = Instant::now() + time;
    while end.checked_duration_since(Instant::now()).is_some() {
        std::thread::sleep(pause);
        if !may_offer() {
            continue;
        }
        if with_guid() {
            return true;
        }
        if !is_there {
            is_there = add_again();
        }
    }
    false
}

/// Whether tries that have held the windows for so long in all may go on
fn may_hold_more(held: Duration) -> bool {
    Duration::from_secs(5).checked_sub(held).is_some()
}

struct Tray {
    icon: TrayIcon,
    menu: Menu,
    checks: Checks,
}

#[derive(Clone)]
struct Checks {
    widget: CheckMenuItem,
    on_top: CheckMenuItem,
    launch: CheckMenuItem,
}

thread_local! {
    /// Set on the main thread only: the icon and its menu belong to it
    static TRAY: RefCell<Option<Tray>> = const { RefCell::new(None) };
}

/// Takes the icon away when tauri drops its resources before any end of the app: otherwise it stays by the clock
/// until the mouse touches it
struct RemovedAtExit(AppHandle);

impl Resource for RemovedAtExit {}

impl Drop for RemovedAtExit {
    fn drop(&mut self) {
        let _ = self.0.run_on_main_thread(|| drop(TRAY.take()));
    }
}

/// Called on the main thread, once. The icon is made at once, also without a taskbar: tray-icon adds it when the taskbar
/// says it is there, and only to an icon made before that. With the GUID refused it goes by the path, and for a minute the
/// Store build tries again: at sign-in the taskbar may not answer yet
pub fn setup(app: &AppHandle) -> tauri::Result<()> {
    app.resources_table().add(RemovedAtExit(app.clone()));
    app.on_menu_event(|app, event| on_menu(app, event.id().as_ref()));
    app.on_tray_icon_event(|app, event| {
        // left click — agenda for today and tomorrow, right click — menu
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, position, .. } = event {
            desktop::toggle_agenda(app, position.x, position.y);
        }
    });
    let is_store_build = store::is_store_build();
    if made_with_guid(is_store_build, |guid| shell::answers() && shell::takes(app, guid), |guid| add_with_guid(app, guid)) {
        return Ok(());
    }
    let is_there = add(app, None)?;
    if is_store_build {
        let app = app.clone();
        std::thread::spawn(move || {
            let held = Cell::new(Duration::ZERO);
            let may_offer = || may_hold_more(held.get()) && shell::answers();
            let make = |guid| on_main_thread(&app, &held, move |app| add_with_guid(app, guid));
            let with_guid = || made_with_guid(true, |guid| shell::takes(&app, guid), make);
            let add_again = || on_main_thread(&app, &held, add_again);
            if !settled(Duration::from_secs(60), Duration::from_secs(1), may_offer, with_guid, is_there, add_again) {
                log::warn!("tray icon: its GUID could not be used, it goes by the path of the app");
            }
        });
    }
    Ok(())
}

/// From another thread; the time it holds the windows goes to `held`. Not while the app is quitting: its icon is off the
/// screen by then
fn on_main_thread(app: &AppHandle, held: &Cell<Duration>, act: impl FnOnce(&AppHandle) -> bool + Send + 'static) -> bool {
    let (tell, told) = std::sync::mpsc::channel();
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let began = Instant::now();
        let is_there = !handle.state::<crate::quit::Quit>().is_quitting() && act(&handle);
        let _ = tell.send((is_there, began.elapsed()));
    });
    let (is_there, took) = told.recv().unwrap_or_default();
    held.set(held.get() + took);
    is_there
}

fn add_with_guid(app: &AppHandle, guid: u128) -> bool {
    add(app, Some(guid)).inspect_err(|e| log::error!("tray icon: {e}")).unwrap_or(false)
}

/// The same icon, not a new one: by the path Windows knows its place by the number tray-icon gave it. Whether it is there now
fn add_again(app: &AppHandle) -> bool {
    TRAY.with_borrow(|tray| {
        tray.as_ref().is_some_and(|tray| {
            shell::add_again(&tray.icon);
            tray.icon.set_icon(picture(app)).is_ok()
        })
    })
}

fn picture(app: &AppHandle) -> Option<tray_icon::Icon> {
    tray_mark::image(config::load_settings(app).tray_palette, px())
        .try_into()
        // an empty place by the clock still opens the menu, an app that did not start has none
        .inspect_err(|e| log::error!("tray icon: no picture: {e}"))
        .ok()
}

/// Whether Windows has the new icon. It takes the place of the one before, but with a GUID only when Windows has it: by
/// the path it may still be added, when the taskbar comes. The menu stays the same one: a click on it may still be on its way
fn add(app: &AppHandle, guid: Option<u128>) -> tauri::Result<bool> {
    let (menu, checks) = match TRAY.with_borrow(|tray| tray.as_ref().map(|tray| (tray.menu.clone(), tray.checks.clone()))) {
        Some(there) => there,
        None => menu(app)?,
    };
    let picture = picture(app);
    let mut builder = TrayIconBuilder::new()
        .with_tooltip(desktop::app_title(app))
        .with_menu(Box::new(menu.clone()))
        .with_menu_on_left_click(false);
    if let Some(picture) = picture.clone() {
        builder = builder.with_icon(picture);
    }
    if let Some(guid) = guid {
        builder = builder.with_guid(guid);
    }
    let icon = builder.build()?;
    // the build says nothing about a refusal, a change of the picture does
    let confirmed = icon.set_icon(picture);
    if let (Err(e), Some(_)) = (&confirmed, guid) {
        log::warn!("tray icon: Windows took the GUID but not the icon: {e}");
        return Ok(false);
    }
    // dropped after TRAY is free again: Windows may call the app back while it takes an icon away
    drop(TRAY.replace(Some(Tray { icon, menu, checks })));
    Ok(confirmed.is_ok())
}

fn menu(app: &AppHandle) -> tauri::Result<(Menu, Checks)> {
    let text = i18n::tray(i18n::current(app));
    let widget = config::load_widget(app);
    let checks = Checks {
        widget: CheckMenuItem::with_id("widget", text.widget, true, widget.visible, None),
        on_top: CheckMenuItem::with_id("on_top", text.on_top, true, widget.on_top, None),
        launch: CheckMenuItem::with_id("autostart", text.autostart, true, autostart::is_enabled(app), None),
    };
    let menu = Menu::with_items(&[
        &MenuItem::with_id("open", text.open, true, None),
        &PredefinedMenuItem::separator(),
        &checks.widget,
        &checks.on_top,
        &checks.launch,
        &PredefinedMenuItem::separator(),
        &MenuItem::with_id("quit", text.quit, true, None),
    ])?;
    Ok((menu, checks))
}

fn on_menu(app: &AppHandle, id: &str) {
    match id {
        "open" => desktop::show_main(app, None),
        "quit" => {
            if crate::quit::begin(app) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { crate::quit::end(&app).await });
            }
        }
        "widget" | "on_top" => {
            let Some(check) = checked(|checks| if id == "widget" { checks.widget.clone() } else { checks.on_top.clone() }) else { return };
            widget_clicked(id, check.is_checked(), |visible, on_top| desktop::set_widget(app, visible, on_top), |on| check.set_checked(on));
        }
        "autostart" => {
            // failed (e.g. autostart is disabled in Task Manager) — the checkbox reflects the actual state
            if let Some(want) = checked(|checks| checks.launch.is_checked()) {
                desktop::set_launch(app, want);
            }
        }
        _ => {}
    }
}

/// Windows has changed the check already: it goes back when the choice was not saved
fn widget_clicked(id: &str, on: bool, set: impl FnOnce(Option<bool>, Option<bool>) -> Result<()>, check: impl FnOnce(bool)) {
    if set((id == "widget").then_some(on), (id == "on_top").then_some(on)).is_err() {
        check(!on);
    }
}

/// What the menu says, on the main thread, where its clicks come
fn checked<T>(read: impl FnOnce(&Checks) -> T) -> Option<T> {
    TRAY.with_borrow(|tray| tray.as_ref().map(|tray| read(&tray.checks)))
}

fn with_tray(app: &AppHandle, act: impl FnOnce(&Tray) + Send + 'static) {
    let _ = app.run_on_main_thread(move || {
        TRAY.with_borrow(|tray| tray.as_ref().map(act));
    });
}

pub fn check_widget(app: &AppHandle, settings: WidgetSettings) {
    with_tray(app, move |tray| {
        tray.checks.widget.set_checked(settings.visible);
        tray.checks.on_top.set_checked(settings.on_top);
    });
}

pub fn check_launch(app: &AppHandle, is_on: bool) {
    with_tray(app, move |tray| tray.checks.launch.set_checked(is_on));
}

/// The menu anew: after a language change
pub fn rebuild_menu(app: &AppHandle) {
    let handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let Ok((menu, checks)) = menu(&handle) else { return };
        TRAY.with_borrow_mut(|tray| {
            if let Some(tray) = tray {
                tray.icon.set_menu(Some(Box::new(menu.clone())));
                tray.menu = menu;
                tray.checks = checks;
            }
        });
    });
}

pub fn show(app: &AppHandle, visible: bool) {
    with_tray(app, move |tray| {
        let _ = tray.icon.set_visible(visible);
    });
}

pub fn set_palette(app: &AppHandle, palette: tray_mark::Palette) {
    with_tray(app, move |tray| {
        if let Ok(icon) = tray_mark::image(palette, px()).try_into() {
            let _ = tray.icon.set_icon(Some(icon));
        }
    });
}

#[cfg(windows)]
mod shell {
    use tauri::{AppHandle, Manager};
    use windows_sys::Win32::UI::Shell::{
        NIF_GUID, NIF_STATE, NIM_ADD, NIM_DELETE, NIS_HIDDEN, NOTIFYICONDATAW, Shell_NotifyIconW,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        FindWindowW, RegisterWindowMessageW, SMTO_ABORTIFHUNG, SendMessageTimeoutW, SendMessageW, WM_NULL,
    };
    use windows_sys::core::{GUID, w};

    /// Asked before the icon is offered: a taskbar that has just stopped answering holds `Shell_NotifyIconW` for 7 seconds on
    /// Windows Server 2025 and for as long as it is silent on Server 2022 (both measured), and this question for a fifth of one
    pub fn answers() -> bool {
        let taskbar = unsafe { FindWindowW(w!("Shell_TrayWnd"), std::ptr::null()) };
        let mut answer = 0;
        !taskbar.is_null() && unsafe { SendMessageTimeoutW(taskbar, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 200, &mut answer) } != 0
    }

    /// What Windows says to every window when the taskbar comes: tray-icon adds its icon at it
    pub fn add_again(icon: &tray_icon::TrayIcon) {
        unsafe { SendMessageW(icon.window_handle() as _, RegisterWindowMessageW(w!("TaskbarCreated")), 0, 0) };
    }

    /// Tried with a hidden icon, taken away only if it was added: the GUID of a refused one may be the icon of another copy.
    /// An icon that could not be taken away keeps the GUID, so it is no longer free. Any thread may call it
    pub fn takes(app: &AppHandle, guid: u128) -> bool {
        let Some(owner) = app.get_webview_window(crate::desktop::MAIN).and_then(|window| window.hwnd().ok()) else { return false };
        let mut icon: NOTIFYICONDATAW = unsafe { std::mem::zeroed() };
        icon.cbSize = size_of::<NOTIFYICONDATAW>() as u32;
        icon.hWnd = owner.0 as _;
        icon.uFlags = NIF_GUID | NIF_STATE;
        icon.dwState = NIS_HIDDEN;
        icon.dwStateMask = NIS_HIDDEN;
        icon.guidItem = GUID::from_u128(guid);
        unsafe { Shell_NotifyIconW(NIM_ADD, &icon) != 0 && Shell_NotifyIconW(NIM_DELETE, &icon) != 0 }
    }
}

#[cfg(not(windows))]
mod shell {
    pub fn answers() -> bool {
        true
    }

    pub fn add_again(_icon: &tray_icon::TrayIcon) {}

    pub fn takes(_app: &tauri::AppHandle, _guid: u128) -> bool {
        true
    }
}

/// The size of a tray icon in pixels at the screen scale
#[cfg(windows)]
fn px() -> i32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
    unsafe { GetSystemMetrics(SM_CXSMICON) }
}

#[cfg(not(windows))]
fn px() -> i32 {
    32
}

#[cfg(test)]
mod tests {
    use super::*;

    const SHIPPED: u128 = 0xed9e96e4_78be_471b_9c5a_5893f3f61313;
    const MINUTE: Duration = Duration::from_secs(60);

    #[test]
    fn a_click_changes_its_own_choice_and_the_check_goes_back_when_it_was_not_saved() {
        for (id, on, asked) in [("widget", false, (Some(false), None)), ("on_top", true, (None, Some(true)))] {
            for is_saved in [true, false] {
                let (mut got, mut check) = (None, on);
                let set = |visible, on_top| {
                    got = Some((visible, on_top));
                    if is_saved { Ok(()) } else { Err(crate::error::Error::other("not saved".into())) }
                };
                widget_clicked(id, on, set, |checked| check = checked);
                assert_eq!((got, check), (Some(asked), on == is_saved), "{id}, saved: {is_saved}");
            }
        }
    }

    #[test]
    fn only_the_store_build_names_its_icon_and_always_the_same() {
        let mut made = None;
        assert!(made_with_guid(true, |guid| guid == SHIPPED, |guid| made.replace(guid).is_none()));
        assert_eq!(made, Some(SHIPPED));
        let other = |_| panic!("another build tried the GUID of the Store build");
        assert!(!made_with_guid(false, other, other));
    }

    #[test]
    fn a_guid_windows_refuses_is_not_used() {
        assert!(!made_with_guid(true, |_| false, |_| panic!("an icon was made with a refused GUID")));
    }

    #[test]
    fn a_refused_guid_is_offered_again_until_an_icon_with_it_is_confirmed() {
        // the taskbar does not answer yet, then takes the GUID but not the icon, then both
        let mut answers = [(false, false), (true, false), (true, true)].into_iter();
        let with_guid = || {
            let (is_taken, is_confirmed) = answers.next().unwrap();
            made_with_guid(true, |_| is_taken, |_| is_confirmed)
        };
        assert!(settled(MINUTE, Duration::ZERO, || true, with_guid, true, || panic!("an icon that is there was added again")));
        assert_eq!(answers.next(), None);
    }

    #[test]
    fn an_icon_by_the_path_that_is_not_there_is_added_again_until_it_is() {
        let mut guid = [false, false, false, true].into_iter();
        let mut path = [false, true].into_iter();
        assert!(settled(MINUTE, Duration::ZERO, || true, || guid.next().unwrap(), false, || path.next().unwrap()));
        assert_eq!(path.next(), None);
    }

    #[test]
    fn a_guid_refused_all_along_is_given_up() {
        assert!(!settled(Duration::from_millis(20), Duration::from_millis(1), || true, || false, true, || true));
    }

    #[test]
    fn a_taskbar_that_does_not_answer_is_offered_nothing() {
        let answers = std::cell::Cell::new(0);
        let taskbar_answers = || answers.replace(answers.get() + 1) == 2;
        let offered = || {
            assert_eq!(answers.get(), 3, "offered to a silent taskbar");
            true
        };
        assert!(settled(MINUTE, Duration::ZERO, taskbar_answers, offered, false, offered));
    }

    #[test]
    fn the_tries_stop_once_they_have_held_the_windows_for_5_seconds_in_all() {
        assert!(may_hold_more(Duration::ZERO));
        assert!(may_hold_more(Duration::from_millis(4_900)));
        assert!(!may_hold_more(Duration::from_millis(5_100)));
    }
}
