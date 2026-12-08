//! Updates of the installers from GitHub releases (NSIS, MSI): a minute after the start and then once a day the app
//! asks GitHub for latest.json, and the main window offers the newer version it names.
//! A packaged app (the Store's MSIX, or a package registered by hand) never asks: the Store updates it, and an app that
//! replaced itself would break the package and the Store's rules. Development and test builds never ask either.

use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterBuilder, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

use crate::error::{Error, Result};

const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";
const FIRST_CHECK_AFTER_START: i64 = 60;
const RETRY_AFTER_FAILURE: i64 = 60 * 60;
const DAY: i64 = 24 * 60 * 60;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(600);
pub(crate) const STALL_TIMEOUT: Duration = Duration::from_secs(60);
const MAIN_THREAD_WAIT: Duration = Duration::from_secs(5);
const STATE_FILE: &str = "updater.json";
const RESTART_MARK: &str = "updated.json";
/// The installer restarts the app within seconds; a mark older than this was left by an install that never ran
/// (Windows' administrator prompt of the MSI refused), and the next start at sign-in stays in the tray
const RESTART_MARK_LIFETIME: i64 = 15 * 60;
pub const UPDATE_FOUND: &str = "update-found";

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
    fn begin(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    fn restarts_after(&self, installed: &Result<()>) -> bool {
        installed.is_err() && self.0.load(Ordering::SeqCst)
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
}

impl Schedule {
    fn from_saved(last_check: Option<i64>) -> Self {
        Self { last_check, last_failure: None }
    }

    fn wait(&self, now: i64, started: i64) -> u64 {
        seconds_until_check(now, started, self.last_check, self.last_failure)
    }

    /// true: the check went through, and its time is to be saved
    fn record(&mut self, went_through: bool, at: i64) -> bool {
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

/// The installer runs from the temporary folder, and the plugin ends the old process before it could remove it
fn remove_downloaded_installers(temp: &Path, app_name: &str) {
    let prefix = format!("{app_name}-");
    let Ok(entries) = std::fs::read_dir(temp) else { return };
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.starts_with(&prefix)
            && name.contains("-updater-")
            && entry.path().is_dir()
            && let Err(e) = std::fs::remove_dir_all(entry.path())
        {
            log::warn!("an installer of an earlier update was not removed: {e}");
        }
    }
}

/// The installer starts the new version with the arguments of the old one, `--hidden` of an autostart too:
/// a start right after an update shows the window the person updated from
pub fn restarted_after_update(app: &AppHandle) -> bool {
    crate::config::config_dir(app).is_ok_and(|dir| take_restart_mark(&dir, now()))
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn start(app: &AppHandle) {
    app.manage(Found::<Update>::default());
    app.manage(Closing::default());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !enabled(&app.config().identifier) {
            log::info!("update checks are off in this build");
            return;
        }
        let name = app.package_info().name.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_secs(FIRST_CHECK_AFTER_START.unsigned_abs())).await;
            remove_downloaded_installers(&std::env::temp_dir(), &name);
        });
        let started = now();
        let dir = crate::config::config_dir(&app);
        let mut schedule = Schedule::from_saved(dir.as_deref().ok().and_then(read_last_check));
        loop {
            tokio::time::sleep(Duration::from_secs(schedule.wait(now(), started))).await;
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

/// The installer closes the app without the exit event: the statistics waiting to be sent and the places of the
/// windows are saved first, and the new version is told to show its window
fn updater(app: &AppHandle) -> Result<Updater> {
    let quitting = app.clone();
    configured(app.updater_builder(), STALL_TIMEOUT)
        .on_before_exit(move || {
            quitting.state::<Closing>().begin();
            crate::telemetry::save_waiting(&quitting);
            if let Err(e) = crate::config::config_dir(&quitting).and_then(|dir| mark_restart(&dir, now())) {
                log::warn!("the window will not show after the update: {e}");
            }
            save_windows(&quitting);
            quitting.cleanup_before_exit();
        })
        .build()
        .map_err(app_error)
}

fn configured(builder: UpdaterBuilder, stall: Duration) -> UpdaterBuilder {
    builder.timeout(REQUEST_TIMEOUT).configure_client(move |client| giving_up_when_stalled(client, stall))
}

/// A connection that stops sending gives up, a slow one that keeps sending goes on: a download stuck halfway would
/// keep the button busy until a restart
pub(crate) fn giving_up_when_stalled(client: reqwest::ClientBuilder, stall: Duration) -> reqwest::ClientBuilder {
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
    let result = update.download_and_install(|_, _| {}, || {}).await.map_err(app_error);
    if let Err(e) = &result {
        crate::failed(app, crate::telemetry::Op::UpdateInstall, "update", e);
    }
    if app.state::<Closing>().restarts_after(&result) {
        log::warn!("the installer did not start after the app got ready to close: restarting");
        crate::telemetry::save_waiting(app);
        app.restart();
    }
    result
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
    fn an_installer_that_fails_to_start_after_the_exit_hook_restarts_the_app() {
        let closing = Closing::default();
        closing.begin();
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
        let updater = configured(app.updater_builder(), Duration::from_millis(200)).endpoints(vec![endpoint]).unwrap().build().unwrap();
        let checked = tokio::time::timeout(Duration::from_secs(5), updater.check()).await;
        assert!(checked.expect("the check gave up by itself").is_err());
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
        remove_downloaded_installers(&temp, "Calm Calendar");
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
