//! The page of a window dies while the app lives: WebView2 tells, and nobody but the app brings it back. Without the page
//! of the main window nothing is read from Google, reminded of anew or sent. What to do is decided in revive.rs.
//! The app itself is never restarted for it: Rust keeps the reminders and the requests on their way to Google

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::plugin::{Builder, TauriPlugin};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Manager, Runtime, Webview, WebviewWindow, Wry};
use tauri_plugin_window_state::AppHandleExt;
use webview2_com::Microsoft::Web::WebView2::Win32::{
    COREWEBVIEW2_PROCESS_FAILED_KIND, COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED, COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED,
    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE, COREWEBVIEW2_PROCESS_FAILED_REASON, ICoreWebView2ProcessFailedEventArgs,
    ICoreWebView2ProcessFailedEventArgs2,
};
use webview2_com::ProcessFailedEventHandler;
use webview2_windows_core::Interface;
use windows_sys::Win32::UI::WindowsAndMessaging::{IDRETRY, MB_ICONERROR, MB_RETRYCANCEL, MB_RTLREADING, MessageBoxW};

use crate::desktop::{self, AGENDA, ALERT, MAIN, WIDGET};
use crate::place::{self, Handle, Place, Places};
use crate::revive::{Failure, Revival, Step};
use crate::{held, i18n, logging, quick, quit, resent, settings, telemetry};

/// Windows takes a moment to end the old windows
const OLD_WINDOWS_GONE: Duration = Duration::from_secs(10);

/// Before the windows are tried again: a second or two is all WebView2 may need
const BEFORE_NEXT_TRY: Duration = Duration::from_secs(2);

/// WebView2 refuses to reload a page also when its engine has just fallen, and tells of that a moment later
const ENGINE_FALL_TOLD: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Pages {
    revival: Mutex<Revival>,
    /// kept until every window is made: after a failed attempt some of the old ones are gone already
    places: Mutex<Option<Places>>,
    /// the number of the engine that draws each window
    engines: Mutex<HashMap<String, u64>>,
    /// windows whose page is on its way back
    reloaded: Mutex<HashSet<String>>,
}

impl Pages {
    pub fn is_rebuilding(&self, window: &str) -> bool {
        self.revival.lock().unwrap().is_rebuilding(window)
    }

    pub fn is_down(&self, window: &str) -> bool {
        self.revival.lock().unwrap().is_down(window)
    }
}

/// Every window, also one made anew, has its page watched from the start
pub fn plugin() -> TauriPlugin<Wry> {
    Builder::new("pages")
        .on_webview_ready(watch)
        .on_page_load(|webview, load| {
            if load.event() == PageLoadEvent::Finished {
                give_keyboard_back(webview);
            }
        })
        .build()
}

/// The page that died took the keyboard with it, though its window stays in front: the keys would do nothing, and quick
/// add and the tray agenda would not notice that the person left them
fn give_keyboard_back(webview: &Webview) {
    let was_reloaded = webview.state::<Pages>().reloaded.lock().unwrap().remove(webview.label());
    if was_reloaded && webview.window().is_focused().unwrap_or(false) {
        let _ = webview.set_focus();
    }
}

fn watch(webview: Webview) {
    let app = webview.app_handle().clone();
    let label = webview.label().to_owned();
    let pages = app.state::<Pages>();
    let engine_number = pages.revival.lock().unwrap().made(&label);
    pages.engines.lock().unwrap().insert(label.clone(), engine_number);
    let watched = webview.with_webview(move |page| {
        let told = ProcessFailedEventHandler::create(Box::new(move |_, args| {
            let (failure, details) = args.map_or((Failure::Helper, String::new()), |args| described(&args));
            failed(&app, &label, engine_number, failure, &details);
            Ok(())
        }));
        let added = unsafe { page.controller().CoreWebView2().and_then(|core| core.add_ProcessFailed(&told, &mut 0)) };
        if let Err(e) = added {
            log::error!("a page is not watched: {e}");
        }
    });
    if let Err(e) = watched {
        log::error!("a page is not watched: {e}");
    }
}

fn failure_of(kind: COREWEBVIEW2_PROCESS_FAILED_KIND) -> Failure {
    match kind {
        COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => Failure::Engine,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => Failure::Page,
        COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => Failure::Hung,
        _ => Failure::Helper,
    }
}

/// The failure, and the codes of WebView2 for the log. A code it does not give is left at 0, a failure without its kind
/// is no reason to touch a window
fn described(args: &ICoreWebView2ProcessFailedEventArgs) -> (Failure, String) {
    let (mut kind, mut reason, mut exit_code) = (COREWEBVIEW2_PROCESS_FAILED_KIND::default(), COREWEBVIEW2_PROCESS_FAILED_REASON::default(), 0);
    unsafe {
        if let Err(e) = args.ProcessFailedKind(&mut kind) {
            return (Failure::Helper, format!("no kind {:#x}", e.code().0));
        }
        if let Ok(more) = args.cast::<ICoreWebView2ProcessFailedEventArgs2>() {
            let _ = more.Reason(&mut reason);
            let _ = more.ExitCode(&mut exit_code);
        }
    }
    (failure_of(kind), format!("kind {} reason {} exit code {exit_code:#x}", kind.0, reason.0))
}

fn failed(app: &AppHandle, window: &str, engine_number: u64, failure: Failure, details: &str) {
    let quitting = app.state::<quit::Quit>().is_quitting();
    let now = Instant::now();
    let (step, current, logged) = {
        let pages = app.state::<Pages>();
        let mut revival = pages.revival.lock().unwrap();
        let current = revival.engine_number() == engine_number;
        let logged = current && revival.is_logged(window, failure, now);
        (revival.failed(window, engine_number, failure, quitting, now), current, logged)
    };
    if logged {
        logging::page_failed(window, &format!("{failure:?} {details} -> {step:?}"));
    }
    if !current {
        return;
    }
    match failure {
        Failure::Page => {
            page_gone(app, window);
            count(app, window);
        }
        Failure::Engine => {
            app.webview_windows().keys().for_each(|window| page_gone(app, window));
            count(app, "engine");
        }
        Failure::Hung | Failure::Helper => {}
    }
    carry_out(app, step, (failure == Failure::Page).then_some(window));
}

/// The catalogue has no kind of its own for it: a window error of an unknown type
fn count(app: &AppHandle, window: &str) {
    telemetry::record(app, telemetry::Fact::WindowFailed { window, kind: "other", frames: "none" });
}

fn page_gone<R: Runtime>(app: &AppHandle<R>, window: &str) {
    if window == MAIN {
        app.state::<held::Held>().page_gone();
    }
    app.state::<resent::Unheard>().page_gone(window);
    app.state::<quit::Quit>().answered(window);
}

/// The person opened the window: a page given up is tried again
pub fn opened(app: &AppHandle, window: &str) {
    let step = app.state::<Pages>().revival.lock().unwrap().opened(window, Instant::now());
    carry_out(app, step, Some(window));
}

/// window: the one whose page fell; None: the engine did
fn carry_out(app: &AppHandle, step: Step, window: Option<&str>) {
    let (app, window) = (app.clone(), window.map(str::to_owned));
    match step {
        Step::Nothing => {}
        Step::Reload => {
            if let Some(window) = window.and_then(|label| app.get_webview_window(&label)) {
                reload(&app, &window);
            }
        }
        // not on the main thread: it makes the windows, and shows no other while a message waits for an answer
        Step::Rebuild => drop(std::thread::spawn(move || rebuild(&app))),
        Step::RebuildLater => drop(std::thread::spawn(move || {
            std::thread::sleep(BEFORE_NEXT_TRY);
            if app.state::<quit::Quit>().is_quitting() {
                app.state::<Pages>().revival.lock().unwrap().rebuilt(false, true, Instant::now());
            } else {
                rebuild(&app);
            }
        })),
        Step::GiveUp => drop(std::thread::spawn(move || tell(&app, window.as_deref()))),
    }
}

fn reload(app: &AppHandle, window: &WebviewWindow) {
    let app = app.clone();
    let label = window.label().to_owned();
    let engine_number = app.state::<Pages>().revival.lock().unwrap().engine_number();
    app.state::<Pages>().reloaded.lock().unwrap().insert(label.clone());
    let refused = move |why: String| {
        log::error!("{label}: the page was not reloaded: {why}");
        app.state::<Pages>().revival.lock().unwrap().reload_refused(&label, engine_number);
        let (app, label) = (app.clone(), label.clone());
        std::thread::spawn(move || {
            std::thread::sleep(ENGINE_FALL_TOLD);
            let pages = app.state::<Pages>();
            let still_down = {
                let revival = pages.revival.lock().unwrap();
                revival.engine_number() == engine_number && revival.is_down(&label)
            };
            if still_down {
                tell(&app, Some(&label));
            }
        });
    };
    let not_asked = refused.clone();
    let asked = window.with_webview(move |page| {
        if let Err(e) = unsafe { page.controller().CoreWebView2().and_then(|core| core.Reload()) } {
            refused(e.to_string());
        }
    });
    if let Err(e) = asked {
        not_asked(e.to_string());
    }
}

fn rebuild(app: &AppHandle) {
    app.state::<Pages>().revival.lock().unwrap().begin_try();
    let made = make_anew(app);
    if let Err(e) = &made {
        log::error!("the windows were not made anew: {e}");
    }
    let quitting = app.state::<quit::Quit>().is_quitting();
    let (step, asked) = {
        let pages = app.state::<Pages>();
        let mut revival = pages.revival.lock().unwrap();
        let step = revival.rebuilt(made.is_ok(), quitting, Instant::now());
        (step, if step == Step::Nothing && !quitting { revival.take_asked() } else { vec![] })
    };
    logging::windows_made_anew(&format!("{} -> {step:?}", made.is_ok()));
    if step == Step::Nothing && !quitting {
        catch_up(app, &asked);
    }
    carry_out(app, step, None);
}

/// What was asked while the windows were made: a hotkey, a click at the tray, a reminder that came
fn catch_up(app: &AppHandle, asked: &[String]) {
    for window in asked {
        match window.as_str() {
            MAIN => desktop::show_main(app, None),
            quick::QUICK => quick::show(app),
            settings::SETTINGS => settings::show(app, None),
            AGENDA => desktop::show_agenda(app),
            _ => {}
        }
    }
    let reminders = app.state::<crate::reminders::Reminders>();
    if app.get_webview_window(ALERT).is_none() && !tauri::async_runtime::block_on(reminders.open_alerts()).is_empty() {
        desktop::show_alert(app);
    }
}

fn make_anew(app: &AppHandle) -> tauri::Result<()> {
    let pages = app.state::<Pages>();
    let mut kept = pages.places.lock().unwrap();
    let places = kept.take().map_or_else(|| place::take(app), |before| before.look_again(app));
    let places = kept.insert(places);
    let host = app.clone();
    // the places of the main window and the widget, for the windows made anew too
    app.run_on_main_thread(move || {
        if let Err(e) = host.save_window_state(crate::SAVED_WINDOW_STATE) {
            log::warn!("the places of the windows were not saved: {e}");
        }
    })?;
    end_windows(app)?;
    places.old_ones_gone();
    let mut missing = None;
    let mut back = HashSet::new();
    for place in &places.windows {
        if place.shown || [MAIN, WIDGET].contains(&place.label.as_str()) {
            // one that cannot be made does not hold up the others
            match put_back(app, place, places.gone_to(app)) {
                Ok(()) => drop(back.insert(place.label.clone())),
                Err(e) => {
                    log::error!("{}: not made anew: {e}", place.label);
                    missing = Some(e);
                }
            }
        }
    }
    places.back = back;
    let host = app.clone();
    app.run_on_main_thread(move || desktop::dress_windows(&host))?;
    let opened = pages.revival.lock().unwrap().opened_meanwhile();
    places.give_focus_back(app, &opened);
    if let Some(e) = missing {
        return Err(e);
    }
    *kept = None;
    Ok(())
}

/// The settings before the main window that owns them. A window made since the engine fell has a page and stays
fn end_windows(app: &AppHandle) -> tauri::Result<()> {
    let pages = app.state::<Pages>();
    let now = pages.revival.lock().unwrap().engine_number();
    let engines = pages.engines.lock().unwrap().clone();
    let mut windows: Vec<_> = app.webview_windows().into_values().filter(|w| engines.get(w.label()) != Some(&now)).collect();
    windows.sort_by_key(|w| w.label() == MAIN);
    windows.iter().try_for_each(WebviewWindow::destroy)?;
    let started = Instant::now();
    while windows.iter().any(|w| app.get_webview_window(w.label()).is_some_and(|now| now.hwnd().ok() == w.hwnd().ok())) {
        if started.elapsed() > OLD_WINDOWS_GONE {
            return Err(tauri::Error::Io(std::io::Error::other("the old windows are still there")));
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    Ok(())
}

/// A hotkey or a reminder may have opened its window meanwhile
fn put_back(app: &AppHandle, place: &Place, gone_to: Option<Handle>) -> tauri::Result<()> {
    let label = place.label.as_str();
    if app.get_webview_window(label).is_some() {
        return Ok(());
    }
    let builder = match label {
        AGENDA => desktop::agenda_window(app),
        ALERT => desktop::alert_window(app),
        quick::QUICK => quick::window(app),
        settings::SETTINGS => settings::window(app, None)?,
        _ => desktop::config_window(app, label)?,
    };
    let window = match builder.visible(false).focused(false).build() {
        Err(_) if app.get_webview_window(label).is_some() => return Ok(()),
        built => built?,
    };
    if ![MAIN, WIDGET].contains(&label) {
        desktop::round_corners(&window);
        place.move_there(&window);
    }
    if label == ALERT && tauri::async_runtime::block_on(app.state::<crate::reminders::Reminders>().open_alerts()).is_empty() {
        return window.close();
    }
    // the widget may have been switched on or off meanwhile
    let shown = if label == WIDGET { crate::config::load_widget(app).visible } else { place.shown };
    if shown && !app.state::<quit::Quit>().is_quitting() {
        place.show(&window, gone_to);
    } else {
        place.keep_hidden(&window);
    }
    Ok(())
}

/// given_up: the window; None: all of them
fn concerns(given_up: Option<&str>, window: &str) -> bool {
    given_up.is_none_or(|given_up| given_up == window)
}

#[derive(Debug, PartialEq)]
enum Way<'a> {
    MessageOver(&'a str),
    Notification,
    Nothing,
}

/// A window on the screen says it with a message over it; the hidden main window, which also stops the reminders of new
/// events, with a notification. Any other hidden window is tried again when it is opened
fn way_to_tell<'a>(given_up: Option<&str>, on_screen: &[&'a str]) -> Way<'a> {
    match on_screen.iter().find(|window| concerns(given_up, window)) {
        Some(window) => Way::MessageOver(window),
        None if concerns(given_up, MAIN) => Way::Notification,
        None => Way::Nothing,
    }
}

fn tell(app: &AppHandle, window: Option<&str>) {
    if app.state::<quit::Quit>().is_quitting() {
        return;
    }
    let windows = app.webview_windows();
    let on_screen: Vec<&str> = windows.iter().filter(|(_, w)| w.is_visible().unwrap_or(false)).map(|(label, _)| label.as_str()).collect();
    let lang = i18n::current(app);
    let told = if concerns(window, MAIN) { i18n::calendar_given_up(lang) } else { i18n::window_given_up(lang) };
    match way_to_tell(window, &on_screen) {
        Way::MessageOver(label) => {
            let text: Vec<u16> = told.encode_utf16().chain([0]).collect();
            let title: Vec<u16> = desktop::app_title(app).encode_utf16().chain([0]).collect();
            let rtl = if lang.dir() == "rtl" { MB_RTLREADING } else { 0 };
            let owner = windows[label].hwnd().map_or(std::ptr::null_mut(), |hwnd| hwnd.0 as _);
            if unsafe { MessageBoxW(owner, text.as_ptr(), title.as_ptr(), MB_ICONERROR | MB_RETRYCANCEL | rtl) } == IDRETRY {
                opened(app, label);
            }
        }
        Way::Notification => {
            let host = app.clone();
            let open = move || desktop::show_main(&host, None);
            let content = crate::toast::xml(&desktop::app_title(app), told, None, false, None);
            if let Err(e) = crate::toast::show(&app.config().identifier, &content, open) {
                log::warn!("not told that the main window stopped: {e}");
            }
        }
        Way::Nothing => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Emitter;

    #[test]
    fn the_hidden_main_window_given_up_is_told_of_with_a_notification_and_one_on_the_screen_with_a_message() {
        assert_eq!(way_to_tell(Some(MAIN), &[WIDGET]), Way::Notification);
        assert_eq!(way_to_tell(None, &[]), Way::Notification);
        assert_eq!(way_to_tell(Some(MAIN), &[WIDGET, MAIN]), Way::MessageOver(MAIN));
        assert_eq!(way_to_tell(None, &[WIDGET]), Way::MessageOver(WIDGET));
        assert_eq!(way_to_tell(Some(WIDGET), &[MAIN]), Way::Nothing);
    }

    #[tokio::test]
    async fn a_page_that_is_gone_leaves_its_deletion_to_the_next_one_and_its_requests_wait() {
        let app = tauri::test::mock_app();
        app.manage(held::Held::default());
        app.manage(resent::Unheard::default());
        app.manage(quit::Quit::default());
        held::watch(app.handle());
        let (held, unheard) = (app.state::<held::Held>(), app.state::<resent::Unheard>());
        let deleted = async |answer: &str| {
            let request = resent::Request { account: "me@gmail.com".into(), method: "DELETE".into(), path: "/event".into(), query: vec![], body: None };
            unheard.once(MAIN, request, async { Ok(answer.into()) }).await.unwrap()
        };
        app.state::<quit::Quit>().begin([MAIN.to_owned()].into_iter());
        held.take(Instant::now());
        deleted("first").await;
        page_gone(app.handle(), WIDGET);
        app.emit("open-tasks", ()).unwrap();
        assert_eq!(held.take(Instant::now()), []);
        assert_eq!(deleted("second").await, "second");
        page_gone(app.handle(), MAIN);
        app.emit("open-tasks", ()).unwrap();
        assert_eq!(held.take(Instant::now()).len(), 1);
        assert_ne!(deleted("third").await, "third");
        let quit = app.state::<quit::Quit>();
        let nobody_is_waited_for = quit.may_go(Duration::from_secs(60));
        assert!(tokio::time::timeout(Duration::from_secs(5), nobody_is_waited_for).await.unwrap());
    }

    #[test]
    fn each_kind_of_webview2_is_taken_for_what_its_documentation_says() {
        for (kind, failure) in [(0, Failure::Engine), (1, Failure::Page), (2, Failure::Hung), (3, Failure::Helper), (4, Failure::Helper), (6, Failure::Helper), (99, Failure::Helper)] {
            assert_eq!(failure_of(COREWEBVIEW2_PROCESS_FAILED_KIND(kind)), failure, "{kind}");
        }
    }
}
