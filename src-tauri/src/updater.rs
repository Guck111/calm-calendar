//! Updates of the installers from GitHub releases (NSIS, MSI): a minute after the start and then once a day the app
//! asks GitHub for latest.json, and the main window offers the newer version it names.
//! The app installed from Microsoft Store asks only the Store, at the same times, and installs the update through the
//! Store: an app that replaced itself would break the package and the Store's rules. A package registered by
//! hand, development and test builds never ask anybody.

use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Emitter, Manager, Runtime, State};
use tauri_plugin_updater::{Update, Updater, UpdaterBuilder, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

use crate::error::{Error, Result};

const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";
const FIRST_CHECK_AFTER_START: i64 = 60;
const RETRY_GITHUB_AFTER: i64 = 60 * 60;
/// The Store looks for updates at most ten times in 24 hours and answers with the last known status after that
const RETRY_STORE_AFTER: i64 = 3 * 60 * 60;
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
/// The watcher of an MSI update starts the old version again with this, the version and msiexec's code when nothing
/// was installed: `--update-not-installed=0.20.0:1602`
const NOT_INSTALLED_ARG: &str = "--update-not-installed=";
/// msiexec's code when the person refused Windows' request for administrator rights
const DECLINED_CODE: &str = "1602";
/// In place of msiexec's code: the installer did not start after the exit hook, and the app started itself again.
/// The failure was counted before that
const NOT_STARTED_CODE: &str = "not-started";
/// A downloaded MSI this young may still wait for msiexec, which waits for Windows' request for administrator rights:
/// its watcher removes it once msiexec ends
const MSI_KEPT_FOR: Duration = Duration::from_secs(24 * 60 * 60);
#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Whom this build asks for updates
#[derive(Clone, Copy, Debug, PartialEq)]
enum Source {
    GitHub,
    Store,
}

impl Source {
    fn retry_after(self) -> i64 {
        match self {
            Source::GitHub => RETRY_GITHUB_AFTER,
            Source::Store => RETRY_STORE_AFTER,
        }
    }
}

/// What a check found: a release to download, or the version the Store names for its update
#[derive(Clone)]
pub enum Offer {
    Release(Box<Update>),
    InStore(String),
}

/// The newer version the last check found, kept to be installed when asked
pub struct Found<T = Offer>(Mutex<Option<T>>);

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
    /// A failure keeps it. false: GitHub or the Store could not be reached, try again soon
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
        self.get().map(|offer| match offer {
            Offer::Release(update) => update.version,
            Offer::InStore(version) => version,
        })
    }
}

/// The updater's exit hook ran: the tray is gone and the windows are hidden, so an installer that then fails to start
/// leaves only a restart
#[derive(Default)]
pub struct Closing(AtomicBool);

impl Closing {
    /// The tray and the windows go only here, together with the mark that a failed installer has to restart the app
    fn let_go<R: Runtime>(&self, app: &AppHandle<R>, before: impl FnOnce()) {
        self.0.store(true, Ordering::SeqCst);
        before();
        app.cleanup_before_exit();
    }

    fn restarts_after(&self, installed: &Result<()>) -> bool {
        installed.is_err() && self.0.load(Ordering::SeqCst)
    }
}

#[derive(Clone)]
struct Failed {
    version: String,
    code: String,
}

/// The update before this start did not install: its version and msiexec's code, which the watcher started this
/// version with. A later start hands its arguments over to this one: the person opened the app while Windows asked for
/// the rights
#[derive(Default)]
pub struct NotInstalled(Mutex<Option<Failed>>);

impl NotInstalled {
    fn from_args(args: impl IntoIterator<Item = String>) -> Self {
        let failed = args.into_iter().find_map(|arg| {
            let given = arg.strip_prefix(NOT_INSTALLED_ARG)?;
            let (version, code) = given.split_once(':').unwrap_or(("", given));
            Some(Failed { version: version.to_owned(), code: code.to_owned() })
        });
        Self(Mutex::new(failed))
    }

    fn failed(&self) -> Option<Failed> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn code(&self) -> Option<String> {
        self.failed().map(|failed| failed.code)
    }

    /// false: the later start brought no update that did not install
    fn take_over(&self, later: NotInstalled) -> bool {
        let Some(failed) = later.failed() else { return false };
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(failed);
        true
    }

    /// What the statistics count: nothing when the person refused Windows' request, like a cancel of their own anywhere
    /// else, or when the failure was counted before the app started itself again. msiexec's code is a Windows error
    /// code and is counted as one
    fn failure(&self) -> Option<Error> {
        let code = self.code().filter(|code| code != DECLINED_CODE && code != NOT_STARTED_CODE)?;
        Some(match code.parse() {
            Ok(code) => std::io::Error::from_raw_os_error(code).into(),
            Err(_) => Error::other(format!("msiexec ended with code {code}")),
        })
    }

    /// What the card offering `offered` says: declined, Windows' request for administrator rights refused; failed,
    /// anything else. Nothing about another version: a newer one found since was never tried
    pub fn problem(&self, offered: Option<&str>) -> Option<&'static str> {
        let failed = self.failed().filter(|failed| offered == Some(failed.version.as_str()))?;
        Some(if failed.code == DECLINED_CODE { "declined" } else { "failed" })
    }
}

/// Whether this run asks for updates, decided once at the start: a later start handed over goes the same way
pub struct Checking(bool);

/// "Update and restart" runs once at a time: a window loaded again would let the person start a second download
/// writing the same installer. The second gets the result of the first, so its card stays "Updating…" until then
#[derive(Default)]
pub struct Installing(tokio::sync::watch::Sender<Attempt>);

#[derive(Clone, Default, PartialEq)]
enum Attempt {
    #[default]
    None,
    Running,
    Ended(std::result::Result<(), String>),
}

impl Installing {
    /// Some: this call installs and tells the result through the guard
    fn begin(&self) -> Option<InstallingNow<'_>> {
        let begun = self.0.send_if_modified(|attempt| {
            let free = *attempt != Attempt::Running;
            if free {
                *attempt = Attempt::Running;
            }
            free
        });
        begun.then_some(InstallingNow(&self.0))
    }

    /// The result of the install that runs now, once it ends
    async fn running(&self) -> Result<()> {
        let mut attempt = self.0.subscribe();
        let ended = attempt.wait_for(|attempt| *attempt != Attempt::Running).await.map(|attempt| attempt.clone());
        match ended {
            Ok(Attempt::Ended(Err(e))) => Err(Error::other(e)),
            _ => Ok(()),
        }
    }
}

struct InstallingNow<'a>(&'a tokio::sync::watch::Sender<Attempt>);

impl InstallingNow<'_> {
    fn ended(self, result: &Result<()>) {
        self.0.send_replace(Attempt::Ended(result.as_ref().map(drop).map_err(ToString::to_string)));
    }
}

/// An install cut short, the window having gone or a panic: the next one may run
impl Drop for InstallingNow<'_> {
    fn drop(&mut self) {
        self.0.send_if_modified(|attempt| {
            let running = *attempt == Attempt::Running;
            if running {
                *attempt = Attempt::Ended(Err("the update was cut short".into()));
            }
            running
        });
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

    fn wait(&self, now: i64, started: i64, source: Source) -> u64 {
        if self.at_once {
            return 0;
        }
        seconds_until_check(now, started, self.last_check, self.last_failure, source.retry_after())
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

/// The app as released, not a development, test or acceptance build
pub(crate) fn release_build(identifier: &str, debug_build: bool) -> bool {
    identifier == RELEASE_IDENTIFIER && !debug_build
}

fn source(identifier: &str, debug_build: bool, packaged: bool, from_store: bool) -> Option<Source> {
    match (release_build(identifier, debug_build), from_store, packaged) {
        (true, true, _) => Some(Source::Store),
        (true, false, false) => Some(Source::GitHub),
        _ => None,
    }
}

fn enabled(identifier: &str, packaged: bool, from_store: bool) -> Option<Source> {
    source(identifier, cfg!(debug_assertions), packaged, from_store)
}

fn seconds_until_check(now: i64, started: i64, last_check: Option<i64>, last_failure: Option<i64>, retry_after: i64) -> u64 {
    let after_start = started + FIRST_CHECK_AFTER_START;
    let after_check = last_check.map_or(after_start, |last| after_start.max(last + DAY));
    let due = last_failure.map_or(after_check, |failed| after_check.max(failed + retry_after));
    (due - now).clamp(0, DAY) as u64
}

/// GitHub or the Store could not be reached: worth asking again soon. A missing or broken latest.json waits for the next day
fn retried_soon(e: &Error) -> bool {
    matches!(e, Error::Network { .. })
}

/// A failed request keeps the chain of its causes, which tells why the connection failed. A server that answered with
/// an error status was reached: a release taken back answers 404 to every try
pub(crate) fn app_error(e: tauri_plugin_updater::Error) -> Error {
    match e {
        tauri_plugin_updater::Error::Reqwest(request) if !broken_file(&request) => request.into(),
        e @ tauri_plugin_updater::Error::Network(_) if !answered_with_status(&e) => Error::network(e.to_string()),
        e => Error::other(e.to_string()),
    }
}

/// The plugin's words for a download the server refused
fn answered_with_status(e: &tauri_plugin_updater::Error) -> bool {
    matches!(e, tauri_plugin_updater::Error::Network(text) if text.contains("failed with status"))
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
/// The folder of this process holds the installer it may be about to start, and a young MSI may still wait for msiexec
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
            && !holds_young_msi(&entry.path())
            && let Err(e) = std::fs::remove_dir_all(entry.path())
        {
            log::warn!("an installer of an earlier update was not removed: {e}");
        }
    }
}

fn holds_young_msi(dir: &Path) -> bool {
    let Ok(entries) = std::fs::read_dir(dir) else { return false };
    entries.flatten().any(|entry| {
        entry.path().extension().is_some_and(|ext| ext.eq_ignore_ascii_case("msi"))
            && entry.metadata().and_then(|meta| meta.modified()).is_ok_and(|at| young(at.elapsed().unwrap_or_default()))
    })
}

fn young(age: Duration) -> bool {
    age < MSI_KEPT_FOR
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
    let source = enabled(&app.config().identifier, crate::autostart::is_packaged(app), crate::store::is_store_build());
    app.manage(Found::<Offer>::default());
    app.manage(CheckNow::default());
    app.manage(Closing::default());
    app.manage(Installing::default());
    app.manage(Checking(source.is_some()));
    app.manage(not_installed);
    let Some(source) = source else {
        log::info!("update checks are off in this build");
        return;
    };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Some(code) = &code {
            log::warn!("the update before this start was not installed: msiexec ended with code {code}");
            count_not_installed(&app, &app.state::<NotInstalled>());
        }
        if source == Source::GitHub {
            let name = app.package_info().name.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(FIRST_CHECK_AFTER_START.unsigned_abs())).await;
                remove_downloaded_installers(&std::env::temp_dir(), &name, std::process::id());
            });
        }
        let started = now();
        let dir = crate::config::config_dir(&app);
        let mut schedule = Schedule::at_start(dir.as_deref().ok().and_then(read_last_check), code.is_some());
        let check_now = app.state::<CheckNow>();
        loop {
            crate::telemetry::wait_or_woken(Duration::from_secs(schedule.wait(now(), started, source)), &check_now.0).await;
            let checked = match source {
                Source::GitHub => ask_github(updater(&app)).await,
                Source::Store => ask_store(crate::store::newer_version(&app), STALL_TIMEOUT).await,
            };
            let went_through = settle(&app, checked);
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
    if let Some((running, check_now, checks)) = handed_over_to(app) {
        hand_over(&running, NotInstalled::from_args(args), app, &check_now.0, checks);
    }
}

/// What a start handed over meets: the run's own failure, its check, and whether it checks, as decided at its start
fn handed_over_to<R: Runtime>(app: &AppHandle<R>) -> Option<(State<'_, NotInstalled>, State<'_, CheckNow>, bool)> {
    Some((app.try_state::<NotInstalled>()?, app.try_state::<CheckNow>()?, app.try_state::<Checking>()?.0))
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
    built(app, None, move || prepare_exit(&quitting))
}

/// The updater of the app, and with `endpoints` the same one asking elsewhere
fn built<R: Runtime>(app: &AppHandle<R>, endpoints: Option<Vec<url::Url>>, before_exit: impl Fn() + Send + Sync + 'static) -> Result<Updater> {
    let builder = configured(app.updater_builder(), STALL_TIMEOUT).on_before_exit(before_exit);
    let builder = match endpoints {
        Some(endpoints) => builder.endpoints(endpoints).map_err(app_error)?,
        None => builder,
    };
    builder.build().map_err(app_error)
}

fn prepare_exit(app: &AppHandle) {
    app.state::<Closing>().let_go(app, || {
        crate::exit::prepare(app, &app.state::<crate::oauth::Auth>());
        if let Err(e) = crate::config::config_dir(app).and_then(|dir| mark_restart(&dir, now())) {
            log::warn!("the window will not show after the update: {e}");
        }
        save_windows(app);
    });
}

/// The updater as the app sets it up, asking `latest` instead of GitHub: for the proxy and certificate tests
pub(crate) fn asking<R: Runtime>(app: &AppHandle<R>, latest: url::Url) -> Updater {
    built(app, Some(vec![latest]), || {}).expect("the updater")
}

fn configured(builder: UpdaterBuilder, stall: Duration) -> UpdaterBuilder {
    builder.timeout(REQUEST_TIMEOUT).configure_client(move |client| giving_up_when_stalled(crate::proxy::system(client), stall))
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

async fn ask_github(updater: Result<Updater>) -> Result<Option<Offer>> {
    let update = updater?.check().await.map_err(app_error)?;
    Ok(update.map(|update| Offer::Release(Box::new(update))))
}

/// Any failure of the Store is worth asking again soon, and so is no answer at all
async fn ask_store(answer: impl Future<Output = Result<Option<String>>>, limit: Duration) -> Result<Option<Offer>> {
    let answered = tokio::time::timeout(limit, answer).await.map_err(|_| Error::network("Microsoft Store did not answer".into()))?;
    answered.map(|version| version.map(Offer::InStore)).map_err(|e| Error::network(e.to_string()))
}

/// Keeps what a check found and tells the main window. false: GitHub or the Store could not be reached, try again soon
fn settle<R: Runtime>(app: &AppHandle<R>, checked: Result<Option<Offer>>) -> bool {
    match &checked {
        Ok(Some(Offer::Release(update))) => log::info!("update {} found", update.version),
        Ok(Some(Offer::InStore(version))) => log::info!("Microsoft Store has an update and names {version}"),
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

/// Downloads the found version and starts its installer, which ends this process and opens the new version; an update
/// the Store has is installed by Windows, which closes the app and opens it again (`restart`).
/// A second click while the first one installs, from a window loaded again, leaves it to the first
pub async fn install(app: &AppHandle) -> Result<()> {
    let installing = app.state::<Installing>();
    let Some(now) = installing.begin() else {
        log::info!("an update is already being installed: this call waits for its result");
        return installing.running().await;
    };
    let result = install_found(app).await;
    now.ended(&result);
    result
}

async fn install_found(app: &AppHandle) -> Result<()> {
    let update = match app.state::<Found>().get() {
        Some(Offer::Release(update)) => update,
        Some(Offer::InStore(_)) => {
            return in_store(app, install_store(crate::store::install_update(app), REQUEST_TIMEOUT).await, || crate::store::open_page(app));
        }
        None => return Err(Error::other("no update was found".into())),
    };
    let result = if installs_with_watcher(bundle_type()) {
        install_msi(app, &update).await
    } else {
        update.download_and_install(|_, _| {}, || {}).await.map_err(app_error)
    };
    if after_install(app, &app.state::<Closing>(), &app.state::<CheckNow>().0, &result) {
        log::warn!("the installer did not start after the app got ready to close: restarting");
        let mut env = app.env();
        env.args_os = restart_args(env.args_os, &update.version);
        tauri::process::restart(&env);
    }
    result
}

async fn install_store(installed: impl Future<Output = Result<()>>, limit: Duration) -> Result<()> {
    tokio::time::timeout(limit, installed).await.unwrap_or_else(|_| Err(Error::other("Microsoft Store did not finish the update".into())))
}

/// Windows installed the Store's update and closes the app for it, or the person cancelled in its dialogs. A Store that
/// failed leaves the update to its page, which opens instead
fn in_store(host: &impl crate::telemetry::Host, installed: Result<()>, open_page: impl FnOnce() -> Result<()>) -> Result<()> {
    let Err(e) = installed else { return Ok(()) };
    crate::failed(host, crate::telemetry::Op::UpdateInstall, "install the update from Microsoft Store", &e);
    crate::checked(host, crate::telemetry::Op::UpdateInstall, "open the page in Microsoft Store", open_page())
}

/// A failed install is counted, and true: the app has let go of the tray and the windows and starts itself again,
/// with the failure saved first, as nothing waits for the statistics after that. Otherwise the check goes at once:
/// a release taken back since is no longer offered
fn after_install(host: &impl crate::telemetry::Host, closing: &Closing, check_now: &tokio::sync::Notify, result: &Result<()>) -> bool {
    let Err(e) = result else { return false };
    if closing.restarts_after(result) {
        crate::failed_before_exit(host, crate::telemetry::Op::UpdateInstall, "update", e);
        return true;
    }
    crate::failed(host, crate::telemetry::Op::UpdateInstall, "update", e);
    check_now.notify_one();
    false
}

fn installs_with_watcher(bundle: Option<BundleType>) -> bool {
    bundle == Some(BundleType::Msi)
}

/// The exit hook has already let go of the tray and the windows, so the restart goes without them, and the card of the
/// app started again says the update did not install. An update that did not install before is not this one's failure
fn restart_args(args: Vec<std::ffi::OsString>, version: &str) -> Vec<std::ffi::OsString> {
    let mut args: Vec<_> = args.into_iter().filter(|arg| !arg.to_string_lossy().starts_with(NOT_INSTALLED_ARG)).collect();
    args.push(format!("{NOT_INSTALLED_ARG}{version}:{NOT_STARTED_CODE}").into());
    args
}

/// The plugin starts msiexec and ends the app without waiting for it, so Windows' request for administrator rights
/// refused would leave the person without the app. A hidden PowerShell waits for msiexec instead and starts this
/// version again when nothing was installed. msiexec is started the same way as by the plugin, without the rights:
/// the new version it opens runs without them too
async fn install_msi(app: &AppHandle, update: &Update) -> Result<()> {
    let bytes = update.download(|_, _| {}, || {}).await.map_err(app_error)?;
    let msi = write_installer(&std::env::temp_dir(), &app.package_info().name, &update.version, &bytes)?;
    let exe = std::env::current_exe()?;
    let folder = exe.parent().ok_or_else(|| Error::other("the app has no folder".into()))?;
    let hidden = std::env::args().any(|arg| arg == crate::windowing::HIDDEN_ARG);
    prepare_exit(app);
    let download = msi.parent().unwrap_or(&msi);
    let app_args = not_installed_args(hidden, &update.version);
    spawn_watcher(&system32("msiexec.exe"), &msiexec_args(&msi, folder, hidden), download, &exe, &app_args)?;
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

/// The arguments the plugin gives msiexec in passive mode, and the folder of this install: msiexec opens the new
/// version with `--hidden` of an autostart, in the folder of the old one, also when another Windows user updates it
/// (the MSI finds a folder chosen before only in the registry of the user who installed it). Without the backslash at
/// the end, which would take the closing quote as its own
fn msiexec_args(msi: &Path, folder: &Path, hidden: bool) -> String {
    let launch = if hidden { crate::windowing::HIDDEN_ARG } else { "" };
    format!(
        r#"/i "{}" /passive /promptrestart INSTALLDIR="{}" AUTOLAUNCHAPP=True LAUNCHAPPARGS="{launch}""#,
        msi.display(),
        folder.display()
    )
}

/// The code of msiexec goes after them
fn not_installed_args(hidden: bool, version: &str) -> String {
    let hidden = if hidden { format!("{} ", crate::windowing::HIDDEN_ARG) } else { String::new() };
    format!("{hidden}{NOT_INSTALLED_ARG}{version}:")
}

/// Once msiexec ends, starts the old version again with msiexec's code unless the install went through: 0, or 3010
/// and 1641 when msiexec asks for a restart of Windows or starts one. Then removes the downloaded installer, trying
/// for a minute: Windows Installer may still hold it for a while. The paths come as environment variables, never
/// inside PowerShell's quotes: a name like O’Brien holds a quote PowerShell also reads as its own
const WATCHER_SCRIPT: &str = "$installer = Start-Process -FilePath $env:CALM_CALENDAR_INSTALLER \
    -ArgumentList $env:CALM_CALENDAR_INSTALLER_ARGS -Wait -PassThru; \
    if (@(0, 1641, 3010) -notcontains $installer.ExitCode) \
    { Start-Process -FilePath $env:CALM_CALENDAR_APP -ArgumentList ($env:CALM_CALENDAR_APP_ARGS + $installer.ExitCode) }; \
    for ($try = 0; $try -lt 60; $try++) \
    { Remove-Item -LiteralPath $env:CALM_CALENDAR_DOWNLOAD -Recurse -Force -ErrorAction SilentlyContinue; \
    if (-not (Test-Path -LiteralPath $env:CALM_CALENDAR_DOWNLOAD)) { break }; Start-Sleep -Seconds 1 }";

/// download: the folder of the downloaded installer
fn spawn_watcher(installer: &Path, installer_args: &str, download: &Path, app: &Path, app_args: &str) -> Result<std::process::Child> {
    let mut powershell = std::process::Command::new(system32(r"WindowsPowerShell\v1.0\powershell.exe"));
    powershell
        .args(["-NoProfile", "-NonInteractive", "-Command", WATCHER_SCRIPT])
        .env("CALM_CALENDAR_INSTALLER", installer)
        .env("CALM_CALENDAR_INSTALLER_ARGS", installer_args)
        .env("CALM_CALENDAR_DOWNLOAD", download)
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
        assert_eq!(source(&released, false, false, false), Some(Source::GitHub));
        assert_eq!(source(&released, true, false, false), None);
        assert_eq!(source(&identifier(include_str!("../tauri.dev.conf.json")), false, false, false), None);
        assert_eq!(source(&identifier(include_str!("../tauri.e2e.conf.json")), false, false, false), None);
    }

    #[test]
    fn a_package_registered_by_hand_asks_nobody() {
        assert_eq!(source(&identifier(include_str!("../tauri.conf.json")), false, true, false), None);
    }

    #[test]
    fn the_app_installed_from_the_store_asks_only_the_store() {
        let released = identifier(include_str!("../tauri.conf.json"));
        for packaged in [true, false] {
            assert_eq!(source(&released, false, packaged, true), Some(Source::Store));
            assert_eq!(source(&released, true, packaged, true), None);
            assert_eq!(source(&identifier(include_str!("../tauri.dev.conf.json")), false, packaged, true), None);
        }
    }

    fn named_by_the_store(answer: Result<Option<Offer>>) -> Option<String> {
        match answer.unwrap()? {
            Offer::InStore(version) => Some(version),
            Offer::Release(_) => panic!("the Store offers no release of GitHub"),
        }
    }

    #[tokio::test]
    async fn the_answer_of_the_store_is_offered_by_the_version_it_names() {
        let limit = Duration::from_secs(5);
        assert_eq!(named_by_the_store(ask_store(async { Ok(Some("0.20.0.0".into())) }, limit).await).as_deref(), Some("0.20.0.0"));
        assert_eq!(named_by_the_store(ask_store(async { Ok(None) }, limit).await), None);
    }

    #[tokio::test]
    async fn a_store_install_that_never_ends_fails_so_its_page_opens_instead() {
        assert!(install_store(async { Ok(()) }, Duration::from_secs(5)).await.is_ok());
        let failed = install_store(async { Err(Error::other("0x80070005".into())) }, Duration::from_secs(5)).await.err().unwrap();
        assert!(failed.to_string().contains("0x80070005"));
        assert!(install_store(std::future::pending(), Duration::from_millis(1)).await.is_err());
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_store_install_given_up_on_is_cancelled() {
        let cancelled = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let counted = cancelled.clone();
        let given_up = crate::store::CancelledUnlessDone::new(move || {
            counted.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        });
        let installing = async move {
            let _given_up = given_up;
            std::future::pending::<Result<()>>().await
        };
        assert!(install_store(installing, Duration::from_millis(1)).await.is_err());
        assert_eq!(cancelled.load(std::sync::atomic::Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn a_store_that_fails_or_never_answers_is_asked_again_soon() {
        let failed = ask_store(async { Err(Error::other("0x80070002".into())) }, Duration::from_secs(5)).await.err().unwrap();
        assert!(retried_soon(&failed));
        assert!(failed.to_string().contains("0x80070002"));
        let silent = ask_store(std::future::pending(), Duration::from_millis(1)).await.err().unwrap();
        assert!(retried_soon(&silent));
    }

    #[test]
    fn an_update_in_the_store_is_told_to_the_main_window_and_stays_through_a_failure() {
        use tauri::Listener;
        let app = app_asking_here();
        let (heard, told) = std::sync::mpsc::channel();
        app.get_webview_window(crate::desktop::MAIN).unwrap().listen(UPDATE_FOUND, move |event| {
            let _ = heard.send(event.payload().to_owned());
        });
        assert!(settle(app.handle(), Ok(Some(Offer::InStore("0.20.0.0".into())))));
        assert_eq!(told.recv_timeout(Duration::from_secs(5)).unwrap(), "\"0.20.0.0\"");
        assert!(!settle(app.handle(), Err(Error::network("no answer".into()))));
        assert_eq!(app.state::<Found>().version().as_deref(), Some("0.20.0.0"));
        assert!(told.try_recv().is_err());
    }

    #[test]
    fn each_source_is_asked_its_own_way_and_the_store_installs_its_own_update() {
        let code = include_str!("updater.rs").replace("\r\n", "\n");
        let code = code.split("#[cfg(test)]\nmod tests").next().unwrap();
        assert!(code.contains("Source::GitHub => ask_github(updater(&app)).await,\n                Source::Store => ask_store(crate::store::newer_version(&app), STALL_TIMEOUT).await,"));
        assert!(code.contains("Some(Offer::InStore(_)) => {\n            return in_store(app, install_store(crate::store::install_update(app), REQUEST_TIMEOUT).await, || crate::store::open_page(app));\n        }\n"));
    }

    const START: i64 = 1_000_000;
    const HOUR: i64 = 60 * 60;

    #[test]
    fn the_first_check_waits_a_minute_after_the_start() {
        assert_eq!(seconds_until_check(START, START, None, None, HOUR), 60);
        assert_eq!(seconds_until_check(START + 20, START, None, None, HOUR), 40);
        assert_eq!(seconds_until_check(START + 90, START, None, None, HOUR), 0);
    }

    #[test]
    fn a_check_made_today_waits_until_a_day_has_passed_since_it() {
        let two_hours_ago = START - 2 * 60 * 60;
        assert_eq!(seconds_until_check(START, START, Some(two_hours_ago), None, HOUR), 22 * 60 * 60);
        assert_eq!(seconds_until_check(START + 22 * 60 * 60, START, Some(two_hours_ago), None, HOUR), 0);
    }

    #[test]
    fn a_check_older_than_a_day_still_waits_the_minute_after_the_start() {
        assert_eq!(seconds_until_check(START, START, Some(START - 3 * DAY), None, HOUR), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 30), None, HOUR), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 100), None, HOUR), 100);
    }

    #[test]
    fn a_check_dated_in_the_future_by_a_clock_moved_back_waits_no_more_than_a_day() {
        assert_eq!(seconds_until_check(START, START, Some(START + 10 * DAY), None, HOUR), DAY as u64);
    }

    #[test]
    fn a_failed_check_is_tried_again_in_an_hour_not_a_day() {
        let failed = START + 60;
        assert_eq!(seconds_until_check(failed, START, None, Some(failed), HOUR), 60 * 60);
        let checked = START - DAY + 60;
        assert_eq!(seconds_until_check(failed, START, Some(checked), Some(failed), HOUR), 60 * 60);
        assert_eq!(seconds_until_check(failed + 60 * 60, START, Some(checked), Some(failed), HOUR), 0);
    }

    #[test]
    fn a_failed_check_of_the_store_is_tried_again_in_three_hours_within_its_ten_checks_a_day() {
        let mut schedule = Schedule::default();
        schedule.record(false, START);
        assert_eq!(schedule.wait(START, START, Source::Store), 3 * 60 * 60);
        assert_eq!(schedule.wait(START, START, Source::GitHub), 60 * 60);
    }

    #[test]
    fn a_failure_long_ago_does_not_hold_back_the_check() {
        assert_eq!(seconds_until_check(START, START, None, Some(START - 3 * DAY), HOUR), 60);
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
        closing.let_go(tauri::test::mock_app().handle(), || let_go = true);
        assert!(let_go);
        assert!(closing.restarts_after(&Err(Error::other("the installer was not started".into()))));
    }

    #[test]
    fn the_tray_and_the_windows_go_only_together_with_the_mark_that_restarts_the_app() {
        let source = include_str!("updater.rs").replace("\r\n", "\n");
        let code = source.split("#[cfg(test)]\nmod tests").next().unwrap();
        assert_eq!(code.matches("cleanup_before_exit()").count(), 1);
        let let_go = &code[code.find("fn let_go").unwrap()..];
        let body = &let_go[..let_go.find("\n    }\n").unwrap()];
        assert!(body.contains("app.cleanup_before_exit()"), "{body}");
    }

    #[test]
    fn an_installer_that_fails_to_start_after_the_exit_hook_restarts_the_app() {
        let closing = Closing::default();
        closing.let_go(tauri::test::mock_app().handle(), || {});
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
    fn only_the_release_identifier_built_for_release_is_the_release() {
        assert!(release_build(RELEASE_IDENTIFIER, false));
        assert!(!release_build(RELEASE_IDENTIFIER, true));
        assert!(!release_build("com.arseni.calmcalendar.check", false));
    }

    #[test]
    fn an_install_that_failed_is_counted_and_restarts_the_app_saying_which_version_did_not_install() {
        let source = include_str!("updater.rs").replace("\r\n", "\n");
        let install = &source[source.find("async fn install_found(app: &AppHandle) -> Result<()> {").unwrap()..];
        let install = &install[..install.find("\n}\n").unwrap()];
        let at = |line: &str| install.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(at("let result = ") < at("if after_install(app, &app.state::<Closing>(), &app.state::<CheckNow>().0, &result) {"));
        assert!(install.contains("env.args_os = restart_args(env.args_os, &update.version);\n        tauri::process::restart(&env);"));
    }

    #[test]
    fn a_run_that_does_not_check_starts_no_checks_and_keeps_that_for_the_starts_handed_over() {
        let source = include_str!("updater.rs").replace("\r\n", "\n");
        let start = &source[source.find("pub fn start(app: &AppHandle) {").unwrap()..];
        let start = &start[..start.find("\n}\n").unwrap()];
        let at = |line: &str| start.find(line).unwrap_or_else(|| panic!("{line}"));
        assert!(start.contains("let source = enabled(&app.config().identifier, crate::autostart::is_packaged(app), crate::store::is_store_build());"));
        assert!(at("app.manage(Checking(source.is_some()));") < at("let Some(source) = source else {\n        log::info!(\"update checks are off in this build\");\n        return;\n    };"));
        assert!(at("return;") < at("tauri::async_runtime::spawn"));
    }

    #[test]
    fn a_start_handed_over_takes_whether_this_run_checks_from_its_start() {
        assert!(handed_over_to(tauri::test::mock_app().handle()).is_none());
        for checks in [true, false] {
            let app = tauri::test::mock_app();
            app.manage(NotInstalled::default());
            app.manage(CheckNow::default());
            app.manage(Checking(checks));
            assert_eq!(handed_over_to(app.handle()).map(|(_, _, checking)| checking), Some(checks));
        }
    }

    #[test]
    fn a_build_run_by_the_tests_never_asks_github() {
        assert_eq!(enabled(RELEASE_IDENTIFIER, false, false), None);
        assert_eq!(enabled(RELEASE_IDENTIFIER, true, true), None);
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
        let request = reqwest::Client::builder().no_proxy().build().unwrap().get("not a url").build().unwrap_err();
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
        let client = giving_up_when_stalled(reqwest::Client::builder().no_proxy(), stall).build().unwrap();
        client.get(url).send().await?.text().await
    }

    #[tokio::test]
    async fn a_slow_download_that_keeps_sending_goes_on_past_the_stall_time() {
        const DRIPPING: &[(u64, &[u8])] = &[(600, b"u"), (600, b"p"), (600, b"d"), (600, b"a"), (600, b"t"), (600, b"e")];
        assert_eq!(download(Duration::from_secs(3), DRIPPING).await.unwrap(), "update");
    }

    #[tokio::test]
    async fn a_download_that_stops_sending_gives_up_after_the_stall_time() {
        assert!(download(Duration::from_millis(200), &[(0, b"up"), (120_000, b"date")]).await.is_err());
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
            tokio::time::sleep(Duration::from_secs(240)).await;
        });
        let app = app_with_updater();
        let stall = Duration::from_millis(200);
        let updater = configured(app.updater_builder(), stall).endpoints(vec![endpoint]).unwrap().build().unwrap();
        let started = std::time::Instant::now();
        let checked = tokio::time::timeout(Duration::from_secs(120), updater.check()).await;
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
        let response = reqwest::Client::builder().no_proxy().build().unwrap().get(format!("http://127.0.0.1:{port}/latest.json")).send().await.unwrap();
        let cut = response.json::<serde_json::Value>().await.unwrap_err();
        assert!(retried_soon(&app_error(tauri_plugin_updater::Error::Reqwest(cut))));
    }

    #[test]
    fn a_failed_check_is_retried_in_an_hour_and_a_check_that_went_through_is_saved_and_waits_a_day() {
        let mut schedule = Schedule::default();
        assert!(!schedule.record(false, START + 60));
        assert_eq!(schedule.wait(START + 60, START, Source::GitHub), 60 * 60);
        assert!(schedule.record(true, START + 2 * 60 * 60));
        assert_eq!(schedule.wait(START + 2 * 60 * 60, START, Source::GitHub), DAY as u64);
        assert_eq!(Schedule::from_saved(Some(START - 60 * 60)).wait(START, START, Source::GitHub), 23 * 60 * 60);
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
        assert_eq!(not_installed(&["calm.exe", "--hidden", "--update-not-installed=0.20.0:1602"]).code().as_deref(), Some("1602"));
        assert_eq!(not_installed(&["calm.exe", "--update-not-installed=0.20.0:"]).code().as_deref(), Some(""));
        assert_eq!(not_installed(&["calm.exe", "--update-not-installed=1603"]).code().as_deref(), Some("1603"));
        assert_eq!(not_installed(&["calm.exe", "--hidden"]).code(), None);
    }

    #[test]
    fn the_card_says_permission_only_when_the_request_for_it_was_refused() {
        let problem = |arg: &str| NotInstalled::from_args(args(&["calm.exe", arg])).problem(Some("0.20.0"));
        assert_eq!(problem("--update-not-installed=0.20.0:1602"), Some("declined"));
        assert_eq!(problem("--update-not-installed=0.20.0:1603"), Some("failed"));
        assert_eq!(problem("--update-not-installed=0.20.0:"), Some("failed"));
        assert_eq!(problem("--update-not-installed=0.20.0:not-started"), Some("failed"));
        assert_eq!(problem("--hidden"), None);
    }

    #[test]
    fn the_card_of_a_version_found_later_says_nothing_about_the_one_that_did_not_install() {
        let declined = NotInstalled::from_args(args(&["calm.exe", "--update-not-installed=0.20.0:1602"]));
        assert_eq!(declined.problem(Some("0.20.0")), Some("declined"));
        assert_eq!(declined.problem(Some("0.20.1")), None);
        assert_eq!(declined.problem(None), None);
        assert_eq!(NotInstalled::from_args(args(&["calm.exe", "--update-not-installed=1603"])).problem(Some("1603")), None);
    }

    #[test]
    fn the_window_knows_both_problems_the_updater_names() {
        let api = include_str!("../../src/shared/api/update.ts");
        let card = include_str!("../../src/ui/UpdateCard.tsx");
        for problem in ["declined", "failed"] {
            assert!(api.contains(&format!("\"{problem}\"")), "{problem}");
        }
        assert!(card.contains("notInstalled === \"declined\""));
        let problem = |arg: &str| NotInstalled::from_args(args(&["calm.exe", arg])).problem(Some("0.20.0")).unwrap();
        assert_eq!([problem("--update-not-installed=0.20.0:1602"), problem("--update-not-installed=0.20.0:1603")], ["declined", "failed"]);
    }

    fn counted_after(arg: &str) -> Vec<(String, String)> {
        let app = crate::telemetry::FakeApp::new(&format!("not-installed{}", arg.replace(':', "-")));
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
        assert_eq!(running.problem(Some("0.20.0")), None);
        assert!(running.take_over(NotInstalled::from_args(args(&["calm.exe", "--hidden", "--update-not-installed=0.20.0:1602"]))));
        assert_eq!(running.problem(Some("0.20.0")), Some("declined"));
        assert!(!running.take_over(NotInstalled::from_args(args(&["calm.exe"]))));
        assert_eq!(running.problem(Some("0.20.0")), Some("declined"));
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
    fn the_app_started_again_after_an_installer_that_did_not_start_says_so_for_this_version_only() {
        let os = |list: &[&str]| list.iter().map(std::ffi::OsString::from).collect::<Vec<_>>();
        assert_eq!(
            restart_args(os(&["calm.exe", "--hidden", "--update-not-installed=0.19.9:1602"]), "0.20.0"),
            os(&["calm.exe", "--hidden", "--update-not-installed=0.20.0:not-started"])
        );
        assert_eq!(restart_args(os(&["calm.exe"]), "0.20.0"), os(&["calm.exe", "--update-not-installed=0.20.0:not-started"]));
    }

    #[test]
    fn an_installer_that_did_not_start_is_not_counted_again_by_the_app_it_started_again() {
        assert_eq!(counted_after("--update-not-installed=0.20.0:not-started"), []);
        let started_again = NotInstalled::from_args(args(&["calm.exe", "--update-not-installed=0.20.0:not-started"]));
        assert!(shows_window(false, &started_again));
    }

    #[test]
    fn after_an_update_that_did_not_install_the_check_goes_at_once_then_as_usual() {
        let checked_an_hour_ago = Some(START - 60 * 60);
        let mut schedule = Schedule::at_start(checked_an_hour_ago, true);
        assert_eq!(schedule.wait(START, START, Source::GitHub), 0);
        schedule.record(true, START);
        assert_eq!(schedule.wait(START, START, Source::GitHub), DAY as u64);
        let mut failed = Schedule::at_start(checked_an_hour_ago, true);
        failed.record(false, START);
        assert_eq!(failed.wait(START, START, Source::GitHub), 60 * 60);
        assert_eq!(Schedule::at_start(checked_an_hour_ago, false).wait(START, START, Source::GitHub), 23 * 60 * 60);
    }

    #[test]
    fn msiexec_gets_the_arguments_the_plugin_gives_it_in_passive_mode_and_the_folder_of_this_install() {
        let msi = Path::new(r"C:\Temp\Calm Calendar-0.20.0-updater-1\Calm Calendar-0.20.0-installer.msi");
        let folder = Path::new(r"D:\Apps\Calm Calendar");
        assert_eq!(
            msiexec_args(msi, folder, true),
            r#"/i "C:\Temp\Calm Calendar-0.20.0-updater-1\Calm Calendar-0.20.0-installer.msi" /passive /promptrestart INSTALLDIR="D:\Apps\Calm Calendar" AUTOLAUNCHAPP=True LAUNCHAPPARGS="--hidden""#
        );
        assert!(msiexec_args(msi, folder, false).ends_with(r#" AUTOLAUNCHAPP=True LAUNCHAPPARGS="""#));
    }

    #[test]
    fn the_old_version_started_again_keeps_its_hidden_start_and_names_the_version_that_did_not_install() {
        assert_eq!(not_installed_args(true, "0.20.0"), "--hidden --update-not-installed=0.20.0:");
        assert_eq!(not_installed_args(false, "0.20.0"), "--update-not-installed=0.20.0:");
        let started_again = NotInstalled::from_args(args(&["calm.exe", &format!("{}1602", not_installed_args(false, "0.20.0"))]));
        assert_eq!(started_again.problem(Some("0.20.0")), Some("declined"));
    }

    #[test]
    fn the_installer_this_process_is_about_to_start_is_not_removed() {
        let temp = temp_dir("own");
        let own = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id());
        assert_eq!(std::fs::read(&own).unwrap(), b"msi");
    }

    #[test]
    fn a_downloaded_msi_that_may_still_wait_for_msiexec_is_kept_by_a_later_start() {
        let temp = temp_dir("msi");
        let msi = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        assert_eq!(msi.file_name().unwrap(), "Calm Calendar-0.20.0-installer.msi");
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id() + 1);
        assert_eq!(std::fs::read(&msi).unwrap(), b"msi");
    }

    #[test]
    fn a_downloaded_msi_whose_request_for_administrator_rights_waited_overnight_is_still_kept() {
        let temp = temp_dir("msi-night");
        let msi = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        let file = std::fs::File::options().write(true).open(&msi).unwrap();
        file.set_modified(std::time::SystemTime::now() - Duration::from_secs(23 * 60 * 60)).unwrap();
        drop(file);
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id() + 1);
        assert_eq!(std::fs::read(&msi).unwrap(), b"msi");
    }

    #[test]
    fn a_downloaded_msi_left_by_a_watcher_that_never_ended_is_removed_a_day_later() {
        let temp = temp_dir("msi-old");
        let msi = write_installer(&temp, "Calm Calendar", "0.20.0", b"msi").unwrap();
        let file = std::fs::File::options().write(true).open(&msi).unwrap();
        file.set_modified(std::time::SystemTime::now() - MSI_KEPT_FOR - Duration::from_secs(60)).unwrap();
        drop(file);
        remove_downloaded_installers(&temp, "Calm Calendar", std::process::id() + 1);
        assert_eq!(std::fs::read_dir(&temp).unwrap().count(), 0);
    }

    /// cmd.exe plays msiexec, writing the arguments it got into a file in UTF-16 and ending with the code given, and
    /// the app, writing the arguments it got into another. Both get paths in the folder, as msiexec gets the MSI in the
    /// profile. The downloaded MSI is in a folder of its own there
    #[cfg(windows)]
    fn watch(installer_code: &str) -> (std::path::PathBuf, std::process::ExitStatus) {
        let dir = temp_dir(&format!("watcher-o'brien-o’neil-{installer_code}"));
        let msi = write_installer(&dir, "Calm Calendar", "0.20.0", b"msi").unwrap();
        let installer_args = format!(r#"/u /c >"{}" echo /i "{}" & exit {installer_code}"#, dir.join("installer got.txt").display(), msi.display());
        let app_args = format!(r#"/c >"{}" echo --hidden "#, dir.join("started again.txt").display());
        let watcher = spawn_watcher(&system32("cmd.exe"), &installer_args, msi.parent().unwrap(), &system32("cmd.exe"), &app_args);
        (dir, watcher.unwrap().wait().unwrap())
    }

    #[cfg(windows)]
    fn download_left(dir: &Path) -> bool {
        std::fs::read_dir(dir).unwrap().flatten().any(|entry| entry.path().is_dir())
    }

    #[cfg(windows)]
    fn read_soon(file: &Path) -> Option<String> {
        let until = std::time::Instant::now() + Duration::from_secs(120);
        while std::time::Instant::now() < until {
            if let Ok(text) = std::fs::read_to_string(file)
                && !text.trim().is_empty()
            {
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
        let msi = dir.join(format!("Calm Calendar-0.20.0-updater-{}", std::process::id())).join("Calm Calendar-0.20.0-installer.msi");
        assert_eq!(String::from_utf16(&got).unwrap().trim(), format!(r#"/i "{}""#, msi.display()));
        assert!(!download_left(&dir));
    }

    #[cfg(windows)]
    #[test]
    fn an_msi_update_that_installed_leaves_the_start_to_msiexec() {
        assert!(starts_the_old_version("1603"), "a start must be noticed");
        for code in ["0", "1641", "3010"] {
            assert!(!starts_the_old_version(code), "{code}");
        }
    }

    /// The old version here is a copy of cmd.exe that goes on running, so once the watcher has ended a start shows
    /// in the list of processes, however slow the machine is
    #[cfg(windows)]
    fn starts_the_old_version(installer_code: &str) -> bool {
        let dir = temp_dir(&format!("watcher-start-{installer_code}"));
        let msi = write_installer(&dir, "Calm Calendar", "0.20.0", b"msi").unwrap();
        let name = format!("old-version-{}.exe", std::process::id());
        let old_version = dir.join(&name);
        std::fs::copy(system32("cmd.exe"), &old_version).unwrap();
        let installer_args = format!("/c exit {installer_code}");
        let mut watcher = spawn_watcher(&system32("cmd.exe"), &installer_args, msi.parent().unwrap(), &old_version, "/k rem ").unwrap();
        assert!(watcher.wait().unwrap().success());
        assert!(!download_left(&dir));
        std::process::Command::new(system32("taskkill.exe")).args(["/F", "/IM", &name]).output().unwrap().status.success()
    }

    /// Windows Installer may hold the MSI for a while after msiexec has ended
    #[cfg(windows)]
    #[test]
    fn an_msi_still_held_after_msiexec_ended_is_removed_once_let_go_and_the_old_version_starts_without_waiting() {
        let dir = temp_dir("watcher-held");
        let msi = write_installer(&dir, "Calm Calendar", "0.20.0", b"msi").unwrap();
        let held = std::os::windows::fs::OpenOptionsExt::share_mode(std::fs::File::options().read(true), 0).open(&msi).unwrap();
        let app_args = format!(r#"/c >"{}" echo "#, dir.join("started again.txt").display());
        let mut watcher = spawn_watcher(&system32("cmd.exe"), "/c exit 1603", msi.parent().unwrap(), &system32("cmd.exe"), &app_args).unwrap();
        assert_eq!(read_soon(&dir.join("started again.txt")).as_deref(), Some("1603"));
        std::thread::sleep(Duration::from_secs(2));
        assert!(download_left(&dir));
        drop(held);
        assert!(watcher.wait().unwrap().success());
        assert!(!download_left(&dir));
    }

    #[tokio::test]
    async fn a_second_install_while_one_runs_gets_the_result_of_the_first_instead_of_another_download() {
        let installing = Installing::default();
        let first = installing.begin().unwrap();
        assert!(installing.begin().is_none());
        let second = installing.running();
        first.ended(&Err(Error::other("Download request failed with status: 404 Not Found".into())));
        assert_eq!(second.await.unwrap_err().to_string(), "Download request failed with status: 404 Not Found");
        assert_eq!(installing.running().await.unwrap_err().to_string(), "Download request failed with status: 404 Not Found");

        let again = installing.begin().unwrap();
        let second = installing.running();
        again.ended(&Ok(()));
        assert!(second.await.is_ok());
    }

    #[test]
    fn a_downloaded_msi_is_young_for_a_day() {
        assert!(young(Duration::ZERO));
        assert!(young(MSI_KEPT_FOR - Duration::from_secs(1)));
        assert!(!young(MSI_KEPT_FOR));
    }

    #[tokio::test]
    async fn a_second_install_waits_while_the_first_runs() {
        let installing = Installing::default();
        let _first = installing.begin().unwrap();
        assert!(tokio::time::timeout(Duration::from_millis(50), installing.running()).await.is_err());
    }

    #[tokio::test]
    async fn an_install_cut_short_lets_the_next_one_run_and_tells_the_one_waiting() {
        let installing = Installing::default();
        let first = installing.begin().unwrap();
        let second = installing.running();
        drop(first);
        assert!(second.await.is_err());
        assert!(installing.begin().is_some());
    }

    fn installed_in_store(installed: Result<()>, page: Result<()>) -> (Result<()>, bool, Vec<String>) {
        let app = crate::telemetry::FakeApp::new(&format!("in-store-{}-{}", installed.is_ok(), page.is_ok()));
        let opened = std::cell::Cell::new(false);
        let result = in_store(&app, installed, || {
            opened.set(true);
            page
        });
        app.work();
        (result, opened.get(), app.queued())
    }

    #[test]
    fn the_store_update_installed_or_cancelled_in_its_dialogs_opens_no_page_and_is_no_failure() {
        let (result, opened, counted) = installed_in_store(Ok(()), Ok(()));
        assert!(result.is_ok());
        assert!(!opened);
        assert!(counted.is_empty());
    }

    #[test]
    fn a_store_that_fails_to_install_opens_the_apps_page_there_and_is_counted() {
        let (result, opened, counted) = installed_in_store(Err(Error::other("0x80070005".into())), Ok(()));
        assert!(result.is_ok());
        assert!(opened);
        assert_eq!(counted, ["error"]);
    }

    #[test]
    fn a_page_that_does_not_open_after_the_store_failed_is_the_failure_the_card_shows() {
        let (result, opened, counted) = installed_in_store(Err(Error::other("0x80070005".into())), Err(Error::other("no Store app".into())));
        assert!(result.is_err());
        assert!(opened);
        assert_eq!(counted, ["error", "error"]);
    }

    #[tokio::test]
    async fn an_install_that_failed_is_counted_and_asks_for_a_check_at_once() {
        let app = crate::telemetry::FakeApp::new("install-failed");
        let check_now = tokio::sync::Notify::new();
        assert!(!after_install(&app, &Closing::default(), &check_now, &Err(Error::other("404 Not Found".into()))));
        app.work();
        assert_eq!(app.queued(), ["error"]);
        assert!(tokio::time::timeout(Duration::from_millis(50), check_now.notified()).await.is_ok());
    }

    #[tokio::test]
    async fn an_installer_that_did_not_start_after_the_exit_hook_is_saved_before_the_app_starts_again() {
        let app = crate::telemetry::FakeApp::new("install-restart");
        let (closing, check_now) = (Closing::default(), tokio::sync::Notify::new());
        closing.let_go(tauri::test::mock_app().handle(), || {});
        assert!(after_install(&app, &closing, &check_now, &Err(Error::other("the installer was not started".into()))));
        assert_eq!(app.saved(), ["error"]);
        assert!(tokio::time::timeout(Duration::from_millis(50), check_now.notified()).await.is_err());
    }

    #[tokio::test]
    async fn an_install_that_went_through_counts_nothing() {
        let app = crate::telemetry::FakeApp::new("install-ok");
        let check_now = tokio::sync::Notify::new();
        assert!(!after_install(&app, &Closing::default(), &check_now, &Ok(())));
        app.work();
        assert_eq!(app.queued(), Vec::<String>::new());
        assert!(tokio::time::timeout(Duration::from_millis(50), check_now.notified()).await.is_err());
    }

    #[test]
    fn the_app_asks_github_with_the_same_updater_the_proxy_and_certificate_tests_check() {
        let source = include_str!("updater.rs").replace("\r\n", "\n");
        let updater = &source[source.find("fn updater(app: &AppHandle)").unwrap()..];
        let body = &updater[..updater.find("\n}\n").unwrap()];
        assert!(body.contains("built(app, None,"), "{body}");
        assert_eq!(body.matches("updater_builder").count(), 0, "{body}");
    }

    /// Answers each request with the next of `answers` (status line and body), then stops answering
    async fn serve(answers: Vec<(&'static str, String)>) -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = format!("http://{}", server.local_addr().unwrap());
        tokio::spawn(async move {
            for (status, body) in answers {
                let (mut stream, _) = server.accept().await.unwrap();
                let _ = stream.read(&mut [0; 4096]).await;
                let response = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                stream.write_all(response.as_bytes()).await.unwrap();
            }
        });
        address
    }

    fn latest(version: &str, download: &str) -> String {
        let platform = serde_json::json!({ "url": download, "signature": "unchecked until the download" });
        serde_json::json!({
            "version": version,
            "platforms": { "windows-x86_64": platform, "windows-x86_64-nsis": platform, "windows-x86_64-msi": platform },
        })
        .to_string()
    }

    /// The app with its updater, a main window and nothing found yet, asking a server on this computer
    fn app_asking_here() -> tauri::App<tauri::test::MockRuntime> {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let mut updater = config["plugins"]["updater"].clone();
        updater["dangerousInsecureTransportProtocol"] = true.into();
        let mut context = tauri::test::mock_context(tauri::test::noop_assets());
        context.config_mut().plugins.0.insert("updater".into(), updater);
        let app = tauri::test::mock_builder().plugin(tauri_plugin_updater::Builder::new().build()).build(context).unwrap();
        app.manage(Found::<Offer>::default());
        tauri::WebviewWindowBuilder::new(&app, crate::desktop::MAIN, Default::default()).build().unwrap();
        app
    }

    #[tokio::test]
    async fn a_check_tells_the_main_window_what_it_found_and_that_a_release_was_taken_back() {
        let server = serve(vec![("200 OK", latest("99.0.0", "http://127.0.0.1:9/setup.exe")), ("204 No Content", String::new())]).await;
        use tauri::Listener;
        let app = app_asking_here();
        let (heard, told) = std::sync::mpsc::channel();
        app.get_webview_window(crate::desktop::MAIN).unwrap().listen(UPDATE_FOUND, move |event| {
            let _ = heard.send(event.payload().to_owned());
        });
        let endpoint: url::Url = format!("{server}/latest.json").parse().unwrap();
        assert!(settle(app.handle(), ask_github(Ok(asking(app.handle(), endpoint.clone()))).await));
        assert_eq!(told.recv_timeout(Duration::from_secs(5)).unwrap(), "\"99.0.0\"");
        assert!(settle(app.handle(), ask_github(Ok(asking(app.handle(), endpoint))).await));
        assert_eq!(told.recv_timeout(Duration::from_secs(5)).unwrap(), "null");
    }

    #[tokio::test]
    async fn a_download_the_server_refuses_is_not_a_network_failure() {
        let downloads = serve(vec![("404 Not Found", "Not Found".into())]).await;
        let server = serve(vec![("200 OK", latest("99.0.0", &format!("{downloads}/setup.exe")))]).await;
        let app = app_asking_here();
        let update = asking(app.handle(), format!("{server}/latest.json").parse().unwrap()).check().await.unwrap().expect("an update");
        let failed = app_error(update.download(|_, _| {}, || {}).await.unwrap_err());
        assert_ne!(failed.kind(), "network", "{failed}");
        assert!(!retried_soon(&failed));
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
