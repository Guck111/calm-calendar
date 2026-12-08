//! Updates of the installers from GitHub releases (NSIS, MSI): a minute after the start and then once a day the app
//! asks GitHub for latest.json, and the main window offers the newer version it names.
//! A packaged app (the Store's MSIX, or a package registered by hand) never asks: the Store updates it, and an app that
//! replaced itself would break the package and the Store's rules. Development and test builds never ask either.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterBuilder, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

use crate::error::{Error, Result};

const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";
const FIRST_CHECK_AFTER_START: i64 = 60;
const RETRY_AFTER_FAILURE: i64 = 60 * 60;
const DAY: i64 = 24 * 60 * 60;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
const STALL_TIMEOUT: Duration = Duration::from_secs(60);
const MAIN_THREAD_WAIT: Duration = Duration::from_secs(5);
const STATE_FILE: &str = "updater.json";
const RESTART_MARK: &str = "updated.json";
/// The installer restarts the app within seconds; a mark older than this was left by an install that never ended
/// (the computer turned off while Windows asked for administrator rights), and the next start at sign-in stays in
/// the tray
const RESTART_MARK_LIFETIME: i64 = 15 * 60;
pub const UPDATE_FOUND: &str = "update-found";
/// The watcher of an MSI update starts the old version again with this and msiexec's code when nothing was installed
const NOT_INSTALLED_ARG: &str = "--update-not-installed=";
/// msiexec's code when the person refused Windows' request for administrator rights
const DECLINED_CODE: &str = "1602";
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// The newer version the last check found, kept to be installed when asked
pub struct Found<T = Update>(Mutex<Option<T>>);

impl<T> Default for Found<T> {
    fn default() -> Self {
        Self(Mutex::new(None))
    }
}

impl<T: Clone> Found<T> {
    fn get(&self) -> Option<T> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// An answer replaces what the last one found, also with nothing: a release taken back is no longer offered.
    /// A failure keeps it. false: GitHub could not be reached, try again soon
    fn record(&self, checked: Result<Option<T>>) -> bool {
        match checked {
            Ok(found) => {
                *self.0.lock().unwrap_or_else(|e| e.into_inner()) = found;
                true
            }
            Err(e) => !retried_soon(&e),
        }
    }
}

impl Found {
    pub fn version(&self) -> Option<String> {
        self.get().map(|update| update.version)
    }
}

/// The updater's exit hook ran: the tray is gone and the windows are hidden, so an installer that then fails to start
/// leaves only a restart
#[derive(Default)]
pub struct Closing(AtomicBool);

impl Closing {
    /// The tray and the windows go only together with the mark that a failed installer has to restart the app
    fn let_go(&self, tray_and_windows: impl FnOnce()) {
        self.0.store(true, Ordering::SeqCst);
        tray_and_windows();
    }

    fn restarts_after(&self, installed: &Result<()>) -> bool {
        installed.is_err() && self.0.load(Ordering::SeqCst)
    }
}

/// The MSI update before this start did not install: msiexec's code, which the watcher started this version with.
/// A later start hands its arguments over to this one: the person opened the app while Windows asked for the rights
#[derive(Default)]
pub struct NotInstalled(Mutex<Option<String>>);

impl NotInstalled {
    fn from_args(args: impl IntoIterator<Item = String>) -> Self {
        Self(Mutex::new(args.into_iter().find_map(|arg| arg.strip_prefix(NOT_INSTALLED_ARG).map(str::to_owned))))
    }

    fn code(&self) -> Option<String> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    /// false: the later start brought no update that did not install
    fn take_over(&self, later: NotInstalled) -> bool {
        let Some(code) = later.code() else { return false };
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(code);
        true
    }

    /// What the statistics count: nothing when the person refused Windows' request, like a cancel of their own anywhere
    /// else. msiexec's code is a Windows error code and is counted as one
    fn failure(&self) -> Option<Error> {
        let code = self.code().filter(|code| code != DECLINED_CODE)?;
        Some(match code.parse() {
            Ok(code) => std::io::Error::from_raw_os_error(code).into(),
            Err(_) => Error::other(format!("msiexec ended with code {code}")),
        })
    }

    /// What the card says: declined, Windows' request for administrator rights refused; failed, anything else
    pub fn problem(&self) -> Option<&'static str> {
        self.code().map(|code| if code == DECLINED_CODE { "declined" } else { "failed" })
    }
}

#[derive(Serialize, Deserialize)]
struct Checked {
    at: i64,
}

#[derive(Serialize, Deserialize)]
struct Marked {
    at: i64,
}

#[derive(Default)]
struct Schedule {
    last_check: Option<i64>,
    last_failure: Option<i64>,
    at_once: bool,
}

impl Schedule {
    fn from_saved(last_check: Option<i64>) -> Self {
        Self { last_check, ..Self::default() }
    }

    /// After an update that did not install, the person waits for the card: the first check goes at once, and one
    /// that fails is tried again in an hour, not a day after the last check
    fn at_start(last_check: Option<i64>, not_installed: bool) -> Self {
        if not_installed {
            Self { at_once: true, ..Self::default() }
        } else {
            Self::from_saved(last_check)
        }
    }

    fn wait(&self, now: i64, started: i64) -> u64 {
        if self.at_once {
            return 0;
        }
        seconds_until_check(now, started, self.last_check, self.last_failure)
    }

    /// true: the check went through, and its time is to be saved
    fn record(&mut self, went_through: bool, at: i64) -> bool {
        self.at_once = false;
        if went_through {
            self.last_check = Some(at);
        } else {
            self.last_failure = Some(at);
        }
        went_through
    }
}

fn checks(identifier: &str, debug_build: bool, packaged: bool) -> bool {
    identifier == RELEASE_IDENTIFIER && !debug_build && !packaged
}

fn enabled(identifier: &str) -> bool {
    checks(identifier, cfg!(debug_assertions), crate::autostart::is_packaged())
}

fn seconds_until_check(now: i64, started: i64, last_check: Option<i64>, last_failure: Option<i64>) -> u64 {
    let after_start = started + FIRST_CHECK_AFTER_START;
    let after_check = last_check.map_or(after_start, |last| after_start.max(last + DAY));
    let due = last_failure.map_or(after_check, |failed| after_check.max(failed + RETRY_AFTER_FAILURE));
    (due - now).clamp(0, DAY) as u64
}

/// GitHub could not be reached: worth asking again soon. A missing or broken latest.json waits for the next day
fn retried_soon(e: &Error) -> bool {
    matches!(e, Error::Network { .. })
}

/// A failed request keeps the chain of its causes, which tells why the connection failed
pub(crate) fn app_error(e: tauri_plugin_updater::Error) -> Error {
    match e {
        tauri_plugin_updater::Error::Reqwest(request) if !broken_file(&request) => request.into(),
        e @ tauri_plugin_updater::Error::Network(_) => Error::network(e.to_string()),
        e => Error::other(e.to_string()),
    }
}

fn broken_file(request: &reqwest::Error) -> bool {
    std::error::Error::source(request).is_some_and(|cause| cause.is::<serde_json::Error>())
}

fn read_last_check(dir: &Path) -> Option<i64> {
    crate::config::read_json::<Checked>(dir, STATE_FILE).map(|checked| checked.at)
}

fn write_last_check(dir: &Path, at: i64) -> Result<()> {
    crate::config::write_json(dir, STATE_FILE, &Checked { at })
}

fn mark_restart(dir: &Path, at: i64) -> Result<()> {
    crate::config::write_json(dir, RESTART_MARK, &Marked { at })
}

fn take_restart_mark(dir: &Path, now: i64) -> bool {
    let marked = crate::config::read_json::<Marked>(dir, RESTART_MARK);
    std::fs::remove_file(dir.join(RESTART_MARK)).is_ok() && marked.is_some_and(|m| (now - m.at).abs() <= RESTART_MARK_LIFETIME)
}

/// The installer runs from the temporary folder, and the plugin ends the old process before it could remove it.
/// The folder of this process holds the installer it may be about to start
fn remove_downloaded_installers(temp: &Path, app_name: &str, process: u32) {
    let prefix = format!("{app_name}-");
    let own = format!("-updater-{process}");
    let Ok(entries) = std::fs::read_dir(temp) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix)
            && name.contains("-updater-")
            && !name.ends_with(&own)
            && entry.path().is_dir()
            && let Err(e) = std::fs::remove_dir_all(entry.path())
        {
            log::warn!("an installer of an earlier update was not removed: {e}");
        }
    }
}

/// The installer starts the new version with the arguments of the old one, `--hidden` of an autostart too:
/// a start right after an update shows the window the person updated from, and so does a start after an update
/// that did not install
pub fn restarted_after_update(app: &AppHandle) -> bool {
    let marked = crate::config::config_dir(app).is_ok_and(|dir| take_restart_mark(&dir, now()));
    shows_window(marked, &NotInstalled::from_args(std::env::args()))
}

fn shows_window(marked: bool, not_installed: &NotInstalled) -> bool {
    marked || not_installed.code().is_some()
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn start(app: &AppHandle) {
    let not_installed = NotInstalled::from_args(std::env::args());
    let code = not_installed.code();
    app.manage(Found::<Update>::default());
    app.manage(CheckNow::default());
    app.manage(Closing::default());
    app.manage(not_installed);
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !enabled(&app.config().identifier) {
            log::info!("update checks are off in this build");
            return;
        }
        if let Some(code) = &code {
            log::warn!("the update before this start was not installed: msiexec ended with code {code}");
            count_not_installed(&app, &app.state::<NotInstalled>());
        }
        let name = app.package_info().name.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(FIRST_CHECK_AFTER_START.unsigned_abs())).await;
            remove_downloaded_installers(&std::env::temp_dir(), &name, std::process::id());
        });
        let started = now();
        let dir = crate::config::config_dir(&app);
        let mut schedule = Schedule::at_start(dir.as_deref().ok().and_then(read_last_check), code.is_some());
        let check_now = app.state::<CheckNow>();
        loop {
            crate::telemetry::wait_or_woken(Duration::from_secs(schedule.wait(now(), started)), &check_now.0).await;
            let went_through = check(&app).await;
            let at = now();
            if schedule.record(went_through, at)
                && let Ok(dir) = &dir
                && let Err(e) = write_last_check(dir, at)
            {
                log::warn!("the time of the update check was not saved: {e}");
            }
        }
    });
}

/// Asked by a later start that brought an update that did not install: the check goes at once
#[derive(Default)]
pub struct CheckNow(tokio::sync::Notify);

/// A start while this one runs hands its arguments over and ends. One started by the watcher of an MSI update that
/// did not install brings msiexec's code, kept as at a start of its own
pub fn started_again(app: &AppHandle, args: Vec<String>) {
    if let (Some(running), Some(check_now)) = (app.try_state::<NotInstalled>(), app.try_state::<CheckNow>()) {
        hand_over(&running, NotInstalled::from_args(args), app, &check_now.0, enabled(&app.config().identifier));
    }
}

fn hand_over(
    running: &NotInstalled,
    later: NotInstalled,
    host: &impl crate::telemetry::Host,
    check_now: &tokio::sync::Notify,
    checks: bool,
) {
    if !running.take_over(later) || !checks {
        return;
    }
    log::warn!("an update was not installed while the app ran: msiexec ended with code {}", running.code().unwrap_or_default());
    count_not_installed(host, running);
    check_now.notify_one();
}

fn count_not_installed(host: &impl crate::telemetry::Host, not_installed: &NotInstalled) {
    if let Some(e) = not_installed.failure() {
        crate::counted(host, crate::telemetry::Op::UpdateInstall, &e);
    }
}

/// The installer closes the app without the exit event: the statistics waiting to be sent and the places of the
/// windows are saved first, and the new version is told to show its window
fn updater(app: &AppHandle) -> Result<Updater> {
    let quitting = app.clone();
    configured(app.updater_builder(), STALL_TIMEOUT)
        .on_before_exit(move || prepare_exit(&quitting))
        .build()
        .map_err(app_error)
}

fn prepare_exit(app: &AppHandle) {
    app.state::<Closing>().let_go(|| {
        crate::telemetry::save_waiting(app);
        if let Err(e) = crate::config::config_dir(app).and_then(|dir| mark_restart(&dir, now())) {
            log::warn!("the window will not show after the update: {e}");
        }
        save_windows(app);
        app.cleanup_before_exit();
    });
}

/// The updater as the app sets it up, asking `latest` instead of GitHub: for the proxy and certificate tests
pub(crate) fn asking<R: tauri::Runtime>(app: &tauri::AppHandle<R>, latest: url::Url) -> Updater {
    configured(app.updater_builder(), STALL_TIMEOUT).endpoints(vec![latest]).and_then(UpdaterBuilder::build).expect("the updater")
}

fn configured(builder: UpdaterBuilder, stall: Duration) -> UpdaterBuilder {
    builder.timeout(REQUEST_TIMEOUT).configure_client(move |client| giving_up_when_stalled(client, stall))
}

/// A connection that stops sending gives up, a slow one that keeps sending goes on: a download stuck halfway would
/// keep the button busy until a restart
fn giving_up_when_stalled(client: reqwest::ClientBuilder, stall: Duration) -> reqwest::ClientBuilder {
    client.read_timeout(stall)
}

/// The window-state plugin reads the windows under the lock its window events take on the main thread: done from
/// here, a window moved meanwhile would lock both threads
fn save_windows(app: &AppHandle) {
    let (sent, saved) = std::sync::mpsc::channel();
    let main = app.clone();
    let result = app
        .run_on_main_thread(move || {
            let _ = sent.send(main.save_window_state(crate::SAVED_WINDOW_STATE).map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())
        .and_then(|()| saved.recv_timeout(MAIN_THREAD_WAIT).map_err(|e| e.to_string())?);
    if let Err(e) = result {
        log::warn!("the places of the windows were not saved before the update: {e}");
    }
}

/// false: GitHub could not be reached, try again soon
async fn check(app: &AppHandle) -> bool {
    let checked = async { updater(app)?.check().await.map_err(app_error) }.await;
    match &checked {
        Ok(Some(update)) => log::info!("update {} found", update.version),
        Ok(None) => log::info!("no update"),
        Err(e) => log::warn!("update check failed: {e}"),
    }
    let answered = checked.is_ok();
    let found = app.state::<Found>();
    let went_through = found.record(checked);
    if answered && let Err(e) = app.emit_to(crate::desktop::MAIN, UPDATE_FOUND, found.version()) {
        log::warn!("the main window was not told about the update: {e}");
    }
    went_through
}

/// Downloads the found version and starts its installer, which ends this process and opens the new version
pub async fn install(app: &AppHandle) -> Result<()> {
    let Some(update) = app.state::<Found>().get() else {
        return Err(Error::other("no update was found".into()));
    };
    let result = if installs_with_watcher(bundle_type()) {
        install_msi(app, &update).await
    } else {
        update.download_and_install(|_, _| {}, || {}).await.map_err(app_error)
    };
    if let Err(e) = &result {
        crate::failed(app, crate::telemetry::Op::UpdateInstall, "update", e);
    }
    if app.state::<Closing>().restarts_after(&result) {
        log::warn!("the installer did not start after the app got ready to close: restarting");
        crate::telemetry::save_waiting(app);
        let mut env = app.env();
        env.args_os = without_not_installed(env.args_os);
        tauri::process::restart(&env);
    }
    result
}

fn installs_with_watcher(bundle: Option<BundleType>) -> bool {
    bundle == Some(BundleType::Msi)
}

/// The exit hook has already let go of the tray and the windows, so the restart goes without them. An update that
/// did not install before is not this one's failure
fn without_not_installed(args: Vec<std::ffi::OsString>) -> Vec<std::ffi::OsString> {
    args.into_iter().filter(|arg| !arg.to_string_lossy().starts_with(NOT_INSTALLED_ARG)).collect()
}

/// The plugin starts msiexec and ends the app without waiting for it, so Windows' request for administrator rights
/// refused would leave the person without the app. A hidden PowerShell waits for msiexec instead and starts this
/// version again when nothing was installed. msiexec is started the same way as by the plugin, without the rights:
/// the new version it opens runs without them too
async fn install_msi(app: &AppHandle, update: &Update) -> Result<()> {
    let bytes = update.download(|_, _| {}, || {}).await.map_err(app_error)?;
    let msi = write_installer(&std::env::temp_dir(), &app.package_info().name, &update.version, &bytes)?;
    let exe = std::env::current_exe()?;
    let hidden = std::env::args().any(|arg| arg == crate::windowing::HIDDEN_ARG);
    prepare_exit(app);
    spawn_watcher(&system32("msiexec.exe"), &msiexec_args(&msi, hidden), &exe, &not_installed_args(hidden))?;
    std::process::exit(0)
}

/// Where the plugin puts it, so that the next start removes it the same way
fn write_installer(temp: &Path, app_name: &str, version: &str, bytes: &[u8]) -> Result<PathBuf> {
    let dir = temp.join(format!("{app_name}-{version}-updater-{}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    let msi = dir.join(format!("{app_name}-{version}-installer.msi"));
    std::fs::write(&msi, bytes)?;
    Ok(msi)
}

fn system32(file: &str) -> PathBuf {
    let root = std::env::var_os("SYSTEMROOT").unwrap_or_else(|| r"C:\Windows".into());
    Path::new(&root).join("System32").join(file)
}

/// The arguments the plugin gives msiexec in passive mode: msiexec opens the new version with `--hidden` of an autostart
fn msiexec_args(msi: &Path, hidden: bool) -> String {
    let launch = if hidden { crate::windowing::HIDDEN_ARG } else { "" };
    format!(r#"/i "{}" /passive /promptrestart AUTOLAUNCHAPP=True LAUNCHAPPARGS="{launch}""#, msi.display())
}

/// The code of msiexec goes after them
fn not_installed_args(hidden: bool) -> String {
    let hidden = if hidden { format!("{} ", crate::windowing::HIDDEN_ARG) } else { String::new() };
    format!("{hidden}{NOT_INSTALLED_ARG}")
}

/// Starts the old version again with msiexec's code unless the install went through: 0, or 3010 and 1641 when msiexec
/// asks for a restart of Windows or starts one. The paths come as environment variables, never inside PowerShell's
/// quotes: a name like O’Brien holds a quote PowerShell also reads as its own
const WATCHER_SCRIPT: &str = "$installer = Start-Process -FilePath $env:CALM_CALENDAR_INSTALLER \
    -ArgumentList $env:CALM_CALENDAR_INSTALLER_ARGS -Wait -PassThru; if (@(0, 1641, 3010) -notcontains $installer.ExitCode) \
    { Start-Process -FilePath $env:CALM_CALENDAR_APP -ArgumentList ($env:CALM_CALENDAR_APP_ARGS + $installer.ExitCode) }";

fn spawn_watcher(installer: &Path, installer_args: &str, app: &Path, app_args: &str) -> Result<std::process::Child> {
    let mut powershell = std::process::Command::new(system32(r"WindowsPowerShell\v1.0\powershell.exe"));
    powershell
        .args(["-NoProfile", "-NonInteractive", "-Command", WATCHER_SCRIPT])
        .env("CALM_CALENDAR_INSTALLER", installer)
        .env("CALM_CALENDAR_INSTALLER_ARGS", installer_args)
        .env("CALM_CALENDAR_APP", app)
        .env("CALM_CALENDAR_APP_ARGS", app_args);
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut powershell, CREATE_NO_WINDOW);
    Ok(powershell.spawn()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identifier(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["identifier"].as_str().unwrap().to_owned()
    }

    #[test]
    fn only_the_released_installer_build_asks_github() {
        let released = identifier(include_str!("../tauri.conf.json"));
        assert!(checks(&released, false, false));
        assert!(!checks(&released, true, false));
        assert!(!checks(&identifier(include_str!("../tauri.dev.conf.json")), false, false));
        assert!(!checks(&identifier(include_str!("../tauri.e2e.conf.json")), false, false));
    }

    #[test]
    fn a_packaged_app_never_asks_github_whatever_signed_it() {
        assert!(!checks(&identifier(include_str!("../tauri.conf.json")), false, true));
    }

    #[test]
    fn a_test_process_is_not_packaged() {
        assert!(!crate::autostart::is_packaged());
    }

    const START: i64 = 1_000_000;

    #[test]
    fn the_first_check_waits_a_minute_after_the_start() {
        assert_eq!(seconds_until_check(START, START, None, None), 60);
        assert_eq!(seconds_until_check(START + 20, START, None, None), 40);
        assert_eq!(seconds_until_check(START + 90, START, None, None), 0);
    }

    #[test]
    fn a_check_made_today_waits_until_a_day_has_passed_since_it() {
        let two_hours_ago = START - 2 * 60 * 60;
        assert_eq!(seconds_until_check(START, START, Some(two_hours_ago), None), 22 * 60 * 60);
        assert_eq!(seconds_until_check(START + 22 * 60 * 60, START, Some(two_hours_ago), None), 0);
    }

    #[test]
    fn a_check_older_than_a_day_still_waits_the_minute_after_the_start() {
        assert_eq!(seconds_until_check(START, START, Some(START - 3 * DAY), None), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 30), None), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 100), None), 100);
    }

    #[test]
    fn a_check_dated_in_the_future_by_a_clock_moved_back_waits_no_more_than_a_day() {
        assert_eq!(seconds_until_check(START, START, Some(START + 10 * DAY), None), DAY as u64);
    }

    #[test]
    fn a_failed_check_is_tried_again_in_an_hour_not_a_day() {
        let failed = START + 60;
        assert_eq!(seconds_until_check(failed, START, None, Some(failed)), 60 * 60);
        let checked = START - DAY + 60;
        assert_eq!(seconds_until_check(failed, START, Some(checked), Some(failed)), 60 * 60);
        assert_eq!(seconds_until_check(failed + 60 * 60, START, Some(checked), Some(failed)), 0);
    }

    #[test]
    fn a_failure_long_ago_does_not_hold_back_the_check() {
        assert_eq!(seconds_until_check(START, START, None, Some(START - 3 * DAY)), 60);
    }

    #[test]
    fn only_a_network_failure_is_tried_again_soon() {
        assert!(retried_soon(&Error::network("connection refused".into())));
        assert!(!retried_soon(&app_error(tauri_plugin_updater::Error::ReleaseNotFound)));
        assert!(!retried_soon(&Error::other("bad signature".into())));
    }

    #[test]
    fn letting_go_of_the_tray_and_the_windows_makes_a_failed_installer_restart_the_app() {
        let closing = Closing::default();
        let mut let_go = false;
        closing.let_go(|| let_go = true);
        assert!(let_go);
        assert!(closing.restarts_after(&Err(Error::other("the installer was not started".into()))));
    }

    #[test]
    fn an_installer_that_fails_to_start_after_the_exit_hook_restarts_the_app() {
        let closing = Closing::default();
        closing.let_go(|| {});
        assert!(closing.restarts_after(&Err(Error::other("the installer was not started".into()))));
        assert!(!closing.restarts_after(&Ok(())));
    }

    #[test]
    fn a_download_that_fails_before_the_exit_hook_leaves_the_app_running() {
        let closing = Closing::default();
        assert!(!closing.restarts_after(&Err(Error::network("connection refused".into()))));
    }

    #[test]
    fn what_a_check_finds_is_kept_until_an_answer_says_otherwise() {
        let found = Found::<u32>::default();
        assert_eq!(found.get(), None);
        assert!(found.record(Ok(Some(20))));
        assert_eq!(found.get(), Some(20));
        assert!(!found.record(Err(Error::network("connection refused".into()))));
        assert_eq!(found.get(), Some(20));
        assert!(found.record(Err(app_error(tauri_plugin_updater::Error::ReleaseNotFound))));
        assert_eq!(found.get(), Some(20));
        assert!(found.record(Ok(Some(21))));
        assert_eq!(found.get(), Some(21));
    }

    #[test]
    fn a_release_taken_back_is_no_longer_offered() {
        let found = Found::<u32>::default();
        found.record(Ok(Some(20)));
        assert!(found.record(Ok(None)));
        assert_eq!(found.get(), None);
    }

    #[test]
    fn a_build_run_by_the_tests_never_asks_github() {
        assert!(!enabled(RELEASE_IDENTIFIER));
    }

    #[test]
    fn the_window_shows_once_after_the_installer_restarted_the_app() {
        let dir = temp_dir("restart");
        assert!(!take_restart_mark(&dir, START));
        mark_restart(&dir, START).unwrap();
        assert!(take_restart_mark(&dir, START + 60));
        assert!(!take_restart_mark(&dir, START + 60));
    }

    #[test]
    fn a_network_failure_of_the_updater_counts_as_network() {
        let e = app_error(tauri_plugin_updater::Error::Network("connection refused".into()));
        assert_eq!(e.kind(), "network");
        assert_eq!(e.to_string(), "Network: `connection refused`");
    }

    #[test]
    fn a_failed_request_of_the_updater_counts_as_network() {
        let request = reqwest::Client::new().get("not a url").build().unwrap_err();
        assert_eq!(app_error(tauri_plugin_updater::Error::Reqwest(request)).kind(), "network");
    }

    #[test]
    fn any_other_failure_of_the_updater_counts_as_other() {
        let e = app_error(tauri_plugin_updater::Error::EmptyEndpoints);
        assert_eq!(e.kind(), "other");
    }

    /// The server sends each part of the six bytes after its delay in milliseconds
    async fn download(stall: Duration, parts: &'static [(u64, &'static [u8])]) -> reqwest::Result<String> {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/setup.exe", server.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = server.accept().await.unwrap();
            let _ = stream.read(&mut [0; 4096]).await;
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\n").await.unwrap();
            for (delay, part) in parts {
                tokio::time::sleep(Duration::from_millis(*delay)).await;
                let _ = stream.write_all(part).await;
            }
        });
        let client = giving_up_when_stalled(reqwest::Client::builder(), stall).build().unwrap();
        client.get(url).send().await?.text().await
    }

    #[tokio::test]
    async fn a_slow_download_that_keeps_sending_goes_on_past_the_stall_time() {
        const DRIPPING: &[(u64, &[u8])] = &[(100, b"u"), (100, b"p"), (100, b"d"), (100, b"a"), (100, b"t"), (100, b"e")];
        assert_eq!(download(Duration::from_millis(400), DRIPPING).await.unwrap(), "update");
    }

    #[tokio::test]
    async fn a_download_that_stops_sending_gives_up_after_the_stall_time() {
        let started = std::time::Instant::now();
        assert!(download(Duration::from_millis(200), &[(0, b"up"), (5000, b"date")]).await.is_err());
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn the_updater_reads_the_latest_github_release_and_trusts_only_our_signing_key() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater: tauri_plugin_updater::Config = serde_json::from_value(config["plugins"]["updater"].clone()).unwrap();
        assert_eq!(
            updater.endpoints.iter().map(|url| url.as_str()).collect::<Vec<_>>(),
            ["https://github.com/Guck111/calm-calendar/releases/latest/download/latest.json"]
        );
        assert!(updater.require_signed_version);
        assert!(!updater.allow_downgrades);
        assert!(!updater.dangerous_insecure_transport_protocol);
        assert!(!updater.dangerous_accept_invalid_certs);
        assert!(!updater.dangerous_accept_invalid_hostnames);
        // the only mode that both restarts the app after NSIS and runs MSI without administrator rights at hand
        let windows = updater.windows.expect("the Windows settings of the updater");
        assert_eq!(windows.install_mode.nsis_args(), ["/P"]);
        assert_eq!(windows.install_mode.msiexec_args(), ["/passive"]);
        let key = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &updater.pubkey).unwrap();
        assert!(String::from_utf8(key).unwrap().starts_with("untrusted comment: minisign public key"));
    }

    /// An app with the updater plugin set up as tauri.conf.json sets it
    fn app_with_updater() -> tauri::App<tauri::test::MockRuntime> {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert("updater".into(), config["plugins"]["updater"].clone());
        tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap()
    }

    #[tokio::test]
    async fn the_updater_gives_up_on_a_server_that_stops_answering() {
        let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let endpoint = format!("https://127.0.0.1:{}/latest.json", silent.local_addr().unwrap().port()).parse().unwrap();
        tokio::spawn(async move {
            let (_connection, _) = silent.accept().await.unwrap();
            tokio::time::sleep(Duration::from_secs(30)).await;
        });
        let app = app_with_updater();
        let stall = Duration::from_millis(200);
        let updater = configured(app.updater_builder(), stall).endpoints(vec![endpoint]).unwrap().build().unwrap();
        let started = std::time::Instant::now();
        let checked = tokio::time::timeout(Duration::from_secs(5), updater.check()).await;
        assert!(checked.expect("the check gave up by itself").is_err());
        assert!(started.elapsed() >= stall, "it gave up before the server had been silent for the stall time");
    }

    #[tokio::test]
    async fn a_broken_latest_json_waits_for_the_next_day() {
        let page = tauri::http::Response::new("<html>Sign in to the Wi-Fi</html>");
        let broken = reqwest::Response::from(page).json::<serde_json::Value>().await.unwrap_err();
        assert!(!retried_soon(&app_error(tauri_plugin_updater::Error::Reqwest(broken))));
    }

    #[tokio::test]
    async fn a_latest_json_cut_off_by_the_network_is_asked_for_again_soon() {
        use std::io::Write;
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            let _ = std::io::Read::read(&mut stream, &mut request);
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\n{\"version\"").unwrap();
        });
        let response = reqwest::get(format!("http://127.0.0.1:{port}/latest.json")).await.unwrap();
        let cut = response.json::<serde_json::Value>().await.unwrap_err();
        assert!(retried_soon(&app_error(tauri_plugin_updater::Error::Reqwest(cut))));
    }

    #[test]
    fn a_failed_check_is_retried_in_an_hour_and_a_check_that_went_through_is_saved_and_waits_a_day() {
        let mut schedule = Schedule::default();
        assert!(!schedule.record(false, START + 60));
        assert_eq!(schedule.wait(START + 60, START), 60 * 60);
        assert!(schedule.record(true, START + 2 * 60 * 60));
        assert_eq!(schedule.wait(START + 2 * 60 * 60, START), DAY as u64);
        assert_eq!(Schedule::from_saved(Some(START - 60 * 60)).wait(START, START), 23 * 60 * 60);
    }

    #[test]
    fn the_window_shows_after_an_update_only_if_the_installer_restarted_the_app_soon_after_the_mark() {
        let dir = temp_dir("stale");
        mark_restart(&dir, START).unwrap();
        assert!(take_restart_mark(&dir, START + 14 * 60));
        mark_restart(&dir, START).unwrap();
        assert!(take_restart_mark(&dir, START + RESTART_MARK_LIFETIME));
        mark_restart(&dir, START).unwrap();
        assert!(!take_restart_mark(&dir, START + RESTART_MARK_LIFETIME + 1));
        assert!(!dir.join(RESTART_MARK).exists());
        mark_restart(&dir, START).unwrap();
        assert!(take_restart_mark(&dir, START - RESTART_MARK_LIFETIME));
        mark_restart(&dir, START).unwrap();
        assert!(!take_restart_mark(&dir, START - RESTART_MARK_LIFETIME - 1));
        std::fs::write(dir.join(RESTART_MARK), "true").unwrap();
        assert!(!take_restart_mark(&dir, START));
        assert!(!dir.join(RESTART_MARK).exists());
    }

    #[test]
    fn the_installers_left_in_the_temporary_folder_by_earlier_updates_are_removed() {
        let temp = temp_dir("downloads");
        for dir in ["Calm Calendar-0.19.2-updater-a1b2c3", "Calm Calendar-0.20.0-updater-xyz", "Other App-1.0.0-updater-abc", "Calm Calendar-notes"] {
            std::fs::create_dir_all(temp.join(dir)).unwrap();
        }
        std::fs::write(temp.join("Calm Calendar-0.19.2-updater-a1b2c3").join("Calm Calendar-0.19.2-installer.exe"), "MZ").unwrap();
        std::fs::write(temp.join("Calm Calendar-1.0.0-updater-file"), "").unwrap();
        remove_downloaded_installers(&temp, "Calm Calendar", 1);
        let mut left: Vec<_> = std::fs::read_dir(&temp).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap()).collect();
        left.sort();
        assert_eq!(left, ["Calm Calendar-1.0.0-updater-file", "Calm Calendar-notes", "Other App-1.0.0-updater-abc"]);
    }

    #[test]
    fn the_window_listens_for_the_event_the_updater_sends() {
        let quoted = format!("\"{UPDATE_FOUND}\"");
        assert!(include_str!("../../src/shared/api/bus.ts").contains(&quoted));
        assert!(include_str!("../../src/ui/UpdateCard.tsx").contains(&format!("subscribe<string | null>({quoted}")));
    }

    fn args(list: &[&str]) -> Vec<String> {
        list.iter().map(|arg| arg.to_string()).collect()
    }

    #[test]
    fn a_start_after_an_update_that_did_not_install_carries_the_code_of_msiexec() {
        let not_installed = |list: &[&str]| NotInstalled::from_args(args(list));
        assert_eq!(not_installed(&["calm.exe", "--hidden", "--update-not-installed=1602"]).code().as_deref(), Some("1602"));
        assert_eq!(not_installed(&["calm.exe", "--update-not-installed="]).code().as_deref(), Some(""));
        assert_eq!(not_installed(&["calm.exe", "--hidden"]).code(), None);
    }

    #[test]
    fn the_card_says_permission_only_when_the_request_for_it_was_refused() {
        let problem = |arg: &str| NotInstalled::from_args(args(&["calm.exe", arg])).problem();
        assert_eq!(problem("--update-not-installed=1602"), Some("declined"));
        assert_eq!(problem("--update-not-installed=1603"), Some("failed"));
        assert_eq!(problem("--update-not-installed="), Some("failed"));
        assert_eq!(problem("--hidden"), None);
    }

    fn counted_after(arg: &str) -> Vec<(String, String)> {
        let app = crate::telemetry::FakeApp::new(&format!("not-installed{arg}"));
        count_not_installed(&app, &NotInstalled::from_args(args(&["calm.exe", arg])));
        app.work();
        app.queued_props().into_iter().map(|props| (props["op"].clone(), props["cause"].clone())).collect()
    }

    #[test]
    fn a_refused_request_for_administrator_rights_is_the_persons_choice_and_is_not_counted() {
        assert_eq!(counted_after("--update-not-installed=1602"), []);
        assert_eq!(counted_after("--hidden"), []);
    }

    #[test]
    fn an_update_that_did_not_install_is_counted_with_the_code_of_msiexec_when_it_is_listed() {
        assert_eq!(counted_after("--update-not-installed=1603"), [("update_install".into(), "os_1603".into())]);
        assert_eq!(counted_after("--update-not-installed=1618"), [("update_install".into(), "os_1618".into())]);
        assert_eq!(counted_after("--update-not-installed=1619"), [("update_install".into(), "os_1619".into())]);
        assert_eq!(counted_after("--update-not-installed=1625"), [("update_install".into(), "os_1625".into())]);
        assert_eq!(counted_after("--update-not-installed=1612"), [("update_install".into(), "os_other".into())]);
        assert_eq!(counted_after("--update-not-installed="), [("update_install".into(), "none".into())]);
    }

    #[test]
    fn a_later_start_hands_over_an_update_that_did_not_install_while_this_one_ran() {
        let running = NotInstalled::default();
        assert!(!running.take_over(NotInstalled::from_args(args(&["calm.exe"]))));
        assert_eq!(running.problem(), None);
        assert!(running.take_over(NotInstalled::from_args(args(&["calm.exe", "--hidden", "--update-not-installed=1602"]))));
        assert_eq!(running.problem(), Some("declined"));
        assert!(!running.take_over(NotInstalled::from_args(args(&["calm.exe"]))));
        assert_eq!(running.problem(), Some("declined"));
    }

    async fn handed_over(arg: &str, checks: bool) -> (Vec<String>, bool) {
        let app = crate::telemetry::FakeApp::new(&format!("handed-over{arg}{checks}"));
        let (running, check_now) = (NotInstalled::default(), tokio::sync::Notify::new());
        hand_over(&running, NotInstalled::from_args(args(&["calm.exe", arg])), &app, &check_now, checks);
        app.work();
        let asked = tokio::time::timeout(Duration::from_millis(50), check_now.notified()).await.is_ok();
        (app.queued_props().into_iter().map(|props| props["cause"].clone()).collect(), asked)
    }

    #[tokio::test]
    async fn an_update_that_did_not_install_while_this_run_was_open_is_counted_and_checked_for_at_once() {
        assert_eq!(handed_over("--update-not-installed=1603", true).await, (vec!["os_1603".to_owned()], true));
        assert_eq!(handed_over("--update-not-installed=1602", true).await, (vec![], true));
        assert_eq!(handed_over("--hidden", true).await, (vec![], false));
        assert_eq!(handed_over("--update-not-installed=1603", false).await, (vec![], false));
    }

    #[test]
    fn the_window_shows_after_the_installer_restarted_the_app_or_an_update_did_not_install() {
        let installed = NotInstalled::from_args(args(&["calm.exe", "--hidden"]));
        let not_installed = NotInstalled::from_args(args(&["calm.exe", "--hidden", "--update-not-installed=1602"]));
        assert!(shows_window(true, &installed));
        assert!(shows_window(false, &not_installed));
        assert!(!shows_window(false, &installed));
    }

    #[test]
    fn only_an_msi_install_is_updated_through_the_watcher() {
        assert!(installs_with_watcher(Some(BundleType::Msi)));
        assert!(!installs_with_watcher(Some(BundleType::Nsis)));
        assert!(!installs_with_watcher(None));
    }

    #[test]
    fn a_restart_after_a_watcher_that_did_not_start_forgets_the_update_that_did_not_install() {
        let os = |list: &[&str]| list.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
        assert_eq!(
            without_not_installed(os(&["calm.exe", "--hidden", "--update-not-installed=1602"])),
            os(&["calm.exe", "--hidden"])
        );
        assert_eq!(without_not_installed(os(&["calm.exe"])), os(&["calm.exe"]));
    }

    #[test]
    fn after_an_update_that_did_not_install_the_check_goes_at_once_then_as_usual() {
        let checked_an_hour_ago = Some(START - 60 * 60);
        let mut schedule = Schedule::at_start(checked_an_hour_ago, true);
        assert_eq!(schedule.wait(START, START), 0);
        schedule.record(true, START);
        assert_eq!(schedule.wait(START, START), DAY as u64);
        let mut failed = Schedule::at_start(checked_an_hour_ago, true);
        failed.record(false, START);
        assert_eq!(failed.wait(START, START), 60 * 60);
        assert_eq!(Schedule::at_start(checked_an_hour_ago, false).wait(START, START), 23 * 60 * 60);
    }

    #[test]
    fn msiexec_gets_the_arguments_the_plugin_gives_it_in_passive_mode() {
        let msi = Path::new(r"C:\Temp\Calm Calendar-0.20.0-updater-1\Calm Calendar-0.20.0-installer.msi");
        assert_eq!(
            msiexec_args(msi, true),
            r#"/i "C:\Temp\Calm Calendar-0.20.0-updater-1\Calm Calendar-0.20.0-installer.msi" /passive /promptrestart AUTOLAUNCHAPP=True LAUNCHAPPARGS="--hidden""#
        );
        assert!(msiexec_args(msi, false).ends_with(r#" AUTOLAUNCHAPP=True LAUNCHAPPARGS="""#));
    }

    #[test]
    fn the_old_version_started_again_keeps_its_hidden_start() {
        assert_eq!(not_installed_args(true), "--hidden --update-not-installed=");
        assert_eq!(not_installed_args(false), "--update-not-installed=");
    }

    #[test]
    fn the_installer_this_process_is_about_to_start_is_not_removed() {
        let temp = temp_dir("own");
        let own = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id());
        assert_eq!(std::fs::read(&own).unwrap(), b"msi");
    }

    #[test]
    fn the_downloaded_msi_is_removed_by_a_later_start_like_the_plugins_installers() {
        let temp = temp_dir("msi");
        let msi = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        assert_eq!(std::fs::read(&msi).unwrap(), b"msi");
        assert_eq!(msi.file_name().unwrap(), "Calm Calendar-0.20.0-installer.msi");
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id() + 1);
        assert_eq!(std::fs::read_dir(&temp).unwrap().count(), 0);
    }

    /// cmd.exe plays msiexec, writing the arguments it got into a file in UTF-16 and ending with the code given, and
    /// the app, writing the arguments it got into another. Both get paths in the folder, as msiexec gets the MSI in the
    /// profile
    #[cfg(windows)]
    fn watch(installer_code: &str) -> (std::path::PathBuf, std::process::ExitStatus) {
        let dir = temp_dir(&format!("watcher-o'brien-o’neil-{installer_code}"));
        let installer_args = format!(
            r#"/u /c >"{}" echo /i "{}" & exit {installer_code}"#,
            dir.join("installer got.txt").display(),
            dir.join("update.msi").display()
        );
        let app_args = format!(r#"/c >"{}" echo --hidden "#, dir.join("started again.txt").display());
        let watcher = spawn_watcher(&system32("cmd.exe"), &installer_args, &system32("cmd.exe"), &app_args);
        (dir, watcher.unwrap().wait().unwrap())
    }

    #[cfg(windows)]
    fn read_soon(file: &Path) -> Option<String> {
        let until = std::time::Instant::now() + Duration::from_secs(10);
        while std::time::Instant::now() < until {
            if let Ok(text) = std::fs::read_to_string(file) {
                return Some(text.trim().to_owned());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        None
    }

    #[cfg(windows)]
    #[test]
    fn an_msi_update_that_did_not_install_starts_the_old_version_again_with_the_code() {
        let (dir, status) = watch("1602");
        assert!(status.success());
        assert_eq!(read_soon(&dir.join("started again.txt")).as_deref(), Some("--hidden 1602"));
        let got: Vec<u16> = std::fs::read(dir.join("installer got.txt")).unwrap().chunks(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        assert_eq!(String::from_utf16(&got).unwrap().trim(), format!(r#"/i "{}""#, dir.join("update.msi").display()));
    }

    #[cfg(windows)]
    #[test]
    fn an_msi_update_that_installed_leaves_the_start_to_msiexec() {
        for code in ["0", "1641", "3010"] {
            let (dir, status) = watch(code);
            assert!(status.success());
            std::thread::sleep(Duration::from_secs(1));
            assert!(!dir.join("started again.txt").exists(), "{code}");
        }
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-updater-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn the_time_of_the_last_check_survives_a_restart() {
        let dir = temp_dir("roundtrip");
        assert_eq!(read_last_check(&dir), None);
        write_last_check(&dir, 1_234_567).unwrap();
        assert_eq!(read_last_check(&dir), Some(1_234_567));
        write_last_check(&dir, 2_000_000).unwrap();
        assert_eq!(read_last_check(&dir), Some(2_000_000));
    }

    #[test]
    fn a_broken_state_file_means_no_check_was_made() {
        let dir = temp_dir("broken");
        std::fs::write(dir.join(STATE_FILE), "not json").unwrap();
        assert_eq!(read_last_check(&dir), None);
    }
}
