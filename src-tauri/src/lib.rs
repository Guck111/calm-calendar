mod autostart;
#[cfg(windows)]
mod clipboard;
mod config;
mod demo;
mod desktop;
mod drive;
mod error;
mod exit;
mod failure;
mod feeds;
mod google;
mod held;
mod i18n;
#[cfg(windows)]
mod kept_glass;
mod link;
mod logging;
mod mine;
mod oauth;
#[cfg(windows)]
mod pages;
#[cfg(windows)]
mod place;
mod proxy;
mod quick;
mod quit;
mod reminders;
mod resent;
#[cfg(windows)]
mod restart;
#[cfg(windows)]
mod session_end;
#[cfg(windows)]
mod revive;
mod settings;
#[cfg(windows)]
mod show_desktop;
mod sound;
mod store;
mod system_menu;
mod telemetry;
#[cfg(test)]
mod test_log;
#[cfg(test)]
mod test_server;
#[cfg(windows)]
mod toast;
mod traffic;
mod tray_mark;
mod update_schedule;
mod updater;
#[cfg(windows)]
mod webview2;
mod windowing;

use config::ClientSource;
use error::Result;
pub(crate) use failure::{checked, counted, failed, failed_before_exit};
use oauth::Auth;
use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State, WindowEvent};
use tauri_plugin_window_state::StateFlags;

/// What is kept of the windows between runs. Visibility is the app's: the main one is hidden on autostart,
/// the widget follows the setting
pub(crate) const SAVED_WINDOW_STATE: StateFlags =
    StateFlags::POSITION.union(StateFlags::SIZE).union(StateFlags::MAXIMIZED);

#[derive(Serialize)]
struct AuthStatus {
    client_source: ClientSource,
    accounts: Vec<oauth::AccountStatus>,
}

/// Changes the settings and writes them; a failure to write is logged and counted
pub(crate) fn save_settings(app: &AppHandle, change: impl FnOnce(&mut config::Settings) -> Result<()>) -> Result<config::Settings> {
    checked(app, telemetry::Op::SettingsSave, "save settings", config::update_settings(app, change))
}

#[tauri::command]
async fn auth_status(app: AppHandle) -> Result<AuthStatus> {
    let read = || Ok(AuthStatus { client_source: config::client_source(&app), accounts: app.state::<Auth>().accounts(&app)? });
    app.state::<reminders::Reminders>().auth_status(&app, read).await
}

#[tauri::command]
fn save_client_config(app: AppHandle, client_id: String, client_secret: String) -> Result<()> {
    checked(&app, telemetry::Op::SettingsSave, "save the Google client", config::save_client(&app, &client_id, &client_secret))
}

#[tauri::command]
async fn sign_in(app: AppHandle, auth: State<'_, Auth>, hint: Option<String>) -> Result<String> {
    // asking an account that is already signed in for one more permission is not a sign-in to count
    let counted = hint.is_none();
    if counted {
        telemetry::record(&app, telemetry::Fact::SignInStarted);
    }
    let steps = app.clone();
    let report: oauth::StepReporter = std::sync::Arc::new(move |step| {
        if counted {
            telemetry::record(&steps, telemetry::Fact::SignInStep(step));
        }
    });
    let result = auth.sign_in(&app, hint.as_deref(), report).await.map(|signed_in| app.state::<demo::Session>().end(signed_in));
    if counted {
        let fact = match &result {
            Ok(_) => telemetry::Fact::SignInOk,
            Err(e) => telemetry::Fact::SignInFailed(e),
        };
        telemetry::record(&app, fact);
    }
    match &result {
        Ok(email) => logging::lifecycle(logging::Lifecycle::SignedIn, &logging::mask(email)),
        Err(e) => logging::command_failed("sign-in", e),
    }
    result
}

/// The HTTP clients of the app by what they reach, for tests/system_proxy.rs and tests/windows_roots.rs. The updater
/// plugin builds its own for each check and download: `updater_asking`
#[doc(hidden)]
pub fn http_clients() -> [(&'static str, reqwest::Client); 3] {
    [
        ("google", Auth::new(String::new()).http().clone()),
        ("feeds", feeds::client()),
        ("statistics", telemetry::http_client().expect("the statistics client")),
    ]
}

/// The updater as the app sets it up, asking `latest` instead of GitHub
#[doc(hidden)]
pub fn updater_asking<R: tauri::Runtime>(app: &tauri::AppHandle<R>, latest: url::Url) -> tauri_plugin_updater::Updater {
    updater::asking(app, latest)
}

#[tauri::command]
fn sign_in_reopen(app: AppHandle, auth: State<'_, Auth>) -> Result<()> {
    auth.reopen_sign_in(&app)
}

#[tauri::command]
async fn copy_sign_in_link(app: AppHandle) -> Option<bool> {
    copy_off_the_async_threads(app, copy_link).await
}

/// The clipboard another app holds is waited for: on the main thread it would freeze the window, on a thread of
/// async work it would hold up the rest. A copy that panicked did not copy
async fn copy_off_the_async_threads<R: tauri::Runtime>(app: AppHandle<R>, copy: fn(&str) -> Option<Box<dyn oauth::CopiedLink>>) -> Option<bool> {
    tauri::async_runtime::spawn_blocking(move || app.state::<Auth>().copy_sign_in_link(copy))
        .await
        .unwrap_or(Some(false))
}

#[cfg(windows)]
fn copy_link(text: &str) -> Option<Box<dyn oauth::CopiedLink>> {
    clipboard::copy_link(text).map(|copied| Box::new(copied) as Box<dyn oauth::CopiedLink>)
}

#[cfg(not(windows))]
fn copy_link(_: &str) -> Option<Box<dyn oauth::CopiedLink>> {
    None
}

#[tauri::command]
fn sign_in_cancel(auth: State<'_, Auth>) {
    auth.cancel_sign_in();
}

/// account — which account to sign out of; without it — of all
#[tauri::command]
async fn sign_out(app: AppHandle, auth: State<'_, Auth>, reminders: State<'_, reminders::Reminders>, account: Option<String>) -> Result<()> {
    let left = auth.sign_out(&app, account.as_deref())?;
    app.state::<held::Held>().forget(account.as_deref());
    app.state::<resent::Unheard>().forget(account.as_deref());
    if let Some(account) = &account {
        desktop::alerts_changed(&app, reminders.forget_account(account).await);
    }
    let host = app.clone();
    tauri::async_runtime::spawn(async move { host.state::<Auth>().revoke(oauth::REVOKE_URL, left).await });
    logging::lifecycle(logging::Lifecycle::SignedOut, &account.as_deref().map(logging::mask).unwrap_or_else(|| "all accounts".into()));
    Ok(())
}

#[tauri::command]
async fn google_request(
    app: AppHandle,
    window: tauri::WebviewWindow,
    account: String,
    method: String,
    path: String,
    query: Option<Vec<(String, String)>>,
    body: Option<Value>,
) -> Result<Value> {
    let (auth, unheard) = (app.state::<Auth>(), app.state::<resent::Unheard>());
    let same = resent::Request { account: account.clone(), method: method.clone(), path: path.clone(), query: query.clone().unwrap_or_default(), body: body.clone() };
    let send = google::request(&app, &auth, &account, &method, &path, query.unwrap_or_default(), body);
    let result = unheard.once(window.label(), same, send).await;
    if let Err(e) = &result
        && google::counts(e)
    {
        let what = format!("Google {method} {} ({})", logging::path_shape(&path), logging::mask(&account));
        logging::operation_failed(telemetry::google_op(&method, &path), &what, e);
        telemetry::record(&app, telemetry::Fact::GoogleFailed { method: &method, path: &path, error: e });
    }
    result.map_err(|e| google::for_window(&app.state::<traffic::Traffic>(), &account, &method, &path, e))
}

/// "Upload from computer" in the event form: the system dialog picks a file, it goes to the account's Google Drive.
/// None — the dialog was closed without a choice
#[tauri::command]
async fn upload_attachment(
    app: AppHandle,
    window: tauri::WebviewWindow,
    auth: State<'_, Auth>,
    account: String,
) -> Result<Option<drive::Uploaded>> {
    if !auth.has_feature(&app, &account, oauth::Feature::Drive)? {
        return Err(error::Error::NoAccess);
    }
    let Some(path) = drive::pick_file(&app, &window).await else {
        return Ok(None);
    };
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let what = format!("Drive upload ({}, {})", drive::describe(&path, size), logging::mask(&account));
    let (http, path) = (auth.http(), path.as_path());
    let upload = |token: String| async move { drive::upload(http, &token, path).await };
    let result = google::authorized(&auth, &account, || auth.access_token(&app, &account), upload).await;
    match &result {
        Ok(_) => log::info!("{what}: done"),
        Err(e) => {
            failed(&app, telemetry::Op::DriveUpload, &what, e);
        }
    }
    result.map(Some)
}

/// Errors and important window events are written to the shared log
#[tauri::command]
fn log_message(window: tauri::Window, level: String, message: String, error_type: Option<String>) {
    logging::from_ui(&level, window.label(), error_type.as_deref(), &message);
}

/// An error the window did not handle, for the statistics: its type and positions in the built script file only.
/// The window is the one that called, not what it says it is
#[tauri::command]
fn window_failed(app: AppHandle, window: tauri::Window, kind: String, frames: String) {
    telemetry::record(&app, telemetry::Fact::WindowFailed { window: window.label(), kind: &kind, frames: &frames });
}

/// Log folder — for an email to support
#[tauri::command]
fn open_logs(app: AppHandle) -> Result<()> {
    checked(&app, telemetry::Op::LogsOpen, "open the logs folder", logging::open_folder(&app))
}

/// Whether the app was installed from Microsoft Store: only that build asks for a rating and gets its updates there
#[tauri::command]
async fn store_rating_available() -> bool {
    store::is_store_build()
}

pub struct FirstRun(bool);

#[tauri::command]
fn first_run(first: State<'_, FirstRun>) -> bool {
    first.0
}

/// Every language of Windows, the preferred one first: a page sees only the one of its interface
#[tauri::command]
async fn windows_languages() -> Result<Vec<String>> {
    i18n::windows_languages()
}

/// The Store's "Rate and review" dialog over the main window
#[tauri::command]
fn request_store_rating(app: AppHandle) {
    store::request_rating(&app);
}

/// The newer version found on GitHub, or in the Store build by the Store, that the main window offers
#[tauri::command]
fn update_found(found: State<'_, updater::Found>) -> Option<String> {
    found.version()
}

/// The MSI update of the version on offer did not install: the window says so on the card, declined or failed
#[tauri::command]
fn update_not_installed(not_installed: State<'_, updater::NotInstalled>, found: State<'_, updater::Found>) -> Option<&'static str> {
    not_installed.problem(found.version().as_deref())
}

/// "Update and restart": downloads the found version and starts its installer, which reopens the app.
/// The Store build opens its page in the Store
#[tauri::command]
async fn install_update(app: AppHandle) -> Result<()> {
    updater::install(&app).await
}

/// Open the main window from the widget or the tray agenda, on the needed day if necessary ("2026-11-04")
#[tauri::command]
fn open_main(app: AppHandle, date: Option<String>) {
    desktop::show_main(&app, date);
}

/// Hide the agenda at the tray icon (a button in it or Esc)
#[tauri::command]
fn hide_agenda(app: AppHandle) {
    desktop::hide_agenda(&app);
}

/// Download an .ics calendar by subscription link (from settings); the UI parses it. Only a network failure counts:
/// a wrong link or the site's own answer is not a failure of the app. The log line, with the site, is written by feeds
#[tauri::command]
async fn fetch_feed(app: AppHandle, url: String) -> error::Result<String> {
    let result = feeds::fetch(&url).await;
    if let Err(e) = &result
        && feeds::counts(e)
    {
        counted(&app, telemetry::Op::FeedFetch, e);
    }
    result
}

/// Open the settings window (gear in the main window) or raise the already open one.
/// Async: a window created in a sync command hangs the app for good on Windows
#[tauri::command]
async fn open_settings(app: AppHandle, section: Option<String>) {
    settings::show(&app, section.as_deref());
}

/// Close the settings window (cross or Esc in it)
#[tauri::command]
fn close_settings(app: AppHandle) {
    settings::close(&app);
}

/// Hide the quick add window (after creating or on Esc)
#[tauri::command]
fn hide_quick(app: AppHandle) {
    quick::hide(&app);
}

/// Hotkey for quick add from anywhere; None — turn off.
/// Taken by another program — an error, the setting doesn't change, the previous hotkey is restored
#[tauri::command]
fn set_quick_hotkey(app: AppHandle, hotkey: Option<String>) -> Result<()> {
    let previous = config::load_settings(&app).quick_hotkey;
    if let Err(e) = quick::register(&app, hotkey.as_deref()) {
        let _ = quick::register(&app, previous.as_deref());
        failed(&app, telemetry::Op::HotkeyRegister, "quick add shortcut", &e);
        return Err(e);
    }
    save_settings(&app, |s| {
        s.quick_hotkey = hotkey;
        Ok(())
    })?;
    Ok(())
}

/// An event of the anonymous usage statistics from the interface; names and props outside the list are ignored
#[tauri::command]
fn track(app: AppHandle, name: String, props: Option<std::collections::BTreeMap<String, String>>) {
    let props = props.unwrap_or_default();
    let pairs: Vec<(&str, &str)> = props.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    telemetry::record_from_interface(&app, &name, &pairs);
}

/// The "Send anonymous usage statistics" switch (`from`: settings, notice or sign_in); turning it off deletes the
/// events waiting to be sent and sends one stats_off with where it was turned off
#[tauri::command]
fn set_usage_stats(app: AppHandle, enabled: bool, from: String) -> Result<()> {
    telemetry::set_enabled(&app, enabled, &from)
}

/// Whether the main window has to show the notice about statistics: the app was updated from a version
/// without them (nothing is sent until the notice is answered) or from one that sent less
#[tauri::command]
fn stats_notice(app: AppHandle) -> bool {
    telemetry::notice_pending(&app)
}

/// The notice was answered: "OK" or "Turn off" (the latter after set_usage_stats)
#[tauri::command]
fn stats_notice_answered(app: AppHandle) {
    telemetry::notice_answered(&app);
}

#[tauri::command]
fn get_settings(app: AppHandle) -> config::Settings {
    config::load_settings(&app)
}

#[tauri::command]
fn get_desktop(app: AppHandle) -> desktop::DesktopState {
    desktop::desktop_state(&app)
}

/// visible, on_top: what to change; whatever isn't passed stays as it was
#[tauri::command]
fn set_widget(app: AppHandle, visible: Option<bool>, on_top: Option<bool>) {
    telemetry::record(&app, telemetry::Fact::WidgetChanged);
    desktop::set_widget(&app, config::load_widget(&app).changed(visible, on_top));
}

/// Every change of this window has reached Google or failed: the app may quit
#[tauri::command]
fn quit_ready(window: tauri::WebviewWindow, quit: State<'_, quit::Quit>) {
    quit.answered(window.label());
}

/// The main window listens for "windows-shown" now: what it missed is told again
#[tauri::command]
fn ask_shown_windows(app: AppHandle) {
    desktop::tell_shown(&app);
}

/// The page of the main window listens now: what was asked of it while it was not there
#[tauri::command]
fn take_held(window: tauri::WebviewWindow, held: State<'_, held::Held>) -> Vec<held::Message> {
    if window.label() == desktop::MAIN { held.take(std::time::Instant::now()) } else { vec![] }
}

/// Returns whether autostart is on after the attempt
#[tauri::command]
fn set_autostart(app: AppHandle, enabled: bool) -> bool {
    desktop::set_launch(&app, enabled)
}

trait GlassStore {
    fn save_glass(&self, change: impl FnOnce(&mut config::Settings) -> Result<()>) -> Result<config::Settings>;
}

impl GlassStore for AppHandle {
    fn save_glass(&self, change: impl FnOnce(&mut config::Settings) -> Result<()>) -> Result<config::Settings> {
        save_settings(self, change)
    }
}

#[tauri::command]
fn set_glass<R: tauri::Runtime>(app: AppHandle<R>, enabled: bool, widget: bool) -> Result<()>
where
    AppHandle<R>: GlassStore,
{
    let settings = app.save_glass(|s| {
        s.set_glass(enabled, widget);
        Ok(())
    })?;
    desktop::apply_glass(&app, &settings);
    Ok(())
}

/// Whether the style draws the main window on its own background (syncSolidMain in appearance.ts)
#[tauri::command]
fn set_solid_main(app: AppHandle, solid: bool) -> Result<()> {
    let mut changed = false;
    let settings = save_settings(&app, |s| {
        changed = s.solid_main != solid;
        s.solid_main = solid;
        Ok(())
    })?;
    if changed {
        desktop::apply_main_glass(&app, &settings);
    }
    Ok(())
}

#[tauri::command]
fn set_notifications(app: AppHandle, enabled: bool) -> Result<()> {
    save_settings(&app, |s| {
        s.notifications = enabled;
        Ok(())
    })?;
    if !enabled {
        tauri::async_runtime::spawn(async move {
            app.state::<reminders::Reminders>().keep_alerts_only(|| config::load_settings(&app).notifications).await;
        });
    }
    Ok(())
}

/// Prominent reminder: off, video meetings only or all timed events
#[tauri::command]
fn set_alerts(app: AppHandle, mode: config::AlertMode) -> Result<()> {
    save_settings(&app, |s| {
        s.alerts = mode;
        Ok(())
    })?;
    Ok(())
}

/// The reminder sound chosen in the settings: saved and played once, so the choice is heard
#[tauri::command]
fn set_reminder_sound(app: AppHandle, sound: sound::Sound) -> Result<()> {
    if sound == sound::Sound::Custom && config::load_settings(&app).custom_sound.is_none() {
        return Err(error::Error::UnsupportedFile);
    }
    save_settings(&app, |s| {
        s.sound = sound;
        Ok(())
    })?;
    let visit = app.state::<sound::Player>().visit();
    tauri::async_runtime::spawn(async move { sound::preview(&app, visit) });
    Ok(())
}

/// "Choose a file" for the reminder sound: the system dialog picks a WAV or MP3 file, its copy goes to the settings
/// folder and becomes the sound. Returns the file's name; None — the dialog was closed without a choice
#[tauri::command]
async fn choose_reminder_sound(app: AppHandle, window: tauri::WebviewWindow) -> Result<Option<String>> {
    let visit = app.state::<sound::Player>().visit();
    let Some(path) = sound::pick_file(&app, &window).await else {
        return Ok(None);
    };
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let what = format!("reminder sound ({})", drive::describe(&path, size));
    let chosen = (|| {
        let dir = config::config_dir(&app)?;
        let name = sound::store_custom(&dir, &path)?;
        config::update_settings(&app, |s| {
            s.sound = sound::Sound::Custom;
            s.custom_sound = Some(name.clone());
            Ok(())
        })?;
        sound::keep_only_custom(&dir, &name);
        Ok(name)
    })();
    match &chosen {
        Ok(_) => log::info!("{what}: chosen"),
        Err(e) => {
            failed(&app, telemetry::Op::SoundChoose, &what, e);
        }
    }
    let name = chosen?;
    sound::preview(&app, visit);
    Ok(Some(name))
}

/// Reminders currently in the window on top of all windows
#[tauri::command]
async fn get_alerts(reminders: State<'_, reminders::Reminders>) -> Result<Vec<reminders::Reminder>> {
    Ok(reminders.open_alerts().await)
}

#[tauri::command]
async fn dismiss_alert(app: AppHandle, reminders: State<'_, reminders::Reminders>, key: String) -> Result<()> {
    app.state::<sound::Player>().stop();
    let empty = reminders.dismiss(&key).await;
    desktop::alerts_changed(&app, empty);
    Ok(())
}

/// Snooze a reminder; the window shows again in minutes minutes (1 to 60)
#[tauri::command]
async fn snooze_alert(
    app: AppHandle,
    reminders: State<'_, reminders::Reminders>,
    key: String,
    minutes: i64,
) -> Result<()> {
    app.state::<sound::Player>().stop();
    let empty = reminders.snooze(&key, minutes).await;
    desktop::alerts_changed(&app, empty);
    Ok(())
}

/// UI language ("ru" or "en"): tray menu and the sign-in page in the browser
#[tauri::command]
fn set_language(app: AppHandle, language: String) -> Result<()> {
    let Some(lang) = i18n::Lang::parse(&language) else {
        return Ok(());
    };
    save_settings(&app, |s| {
        s.language = Some(lang.code().to_owned());
        Ok(())
    })?;
    desktop::rebuild_tray_menu(&app);
    Ok(())
}

/// The tray icon in the palette of the chosen style (trayPalette in appearance.ts)
#[tauri::command]
fn set_tray_icon(app: AppHandle, palette: tray_mark::Palette) -> Result<()> {
    save_settings(&app, |s| {
        s.tray_palette = palette;
        Ok(())
    })?;
    desktop::set_tray_palette(&app, palette);
    Ok(())
}

#[tauri::command]
fn set_private_notifications(app: AppHandle, enabled: bool) -> Result<()> {
    save_settings(&app, |s| {
        s.private_notifications = enabled;
        Ok(())
    })?;
    Ok(())
}

/// The whole new reminder schedule. With notifications off only
/// prominent reminders remain: they have their own setting, checked at show time
#[tauri::command]
async fn schedule_reminders(
    app: AppHandle,
    reminders: State<'_, reminders::Reminders>,
    items: Vec<reminders::Reminder>,
    unread: Vec<String>,
) -> Result<()> {
    reminders.schedule(items, &unread, || config::load_settings(&app).notifications).await;
    Ok(())
}

/// What has not reached Google yet, as the main window saved it. Not on the main thread: the disk may take its time. The
/// page waits for one answer before it writes again, or the later write may come first
#[tauri::command(async)]
fn mine_read(window: tauri::WebviewWindow, mine: State<'_, mine::Mine>) -> Result<Vec<(String, String)>> {
    mine.of_window(window.label())?.read()
}

#[tauri::command(async)]
fn mine_write(window: tauri::WebviewWindow, mine: State<'_, mine::Mine>, put: Vec<(String, String)>, remove: Vec<String>) -> Result<()> {
    mine.of_window(window.label())?.write(&put, &remove)
}

#[cfg(windows)]
fn webview2_ready() -> bool {
    use windows::ApplicationModel::Package;
    use windows_sys::Win32::UI::WindowsAndMessaging::MessageBoxW;

    webview2::ready(
        || tauri::webview_version().ok(),
        || Some(Package::Current().ok()?.InstalledLocation().ok()?.Path().ok()?.to_os_string().into()),
        |mut setup| { let _ = setup.status(); },
        |message, style| unsafe {
            MessageBoxW(std::ptr::null_mut(), message.as_ptr(), windows_sys::w!("Calm Calendar"), style)
        },
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    logging::install_panic_hook();
    #[cfg(windows)]
    if store::is_store_build() && !webview2_ready() {
        return;
    }
    // the log plugin goes first so that errors of other plugins get into it too
    let builder = tauri::Builder::default().plugin(logging::plugin());
    #[cfg(windows)]
    let builder = builder.manage(pages::Pages::default()).plugin(pages::plugin());
    builder
        // a second launch (e.g. from a shortcut) doesn't create a second instance, but shows the window
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| {
            quit::call_off(app);
            let launch = link::read(args);
            link::opened(app, launch.day);
            updater::started_again(app, launch.args);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(quick::plugin())
        .plugin(system_menu::plugin())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(SAVED_WINDOW_STATE)
                // the reminder window always opens in the center of the screen
                .with_denylist(&[desktop::ALERT, desktop::AGENDA, quick::QUICK, settings::SETTINGS])
                .build(),
        )
        .manage(demo::Session::default())
        .manage(traffic::Traffic::default())
        .manage(reminders::Reminders::default())
        .manage(sound::Player::default())
        .manage(desktop::TrayItems::default())
        .manage(desktop::AgendaHidden::default())
        .manage(quit::Quit::default())
        .manage(held::Held::default())
        .manage(mine::Mine::default())
        .manage(resent::Unheard::default())
        .setup(|app| {
            let details = format!("Calm Calendar {} on {} {}", app.package_info().version, std::env::consts::OS, std::env::consts::ARCH);
            logging::lifecycle(logging::Lifecycle::Started, &details);
            app.manage(Auth::new(app.config().identifier.clone()));
            #[cfg(windows)]
            session_end::watch(app.handle());
            // before the sign-in migration below writes the accounts file. Version 0.4 had no such file
            // but kept its one account elsewhere: an update from it is not a first run
            let first_run = config::is_first_run(app.handle());
            app.manage(FirstRun(first_run));
            let restarted = updater::restarted_after_update(app.handle());
            let launch = link::launch();
            let start = windowing::start(launch.args.into_iter(), autostart::launched_at_startup(), restarted);
            // statistics read the autostart switch of this run and count its failure once they are set up
            let autostart = autostart::setup(app.handle());
            link::register(app.handle());
            telemetry::setup(app.handle(), first_run, start.at_sign_in);
            if let Err(e) = autostart {
                autostart::failed(app.handle(), &e);
            }
            // the old version's sign-in (single account) moves into the account list. A first run has none and writes
            // no accounts file: ended before the window kept the style, it leaves the next start a first run too
            if !first_run {
                oauth::migrate_legacy(app.handle());
            }
            updater::start(app.handle());
            held::watch(app.handle());
            mine::setup(app.handle());
            // the windows open here, after the state their pages ask for at once
            desktop::setup(app.handle(), start.hidden)?;
            // an update starts the app with the arguments it had: that day was opened then
            if let Some(day) = launch.day.filter(|_| !restarted) {
                link::opened(app.handle(), Some(day));
            }
            #[cfg(windows)]
            if autostart::is_packaged(app.handle()) {
                restart::after_update(app.handle(), start.at_sign_in);
            }
            quick::setup(app.handle());
            reminders::start(app.handle().clone());
            Ok(())
        })
        .on_window_event(|window, event| {
            // the main window's cross hides it to the tray, quitting is via the tray menu
            if let WindowEvent::CloseRequested { api, .. } = event
                && window.label() == desktop::MAIN
            {
                api.prevent_close();
                let _ = window.hide();
                // settings belong to the main window: without it they have no reason to stay on screen
                settings::close(window.app_handle());
            }
            if let WindowEvent::Focused(focused) = event
                && windowing::opens_main(window, *focused)
            {
                desktop::main_focused(window.app_handle());
            }
            // the agenda at the tray icon hides as soon as focus leaves
            if let WindowEvent::Focused(false) = event {
                if window.label() == desktop::AGENDA {
                    desktop::agenda_lost_focus(window.app_handle());
                }
                if window.label() == quick::QUICK {
                    quick::lost_focus(window.app_handle());
                }
            }
            if let WindowEvent::Destroyed = event
                && [desktop::WIDGET, desktop::AGENDA].contains(&window.label())
            {
                desktop::tell_shown(window.app_handle());
            }
            // however the settings were closed, a sound being tried out in them must not play on or start late
            if let WindowEvent::Destroyed = event
                && window.label() == settings::SETTINGS
            {
                window.state::<sound::Player>().settings_closed();
            }
            // the reminder window was closed with Alt+F4, not a button: forget all open reminders
            if let WindowEvent::Destroyed = event
                && window.label() == desktop::ALERT
                && !desktop::page_is_rebuilt(window.app_handle(), desktop::ALERT)
            {
                let app = window.app_handle().clone();
                tauri::async_runtime::spawn(async move {
                    app.state::<sound::Player>().stop();
                    app.state::<reminders::Reminders>().dismiss_all().await;
                });
            }
        })
        .invoke_handler(tauri::generate_handler![
            auth_status,
            demo::demo_generation,
            demo::demo_read,
            demo::demo_write,
            demo::demo_clear,
            save_client_config,
            sign_in,
            sign_in_reopen,
            copy_sign_in_link,
            sign_in_cancel,
            sign_out,
            google_request,
            upload_attachment,
            open_main,
            get_settings,
            get_desktop,
            set_widget,
            ask_shown_windows,
            take_held,
            set_autostart,
            set_glass,
            set_solid_main,
            set_notifications,
            set_private_notifications,
            set_language,
            set_tray_icon,
            schedule_reminders,
            set_alerts,
            set_reminder_sound,
            choose_reminder_sound,
            get_alerts,
            dismiss_alert,
            snooze_alert,
            hide_agenda,
            hide_quick,
            open_settings,
            fetch_feed,
            close_settings,
            set_quick_hotkey,
            log_message,
            window_failed,
            open_logs,
            store_rating_available,
            first_run,
            windows_languages,
            request_store_rating,
            update_found,
            update_not_installed,
            install_update,
            track,
            set_usage_stats,
            stats_notice,
            stats_notice_answered,
            quit_ready,
            mine_read,
            mine_write
        ])
        .build(tauri::generate_context!())
        .expect("error while running tauri application")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event {
                exit::prepare(app, &app.state::<mine::Mine>(), &app.state::<Auth>());
            }
            // only a quit ends the app, and it has a code: no window may be left while they are made anew (pages.rs)
            if let tauri::RunEvent::ExitRequested { code: None, api, .. } = &event {
                api.prevent_exit();
            }
        });
}

#[cfg(test)]
mod tests {
    macro_rules! command {
        ($name:ident) => {{
            let _ = super::$name;
            stringify!($name)
        }};
    }

    #[test]
    fn auth_status_exposes_only_account_identity_and_grants_to_the_window() {
        let status = super::AuthStatus {
            client_source: super::ClientSource::Build,
            accounts: vec![super::oauth::AccountStatus {
                email: "work@example.com".into(),
                signed_in: true,
                features: vec![super::oauth::Feature::Tasks],
            }],
        };
        assert_eq!(serde_json::to_value(status).unwrap(), serde_json::json!({
            "client_source": "build",
            "accounts": [{"email": "work@example.com", "signed_in": true, "features": ["tasks"]}]
        }));
    }

    #[test]
    fn the_window_calls_the_updater_and_the_sign_in_link_by_their_rust_names() {
        let update = include_str!("../../src/shared/api/update.ts");
        let bridge = include_str!("../../src/shared/api/bridge.ts");
        for (name, script) in [(command!(update_found), update), (command!(update_not_installed), update), (command!(install_update), update), (command!(copy_sign_in_link), bridge)] {
            assert!(script.contains(&format!("(\"{name}\")")), "{name}");
        }
    }

    #[test]
    fn the_start_the_sign_in_and_out_and_google_failures_reach_the_release_log_by_name() {
        let lib = include_str!("lib.rs");
        for (signature, call) in [
            ("pub fn run()", "logging::lifecycle(logging::Lifecycle::Started, "),
            ("\nasync fn sign_in(", "logging::lifecycle(logging::Lifecycle::SignedIn, "),
            ("\nasync fn sign_out(", "logging::lifecycle(logging::Lifecycle::SignedOut, "),
            ("\nasync fn google_request(", "logging::operation_failed(telemetry::google_op(&method, &path), "),
        ] {
            assert!(function_source(lib, signature).contains(call), "{signature}");
        }
    }

    #[test]
    fn a_window_learns_of_a_pause_and_a_request_the_app_held_back_is_no_failure_of_google() {
        let request = function_source(include_str!("lib.rs"), "\nasync fn google_request(");
        let (told, answered) = request.split_once("telemetry::record(").unwrap();
        assert!(told.contains("\n        && google::counts(e)\n    {\n"));
        assert!(answered.ends_with("\n    result.map_err(|e| google::for_window(&app.state::<traffic::Traffic>(), &account, &method, &path, e))"));
        assert!(told.contains("\n    let result = unheard.once(window.label(), same, send).await;\n"));
        let google = function_source(include_str!("google.rs"), "\npub async fn request(");
        assert!(google.ends_with("\n    ask(&app.state::<Traffic>(), auth, account, || auth.access_token(app, account), &method, &url, body.as_ref()).await"));
    }

    #[test]
    fn the_main_window_is_told_whenever_the_widget_or_the_tray_agenda_is_shown_or_hidden() {
        let desktop = include_str!("desktop.rs");
        let told_after = |function: &str, change: &str| {
            let source = function_source(desktop, function);
            let (_, after) = source.split_once(change).unwrap_or_else(|| panic!("{function}{change}"));
            let next_exit = after.find("return").unwrap_or(after.len());
            assert!(after[..next_exit].contains("    tell_shown(app);\n") || after.ends_with("    tell_shown(app);"), "{function}{change}");
        };
        told_after("\npub fn apply_widget(", "if settings.visible { w.show() } else { w.hide() };");
        told_after("\npub fn hide_agenda(", "w.hide();");
        told_after("\nfn toggle_agenda(", "w.hide();");
        told_after("\nfn toggle_agenda(", "w.show();");
        assert!(function_source(include_str!("lib.rs"), "\nfn ask_shown_windows(").ends_with("\n    desktop::tell_shown(&app);"));
        assert!(run_source().contains("\n            ask_shown_windows,\n"));
        let closed = "if let WindowEvent::Destroyed = event\n                && [desktop::WIDGET, desktop::AGENDA].contains(&window.label())\n            {\n                desktop::tell_shown(window.app_handle());\n            }\n";
        assert!(run_source().contains(closed));
    }

    #[test]
    fn a_sign_out_takes_off_the_reminders_and_answers_without_waiting_for_google() {
        let sign_out = function_source(include_str!("lib.rs"), "\nasync fn sign_out(");
        let places = ["auth.sign_out(", "<held::Held>().forget(account.as_deref())", "<resent::Unheard>().forget(account.as_deref())", "reminders.forget_account(", "async_runtime::spawn(async move { host.state::<Auth>().revoke(oauth::REVOKE_URL, left)"].map(|call| sign_out.find(call).expect(call));
        assert!(places.is_sorted());
    }

    #[test]
    fn a_token_google_refuses_is_renewed_for_a_file_too_and_a_refused_sign_in_is_forgotten() {
        assert!(function_source(include_str!("lib.rs"), "\nasync fn upload_attachment(").contains("google::authorized(&auth, &account, "));
        let oauth = include_str!("oauth.rs").replace("\r\n", "\n");
        let access_token = &oauth[oauth.find("pub async fn access_token(").unwrap()..];
        assert!(access_token[..access_token.find("\n    }\n").unwrap()].contains("forget_refused_token(app, &self.identifier, account, &refresh)"));
    }

    #[test]
    fn the_window_log_sends_each_argument_of_log_message_by_its_rust_name() {
        let script = include_str!("../../src/shared/lib/log.ts").replace("\r\n", "\n");
        let log = &script[script.find("export const log = ").unwrap()..];
        let log = &log[..log.find("\n};\n").unwrap()];
        let command = function_source(include_str!("lib.rs"), "\nfn log_message(");
        let arguments = &command[command.find('(').unwrap() + 1..command.find(')').unwrap()];
        let names: Vec<_> = arguments.split(", ").filter_map(|argument| argument.split_once(": ")).map(|(name, _)| name).filter(|name| *name != "window").collect();
        assert_eq!(names.len(), 3, "{arguments}");
        assert!(log.contains(&format!("invoke({:?}", command!(log_message))));
        for name in names {
            let mut words = name.split('_');
            let camel: String = words.next().into_iter().map(str::to_owned).chain(words.map(|w| w[..1].to_uppercase() + &w[1..])).collect();
            assert!(log.contains(&format!("{camel}:")) || log.contains(&format!("{{ {camel},")), "{camel}");
        }
    }

    fn function_source(file: &str, signature: &str) -> String {
        let source = file.replace("\r\n", "\n");
        let function = &source[source.find(signature).unwrap_or_else(|| panic!("{signature}"))..];
        function[..function.find("\n}\n").unwrap()].to_owned()
    }

    #[test]
    fn the_widget_stays_on_the_shown_desktop_from_the_start_of_the_app() {
        assert!(function_source(include_str!("desktop.rs"), "\npub fn setup(").contains("\n    keep_widget_on_shown_desktop(app);\n"));
    }

    #[cfg(windows)]
    #[test]
    fn the_widget_made_anew_after_a_crash_follows_the_switch_changed_meanwhile() {
        assert!(function_source(include_str!("desktop.rs"), "\npub fn dress_windows(").contains("\n    give_widget_its_layer(app);\n"));
        let layer = function_source(include_str!("desktop.rs"), "\nfn give_widget_its_layer(");
        assert!(layer.find("set_always_on_top(").unwrap() < layer.find("follow_switch(").unwrap());
    }

    #[cfg(windows)]
    #[test]
    fn a_widget_switched_on_top_is_put_there_after_the_window_library_did_its_part() {
        let apply = function_source(include_str!("desktop.rs"), "\npub fn apply_widget(");
        let (_, after) = apply.split_once("set_always_on_top(settings.on_top);").unwrap();
        assert!(after.contains("\n        if settings.on_top {\n            put_widget_on_top(app);\n"));
    }

    fn run_source() -> String {
        function_source(include_str!("lib.rs"), "pub fn run()")
    }

    #[test]
    fn only_a_store_launch_checks_webview2_before_tauri_caches_the_runtime_state() {
        let run = run_source();
        let (before_builder, _) = run.split_once("tauri::Builder::default()").unwrap();
        assert!(before_builder.contains("#[cfg(windows)]\n    if store::is_store_build() && !webview2_ready() {\n        return;\n    }"));
        let windows = function_source(include_str!("lib.rs"), "fn webview2_ready()");
        for call in ["webview2::ready(", "tauri::webview_version()", "Package::Current().ok()?.InstalledLocation()", "setup.status()", "MessageBoxW("] {
            assert!(windows.contains(call), "{call}");
        }
    }

    #[test]
    fn a_chosen_style_and_the_glass_switch_reach_the_window_the_widget_and_the_tray_at_once() {
        let (lib, desktop) = (include_str!("lib.rs"), include_str!("desktop.rs"));
        for (file, function, call) in [
            (lib, "\nfn set_solid_main(", "\n    if changed {\n        desktop::apply_main_glass(&app, &settings);\n"),
            (lib, "\nfn set_tray_icon(", "\n    desktop::set_tray_palette(&app, palette);\n"),
            (desktop, "\npub fn apply_glass(", "\n    apply_main_glass(app, settings);\n"),
            (desktop, "\npub fn apply_glass(", "\n        set_accent_acrylic(&w, settings.widget_glass());\n"),
            (desktop, "\npub fn apply_main_glass(", " if settings.main_glass() {\n"),
            (desktop, "\npub fn apply_main_glass(", "\n        #[cfg(windows)]\n        keep_main_glass(&w);\n"),
            (desktop, "\npub fn set_tray_palette(", " tray.set_icon(Some(tray_mark::image(palette, tray_px())));\n"),
        ] {
            assert!(function_source(file, function).contains(call), "{call}");
        }
    }

    #[test]
    fn the_window_learns_whether_this_is_the_first_start_found_before_any_window_wrote_its_settings() {
        let install = include_str!("../../src/shared/api/install.ts");
        assert!(install.contains(&format!("(\"{}\")", command!(first_run))));
        let run = run_source();
        let at = |line: &str| run.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(at("app.manage(FirstRun(first_run));") < at("oauth::migrate_legacy(app.handle());"));
        assert!(run.contains("if !first_run {\n                oauth::migrate_legacy(app.handle());\n            }"));
        let handlers = &run[at("tauri::generate_handler![")..];
        let handlers = &handlers[..handlers.find("])").unwrap()];
        assert!(handlers.lines().any(|line| line.trim() == format!("{},", command!(first_run))));
        use tauri::Manager;
        for first in [true, false] {
            let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
            app.manage(super::FirstRun(first));
            assert_eq!(super::first_run(app.state()), first);
        }
    }

    /// Tauri opens the windows with "create" before the setup of the app, and their pages call commands at once
    #[test]
    fn no_window_opens_before_the_state_its_page_asks_for_is_there() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let windows = config["app"]["windows"].as_array().unwrap();
        assert_eq!(windows.len(), 2);
        for window in windows {
            assert_eq!(window["create"], false, "{}", window["label"]);
        }
        let run = run_source();
        let at = |line: &str| run.find(line).unwrap_or_else(|| panic!("{line}"));
        let opened = at("desktop::setup(app.handle(), start.hidden)?;");
        for ready in ["app.manage(Auth::new(", "app.manage(FirstRun(first_run));", "telemetry::setup(app.handle()", "oauth::migrate_legacy(app.handle());", "updater::start(app.handle());"] {
            assert!(at(ready) < opened, "{ready}");
        }
        let desktop = include_str!("desktop.rs").replace("\r\n", "\n");
        assert!(desktop.contains("pub fn setup(app: &AppHandle, hidden: bool) -> tauri::Result<()> {\n    open_config_windows(app)?;\n"));
    }

    #[test]
    fn every_command_is_registered_so_the_page_never_calls_one_that_is_missing() {
        let run = run_source();
        let handlers = &run[run.find("tauri::generate_handler![").unwrap()..];
        let handlers = &handlers[..handlers.find("])").unwrap()];
        let registered: Vec<&str> = handlers.lines().skip(1).map(|line| line.trim().trim_end_matches(',')).filter(|name| !name.is_empty()).collect();
        let source = include_str!("lib.rs").replace("\r\n", "\n");
        let source = source.replace("\n#[tauri::command(async)]\n", "\n#[tauri::command]\n");
        let commands: Vec<&str> = source
            .split("\n#[tauri::command]\n")
            .skip(1)
            .map(|command| command.trim_start_matches("async ").trim_start_matches("fn ").split(['<', '(']).next().unwrap())
            .collect();
        assert!(commands.len() > 40);
        let missing: Vec<_> = commands.iter().filter(|name| !registered.contains(name)).collect();
        assert!(missing.is_empty(), "{missing:?}");
        let appearance = include_str!("../../src/shared/lib/appearance.ts");
        for name in [command!(set_tray_icon), command!(set_solid_main)] {
            assert!(appearance.contains(&format!("invoke(\"{name}\",")), "{name}");
        }
    }

    /// Tauri runs the commands that are not async one after another, in the order the page called them
    #[test]
    fn quick_changes_of_the_notifications_the_reminder_sound_and_the_glass_are_saved_in_the_order_they_were_made() {
        let source = include_str!("lib.rs").replace("\r\n", "\n");
        assert!(source.contains("\n#[tauri::command]\nfn set_glass<"));
        for name in [command!(set_notifications), command!(set_reminder_sound), command!(set_solid_main)] {
            assert!(source.contains(&format!("\n#[tauri::command]\nfn {name}(")), "{name}");
        }
    }

    #[test]
    fn a_sound_being_tried_out_stops_however_the_settings_were_closed() {
        assert!(run_source().contains(
            "if let WindowEvent::Destroyed = event\n                && window.label() == settings::SETTINGS\n            {\n                window.state::<sound::Player>().settings_closed();"
        ));
    }

    #[test]
    fn a_start_handed_over_to_the_running_app_brings_the_update_that_did_not_install() {
        let run = run_source();
        let another_start = &run[run.find("tauri_plugin_single_instance::init(|app, args, _cwd| {").unwrap()..];
        assert!(another_start[..another_start.find("}))").unwrap()].contains("updater::started_again(app, launch.args);"));
    }

    #[test]
    fn a_start_by_a_link_opens_its_day_once_the_windows_are_there_and_not_again_after_an_update() {
        let run = run_source();
        let at = |line: &str| run.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(at("let autostart = autostart::setup(app.handle());") < at("link::register(app.handle());"));
        assert!(at("desktop::setup(app.handle(), start.hidden)?;") < at("if let Some(day) = launch.day.filter(|_| !restarted) {\n                link::opened(app.handle(), Some(day));"));
    }

    #[test]
    fn no_other_code_reads_the_arguments_a_link_may_have_brought() {
        for source in [include_str!("lib.rs"), include_str!("updater.rs"), include_str!("windowing.rs"), include_str!("desktop.rs"), include_str!("restart.rs")] {
            let code = source.split("\nmod tests {").next().unwrap();
            assert!(!code.contains("env::args"));
        }
    }

    #[test]
    fn the_window_shows_after_an_update_and_the_updater_and_statistics_start_after_autostart_is_known() {
        let run = run_source();
        let at = |line: &str| run.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(run.contains("let restarted = updater::restarted_after_update(app.handle());"));
        assert!(run.contains("windowing::start(launch.args.into_iter(), autostart::launched_at_startup(), restarted);"));
        assert!(at("let autostart = autostart::setup(app.handle());") < at("telemetry::setup(app.handle()"));
        assert!(at("let autostart = autostart::setup(app.handle());") < at("updater::start(app.handle());"));
        assert!(at("telemetry::setup(app.handle()") < at("if let Err(e) = autostart {"));
        assert!(run.contains("if let Err(e) = autostart {\n                autostart::failed(app.handle(), &e);"));
    }

    #[test]
    fn the_packaged_app_opens_again_after_windows_closed_it_for_an_update_as_its_main_window_was() {
        let run = run_source();
        let at = |line: &str| run.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(run.contains("#[cfg(windows)]\n            if autostart::is_packaged(app.handle()) {\n                restart::after_update(app.handle(), start.at_sign_in);\n            }"));
        assert!(at("let autostart = autostart::setup(app.handle());") < at("restart::after_update(app.handle(), start.at_sign_in);"));
        assert!(at("desktop::setup(app.handle(), start.hidden)?;") < at("restart::after_update(app.handle(), start.at_sign_in);"));
    }

    #[test]
    fn every_window_ignores_f10_and_alt_pressed_alone() {
        assert!(run_source().contains(".plugin(system_menu::plugin())"));
    }

    #[test]
    fn quit_in_the_tray_menu_lets_the_pages_send_what_waits_and_a_new_start_calls_it_off() {
        let desktop = include_str!("desktop.rs").replace("\r\n", "\n");
        assert!(desktop.contains("(\"quit\", _) => {\n            if crate::quit::begin(app) {\n                let app = app.clone();\n                tauri::async_runtime::spawn(async move { crate::quit::end(&app).await });"));
        let host = &desktop[desktop.find("impl crate::quit::Host for AppHandle {").unwrap()..];
        let put_back = &host[host.find("fn put_back(").unwrap()..host.find("fn ask_pages(").unwrap()];
        for back in ["show_tray(self, true)", "apply_widget(self,", "open_alerts().await.is_empty() {\n                show_alert(&app);"] {
            assert!(put_back.contains(back), "{back}");
        }
        assert!(run_source().contains("init(|app, args, _cwd| {\n            quit::call_off(app);\n            let launch = link::read(args);\n            link::opened(app, launch.day);"));
        assert!(run_source().contains("\n            quit_ready,\n"));
        assert!(function_source(include_str!("lib.rs"), "\nfn quit_ready(").contains("quit.answered(window.label());"));
    }

    #[test]
    fn the_file_of_what_waits_for_google_is_open_before_the_windows_and_answers_the_main_one_alone() {
        let run = run_source();
        assert!(run.find("mine::setup(app.handle());").unwrap() < run.find("desktop::setup(app.handle(), start.hidden)?;").unwrap());
        for command in [command!(mine_read), command!(mine_write)] {
            assert!(function_source(include_str!("lib.rs"), &format!("\nfn {command}(")).contains("mine.of_window(window.label())?"));
        }
    }

    #[test]
    fn an_ending_windows_session_does_the_exit_work_and_quits_through_the_event_loop() {
        assert!(run_source().contains("app.manage(Auth::new(app.config().identifier.clone()));\n            #[cfg(windows)]\n            session_end::watch(app.handle());\n"));
        let exit = include_str!("exit.rs").replace("\r\n", "\n");
        assert!(exit.contains(
            "        || prepare(app, &app.state::<Mine>(), &app.state::<Auth>()),\n        || app.save_window_state(crate::SAVED_WINDOW_STATE),\n        || app.exit(0),\n"
        ));
    }

    /// Each source file as the app and its tests
    fn sources(dir: &std::path::Path) -> Vec<(std::path::PathBuf, String, String)> {
        std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .flat_map(|path| {
                if path.is_dir() {
                    return sources(&path);
                }
                let source = std::fs::read_to_string(&path).unwrap().replace("\r\n", "\n");
                let (app, tests) = source.split_once("#[cfg(test)]\nmod tests").unwrap_or((&source, ""));
                vec![(path.clone(), app.to_owned(), tests.to_owned())]
            })
            .collect()
    }

    fn src() -> std::path::PathBuf {
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src")
    }

    fn clients_in(source: &str) -> usize {
        ["Client::builder(", "Client::new(", "ClientBuilder::new(", "reqwest::get(", "blocking::get("]
            .iter()
            .map(|built| source.matches(built).count())
            .sum()
    }

    #[test]
    fn every_way_reqwest_builds_a_client_is_counted() {
        for built in [
            "reqwest::Client::builder()",
            "reqwest::Client::new()",
            "Client::builder()",
            "Client::new()",
            "reqwest::ClientBuilder::new()",
            "ClientBuilder::new()",
            "reqwest::get(url)",
            "reqwest::blocking::get(url)",
            "reqwest::blocking::Client::new()",
        ] {
            assert_eq!(clients_in(built), 1, "{built}");
        }
    }

    #[test]
    fn every_http_client_the_app_builds_is_on_the_list_the_proxy_and_certificate_tests_check() {
        // the updater plugin builds its own
        let built: usize = sources(&src()).iter().map(|(_, app, _)| clients_in(app)).sum();
        assert_eq!(built, super::http_clients().len());
    }

    /// With a proxy set on the computer that runs the tests, a request to their local servers would go to it
    #[test]
    fn the_tests_reach_their_local_servers_past_the_proxy_of_the_computer() {
        // lib.rs holds the patterns of these checks
        for (path, _, tests) in sources(&src()).into_iter().filter(|(path, ..)| !path.ends_with("lib.rs")) {
            let own = ["Client::builder().no_proxy()", "Client::builder().proxy("].map(|set| tests.matches(set).count());
            assert_eq!(clients_in(&tests), own.iter().sum::<usize>(), "{}", path.display());
        }
    }

    #[test]
    fn the_card_hears_why_the_update_on_offer_did_not_install() {
        let source = include_str!("lib.rs").replace("\r\n", "\n");
        let command = &source[source.find("fn update_not_installed(").unwrap()..];
        assert!(command[..command.find("\n}\n").unwrap()].contains("{\n    not_installed.problem(found.version().as_deref())"));
    }

    #[test]
    fn both_exits_take_the_sign_in_link_off_before_they_wait_for_the_statistics() {
        assert!(run_source().contains("if let tauri::RunEvent::Exit = event {\n                exit::prepare(app, &app.state::<mine::Mine>(), &app.state::<Auth>());\n            }"));
        let updater = include_str!("updater.rs").replace("\r\n", "\n");
        assert!(updater.contains("fn prepare_exit(app: &AppHandle) {\n    app.state::<Closing>().let_go(app, || {\n        crate::exit::prepare(app, &app.state::<crate::mine::Mine>(), &app.state::<crate::oauth::Auth>());"));
        let mut waiting: Vec<_> = sources(&src()).into_iter().filter(|(path, app, _)| app.contains("save_waiting(") && !path.ends_with("wiring_tests.rs")).map(|(path, ..)| path).collect();
        waiting.sort();
        assert_eq!(waiting, [src().join("exit.rs"), src().join("telemetry").join("mod.rs")]);
    }

    struct Copied;

    impl super::oauth::CopiedLink for Copied {
        fn take_off_now(self: Box<Self>) {}
    }

    /// Copies the waiting link once a busy clipboard is free; only a thread made for blocking work may wait like that
    fn a_busy_clipboard(link: &str) -> Option<Box<dyn super::oauth::CopiedLink>> {
        assert_eq!(link, "link");
        tokio::runtime::Handle::current().block_on(async {});
        std::thread::sleep(std::time::Duration::from_millis(400));
        Some(Box::new(Copied))
    }

    #[tokio::test(flavor = "current_thread")]
    async fn copying_the_sign_in_link_waits_for_a_busy_clipboard_without_holding_up_other_async_work() {
        use tauri::Manager;
        let app = tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap();
        app.manage(super::Auth::new("test"));
        let _waiting = app.state::<super::Auth>().inner().begin_pending("link".into(), std::sync::Arc::new(|_| {}));
        let started = std::time::Instant::now();
        let other = async {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            started.elapsed()
        };
        let (copied, other_done) = tokio::join!(super::copy_off_the_async_threads(app.handle().clone(), a_busy_clipboard), other);
        assert_eq!(copied, Some(true));
        assert!(other_done < std::time::Duration::from_millis(200), "{other_done:?}");
    }
}
