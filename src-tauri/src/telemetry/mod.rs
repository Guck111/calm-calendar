//! Anonymous usage statistics: how many installs reach a working Google sign-in and keep using the app.
//!
//! What leaves the computer: a random install id (not tied to the email, the device or Google), an event
//! name from a fixed list with its time, the app version, the interface language, the Windows version and
//! the package type. No event data, no account, no free text.
//! A crash goes with its place in our code only: the file and line of a Rust panic, the type of a window error and
//! its positions in the built script file. Never the text of the error.
//! Events wait in telemetry.json in the settings folder and go to our own server in batches.
//! Only the released app sends: development and test builds never do, and neither does a build without
//! the signing key (one that somebody compiled for themselves). Every batch is signed with that key,
//! and the server takes nothing unsigned. The switch in Settings turns
//! sending off and deletes what was waiting.
//! An install that updated from a version without statistics sends nothing until its owner has answered
//! the notice in the main window: the first-start card that tells about statistics is long closed there.

mod catalog;
mod failures;
mod sender;
mod state;

use crate::config;
use crate::error::{Error, Result};
use crate::oauth::SignInStep;
use crate::{i18n, store};
use catalog::{CRASHES, Props, clean};
use failures::{error_props, google_op, panic_place, sign_in_failure, window_error_props};
use sender::{FIRST_SEND, build_sends, flush, next_send};
use state::{Event, State, load, save};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

/// The notice is for an install that already existed when statistics appeared (there is no statistics file,
/// but the app has run before) and only in a build that sends at all. A new install is told on the sign-in screen
fn needs_notice(created: bool, first_run: bool, sends: bool) -> bool {
    created && !first_run && sends
}

#[cfg(windows)]
fn os_version() -> String {
    let v = windows_version::OsVersion::current();
    format!("{}.{}.{}", v.major, v.minor, v.build)
}

#[cfg(not(windows))]
fn os_version() -> String {
    "0.0.0".into()
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// The app, for the panic hook: it has no other way to reach it
static APP: OnceLock<AppHandle> = OnceLock::new();

pub struct Telemetry {
    state: Mutex<State>,
    http: reqwest::Client,
    /// the same for every event of this run, so worked out once at start
    version: String,
    os: String,
    pkg: &'static str,
}

/// Whether an event may be queued and the queue sent: the build is one that sends, the switch is on,
/// and the owner of an updated install has answered the notice
fn may_send(build_sends: bool, switch_on: bool, notice_pending: bool) -> bool {
    build_sends && switch_on && !notice_pending
}

fn enabled(app: &AppHandle) -> bool {
    may_send(build_sends(app), config::usage_stats_on(app), notice_pending(app))
}

/// The owner of an updated install has not answered the notice about statistics yet
pub fn notice_pending(app: &AppHandle) -> bool {
    app.try_state::<Telemetry>().is_some_and(|t| t.state.lock().is_ok_and(|state| state.notice_pending))
}

/// The notice was answered (kept on or turned off): from now on the switch in Settings decides
pub fn notice_answered(app: &AppHandle) {
    if let Some(telemetry) = app.try_state::<Telemetry>()
        && let Ok(mut state) = telemetry.state.lock()
    {
        state.notice_pending = false;
        save(app, &state);
    }
}

/// Puts an event into the queue. Does nothing in a development build, with the switch off,
/// or for an event that is not on the list
pub fn track(app: &AppHandle, name: &str, props: &[(&str, &str)]) {
    let Some(telemetry) = app.try_state::<Telemetry>() else { return };
    if !enabled(app) {
        return;
    }
    let Some(props) = clean(name, props) else {
        log::warn!("statistics: no such event: {name}");
        return;
    };
    let event = new_event(app, &telemetry, name, props);
    if let Ok(mut state) = telemetry.state.lock() {
        state.push(event);
        save(app, &state);
    }
}

fn new_event(app: &AppHandle, telemetry: &Telemetry, name: &str, props: Props) -> Event {
    Event {
        name: name.to_owned(),
        at: now_ms(),
        version: telemetry.version.clone(),
        lang: i18n::current(app).code().to_owned(),
        os: telemetry.os.clone(),
        pkg: telemetry.pkg.to_owned(),
        props,
    }
}

/// Queues a crash. None: nothing was recorded; Some(true): an event joined the queue, Some(false): only the count
/// of a waiting one went up
fn record_crash(app: &AppHandle, telemetry: &Telemetry, state: &mut State, name: &str, props: &[(&str, &str)]) -> Option<bool> {
    if !may_send(build_sends(app), config::usage_stats_on(app), state.notice_pending) {
        return None;
    }
    let props: Vec<(&str, &str)> = props.iter().copied().chain([("count", "1")]).collect();
    let Some(props) = clean(name, &props) else {
        log::warn!("statistics: no such event: {name}");
        return None;
    };
    Some(state.crashed(new_event(app, telemetry, name, props)))
}

/// A panic, from the panic hook. The event is in telemetry.json before the app ends and goes at the next start
pub fn panicked(file: &str, line: u32) {
    let Some(app) = APP.get() else { return };
    let Some(telemetry) = app.try_state::<Telemetry>() else { return };
    // the panic may have come while this very thread held the queue: waiting for it would never end
    let Ok(mut state) = telemetry.state.try_lock() else { return };
    // the app ends right after the hook: the queue is written at once, a raised count too
    if record_crash(app, &telemetry, &mut state, "panic", &[("place", &panic_place(file, line))]).is_some() {
        save(app, &state);
    }
}

/// An error a window did not handle
pub fn window_failed(app: &AppHandle, window: &str, kind: &str, frames: &str) {
    let Some(telemetry) = app.try_state::<Telemetry>() else { return };
    let Ok(mut state) = telemetry.state.lock() else { return };
    // an error in a loop only raises the count in memory: the next write of the queue keeps it
    if record_crash(app, &telemetry, &mut state, "window_error", &window_error_props(window, kind, frames)) == Some(true) {
        save(app, &state);
    }
}

/// The switch in Settings. Turning it off deletes the events that were waiting to be sent
pub fn set_enabled(app: &AppHandle, enabled: bool) -> Result<()> {
    config::update_settings(app, |s| {
        s.usage_stats = enabled;
        Ok(())
    })?;
    if let Some(telemetry) = app.try_state::<Telemetry>()
        && let Ok(mut state) = telemetry.state.lock()
    {
        state.switch_set(enabled);
        save(app, &state);
    }
    Ok(())
}

/// Errors and crashes come only from Rust: it sends each once a day, names the operation and checks the window
fn sent_by_interface(name: &str) -> bool {
    name != "error" && !CRASHES.contains(&name)
}

pub fn track_from_interface(app: &AppHandle, name: &str, props: &[(&str, &str)]) {
    if sent_by_interface(name) {
        track(app, name, props);
    }
}

pub fn sign_in_started(app: &AppHandle) {
    track(app, "sign_in_started", &[]);
}

pub fn sign_in_step(app: &AppHandle, step: SignInStep) {
    track(app, "sign_in_step", &[("step", step.code())]);
}

/// How a sign-in ended. Neither the account nor the text of the error is recorded
pub fn sign_in_finished<T>(app: &AppHandle, result: &Result<T>) {
    match result {
        Ok(_) => track(app, "sign_in_ok", &[]),
        Err(e) => track(app, "sign_in_failed", &[("kind", sign_in_failure(e))]),
    }
}

/// An operation failed. The same failure goes once a UTC day
pub fn operation_failed(app: &AppHandle, op: &'static str, error: &Error) {
    let Some(props) = error_props(op, error) else { return };
    let Some(telemetry) = app.try_state::<Telemetry>() else { return };
    let key = props.map(|(_, value)| value).join(" ");
    let fresh = enabled(app) && telemetry.state.lock().is_ok_and(|mut state| state.first_today(&key, now_ms()));
    if fresh {
        track(app, "error", &props);
    }
}

pub fn google_request_failed(app: &AppHandle, method: &str, path: &str, error: &Error) {
    operation_failed(app, google_op(method, path), error);
}

/// Once a UTC day: the app is in use, and whether the desktop widget is shown
fn track_start_of_day(app: &AppHandle) {
    let fresh = enabled(app)
        && app.state::<Telemetry>().state.lock().is_ok_and(|mut state| state.starts_day(now_ms()));
    if !fresh {
        return;
    }
    track(app, "app_started", &[]);
    if config::load_widget(app).visible {
        track(app, "widget_on", &[]);
    }
}

/// first_run: the app has never been started on this computer; asked before anything is written
/// to the settings folder
pub fn setup(app: &AppHandle, first_run: bool) {
    let (mut state, created) = config::config_dir(app).map(|dir| load(&dir)).unwrap_or_else(|_| (State::new(), false));
    if needs_notice(created, first_run, build_sends(app)) {
        state.notice_pending = true;
        save(app, &state);
    }
    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .user_agent(concat!("CalmCalendar/", env!("CARGO_PKG_VERSION")))
        // the events go to one address only: a redirect is not followed, the batch waits instead
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .expect("HTTP client");
    let _ = APP.set(app.clone());
    app.manage(Telemetry {
        state: Mutex::new(state),
        http,
        version: app.package_info().version.to_string(),
        os: os_version(),
        pkg: if store::is_store_build() { "store" } else { "installer" },
    });
    if created && first_run {
        track(app, "first_launch", &[]);
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut wait = FIRST_SEND;
        let mut failures = 0;
        loop {
            tokio::time::sleep(wait).await;
            track_start_of_day(&app);
            failures = if flush(&app).await { 0 } else { failures + 1 };
            wait = next_send(failures);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_an_install_that_existed_before_statistics_gets_the_notice() {
        // updated from a version without statistics, in a build that sends
        assert!(needs_notice(true, false, true));
        // a new install is told on the sign-in screen
        assert!(!needs_notice(true, true, true));
        // the statistics file is already there: the notice was set up at an earlier start
        assert!(!needs_notice(false, false, true));
        // a development build sends nothing, so there is nothing to tell
        assert!(!needs_notice(true, false, false));
        assert!(!State::new().notice_pending);
    }

    #[test]
    fn nothing_is_queued_or_sent_unless_the_build_sends_the_switch_is_on_and_the_notice_is_answered() {
        assert!(may_send(true, true, false));
        // a development build, the switch off, the notice still on screen
        assert!(!may_send(false, true, false));
        assert!(!may_send(true, false, false));
        assert!(!may_send(true, true, true));
        assert!(!may_send(false, false, true));
    }

    #[test]
    fn the_interface_sends_its_own_events_but_not_errors() {
        for name in ["event_created", "alert_shown", "settings_changed", "calendar_opened"] {
            assert!(sent_by_interface(name), "{name}");
        }
        assert!(!sent_by_interface("error"));
    }

    #[test]
    fn the_interface_cannot_send_crashes_itself() {
        assert!(!sent_by_interface("panic"));
        assert!(!sent_by_interface("window_error"));
    }

    #[test]
    fn windows_version_is_three_numbers() {
        let version = os_version();
        let parts: Vec<&str> = version.split('.').collect();
        assert_eq!(parts.len(), 3, "{version}");
        assert!(parts.iter().all(|p| p.parse::<u32>().is_ok()), "{version}");
    }
}
