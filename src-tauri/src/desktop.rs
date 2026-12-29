//! Windows, tray icon and autostart.
//! The main window hides on close, the app keeps living in the tray and in the widget.

use crate::autostart;
use crate::config::{self, Settings, WidgetSettings};
use crate::i18n;
use crate::tray_mark;
use crate::windowing::{self, AGENDA_SIZE};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use serde::Serialize;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::window::{Color, Effect, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow, WebviewWindowBuilder, Wry};

pub const MAIN: &str = "main";
pub const WIDGET: &str = "widget";
const DEV_IDENTIFIER_SUFFIX: &str = ".dev";
/// prominent reminder of an event start
pub const ALERT: &str = "alert";
/// agenda for today and tomorrow on a click on the tray icon
pub const AGENDA: &str = "agenda";
const TRAY: &str = "main";

#[derive(Clone, Serialize)]
struct OpenDate {
    date: String,
}

fn window<R: Runtime>(app: &AppHandle<R>, label: &str) -> Option<WebviewWindow<R>> {
    app.get_webview_window(label)
}

pub(crate) trait MainWindow: crate::telemetry::Host {
    fn reveal_main(&self, date: Option<String>);
}

impl MainWindow for AppHandle {
    fn reveal_main(&self, date: Option<String>) {
        if let Some(w) = window(self, MAIN) {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        page_opened(self, MAIN);
        if let Some(date) = date {
            let _ = self.emit_to(MAIN, "open-date", OpenDate { date });
        }
    }
}

/// A page that fell and was given up is tried again when the person opens its window
pub fn page_opened(_app: &AppHandle, _window: &str) {
    #[cfg(windows)]
    crate::pages::opened(_app, _window);
}

/// The window is gone for a moment and comes back by itself: that is no closing and no loss of the focus
pub fn page_is_rebuilt(_app: &AppHandle, _window: &str) -> bool {
    #[cfg(windows)]
    return _app.state::<crate::pages::Pages>().is_rebuilding(_window);
    #[cfg(not(windows))]
    false
}

impl<R: Runtime> windowing::Focused for tauri::Window<R> {
    fn label(&self) -> &str {
        tauri::Window::label(self)
    }

    fn is_visible(&self) -> tauri::Result<bool> {
        tauri::Window::is_visible(self)
    }
}

/// Shows the main window; if a date is passed, opens that day
pub(crate) fn show_main(app: &impl MainWindow, date: Option<String>) {
    app.reveal_main(date);
}

pub(crate) fn main_focused(app: &impl crate::telemetry::Host) {
    crate::telemetry::record(app, crate::telemetry::Fact::WindowOpened);
}

pub(crate) fn show_at_start(app: &impl MainWindow, hidden: bool) {
    if !hidden {
        show_main(app, None);
    }
}

pub fn apply_widget(app: &AppHandle, settings: WidgetSettings) {
    if let Some(w) = window(app, WIDGET) {
        let _ = w.set_always_on_top(settings.on_top);
        #[cfg(windows)]
        if settings.on_top {
            put_widget_on_top(app);
        }
        let _ = if settings.visible { w.show() } else { w.hide() };
    }
    if settings.visible {
        page_opened(app, WIDGET);
    }
    tell_shown(app);
}

/// Which of the windows with events are on screen. The main window reads the events for them, and only for the ones
/// shown; a page cannot tell that its window is hidden
#[derive(Clone, Serialize)]
struct ShownWindows {
    widget: bool,
    agenda: bool,
    /// a message may overtake the one before it: the page keeps to the one with the higher number
    number: u64,
}

static TOLD: AtomicU64 = AtomicU64::new(1);

fn shown_windows<R: Runtime>(app: &AppHandle<R>) -> ShownWindows {
    // before the look at the windows: a later message then never tells of an earlier state
    let number = TOLD.fetch_add(1, Ordering::SeqCst);
    let shown = |label| window(app, label).is_some_and(|w| w.is_visible().unwrap_or(false));
    ShownWindows { widget: shown(WIDGET), agenda: shown(AGENDA), number }
}

/// To the main window: after each change, and when it asks. From a thread of its own: the page's listener is put there
/// through the queue of the main thread, which stands still while the windows are made, and a message the main thread
/// sends itself passes that queue by. It would come before the listener and be lost
pub fn tell_shown<R: Runtime>(app: &AppHandle<R>) {
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = app.emit_to(MAIN, "windows-shown", shown_windows(&app));
    });
}

/// On the main thread, right after the window library has changed the window there
#[cfg(windows)]
fn put_widget_on_top(app: &AppHandle) {
    let handle = app.clone();
    let put = app.run_on_main_thread(move || {
        let Some(widget) = window(&handle, WIDGET) else { return };
        if let Err(e) = widget.hwnd().map_err(std::io::Error::other).and_then(|hwnd| crate::show_desktop::put_on_top(hwnd.0 as _)) {
            log::error!("widget: Windows refused to keep it on top: {e}");
        }
    });
    if let Err(e) = put {
        log::error!("widget: not kept on top: {e}");
    }
}

#[cfg(windows)]
fn keep_widget_on_shown_desktop(app: &AppHandle) {
    let Some(widget) = window(app, WIDGET) else { return };
    let kept = widget.hwnd().map_err(std::io::Error::other).and_then(|hwnd| crate::show_desktop::keep_visible(hwnd.0 as _));
    if let Err(e) = kept {
        log::error!("show desktop: the widget will hide with the other windows: {e}");
    }
}

/// Widget and autostart — for the "What else it can do" card and the settings window
#[derive(Serialize)]
pub struct DesktopState {
    pub widget: bool,
    pub on_top: bool,
    pub autostart: bool,
}

pub fn desktop_state(app: &AppHandle) -> DesktopState {
    let widget = config::load_widget(app);
    DesktopState {
        widget: widget.visible,
        on_top: widget.on_top,
        autostart: autostart::is_enabled(app),
    }
}

fn tray_items(app: &AppHandle) -> Option<CheckItems> {
    app.state::<TrayItems>().0.lock().ok().and_then(|i| i.clone())
}

/// A failure to write the widget settings is logged and counted
fn save_widget(app: &AppHandle, settings: WidgetSettings) {
    let _ = crate::checked(app, crate::telemetry::Op::SettingsSave, "save the widget", config::save_widget(app, settings));
}

/// Show or hide the widget, keep it on top or not: from the UI; the tray menu checkboxes follow
pub fn set_widget(app: &AppHandle, settings: WidgetSettings) {
    save_widget(app, settings);
    apply_widget(app, settings);
    if let Some(items) = tray_items(app) {
        let _ = items.widget.set_checked(settings.visible);
        let _ = items.on_top.set_checked(settings.on_top);
    }
}

/// Turns autostart on or off; returns what actually happened (it can be disabled
/// in Task Manager). The tray menu checkbox reflects the actual state
pub fn set_launch(app: &AppHandle, want: bool) -> bool {
    let actual = autostart::set_enabled(app, want);
    if let Some(items) = tray_items(app) {
        let _ = items.launch.set_checked(actual);
    }
    actual
}

/// Glass: blur of what is under the window, done by Windows.
/// Main window — system Acrylic, not under Calm; kept_glass.rs keeps it without the focus.
/// The widget is almost always unfocused, so it needs the "old" Acrylic via the accent policy:
/// it doesn't turn off for an inactive window. The Blur effect gives a black background on new Windows 11 builds.
pub fn apply_glass(app: &AppHandle<impl Runtime>, settings: &Settings) {
    apply_main_glass(app, settings);
    if let Some(w) = window(app, WIDGET) {
        set_accent_acrylic(&w, settings.widget_glass());
        round_corners(&w);
    }
    let state = serde_json::json!({ "glass": settings.glass, "widget_glass": settings.widget_glass() });
    let _ = app.emit("glass-changed", state);
}

pub fn apply_main_glass(app: &AppHandle<impl Runtime>, settings: &Settings) {
    if let Some(w) = window(app, MAIN) {
        let _ = if settings.main_glass() {
            w.set_effects(
                EffectsBuilder::new()
                    .effect(Effect::Acrylic)
                    .color(Color(0, 0, 0, 0))
                    .build(),
            )
        } else {
            w.set_effects(None)
        };
        #[cfg(windows)]
        keep_main_glass(&w);
    }
}

/// On the main thread, after the window library has put the Acrylic there or taken it away
#[cfg(windows)]
fn keep_main_glass<R: Runtime>(w: &WebviewWindow<R>) {
    let main = w.clone();
    let kept = w.run_on_main_thread(move || {
        if let Ok(hwnd) = main.hwnd() {
            crate::kept_glass::follow(hwnd.0 as _);
        }
    });
    if let Err(e) = kept {
        log::error!("glass: it goes without the focus: {e}");
    }
}

/// Turns Acrylic on or off via the undocumented but long-stable
/// user32 function SetWindowCompositionAttribute (also used by window-vibrancy and Rainmeter skins)
#[cfg(windows)]
fn set_accent_acrylic<R: Runtime>(w: &WebviewWindow<R>, enabled: bool) {
    use std::ffi::c_void;
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

    #[repr(C)]
    struct AccentPolicy {
        accent_state: u32,
        accent_flags: u32,
        gradient_color: u32,
        animation_id: u32,
    }
    #[repr(C)]
    struct CompositionData {
        attribute: u32,
        data: *mut c_void,
        size: usize,
    }
    type SetWindowCompositionAttribute = unsafe extern "system" fn(*mut c_void, *mut CompositionData) -> i32;

    const WCA_ACCENT_POLICY: u32 = 19;
    const ACCENT_DISABLED: u32 = 0;
    const ACCENT_ENABLE_ACRYLICBLURBEHIND: u32 = 4;
    // color in 0xAABBGGRR format; an almost transparent tint, the main color is set by CSS.
    // Fully zero opacity breaks the effect on some Windows builds
    const TINT: u32 = 0x10_00_00_00;

    let Ok(hwnd) = w.hwnd() else { return };
    let name: Vec<u16> = "user32.dll\0".encode_utf16().collect();
    unsafe {
        let user32 = LoadLibraryW(name.as_ptr());
        if user32.is_null() {
            return;
        }
        let Some(proc) = GetProcAddress(user32, c"SetWindowCompositionAttribute".as_ptr().cast()) else {
            return;
        };
        let set: SetWindowCompositionAttribute = std::mem::transmute(proc);
        let mut policy = AccentPolicy {
            accent_state: if enabled { ACCENT_ENABLE_ACRYLICBLURBEHIND } else { ACCENT_DISABLED },
            accent_flags: 0,
            gradient_color: TINT,
            animation_id: 0,
        };
        let mut data = CompositionData {
            attribute: WCA_ACCENT_POLICY,
            data: &mut policy as *mut _ as *mut c_void,
            size: std::mem::size_of::<AccentPolicy>(),
        };
        set(hwnd.0 as _, &mut data);
    }
}

#[cfg(not(windows))]
fn set_accent_acrylic<R: Runtime>(_w: &WebviewWindow<R>, _enabled: bool) {}

/// A frameless window in Windows 11 is square by default: ask DWM to round the corners and remove the border
#[cfg(windows)]
pub fn round_corners<R: Runtime>(w: &WebviewWindow<R>) {
    use windows_sys::Win32::Graphics::Dwm::{
        DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
        DwmSetWindowAttribute,
    };
    let Ok(hwnd) = w.hwnd() else { return };
    let corner = DWMWCP_ROUND;
    let border = DWMWA_COLOR_NONE;
    // on Windows 10 the attributes don't exist — the calls just return an error
    unsafe {
        DwmSetWindowAttribute(
            hwnd.0 as _,
            DWMWA_WINDOW_CORNER_PREFERENCE as u32,
            &corner as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&corner) as u32,
        );
        DwmSetWindowAttribute(
            hwnd.0 as _,
            DWMWA_BORDER_COLOR as u32,
            &border as *const _ as *const core::ffi::c_void,
            std::mem::size_of_val(&border) as u32,
        );
    }
}

#[cfg(not(windows))]
pub fn round_corners<R: Runtime>(_w: &WebviewWindow<R>) {}

/// Windows may refuse a window on a busy computer, and a second click may ask for it while the first is still making it
pub const SECOND_TRY_AFTER: std::time::Duration = std::time::Duration::from_millis(300);
pub const AT_ONCE: std::time::Duration = std::time::Duration::ZERO;

/// The window, made at the first try or the second, or the one that is there by then. pause: before the second one, none
/// on the main thread, which every window needs
pub fn make<R: Runtime>(app: &AppHandle<R>, label: &str, pause: std::time::Duration, build: impl Fn() -> tauri::Result<WebviewWindow<R>>) -> Option<WebviewWindow<R>> {
    let once = || {
        let e = match build() {
            Ok(made) => return Some(made),
            Err(e) => e,
        };
        let there = window(app, label);
        if there.is_none() {
            crate::logging::window_not_made(label, &e);
        }
        there
    };
    once().or_else(|| {
        std::thread::sleep(pause);
        once()
    })
}

pub fn alert_window(app: &AppHandle) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    WebviewWindowBuilder::new(app, ALERT, tauri::WebviewUrl::App("index.html?window=alert".into()))
        .title(app_title(app))
        // the window fits its height to the content by itself, like the widget
        .inner_size(460.0, 180.0)
        .resizable(false)
        .decorations(false)
        .always_on_top(true)
        .center()
        .focused(true)
}

/// Shows the prominent reminder window on top of all windows or updates the already open one
pub fn show_alert(app: &AppHandle) {
    if let Some(w) = window(app, ALERT) {
        let _ = app.emit_to(ALERT, "alerts-changed", ());
        let _ = w.show();
        let _ = w.set_focus();
        page_opened(app, ALERT);
        return;
    }
    if let Some(w) = make(app, ALERT, SECOND_TRY_AFTER, || alert_window(app).build()) {
        round_corners(&w);
        let _ = w.set_focus();
    }
}

pub fn close_alert<R: Runtime>(app: &AppHandle<R>) {
    if let Some(w) = window(app, ALERT) {
        let _ = w.close();
    }
}

/// The list of open reminders changed: the window redraws or closes if empty
pub fn alerts_changed(app: &AppHandle, empty: bool) {
    if empty {
        close_alert(app);
    } else {
        let _ = app.emit_to(ALERT, "alerts-changed", ());
    }
}

/// When the agenda hid because of focus loss. A click on the icon first takes focus from the agenda,
/// and without this mark the same click would open it again right away
#[derive(Default)]
pub struct AgendaHidden(Mutex<Option<std::time::Instant>>);

pub fn hide_agenda(app: &AppHandle) {
    if let Some(w) = window(app, AGENDA)
        && w.is_visible().unwrap_or(false)
    {
        let _ = w.hide();
        if let Ok(mut at) = app.state::<AgendaHidden>().0.lock() {
            *at = Some(std::time::Instant::now());
        }
        tell_shown(app);
    }
}

/// Focus left. Right after showing, the window briefly gives focus to its own web page,
/// so hide the agenda only if the window is still inactive after 200 ms
pub fn agenda_lost_focus(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        let focused = window(&app, AGENDA).and_then(|w| w.is_focused().ok()).unwrap_or(false);
        if !focused && !page_is_rebuilt(&app, AGENDA) {
            hide_agenda(&app);
        }
    });
}

/// Bottom right corner of the work area of the monitor with the icon: like system flyouts
fn agenda_position(app: &AppHandle, x: f64, y: f64) -> Option<tauri::PhysicalPosition<i32>> {
    let monitor = app.monitor_from_point(x, y).ok().flatten().or_else(|| app.primary_monitor().ok().flatten())?;
    Some(windowing::agenda_position(monitor.work_area(), monitor.scale_factor()))
}

pub fn agenda_window(app: &AppHandle) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    WebviewWindowBuilder::new(app, AGENDA, tauri::WebviewUrl::App("index.html?window=agenda".into()))
        .title(app_title(app))
        .inner_size(AGENDA_SIZE.0, AGENDA_SIZE.1)
        .resizable(false)
        .decorations(false)
        .skip_taskbar(true)
        .always_on_top(true)
        .visible(false)
}

/// Not from a click, so without its place on the screen: at the icon of the main one
#[cfg(windows)]
pub fn show_agenda(app: &AppHandle) {
    if window(app, AGENDA).is_none_or(|w| !w.is_visible().unwrap_or(false)) {
        toggle_agenda(app, 0.0, 0.0);
    }
}

/// Left click on the icon: show the agenda or hide it if it's open
fn toggle_agenda(app: &AppHandle, x: f64, y: f64) {
    let hidden_at = app.state::<AgendaHidden>().0.lock().ok().and_then(|at| *at);
    if windowing::recently_hidden(hidden_at, std::time::Instant::now()) {
        return;
    }
    let w = match window(app, AGENDA) {
        Some(w) => w,
        None => {
            let Some(w) = make(app, AGENDA, AT_ONCE, || agenda_window(app).build()) else { return };
            round_corners(&w);
            w
        }
    };
    if w.is_visible().unwrap_or(false) {
        let _ = w.hide();
        tell_shown(app);
        return;
    }
    if let Some(pos) = agenda_position(app, x, y) {
        let _ = w.set_position(pos);
    }
    let _ = app.emit_to(AGENDA, "agenda-shown", ());
    let _ = w.show();
    tell_shown(app);
    let _ = w.set_focus();
    page_opened(app, AGENDA);
}

pub fn app_title(app: &AppHandle) -> String {
    title_for(&app.config().identifier)
}

fn title_for(identifier: &str) -> String {
    if identifier.ends_with(DEV_IDENTIFIER_SUFFIX) { "Calm Calendar Dev" } else { "Calm Calendar" }.to_owned()
}

/// The windows of tauri.conf.json, "create": false there: Tauri would open them before the app's own setup
fn open_config_windows(app: &AppHandle) -> tauri::Result<()> {
    for config in &app.config().app.windows {
        #[cfg(all(windows, debug_assertions))]
        slow_window(&config.label);
        WebviewWindowBuilder::from_config(app, config)?.build()?;
    }
    Ok(())
}

/// Development build only: `CALM_DEMO_SLOW_WIDGET=3000` makes the window of the widget take so many ms, as on a busy
/// computer. Messages of Windows go on meanwhile, as while WebView2 is waited for, so the page of the main window loads
#[cfg(all(windows, debug_assertions))]
fn slow_window(label: &str) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, TranslateMessage};
    let asked = std::env::var("CALM_DEMO_SLOW_WIDGET").ok().and_then(|ms| ms.parse().ok());
    let Some(ms) = asked.filter(|_| label == WIDGET) else { return };
    let until = std::time::Instant::now() + std::time::Duration::from_millis(ms);
    while std::time::Instant::now() < until {
        let mut message = MSG::default();
        while unsafe { PeekMessageW(&mut message, std::ptr::null_mut(), 0, 0, PM_REMOVE) } != 0 {
            unsafe {
                TranslateMessage(&message);
                DispatchMessageW(&message);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
}

#[cfg(windows)]
pub fn config_window<'a>(app: &'a AppHandle, label: &str) -> tauri::Result<WebviewWindowBuilder<'a, Wry, AppHandle>> {
    let config = app.config().app.windows.iter().find(|w| w.label == label).ok_or(tauri::Error::WindowNotFound)?;
    let builder = WebviewWindowBuilder::from_config(app, config)?;
    Ok(if label == WIDGET { builder.always_on_top(config::load_widget(app).on_top) } else { builder })
}

/// What the main window and the widget have beside their configuration, for the ones made anew (pages.rs). On the main
/// thread, as the watch of the widget needs
#[cfg(windows)]
pub fn dress_windows(app: &AppHandle) {
    mark_config_windows(app);
    give_widget_its_layer(app);
    keep_widget_on_shown_desktop(app);
    apply_glass(app, &config::load_settings(app));
    crate::restart::follow_main_window(app);
    tell_shown(app);
}

/// The person may have changed the switch while the widget was made, and `apply_widget` found no window then. The window
/// library goes first: it does nothing if it takes the widget for one that follows the switch already
#[cfg(windows)]
fn give_widget_its_layer(app: &AppHandle) {
    let Some(widget) = window(app, WIDGET) else { return };
    let on_top = config::load_widget(app).on_top;
    let _ = widget.set_always_on_top(on_top);
    if let Err(e) = widget.hwnd().map_err(std::io::Error::other).and_then(|hwnd| crate::show_desktop::follow_switch(hwnd.0 as _, on_top)) {
        log::error!("widget: made anew, it does not follow its switch: {e}");
    }
}

fn mark_config_windows(app: &AppHandle) {
    let title = app_title(app);
    if let Some(w) = window(app, MAIN) {
        let _ = w.set_title(&title);
    }
    if let Some(w) = window(app, WIDGET) {
        let _ = w.set_title(&format!("{title} widget"));
    }
}

pub fn setup(app: &AppHandle, hidden: bool) -> tauri::Result<()> {
    open_config_windows(app)?;
    mark_config_windows(app);
    show_at_start(app, hidden);
    #[cfg(windows)]
    keep_widget_on_shown_desktop(app);
    let widget = config::load_widget(app);
    apply_widget(app, widget);
    // development build only: `CALM_DEMO_AGENDA=1 npx tauri dev` opens the agenda right away,
    // with the same code as a click on the tray icon
    #[cfg(debug_assertions)]
    if std::env::var_os("CALM_DEMO_AGENDA").is_some() {
        // after the main window, otherwise it takes focus and the agenda hides right away
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            toggle_agenda(&app, 0.0, 0.0);
        });
    }
    apply_glass(app, &config::load_settings(app));
    build_tray(app)
}

/// Tray menu items with checkboxes. The handler reads them from here because on a language change
/// the menu is recreated entirely.
#[derive(Default)]
pub struct TrayItems(Mutex<Option<CheckItems>>);

#[derive(Clone)]
struct CheckItems {
    widget: CheckMenuItem<Wry>,
    on_top: CheckMenuItem<Wry>,
    launch: CheckMenuItem<Wry>,
}

fn build_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let text = i18n::tray(i18n::current(app));
    let widget = config::load_widget(app);
    let open = MenuItem::with_id(app, "open", text.open, true, None::<&str>)?;
    let show_widget = CheckMenuItem::with_id(app, "widget", text.widget, true, widget.visible, None::<&str>)?;
    let on_top = CheckMenuItem::with_id(app, "on_top", text.on_top, true, widget.on_top, None::<&str>)?;
    let launch =
        CheckMenuItem::with_id(app, "autostart", text.autostart, true, autostart::is_enabled(app), None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", text.quit, true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let separator2 = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &show_widget, &on_top, &launch, &separator2, &quit])?;
    if let Ok(mut items) = app.state::<TrayItems>().0.lock() {
        *items = Some(CheckItems { widget: show_widget, on_top, launch });
    }
    Ok(menu)
}

/// Tray menu anew: after a language change
pub fn rebuild_tray_menu(app: &AppHandle) {
    if let (Some(tray), Ok(menu)) = (app.tray_by_id(TRAY), build_menu(app)) {
        let _ = tray.set_menu(Some(menu));
    }
}

fn on_menu(app: &AppHandle, id: &str) {
    let items = app.state::<TrayItems>().0.lock().ok().and_then(|i| i.clone());
    match (id, items) {
        ("open", _) => show_main(app, None),
        ("quit", _) => {
            if crate::quit::begin(app) {
                let app = app.clone();
                tauri::async_runtime::spawn(async move { crate::quit::end(&app).await });
            }
        }
        ("widget" | "on_top", Some(items)) => {
            let settings = WidgetSettings {
                visible: items.widget.is_checked().unwrap_or(true),
                on_top: items.on_top.is_checked().unwrap_or(false),
            };
            save_widget(app, settings);
            apply_widget(app, settings);
            crate::telemetry::record(app, crate::telemetry::Fact::WidgetChanged);
        }
        ("autostart", Some(items)) => {
            // failed (e.g. autostart is disabled in Task Manager) — the checkbox reflects the actual state
            set_launch(app, items.launch.is_checked().unwrap_or(false));
        }
        _ => {}
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let menu = build_menu(app)?;
    let tray = TrayIconBuilder::with_id(TRAY)
        .tooltip(app_title(app))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| on_menu(app, event.id().as_ref()))
        .on_tray_icon_event(|tray, event| {
            // left click — agenda for today and tomorrow, right click — menu
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                position,
                ..
            } = event
            {
                toggle_agenda(tray.app_handle(), position.x, position.y);
            }
        })
        .icon(tray_mark::image(config::load_settings(app).tray_palette, tray_px()));
    tray.build(app)?;
    Ok(())
}

fn show_tray(app: &AppHandle, visible: bool) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_visible(visible);
    }
}

/// Nothing in it can answer
fn page_is_down(_app: &AppHandle, _window: &str) -> bool {
    #[cfg(windows)]
    return _app.state::<crate::pages::Pages>().is_down(_window);
    #[cfg(not(windows))]
    false
}

impl crate::quit::Host for AppHandle {
    fn quit(&self) -> &crate::quit::Quit {
        self.state::<crate::quit::Quit>().inner()
    }

    fn windows(&self) -> Vec<String> {
        self.webview_windows().into_keys().filter(|window| !page_is_down(self, window)).collect()
    }

    fn take_off_screen(&self) {
        for window in self.webview_windows().values() {
            let _ = window.hide();
        }
        show_tray(self, false);
    }

    fn put_back(&self) {
        show_tray(self, true);
        apply_widget(self, config::load_widget(self));
        let app = self.clone();
        tauri::async_runtime::spawn(async move {
            if !app.state::<crate::reminders::Reminders>().open_alerts().await.is_empty() {
                show_alert(&app);
            }
        });
    }

    fn ask_pages(&self) {
        let _ = self.emit("quit-asked", ());
    }

    fn end(&self) {
        self.exit(0);
    }
}

pub fn set_tray_palette(app: &AppHandle, palette: tray_mark::Palette) {
    if let Some(tray) = app.tray_by_id(TRAY) {
        let _ = tray.set_icon(Some(tray_mark::image(palette, tray_px())));
    }
}

/// The size of a tray icon in pixels at the screen scale
#[cfg(windows)]
fn tray_px() -> i32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
    unsafe { GetSystemMetrics(SM_CXSMICON) }
}

#[cfg(not(windows))]
fn tray_px() -> i32 {
    32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identifier(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["identifier"].as_str().unwrap().to_owned()
    }

    #[test]
    fn the_main_window_is_told_which_windows_with_events_are_on_screen() {
        use tauri::Listener;
        let app = tauri::test::mock_app();
        let build = |label: &str| WebviewWindowBuilder::new(&app, label, Default::default()).build().unwrap();
        let (tell, told) = std::sync::mpsc::channel();
        build(MAIN).listen("windows-shown", move |event| tell.send((event.payload().to_owned(), std::thread::current().id())).unwrap());
        let mut last = 0;
        let mut comes = || {
            tell_shown(app.handle());
            let (message, thread) = told.recv_timeout(std::time::Duration::from_secs(5)).unwrap();
            // the caller's own thread may be the main one, whose messages overtake the listener of the page
            assert_ne!(thread, std::thread::current().id());
            let message: serde_json::Value = serde_json::from_str(&message).unwrap();
            let number = message["number"].as_u64().unwrap();
            assert!(number > last);
            last = number;
            (message["widget"].as_bool().unwrap(), message["agenda"].as_bool().unwrap())
        };
        assert_eq!(comes(), (false, false));
        // a window of the test app is always visible
        build(WIDGET);
        assert_eq!(comes(), (true, false));
        build(AGENDA);
        assert_eq!(comes(), (true, true));
    }

    #[test]
    fn a_window_refused_once_is_made_at_the_second_try_and_one_made_meanwhile_is_taken() {
        crate::test_log::capture();
        let app = tauri::test::mock_app();
        let build = || WebviewWindowBuilder::new(&app, ALERT, Default::default()).build();
        let tries = std::cell::Cell::new(0);
        let refused = |times: u32| {
            tries.set(tries.get() + 1);
            if tries.get() <= times { Err(tauri::Error::WindowNotFound) } else { build() }
        };
        assert!(make(app.handle(), ALERT, AT_ONCE, || refused(9)).is_none());
        assert_eq!(tries.replace(0), 2);
        assert_eq!(crate::test_log::release_lines("alert window not made").len(), 2);
        assert_eq!(make(app.handle(), ALERT, AT_ONCE, || refused(1)).unwrap().label(), ALERT);
        assert_eq!(tries.get(), 2);
        // the second click: the label is taken
        assert_eq!(make(app.handle(), ALERT, AT_ONCE, build).unwrap().label(), ALERT);
        assert_eq!(crate::test_log::release_lines("alert window not made").len(), 3);
    }

    #[test]
    fn dev_build_windows_say_dev() {
        assert_eq!(title_for(&identifier(include_str!("../tauri.dev.conf.json"))), "Calm Calendar Dev");
    }

    #[test]
    fn release_windows_keep_the_app_name() {
        assert_eq!(title_for(&identifier(include_str!("../tauri.conf.json"))), "Calm Calendar");
        assert_eq!(title_for(&identifier(include_str!("../tauri.e2e.conf.json"))), "Calm Calendar");
    }
}
