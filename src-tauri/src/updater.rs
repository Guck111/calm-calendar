//! Updates of the installers from GitHub releases (NSIS, MSI): a minute after the start and then once a day the app
//! asks GitHub for latest.json, and the main window offers the newer version it names.
//! A packaged app (the Store's MSIX, or a package registered by hand) never asks: the Store updates it, and an app that
//! replaced itself would break the package and the Store's rules. Development and test builds never ask either.

use std::path::Path;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, Updater, UpdaterExt};

use crate::error::{Error, Result};

const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";
const FIRST_CHECK_AFTER_START: i64 = 60;
const DAY: i64 = 24 * 60 * 60;
const STATE_FILE: &str = "updater.json";
pub const UPDATE_FOUND: &str = "update-found";

/// The newer version the last check found, kept to be installed when asked
#[derive(Default)]
pub struct Found(Mutex<Option<Update>>);

impl Found {
    fn get(&self) -> Option<Update> {
        self.0.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    fn set(&self, update: Update) {
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(update);
    }

    pub fn version(&self) -> Option<String> {
        self.get().map(|update| update.version)
    }
}

#[derive(Serialize, Deserialize)]
struct Checked {
    at: i64,
}

fn checks(identifier: &str, debug_build: bool, packaged: bool) -> bool {
    identifier == RELEASE_IDENTIFIER && !debug_build && !packaged
}

fn seconds_until_check(now: i64, started: i64, last_check: Option<i64>) -> u64 {
    let after_start = started + FIRST_CHECK_AFTER_START;
    let due = last_check.map_or(after_start, |last| after_start.max(last + DAY));
    (due - now).clamp(0, DAY) as u64
}

fn app_error(e: tauri_plugin_updater::Error) -> Error {
    match e {
        tauri_plugin_updater::Error::Network(_) | tauri_plugin_updater::Error::Reqwest(_) => Error::network(e.to_string()),
        _ => Error::other(e.to_string()),
    }
}

fn read_last_check(dir: &Path) -> Option<i64> {
    crate::config::read_json::<Checked>(dir, STATE_FILE).map(|checked| checked.at)
}

fn write_last_check(dir: &Path, at: i64) -> Result<()> {
    crate::config::write_json(dir, STATE_FILE, &Checked { at })
}

fn now() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

pub fn start(app: &AppHandle) {
    app.manage(Found::default());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if !checks(&app.config().identifier, cfg!(debug_assertions), crate::autostart::is_packaged()) {
            log::info!("update checks are off in this build");
            return;
        }
        let started = now();
        let dir = crate::config::config_dir(&app);
        let mut last_check = dir.as_deref().ok().and_then(read_last_check);
        loop {
            tokio::time::sleep(Duration::from_secs(seconds_until_check(now(), started, last_check))).await;
            check(&app).await;
            last_check = Some(now());
            if let Ok(dir) = &dir
                && let Err(e) = write_last_check(dir, now())
            {
                log::warn!("the time of the update check was not saved: {e}");
            }
        }
    });
}

/// The installer closes the app: the statistics waiting to be sent are saved first
fn updater(app: &AppHandle) -> Result<Updater> {
    let quitting = app.clone();
    app.updater_builder()
        .on_before_exit(move || {
            crate::telemetry::save_waiting(&quitting);
            quitting.cleanup_before_exit();
        })
        .build()
        .map_err(app_error)
}

async fn check(app: &AppHandle) {
    let found = async { updater(app)?.check().await.map_err(app_error) }.await;
    match found {
        Ok(Some(update)) => {
            log::info!("update {} found", update.version);
            let version = update.version.clone();
            app.state::<Found>().set(update);
            if let Err(e) = app.emit_to(crate::desktop::MAIN, UPDATE_FOUND, version) {
                log::warn!("the main window was not told about the update: {e}");
            }
        }
        Ok(None) => log::info!("no update"),
        Err(e) => log::warn!("update check failed: {e}"),
    }
}

/// Downloads the found version and starts its installer, which closes the app and opens the new one
pub async fn install(app: &AppHandle) -> Result<()> {
    let Some(update) = app.state::<Found>().get() else {
        return Err(Error::other("no update was found".into()));
    };
    match update.download_and_install(|_, _| {}, || {}).await.map_err(app_error) {
        Ok(()) => app.restart(),
        Err(e) => {
            crate::failed(app, crate::telemetry::Op::UpdateInstall, "update", &e);
            Err(e)
        }
    }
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
        assert_eq!(seconds_until_check(START, START, None), 60);
        assert_eq!(seconds_until_check(START + 20, START, None), 40);
        assert_eq!(seconds_until_check(START + 90, START, None), 0);
    }

    #[test]
    fn a_check_made_today_waits_until_a_day_has_passed_since_it() {
        let two_hours_ago = START - 2 * 60 * 60;
        assert_eq!(seconds_until_check(START, START, Some(two_hours_ago)), 22 * 60 * 60);
        assert_eq!(seconds_until_check(START + 22 * 60 * 60, START, Some(two_hours_ago)), 0);
    }

    #[test]
    fn a_check_older_than_a_day_still_waits_the_minute_after_the_start() {
        assert_eq!(seconds_until_check(START, START, Some(START - 3 * DAY)), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 30)), 60);
        assert_eq!(seconds_until_check(START, START, Some(START - DAY + 100)), 100);
    }

    #[test]
    fn a_check_dated_in_the_future_by_a_clock_moved_back_waits_no_more_than_a_day() {
        assert_eq!(seconds_until_check(START, START, Some(START + 10 * DAY)), DAY as u64);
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

    #[test]
    fn the_updater_reads_the_latest_github_release_and_trusts_only_our_signing_key() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let updater: tauri_plugin_updater::Config = serde_json::from_value(config["plugins"]["updater"].clone()).unwrap();
        assert_eq!(
            updater.endpoints.iter().map(|url| url.as_str()).collect::<Vec<_>>(),
            ["https://github.com/Guck111/calm-calendar/releases/latest/download/latest.json"]
        );
        assert!(updater.require_signed_version);
        assert!(!updater.dangerous_insecure_transport_protocol);
        let key = base64::Engine::decode(&base64::engine::general_purpose::STANDARD, &updater.pubkey).unwrap();
        assert!(String::from_utf8(key).unwrap().starts_with("untrusted comment: minisign public key"));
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
