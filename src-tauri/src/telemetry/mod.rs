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
//! and the server takes nothing unsigned. The switch in Settings, in the notice after an update or on the sign-in
//! screen turns sending off and deletes what was waiting; one stats_off with where it was turned off goes then.
//! An install that updated from a version without statistics sends nothing until its owner has answered
//! the notice in the main window: the first-start card that tells about statistics is long closed there.

#![deny(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    clippy::string_slice,
    clippy::unreachable,
    clippy::todo,
    clippy::unimplemented
)]
#![cfg_attr(
    test,
    allow(clippy::unwrap_used, clippy::expect_used, clippy::panic, clippy::indexing_slicing, clippy::string_slice)
)]

mod catalog;
#[cfg(test)]
mod fake;
mod failures;
mod sender;
mod state;
#[cfg(test)]
mod wiring_tests;

use crate::config;
use crate::error::{Error, Result};
use crate::oauth::SignInStep;
use crate::{i18n, store};
use catalog::{CRASHES, DAILY, LOOK, Props, clean};
use failures::{error_props, sign_in_failure, window_error_props};
pub(crate) use failures::{google_op, source_place};
use sender::{FIRST_SEND, Outcome, build_sends, deliver, next_send};
use state::{Event, NEVER_TOLD, State, TERMS, load, take_crashes, write_crash};
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Mutex, OnceLock};
use std::path::PathBuf;
use std::time::Duration;
#[cfg(test)]
pub(crate) use fake::FakeApp;
use tauri::{AppHandle, Manager};
use tokio::sync::{Notify, mpsc};
use tokio::sync::mpsc::error::TrySendError;

pub(crate) fn window_label(window: &str) -> &'static str {
    catalog::listed(catalog::WINDOWS, window)
}

pub(crate) fn window_error_type(kind: &str) -> &'static str {
    catalog::listed(catalog::WINDOW_ERROR_TYPES, kind)
}

pub(crate) fn google_reason(reason: &str) -> &'static str {
    catalog::listed(catalog::ERROR_REASONS, reason)
}

pub(crate) fn error_cause(error: &Error) -> &'static str {
    failures::error_cause(error)
}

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

/// Messages the worker has not taken yet; beyond that new ones are dropped
const MAILBOX: usize = 256;

/// How long quitting waits for the worker to take what was posted before: Exit in the tray menu, or the exit hook of an
/// update, which waits with the windows still open. The worker usually answers at once
const QUIT_WAIT: Duration = Duration::from_secs(2);

/// A count that went up is written at most this often: a window error that repeats fast does not keep the disk busy
const SAVE_DELAY: Duration = Duration::from_secs(2);

/// Events that are sent at once instead of with the next batch
fn sent_at_once(name: &str) -> bool {
    name == "first_launch"
}

/// The queue is written once for all the counts raised within SAVE_DELAY
#[derive(Default)]
struct SaveTimer(AtomicBool);

impl SaveTimer {
    /// true: no write is waiting, the caller starts one
    fn arm(&self) -> bool {
        !self.0.swap(true, Ordering::Relaxed)
    }

    fn fired(&self) {
        self.0.store(false, Ordering::Relaxed);
    }

    fn waiting(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

/// What the statistics need from the running app. The tests stand in for it, so the wiring is tested without a window
pub(crate) trait Host: Clone + Send + Sync + 'static {
    fn telemetry(&self) -> Option<&Telemetry>;
    /// the code of the interface language
    fn lang(&self) -> &'static str;
    fn widget_shown(&self) -> bool;
    fn autostart_on(&self) -> bool;
    /// writes the switch in Settings
    fn save_switch(&self, on: bool) -> Result<()>;
}

impl Host for AppHandle {
    fn telemetry(&self) -> Option<&Telemetry> {
        self.try_state::<Telemetry>().map(|telemetry| telemetry.inner())
    }

    fn lang(&self) -> &'static str {
        i18n::current(self).code()
    }

    fn widget_shown(&self) -> bool {
        config::load_widget(self).visible
    }

    fn autostart_on(&self) -> bool {
        crate::autostart::is_enabled(self)
    }

    fn save_switch(&self, on: bool) -> Result<()> {
        config::update_settings(self, |s| {
            s.usage_stats = on;
            Ok(())
        })
        .map(drop)
    }
}

pub(crate) struct Telemetry {
    /// changed by the worker, the sending loop and the two commands of the switch and the notice
    /// (a click, so a short wait is fine): counting a fact never waits for it
    state: Mutex<State>,
    mailbox: mpsc::Sender<Message>,
    /// wakes the sending loop before its time: the first launch and the farewell go at once
    send_now: Notify,
    save_timer: SaveTimer,
    /// the language of the last event and the settings folder, for the panic hook: it reads no file but the one it writes
    lang: Mutex<&'static str>,
    dir: Option<PathBuf>,
    /// a build that sends at all, worked out once at start
    sends: bool,
    launch: Mutex<Option<&'static str>>,
    look: Mutex<Props>,
    /// the switch in Settings and state.terms_seen, read without waiting
    switch_on: AtomicBool,
    /// statistics that were on were turned off in memory only, as the switch could not be saved: saved off later, they
    /// send the farewell still
    off_not_saved: AtomicBool,
    terms_seen: AtomicU32,
    /// the worker stopped and that is in the log already
    worker_gone: AtomicBool,
    http: Option<reqwest::Client>,
    /// the same for every event of this run, so worked out once at start
    version: String,
    os: String,
    pkg: &'static str,
}

/// What a run starts statistics with, worked out once from the app and the computer
struct Start {
    state: State,
    dir: Option<PathBuf>,
    sends: bool,
    /// Windows started this run at sign-in
    at_sign_in: bool,
    switch_on: bool,
    lang: &'static str,
    http: Option<reqwest::Client>,
    version: String,
    os: String,
    pkg: &'static str,
}

impl Telemetry {
    fn new(start: Start, mailbox: mpsc::Sender<Message>) -> Self {
        Self {
            launch: Mutex::new(Some(launch_of(start.at_sign_in))),
            look: Mutex::new(Props::new()),
            terms_seen: AtomicU32::new(start.state.terms_seen()),
            state: Mutex::new(start.state),
            mailbox,
            send_now: Notify::new(),
            save_timer: SaveTimer::default(),
            lang: Mutex::new(start.lang),
            dir: start.dir,
            sends: start.sends,
            switch_on: AtomicBool::new(start.switch_on),
            off_not_saved: AtomicBool::new(false),
            worker_gone: AtomicBool::new(false),
            http: start.http,
            version: start.version,
            os: start.os,
            pkg: start.pkg,
        }
    }
}

/// Whether an event may be queued and the queue sent: the build is one that sends, the switch is on,
/// and the owner was told about statistics at least once
fn may_send(build_sends: bool, switch_on: bool, terms_seen: u32) -> bool {
    build_sends && switch_on && terms_seen != NEVER_TOLD
}

/// The notice is due while statistics are sent and their owner was not told what they send now
fn notice_due(build_sends: bool, switch_on: bool, terms_seen: u32) -> bool {
    build_sends && switch_on && terms_seen < TERMS
}

fn enabled(telemetry: &Telemetry) -> bool {
    may_send(telemetry.sends, telemetry.switch_on.load(Ordering::Relaxed), telemetry.terms_seen.load(Ordering::Relaxed))
}

/// Writes the queue to the statistics file
fn save(telemetry: &Telemetry, state: &State) {
    if let Some(dir) = &telemetry.dir {
        state::save(dir, state);
    }
}

/// An operation of the app that failed. A failed Google request is named by its method and path instead
#[derive(Clone, Copy, Debug)]
pub(crate) enum Op {
    DriveUpload,
    ReminderSound,
    SoundChoose,
    SettingsSave,
    CredentialStore,
    BrowserOpen,
    LogsOpen,
    FeedFetch,
    HotkeyRegister,
    Autostart,
    NotificationShow,
    UpdateInstall,
}

impl Op {
    #[cfg(test)]
    const ALL: [Op; 12] = [
        Op::DriveUpload,
        Op::ReminderSound,
        Op::SoundChoose,
        Op::SettingsSave,
        Op::CredentialStore,
        Op::BrowserOpen,
        Op::LogsOpen,
        Op::FeedFetch,
        Op::HotkeyRegister,
        Op::Autostart,
        Op::NotificationShow,
        Op::UpdateInstall,
    ];

    pub(crate) fn code(self) -> &'static str {
        match self {
            Op::DriveUpload => "drive_upload",
            Op::ReminderSound => "reminder_sound",
            Op::SoundChoose => "sound_choose",
            Op::SettingsSave => "settings_save",
            Op::CredentialStore => "credential_store",
            Op::BrowserOpen => "browser_open",
            Op::LogsOpen => "logs_open",
            Op::FeedFetch => "feed_fetch",
            Op::HotkeyRegister => "hotkey_register",
            Op::Autostart => "autostart",
            Op::NotificationShow => "notification_show",
            Op::UpdateInstall => "update_install",
        }
    }
}

/// What happened in the app. The app only names the fact: which event it becomes, whether and when it is sent
/// is decided here
pub(crate) enum Fact<'a> {
    SignInStarted,
    SignInStep(SignInStep),
    SignInOk,
    SignInFailed(&'a Error),
    WidgetChanged,
    AlertShown,
    WindowOpened,
    NotificationOpened,
    Failed(Op, &'a Error),
    GoogleFailed { method: &'a str, path: &'a str, error: &'a Error },
    WindowFailed { window: &'a str, kind: &'a str, frames: &'a str },
}

/// What the caller hands to the worker: codes and owned values only, so that it can return at once
#[derive(Debug)]
enum Counted {
    Event { name: String, props: Vec<(String, String)> },
    Failure([(&'static str, String); 6]),
    WindowError([(&'static str, String); 3]),
    /// the sending loop woke up: once a UTC day this is a start of the app
    StartOfDay,
    /// the app started: the panics the last run wrote apart join the queue
    LastRun,
    /// the app quits: the worker has taken all that was posted before this
    Taken(std::sync::mpsc::Sender<()>),
}

/// What is counted and when it happened: the worker may take it a moment later
struct Message {
    at: i64,
    counted: Counted,
}

/// None: nothing to count, such as a sign-in that expired. A failure and a window error go once a day with the number
/// of times they happened
fn counted_of(fact: Fact) -> Option<Counted> {
    match fact {
        Fact::Failed(op, error) => error_props(op.code(), error).map(Counted::Failure),
        Fact::GoogleFailed { method, path, error } => error_props(google_op(method, path), error).map(Counted::Failure),
        Fact::WindowFailed { window, kind, frames } => {
            Some(Counted::WindowError(window_error_props(window, kind, frames).map(|(key, value)| (key, value.to_owned()))))
        }
        Fact::SignInStarted => Some(event_of("sign_in_started", &[])),
        Fact::SignInStep(step) => Some(event_of("sign_in_step", &[("step", step.code())])),
        Fact::SignInOk => Some(event_of("sign_in_ok", &[])),
        Fact::SignInFailed(error) => Some(event_of("sign_in_failed", &[("kind", sign_in_failure(error))])),
        Fact::WidgetChanged => Some(event_of("settings_changed", &[("key", "widget")])),
        Fact::AlertShown => Some(event_of("alert_shown", &[])),
        Fact::WindowOpened => Some(event_of("window_opened", &[])),
        Fact::NotificationOpened => Some(event_of("notification_clicked", &[("action", "open")])),
    }
}

fn event_of(name: &str, props: &[(&str, &str)]) -> Counted {
    Counted::Event {
        name: name.to_owned(),
        props: props.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect(),
    }
}

fn borrowed<K: AsRef<str>>(props: &[(K, String)]) -> Vec<(&str, &str)> {
    props.iter().map(|(key, value)| (key.as_ref(), value.as_str())).collect()
}

/// Hands a message to the worker. A full mailbox drops it: counting never makes the app wait.
/// true: the worker is there, the message may still be dropped; false: the worker is gone
fn post(mailbox: &mpsc::Sender<Message>, message: Message) -> bool {
    !matches!(mailbox.try_send(message), Err(TrySendError::Closed(_)))
}

/// Only what may be counted goes to the worker, with the time it happened
fn send_to_worker(telemetry: &Telemetry, counted: Counted) {
    if !enabled(telemetry) {
        return;
    }
    if !post(&telemetry.mailbox, Message { at: now_ms(), counted }) && !telemetry.worker_gone.swap(true, Ordering::Relaxed) {
        log::warn!("statistics: the worker has stopped, nothing more is counted until the app starts again");
    }
}

/// Counts a fact. Returns at once: no waiting, no files, nothing for the caller to handle
pub(crate) fn record(host: &impl Host, fact: Fact) {
    let Some(telemetry) = host.telemetry() else { return };
    if let Some(counted) = counted_of(fact) {
        send_to_worker(telemetry, counted);
    }
}

/// Counts a fact and writes the queue at once, on this thread: the app is about to end, and nothing waits for the worker
pub(crate) fn record_before_exit(host: &impl Host, fact: Fact) {
    let Some(telemetry) = host.telemetry() else { return };
    if enabled(telemetry)
        && let Some(counted) = counted_of(fact)
    {
        handle(host, Message { at: now_ms(), counted });
    }
    if let Ok(state) = telemetry.state.lock() {
        save(telemetry, &state);
    }
}

/// Errors and crashes come only from Rust: it sends each once a day, names the operation and checks the window
fn sent_by_interface(name: &str) -> bool {
    name != "error" && name != "stats_off" && !CRASHES.contains(&name)
}

/// An event a window names. Only the events on the list pass, and never an error or a crash
pub(crate) fn record_from_interface(host: &impl Host, name: &str, props: &[(&str, &str)]) {
    let Some(telemetry) = host.telemetry() else { return };
    if name == LOOK {
        remember_look(telemetry, props);
    }
    if sent_by_interface(name) {
        send_to_worker(telemetry, event_of(name, props));
    }
}

/// The notice about statistics waits for an answer: after an update from a version without them, or one that sends more
pub(crate) fn notice_pending(host: &impl Host) -> bool {
    host.telemetry().is_some_and(|telemetry| {
        notice_due(telemetry.sends, telemetry.switch_on.load(Ordering::Relaxed), telemetry.terms_seen.load(Ordering::Relaxed))
    })
}

/// The notice was answered (kept on or turned off): from now on the switch in Settings decides. The start of the day
/// goes at once: after an update from a version without statistics the first wake of this run counted nothing
pub(crate) fn notice_answered(host: &impl Host) {
    if let Some(telemetry) = host.telemetry() {
        telemetry.terms_seen.store(TERMS, Ordering::Relaxed);
        change_state(telemetry, State::notice_answered);
        send_now(telemetry);
    }
}

/// The switch in Settings, in the notice after an update or on the sign-in screen (`from`: settings, notice, sign_in).
/// Turning it off deletes the events that were waiting to be sent, and sends stats_off with where it was turned off.
/// Statistics that could not be saved off stop anyway until the app quits, and the failure is not counted: sending
/// stops at once, as asked
pub(crate) fn set_enabled(host: &impl Host, enabled: bool, from: &str) -> Result<()> {
    let Some(telemetry) = host.telemetry() else {
        return crate::checked(host, Op::SettingsSave, "save the statistics switch", host.save_switch(enabled));
    };
    let was_on = !enabled && (switch(&telemetry.switch_on, false) || telemetry.off_not_saved.swap(false, Ordering::Relaxed));
    if let Err(e) = crate::checked(host, Op::SettingsSave, "save the statistics switch", host.save_switch(enabled)) {
        telemetry.off_not_saved.fetch_or(was_on, Ordering::Relaxed);
        return Err(e);
    }
    telemetry.terms_seen.store(TERMS, Ordering::Relaxed);
    if enabled {
        switch(&telemetry.switch_on, true);
        telemetry.off_not_saved.store(false, Ordering::Relaxed);
        change_state(telemetry, State::turned_on);
    } else {
        let farewell = farewell(host, telemetry, was_on, from);
        change_state(telemetry, |state| state.turned_off(farewell));
    }
    send_now(telemetry);
    Ok(())
}

/// Sets the switch and tells whether it was on: of two clicks that turn statistics off, only the first sends stats_off
fn switch(switch_on: &AtomicBool, enabled: bool) -> bool {
    switch_on.swap(enabled, Ordering::Relaxed)
}

/// The one event an install sends after statistics were turned off
fn farewell(host: &impl Host, telemetry: &Telemetry, was_on: bool, from: &str) -> Option<Event> {
    let props = farewell_props(telemetry.sends, was_on, from)?;
    Some(new_event(host, telemetry, "stats_off", props, now_ms()))
}

/// None in a build that sends nothing, when statistics were already off, or for a place off the list
fn farewell_props(sends: bool, was_on: bool, from: &str) -> Option<Props> {
    if !sends || !was_on {
        return None;
    }
    clean("stats_off", &[("where", from)])
}

/// A change of the state that is written at once
fn change_state(telemetry: &Telemetry, change: impl FnOnce(&mut State)) {
    if let Ok(mut state) = telemetry.state.lock() {
        change(&mut state);
        save(telemetry, &state);
    }
}

/// Takes the messages one by one, in the order they came, on its own thread: reading and writing files
/// keeps no thread of the app busy
fn work(host: impl Host, mut mailbox: mpsc::Receiver<Message>) {
    while let Some(message) = mailbox.blocking_recv() {
        handle(&host, message);
    }
}

fn handle(host: &impl Host, Message { at, counted }: Message) {
    let Some(telemetry) = host.telemetry() else { return };
    match counted {
        Counted::Event { name, props } => {
            track(host, telemetry, &name, &borrowed(&props), at);
            if sent_at_once(&name) {
                send_now(telemetry);
            }
        }
        Counted::StartOfDay => start_of_day(host, telemetry, at),
        Counted::LastRun => last_run(telemetry),
        failure @ (Counted::Failure(_) | Counted::WindowError(_)) => counted_failure(host, telemetry, &failure, at),
        Counted::Taken(quitting) => {
            let _ = quitting.send(());
        }
    }
}

/// Kept in memory also while nothing is counted: the window tells it only at start and on a change
fn remember_look(telemetry: &Telemetry, props: &[(&str, &str)]) {
    if let (Some(look), Ok(mut kept)) = (clean(LOOK, props), telemetry.look.lock()) {
        *kept = look;
    }
}

fn send_now(telemetry: &Telemetry) {
    telemetry.send_now.notify_one();
}

/// Puts an event into the queue. Does nothing in a development build, with the switch off (checked under the lock that
/// turning it off takes, so nothing slips into the cleared queue), or for an event that is not on the list
fn track(host: &impl Host, telemetry: &Telemetry, name: &str, props: &[(&str, &str)], at: i64) {
    let Some(props) = clean(name, props) else {
        log::warn!("statistics: no such event: {name}");
        return;
    };
    let event = new_event(host, telemetry, name, props, at);
    if let Ok(mut state) = telemetry.state.lock() {
        if !enabled(telemetry) {
            return;
        }
        if state.first_of(name, at) {
            state.push(event);
        } else if !DAILY.contains(&name) || !state.renew_waiting(event) {
            return;
        }
        save(telemetry, &state);
    }
}

fn new_event(host: &impl Host, telemetry: &Telemetry, name: &str, props: Props, at: i64) -> Event {
    let lang = host.lang();
    if let Ok(mut last) = telemetry.lang.lock() {
        *last = lang;
    }
    event_in(telemetry, lang, name, props, at)
}

fn event_in(telemetry: &Telemetry, lang: &str, name: &str, props: Props, at: i64) -> Event {
    Event {
        name: name.to_owned(),
        at,
        version: telemetry.version.clone(),
        lang: lang.to_owned(),
        os: telemetry.os.clone(),
        pkg: telemetry.pkg.to_owned(),
        props,
    }
}

/// Queues an error or a crash. None: nothing was recorded; Some(true): an event joined the queue, Some(false): only
/// the count of a waiting one went up
fn record_counted(host: &impl Host, telemetry: &Telemetry, state: &mut State, name: &str, props: Props, at: i64) -> Option<bool> {
    if !enabled(telemetry) {
        return None;
    }
    Some(state.counted(new_event(host, telemetry, name, props, at)))
}

/// The props of a counted event, its count started at one. None: they are not on the list
fn first_count(name: &str, props: &[(&str, &str)]) -> Option<Props> {
    let props: Vec<(&str, &str)> = props.iter().copied().chain([("count", "1")]).collect();
    clean(name, &props)
}

/// The counted event a failure or a window error becomes. None for any other message, or props off the list
fn counted_event(counted: &Counted) -> Option<(&'static str, Props)> {
    let (name, props) = match counted {
        Counted::Failure(props) => ("error", borrowed(props)),
        Counted::WindowError(props) => ("window_error", borrowed(props)),
        Counted::Event { .. } | Counted::StartOfDay | Counted::LastRun | Counted::Taken(_) => return None,
    };
    first_count(name, &props).map(|props| (name, props))
}

/// A panic, from the panic hook. The app ends right after it, so the event is written at once to its own file, without
/// the queue (this very thread may hold it) or the worker; the next start puts it in the queue
pub(crate) fn panicked(file: &str, line: u32) {
    let Some(app) = APP.get() else { return };
    let Some(telemetry) = app.try_state::<Telemetry>() else { return };
    if !enabled(&telemetry) {
        return;
    }
    let Some(props) = first_count("panic", &[("place", &source_place(file, line))]) else {
        log::warn!("statistics: a panic place off the list: {file}:{line}");
        return;
    };
    let Some(dir) = &telemetry.dir else { return };
    let lang = telemetry.lang.try_lock().map_or("en", |lang| *lang);
    let crash = event_in(&telemetry, lang, "panic", props, now_ms());
    if let Err(e) = write_crash(dir, crash) {
        log::warn!("statistics: the panic was not written: {e}");
    }
}

/// The panics the last run wrote. They go only while counting is on; the file goes either way
fn last_run(telemetry: &Telemetry) {
    let Some(dir) = &telemetry.dir else { return };
    let crashes = take_crashes(dir);
    if crashes.is_empty() {
        return;
    }
    let Ok(mut state) = telemetry.state.lock() else { return };
    if state.add_crashes_of_last_run(crashes, enabled(telemetry)) {
        save(telemetry, &state);
    }
}

/// An operation failed or a window did not handle an error. A failure that repeats raises the count of the day's event
fn counted_failure(host: &impl Host, telemetry: &Telemetry, failure: &Counted, at: i64) {
    let Some((name, props)) = counted_event(failure) else {
        log::warn!("statistics: a failure off the list: {failure:?}");
        return;
    };
    let Ok(mut state) = telemetry.state.lock() else { return };
    match record_counted(host, telemetry, &mut state, name, props, at) {
        Some(true) => save(telemetry, &state),
        Some(false) => save_soon(host, telemetry),
        None => {}
    }
}

/// The app quits: the worker takes what was posted before, waited for at most QUIT_WAIT, and a write that waits for
/// SAVE_DELAY is done now
pub(crate) fn save_waiting(host: &impl Host) {
    save_within(host, QUIT_WAIT);
}

/// A mailbox that is full or closed drops the mark, and nothing is waited for
fn save_within(host: &impl Host, wait: Duration) {
    let Some(telemetry) = host.telemetry() else { return };
    let (taken, all_taken) = std::sync::mpsc::channel();
    post(&telemetry.mailbox, Message { at: now_ms(), counted: Counted::Taken(taken) });
    let _ = all_taken.recv_timeout(wait);
    if telemetry.save_timer.waiting()
        && let Ok(state) = telemetry.state.lock()
    {
        save(telemetry, &state);
    }
}

/// Writes the queue SAVE_DELAY later, once for all the counts raised meanwhile
fn save_soon(host: &impl Host, telemetry: &Telemetry) {
    if !telemetry.save_timer.arm() {
        return;
    }
    let host = host.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(SAVE_DELAY).await;
        let Some(telemetry) = host.telemetry() else { return };
        telemetry.save_timer.fired();
        if let Ok(state) = telemetry.state.lock() {
            save(telemetry, &state);
        }
    });
}

fn launch_of(at_sign_in: bool) -> &'static str {
    if at_sign_in { "startup" } else { "manual" }
}

fn start_props(autostart_on: bool, launch: Option<&'static str>) -> Vec<(&'static str, &'static str)> {
    let autostart = ("autostart", if autostart_on { "on" } else { "off" });
    std::iter::once(autostart).chain(launch.map(|launch| ("launch", launch))).collect()
}

/// On every wake the counts that waited long enough join the queue. Once a UTC day: the app is in use, and whether
/// the desktop widget is shown. Sent at once: the send that woke this up may have taken the queue before these joined it.
/// Nothing with the switch off, read under the lock that turning it off takes
fn start_of_day(host: &impl Host, telemetry: &Telemetry, at: i64) {
    let Ok(mut state) = telemetry.state.lock() else { return };
    if !enabled(telemetry) {
        return;
    }
    let launch = telemetry.launch.lock().ok().and_then(|mut launch| launch.take());
    let released = state.release_waiting(at);
    if released {
        save(telemetry, &state);
    }
    let fresh = state.starts_day(at);
    drop(state);
    if fresh {
        track(host, telemetry, "app_started", &start_props(host.autostart_on(), launch), at);
        if host.widget_shown() {
            track(host, telemetry, "widget_on", &[], at);
        }
        let look: Vec<(String, String)> = telemetry.look.lock().map(|look| look.clone().into_iter().collect()).unwrap_or_default();
        if !look.is_empty() {
            track(host, telemetry, LOOK, &borrowed(&look), at);
        }
    }
    if released || fresh {
        send_now(telemetry);
    }
}

pub(crate) fn http_client() -> reqwest::Result<reqwest::Client> {
    crate::proxy::system(reqwest::Client::builder())
        .timeout(Duration::from_secs(15))
        .user_agent(concat!("CalmCalendar/", env!("CARGO_PKG_VERSION")))
        // the events go to one address only: a redirect is not followed, the batch waits instead
        .redirect(reqwest::redirect::Policy::none())
        // a connection for each request: it goes the way the proxy setting says at that moment
        .pool_max_idle_per_host(0)
        .build()
}

/// first_run: the app has never been started on this computer; asked before anything is written
/// to the settings folder
pub(crate) fn setup(app: &AppHandle, first_run: bool, at_sign_in: bool) {
    let dir = config::config_dir(app).ok();
    let loaded = match &dir {
        Some(dir) => load(dir),
        None => State::new().map(|state| (state, false)),
    };
    let Some((mut state, created)) = loaded else {
        log::warn!("statistics: the system gave no random install id, nothing is counted this run");
        return;
    };
    let sends = build_sends(app);
    if needs_notice(created, first_run, sends) {
        state.not_told();
        if let Some(dir) = &dir {
            state::save(dir, &state);
        }
    }
    let http = http_client().inspect_err(|e| log::warn!("statistics: no HTTP client, nothing is sent this run: {e}")).ok();
    let _ = APP.set(app.clone());
    let (mailbox, worker) = mpsc::channel(MAILBOX);
    let start = Start {
        state,
        dir,
        sends,
        at_sign_in,
        switch_on: config::usage_stats_on(app),
        lang: i18n::current(app).code(),
        http,
        version: app.package_info().version.to_string(),
        os: os_version(),
        pkg: if store::is_store_build() { "store" } else { "installer" },
    };
    app.manage(Telemetry::new(start, mailbox));
    let worker_app = app.clone();
    if let Err(e) = std::thread::Builder::new().name("statistics".into()).spawn(move || work(worker_app, worker)) {
        log::warn!("statistics: the worker did not start: {e}");
    }
    if let Some(telemetry) = app.telemetry() {
        // posted even with counting off: the file of the last run goes away either way
        post(&telemetry.mailbox, Message { at: now_ms(), counted: Counted::LastRun });
        if created && first_run {
            send_to_worker(telemetry, event_of("first_launch", &[]));
        }
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut wait = FIRST_SEND;
        let mut failures: u32 = 0;
        loop {
            let Some(telemetry) = app.telemetry() else { return };
            wait_or_woken(wait, &telemetry.send_now).await;
            send_to_worker(telemetry, Counted::StartOfDay);
            failures = if flush(&app).await { 0 } else { failures.saturating_add(1) };
            wait = next_send(failures);
        }
    });
}

/// Until the next send is due, or sooner when something asks to send now (a permit given meanwhile counts)
pub(crate) async fn wait_or_woken(wait: Duration, send_now: &Notify) {
    tokio::select! {
        () = tokio::time::sleep(wait) => {}
        () = send_now.notified() => {}
    }
}

/// Sends the queue batch by batch, or only the farewell once statistics are off. false — the server could not be
/// reached, try again sooner. The switch is read under the lock that turning it off takes, so a batch taken after
/// the click is never the old queue
async fn flush(app: &AppHandle) -> bool {
    let Some(telemetry) = app.try_state::<Telemetry>() else { return true };
    let Some(http) = &telemetry.http else { return true };
    send_queue(&telemetry, now_ms, |body| deliver(http, body)).await
}

/// clock: the time a batch was taken by the server, from which the wait before its counts go again starts
async fn send_queue<Sent: Future<Output = Option<Outcome>>>(telemetry: &Telemetry, clock: fn() -> i64, mut deliver: impl FnMut(Vec<u8>) -> Sent) -> bool {
    loop {
        let next = telemetry.state.lock().ok().and_then(|state| next_send_batch(&state, enabled(telemetry)));
        let Some((body, batch)) = next else { return true };
        match deliver(body).await {
            None => return true,
            Some(Outcome::Retry) => return false,
            Some(Outcome::Done) => {}
        }
        if let Ok(mut state) = telemetry.state.lock() {
            state.sent(&batch, clock());
            save(telemetry, &state);
        }
    }
}

/// The body and the events of the next batch: the queue while counting, otherwise only the farewell. None when
/// there is nothing to send
fn next_send_batch(state: &State, counting: bool) -> Option<(Vec<u8>, Vec<Event>)> {
    let batch = state.next_batch(counting).to_vec();
    if batch.is_empty() {
        return None;
    }
    Some((state.body(&batch)?, batch))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn statistics_do_not_follow_a_redirect_away_from_our_server() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let server = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/events", server.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut stream, _) = server.accept().await.unwrap();
            let _ = stream.read(&mut [0; 4096]).await;
            let _ = stream.write_all(b"HTTP/1.1 302 Found\r\nLocation: http://calm-calendar.invalid/\r\nContent-Length: 0\r\n\r\n").await;
        });
        let answer = http_client().unwrap().post(url).send().await.unwrap();
        assert_eq!(answer.status(), 302);
    }

    #[test]
    fn turning_off_twice_tells_only_the_first_time_that_statistics_were_on() {
        let switch_on = AtomicBool::new(true);
        assert!(switch(&switch_on, false));
        assert!(!switch(&switch_on, false));
        assert!(!switch(&switch_on, true));
        assert!(switch(&switch_on, true));
    }

    #[test]
    fn a_raised_count_starts_one_write_until_it_was_done() {
        let timer = SaveTimer::default();
        assert!(timer.arm());
        assert!(!timer.arm());
        timer.fired();
        assert!(timer.arm());
    }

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
    }

    #[test]
    fn the_notice_comes_while_its_owner_has_not_been_told_what_is_sent_now() {
        assert!(notice_due(true, true, NEVER_TOLD));
        assert!(notice_due(true, true, TERMS - 1));
        assert!(!notice_due(true, true, TERMS));
        // statistics are off: nothing is sent, so there is nothing to tell
        assert!(!notice_due(true, false, TERMS - 1));
        assert!(!notice_due(false, true, NEVER_TOLD));
    }

    #[test]
    fn nothing_is_queued_or_sent_unless_the_build_sends_the_switch_is_on_and_the_owner_was_told() {
        assert!(may_send(true, true, TERMS));
        // told before the statistics sent more: the notice about it does not hold them back
        assert!(may_send(true, true, TERMS - 1));
        // a development build, the switch off, never told about statistics
        assert!(!may_send(false, true, TERMS));
        assert!(!may_send(true, false, TERMS));
        assert!(!may_send(true, true, NEVER_TOLD));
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
        assert!(!sent_by_interface("stats_off"));
        assert!(sent_by_interface("event_created"));
    }

    #[test]
    fn a_start_says_whether_autostart_is_on_and_whether_windows_started_it_at_sign_in() {
        assert_eq!(start_props(false, Some(launch_of(false))), [("autostart", "off"), ("launch", "manual")]);
        assert_eq!(start_props(true, Some(launch_of(false))), [("autostart", "on"), ("launch", "manual")]);
        assert_eq!(start_props(false, Some(launch_of(true))), [("autostart", "off"), ("launch", "startup")]);
        assert_eq!(start_props(true, None), [("autostart", "on")]);
        for (autostart, launch) in [(false, Some(launch_of(false))), (true, Some(launch_of(true))), (true, None)] {
            assert!(clean("app_started", &start_props(autostart, launch)).is_some());
        }
    }

    #[test]
    fn only_a_build_that_sends_says_goodbye_and_only_when_statistics_were_on() {
        let settings = Some(Props::from([("where".into(), "settings".into())]));
        assert_eq!(farewell_props(true, true, "settings"), settings);
        assert_eq!(farewell_props(false, true, "settings"), None);
        assert_eq!(farewell_props(true, false, "settings"), None);
        assert_eq!(farewell_props(true, true, "tray"), None);
    }

    fn farewell_event(at: i64) -> Event {
        Event {
            name: "stats_off".into(),
            at,
            version: "0.19.0".into(),
            lang: "en".into(),
            os: "10.0.26100".into(),
            pkg: "store".into(),
            props: Props::from([("where".into(), "settings".into())]),
        }
    }

    #[test]
    fn with_statistics_off_only_the_farewell_is_sent() {
        let mut state = State::new().unwrap();
        state.push(Event { name: "app_started".into(), props: Props::new(), ..farewell_event(1) });
        assert_eq!(next_send_batch(&state, true).map(|(_, batch)| batch.len()), Some(1));
        state.turned_off(Some(farewell_event(2)));
        let (body, batch) = next_send_batch(&state, false).unwrap();
        assert_eq!(batch, [farewell_event(2)]);
        assert!(String::from_utf8(body).unwrap().contains("stats_off"));
        assert_eq!(next_send_batch(&state, true), None);
        state.sent(&batch, 3);
        assert_eq!(next_send_batch(&state, false), None);
    }

    #[tokio::test]
    async fn a_permit_to_send_now_ends_the_wait_at_once() {
        let send_now = Notify::new();
        send_now.notify_one();
        let woken = tokio::time::timeout(Duration::from_secs(5), wait_or_woken(Duration::from_secs(3600), &send_now)).await;
        assert!(woken.is_ok());
    }

    #[tokio::test]
    async fn without_a_permit_the_wait_lasts_until_the_send_is_due() {
        let send_now = Notify::new();
        let early = tokio::time::timeout(Duration::from_millis(100), wait_or_woken(Duration::from_secs(3600), &send_now)).await;
        assert!(early.is_err());
        let due = tokio::time::timeout(Duration::from_secs(5), wait_or_woken(Duration::from_millis(10), &send_now)).await;
        assert!(due.is_ok());
    }

    #[test]
    fn every_operation_goes_by_its_own_name() {
        let codes: Vec<&str> = Op::ALL.iter().map(|op| op.code()).collect();
        assert_eq!(
            codes,
            [
                "drive_upload",
                "reminder_sound",
                "sound_choose",
                "settings_save",
                "credential_store",
                "browser_open",
                "logs_open",
                "feed_fetch",
                "hotkey_register",
                "autostart",
                "notification_show",
                "update_install",
            ]
        );
    }

    #[test]
    fn every_operation_the_app_names_is_on_the_list() {
        for op in Op::ALL {
            assert!(catalog::ERROR_OPS.contains(&op.code()), "{op:?}");
        }
    }

    #[test]
    fn a_fact_becomes_its_event_with_props_from_the_list() {
        let timeout = Error::Timeout;
        let cases = [
            (Fact::SignInStarted, "sign_in_started", vec![]),
            (Fact::SignInStep(SignInStep::CodeReceived), "sign_in_step", vec![("step", "code_received")]),
            (Fact::SignInOk, "sign_in_ok", vec![]),
            (Fact::SignInFailed(&timeout), "sign_in_failed", vec![("kind", "timeout")]),
            (Fact::WidgetChanged, "settings_changed", vec![("key", "widget")]),
            (Fact::AlertShown, "alert_shown", vec![]),
            (Fact::WindowOpened, "window_opened", vec![]),
            (Fact::NotificationOpened, "notification_clicked", vec![("action", "open")]),
        ];
        for (fact, name, props) in cases {
            let Some(Counted::Event { name: counted, props: owned }) = counted_of(fact) else {
                panic!("{name} is an event");
            };
            assert_eq!((counted.as_str(), borrowed(&owned)), (name, props.clone()));
            assert!(clean(name, &props).is_some(), "{name}");
        }
    }

    #[test]
    fn the_caller_hands_over_codes_and_owned_values_only() {
        let text = Error::network("dns error: me@gmail.com".into());
        let place = text.place().map(|at| source_place(at.file(), at.line())).unwrap();
        let failure = |values: [&str; 6]| {
            let keys = ["op", "kind", "status", "reason", "cause", "place"];
            Counted::Failure(std::array::from_fn(|i| (keys[i], values[i].to_owned())))
        };
        let cases = [
            (Fact::AlertShown, Some(Counted::Event { name: "alert_shown".into(), props: vec![] })),
            (
                Fact::WidgetChanged,
                Some(Counted::Event { name: "settings_changed".into(), props: vec![("key".into(), "widget".into())] }),
            ),
            (Fact::Failed(Op::DriveUpload, &text), Some(failure(["drive_upload", "network", "none", "none", "dns", &place]))),
            (
                Fact::GoogleFailed { method: "GET", path: "/tasks/v1/users/@me/lists", error: &text },
                Some(failure(["task_lists", "network", "none", "none", "dns", &place])),
            ),
            // part of normal use: nothing to hand over
            (Fact::Failed(Op::ReminderSound, &Error::Cancelled), None),
            (
                Fact::WindowFailed { window: "widget", kind: "TypeError", frames: "index-B1a2.js:1:2" },
                Some(Counted::WindowError([("type", "TypeError".into()), ("window", "widget".into()), ("frames", "index-B1a2.js:1:2".into())])),
            ),
        ];
        for (fact, expected) in cases {
            assert_eq!(format!("{:?}", counted_of(fact)), format!("{expected:?}"));
        }
    }

    #[test]
    fn what_the_worker_takes_back_from_a_message_is_an_event_on_the_list() {
        let Some(Counted::Event { name, props }) = counted_of(Fact::SignInStep(SignInStep::CodeReceived)) else {
            panic!("a sign-in step is an event");
        };
        assert_eq!(borrowed(&props), [("step", "code_received")]);
        assert!(clean(&name, &borrowed(&props)).is_some());
    }

    #[test]
    fn a_failure_and_a_window_error_become_their_counted_event_with_a_count_of_one() {
        let error = Error::network("dns error".into());
        let failure = counted_of(Fact::Failed(Op::DriveUpload, &error)).unwrap();
        let (name, props) = counted_event(&failure).unwrap();
        assert_eq!(name, "error");
        assert_eq!((props["op"].as_str(), props["count"].as_str()), ("drive_upload", "1"));
        let window = counted_of(Fact::WindowFailed { window: "main", kind: "TypeError", frames: "index-B1a2.js:1:2" }).unwrap();
        let (name, props) = counted_event(&window).unwrap();
        assert_eq!(name, "window_error");
        assert_eq!((props["type"].as_str(), props["count"].as_str()), ("TypeError", "1"));
        assert_eq!(counted_event(&Counted::StartOfDay), None);
        assert_eq!(counted_event(&event_of("sign_in_ok", &[])), None);
    }

    #[test]
    fn a_panic_starts_its_count_at_one() {
        let props = first_count("panic", &[("place", "src/sync.rs:214")]).unwrap();
        assert_eq!(props["count"], "1");
        assert_eq!(first_count("panic", &[("place", "C:/Users/me/src/sync.rs:214")]), None);
    }

    fn message() -> Message {
        Message { at: 1, counted: Counted::StartOfDay }
    }

    #[test]
    fn a_full_mailbox_drops_the_message_and_never_makes_the_caller_wait() {
        let (mailbox, mut worker) = tokio::sync::mpsc::channel(2);
        let (done, finished) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let worker_alive: Vec<bool> = (0..3).map(|_| post(&mailbox, message())).collect();
            let _ = done.send(worker_alive);
        });
        let worker_alive = finished.recv_timeout(Duration::from_secs(5)).expect("posting returned at once");
        // a full mailbox is not a stopped worker
        assert_eq!(worker_alive, [true, true, true]);
        let mut delivered = 0;
        while worker.try_recv().is_ok() {
            delivered += 1;
        }
        assert_eq!(delivered, 2);
    }

    #[test]
    fn posting_tells_when_the_worker_is_gone() {
        let (mailbox, worker) = tokio::sync::mpsc::channel(2);
        drop(worker);
        assert!(!post(&mailbox, message()));
    }

    #[test]
    fn only_the_first_launch_goes_at_once() {
        assert!(sent_at_once("first_launch"));
        for name in ["app_started", "sign_in_started", "sign_in_ok", "error", "panic", "window_error", "stats_off"] {
            assert!(!sent_at_once(name), "{name}");
        }
    }

    #[test]
    fn windows_version_is_three_numbers() {
        let version = os_version();
        let parts: Vec<&str> = version.split('.').collect();
        assert_eq!(parts.len(), 3, "{version}");
        assert!(parts.iter().all(|p| p.parse::<u32>().is_ok()), "{version}");
    }
}
