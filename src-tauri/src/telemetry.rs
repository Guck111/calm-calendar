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

use crate::config;
use crate::error::{Error, Result};
use crate::oauth::SignInStep;
use crate::{desktop, i18n, logging, quick, settings, store};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::collections::btree_map::Entry;
use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::{AppHandle, Manager};

const ENDPOINT: &str = "https://stats.calmcalendar.co.uk/v1/events";
const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";
const FILE: &str = "telemetry.json";
/// events kept while the server cannot be reached; beyond that the oldest are dropped
const MAX_QUEUE: usize = 200;
/// the server refuses longer batches
const MAX_BATCH: usize = 50;
const FIRST_SEND: Duration = Duration::from_secs(15);
const SEND_EVERY: Duration = Duration::from_secs(30 * 60);
const FIRST_RETRY: Duration = Duration::from_secs(60);
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// A whole value that matches the pattern: digits and names of our own files, never free text.
/// Compiled once, on its first use
#[derive(Debug)]
struct Pattern {
    text: &'static str,
    compiled: OnceLock<regex::Regex>,
}

impl Pattern {
    const fn new(text: &'static str) -> Self {
        Self { text, compiled: OnceLock::new() }
    }

    fn is_match(&self, value: &str) -> bool {
        self.compiled
            .get_or_init(|| regex::Regex::new(&format!("^(?:{})$", self.text)).expect("the patterns are tested"))
            .is_match(value)
    }
}

/// The values a prop may have
#[derive(Clone, Copy, Debug)]
enum Allowed {
    Listed(&'static [&'static str]),
    Matching(&'static Pattern),
}
use Allowed::{Listed, Matching};

impl Allowed {
    fn allows(self, value: &str) -> bool {
        match self {
            Listed(values) => values.contains(&value),
            Matching(pattern) => pattern.is_match(value),
        }
    }
}

/// A prop of an event and the values it may have
type Prop = (&'static str, Allowed);

/// What failed: a Google request by what it did (google_op), or an operation of the app itself
const ERROR_OPS: &[&str] = &[
    "calendar_list", "events_list", "event_get", "event_create", "event_update", "event_delete", "event_instances",
    "event_move", "free_busy", "task_lists", "tasks_list", "task_create", "task_update", "task_delete", "file_share",
    "file_update", "google_other", "drive_upload", "reminder_sound",
];
/// Error::kind without not_signed_in and cancelled: those are part of normal use and are not sent
const ERROR_KINDS: &[&str] = &[
    "not_configured", "denied", "timeout", "missing_scope", "no_access", "file_too_large", "unsupported_file", "google",
    "network", "other",
];
const ERROR_STATUSES: &[&str] = &["none", "400", "401", "403", "404", "409", "410", "412", "413", "429", "500", "502", "503", "other"];
/// Google's codes for a refusal: of its APIs, then of its sign-in server. Another code goes as "other"
const ERROR_REASONS: &[&str] = &[
    "badRequest", "invalid", "required", "invalidParameter", "timeRangeEmpty", "authError", "forbidden",
    "forbiddenForNonOrganizer", "requiredAccessLevel", "dailyLimitExceeded",
    "userRateLimitExceeded", "rateLimitExceeded", "quotaExceeded", "storageQuotaExceeded", "notFound", "deleted",
    "duplicate", "conflict", "conditionNotMet", "backendError", "internalError", "RATE_LIMIT_EXCEEDED", "invalid_client",
    "unauthorized_client", "invalid_request", "server_error", "temporarily_unavailable", "none", "other",
];

/// Where a panic happened: a file of this crate, of a crate from crates.io or of the standard library, and its line
static PLACE: Pattern = Pattern::new(r"other|(?:src|[a-z0-9_-]{1,64}-[0-9]{1,4}\.[0-9]{1,4}\.[0-9]{1,4}/src|library/[a-z_]{1,16}/src)(?:/[A-Za-z0-9_]{1,64}){1,8}\.rs:[1-9][0-9]{0,5}");
/// Up to three frames of a window error's stack: a script file of the app and the line and column in it
static FRAMES: Pattern = Pattern::new(r"none|[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}(?:,[A-Za-z0-9_-]{1,64}\.js:[0-9]{1,7}:[0-9]{1,7}){0,2}");
/// How many times a crash happened that day
static COUNT: Pattern = Pattern::new(r"[1-9][0-9]{0,5}");
const MAX_COUNT: u32 = 999_999;
/// The built-in error types of JavaScript; any other goes as "other"
const WINDOW_ERROR_TYPES: &[&str] =
    &["Error", "TypeError", "RangeError", "ReferenceError", "SyntaxError", "URIError", "EvalError", "AggregateError", "other"];
const WINDOWS: &[&str] = &[desktop::MAIN, desktop::WIDGET, desktop::ALERT, desktop::AGENDA, quick::QUICK, settings::SETTINGS, "other"];

/// Every event the app sends, with the props it must carry and their values.
/// The same list is in analytics/src/events.ts: the server drops whatever is not on it
static EVENTS: [(&str, &[Prop]); 13] = [
    ("app_started", &[]),
    ("first_launch", &[]),
    ("sign_in_started", &[]),
    ("sign_in_step", &[("step", Listed(&["browser_opened", "page_reopened", "code_received"]))]),
    ("sign_in_ok", &[]),
    ("sign_in_failed", &[("kind", Listed(&["cancelled", "timeout", "denied", "missing_scope", "google_error", "network", "other"]))]),
    ("event_created", &[("via", Listed(&["form", "quick_add"]))]),
    ("widget_on", &[]),
    ("alert_shown", &[]),
    ("settings_changed", &[("key", Listed(&["style", "language", "widget"]))]),
    (
        "error",
        &[("op", Listed(ERROR_OPS)), ("kind", Listed(ERROR_KINDS)), ("status", Listed(ERROR_STATUSES)), ("reason", Listed(ERROR_REASONS))],
    ),
    ("panic", &[("place", Matching(&PLACE)), ("count", Matching(&COUNT))]),
    (
        "window_error",
        &[("type", Listed(WINDOW_ERROR_TYPES)), ("window", Listed(WINDOWS)), ("frames", Matching(&FRAMES)), ("count", Matching(&COUNT))],
    ),
];
/// Events that go once a UTC day with the number of times they happened
const CRASHES: [&str; 2] = ["panic", "window_error"];

type Props = BTreeMap<String, String>;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
struct Event {
    name: String,
    /// milliseconds since 1970
    at: i64,
    version: String,
    lang: String,
    os: String,
    pkg: String,
    props: Props,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
struct State {
    install_id: String,
    /// the UTC day (days since 1970) of the last app_started: it is sent once a day
    #[serde(default)]
    started_day: Option<i64>,
    #[serde(default)]
    queue: Vec<Event>,
    /// the app was updated from a version without statistics and its owner has not answered the notice yet
    #[serde(default)]
    notice_pending: bool,
    /// the UTC day of errors_today and crashes_today
    #[serde(default)]
    errors_day: Option<i64>,
    /// the errors sent on that day: each goes once a day, so a failure that repeats does not flood the queue
    #[serde(default)]
    errors_today: BTreeSet<String>,
    /// the event of each crash of that day, by what tells it from other crashes, with the count so far
    #[serde(default)]
    crashes_today: BTreeMap<String, Event>,
}

impl State {
    fn new() -> Self {
        Self {
            install_id: uuid::Uuid::new_v4().to_string(),
            started_day: None,
            queue: Vec::new(),
            notice_pending: false,
            errors_day: None,
            errors_today: BTreeSet::new(),
            crashes_today: BTreeMap::new(),
        }
    }

    fn push(&mut self, event: Event) {
        self.queue.push(event);
        let extra = self.queue.len().saturating_sub(MAX_QUEUE);
        self.queue.drain(..extra);
    }

    fn batch(&self) -> &[Event] {
        &self.queue[..self.queue.len().min(MAX_BATCH)]
    }

    /// Removes the events that were just sent. While the request was on its way the queue may have been
    /// cleared or have dropped its oldest events: only what is still at its start and was sent goes
    fn sent(&mut self, sent: &[Event]) {
        let still_there = self.queue.iter().zip(sent).take_while(|(waiting, sent)| waiting == sent).count();
        self.queue.drain(..still_there);
    }

    /// The switch in Settings was used. That is an answer to the notice after an update too. Turned off:
    /// nothing waits to be sent any more; the install id stays for the day it is turned on again
    fn switch_set(&mut self, enabled: bool) {
        self.notice_pending = false;
        if !enabled {
            self.queue.clear();
        }
    }

    /// true once per UTC day
    fn starts_day(&mut self, now_ms: i64) -> bool {
        let day = now_ms.div_euclid(DAY_MS);
        let fresh = self.started_day != Some(day);
        self.started_day = Some(day);
        fresh
    }

    /// What was seen on another UTC day is forgotten
    fn start_day(&mut self, now_ms: i64) {
        let day = now_ms.div_euclid(DAY_MS);
        if self.errors_day != Some(day) {
            self.errors_day = Some(day);
            self.errors_today.clear();
            self.crashes_today.clear();
        }
    }

    /// true the first time an error is seen on a UTC day
    fn first_today(&mut self, error: &str, now_ms: i64) -> bool {
        self.start_day(now_ms);
        self.errors_today.insert(error.to_owned())
    }

    /// A crash goes once a UTC day with the number of times it happened. The first of the day is queued; a repeat
    /// raises the count of the day's event. Once that event has left, it is queued again with the time of the first,
    /// and the server puts the new count in place of the old one. true: an event joined the queue
    fn crashed(&mut self, mut event: Event) -> bool {
        self.start_day(event.at);
        let signature = format!("{} {:?}", event.name, event.props.iter().filter(|(key, _)| *key != "count").collect::<Vec<_>>());
        // the queue and the server tell crashes apart by name and time: another crash keeps its own millisecond
        if !self.crashes_today.contains_key(&signature) {
            while self.crashes_today.values().any(|seen| seen.name == event.name && seen.at == event.at) {
                event.at += 1;
            }
        }
        let of_the_day = match self.crashes_today.entry(signature) {
            Entry::Vacant(entry) => entry.insert(event).clone(),
            Entry::Occupied(mut entry) => {
                let seen = entry.get_mut();
                let count = seen.props.get("count").and_then(|c| c.parse::<u32>().ok()).unwrap_or(1);
                seen.props.insert("count".into(), count.saturating_add(1).min(MAX_COUNT).to_string());
                seen.clone()
            }
        };
        match self.queue.iter_mut().find(|waiting| waiting.name == of_the_day.name && waiting.at == of_the_day.at) {
            Some(waiting) => {
                *waiting = of_the_day;
                false
            }
            None => {
                self.push(of_the_day);
                true
            }
        }
    }

    /// What is posted to the server
    fn body(&self) -> serde_json::Value {
        serde_json::json!({ "installId": self.install_id, "events": self.batch() })
    }
}

/// The saved state, or a new install id. true — there was no usable file
fn load(dir: &Path) -> (State, bool) {
    match config::read_json::<State>(dir, FILE).filter(|s| uuid::Uuid::parse_str(&s.install_id).is_ok()) {
        Some(state) => (state, false),
        None => (State::new(), true),
    }
}

/// The props an event carries. None — the event is not on the list, or one of its props is missing or has a value
/// that is not on the list
fn clean(name: &str, props: &[(&str, &str)]) -> Option<Props> {
    let (_, allowed) = EVENTS.iter().find(|(known, _)| *known == name)?;
    allowed
        .iter()
        .map(|(key, values)| {
            let value = props.iter().find(|(k, _)| k == key).map(|(_, v)| *v)?;
            values.allows(value).then(|| ((*key).to_owned(), value.to_owned()))
        })
        .collect()
}

/// What a failed Google request did, by its method and the shape of its path without ids
fn google_op(method: &str, path: &str) -> &'static str {
    let method = method.to_ascii_uppercase();
    match (method.as_str(), logging::path_shape(path).as_str()) {
        ("GET", "calendar/v3/users/me/calendarList") => "calendar_list",
        ("GET", "calendar/v3/calendars/…/events") => "events_list",
        ("POST", "calendar/v3/calendars/…/events") => "event_create",
        ("GET", "calendar/v3/calendars/…/events/…") => "event_get",
        ("PATCH", "calendar/v3/calendars/…/events/…") => "event_update",
        ("DELETE", "calendar/v3/calendars/…/events/…") => "event_delete",
        ("GET", "calendar/v3/calendars/…/events/…/instances") => "event_instances",
        ("POST", "calendar/v3/calendars/…/events/…/move") => "event_move",
        ("POST", "calendar/v3/freeBusy") => "free_busy",
        ("GET", "tasks/v1/users/@me/lists") => "task_lists",
        ("GET", "tasks/v1/lists/…/tasks") => "tasks_list",
        ("POST", "tasks/v1/lists/…/tasks") => "task_create",
        ("PATCH", "tasks/v1/lists/…/tasks/…") => "task_update",
        ("DELETE", "tasks/v1/lists/…/tasks/…") => "task_delete",
        ("POST", "drive/v3/files/…/permissions") => "file_share",
        ("PATCH", "drive/v3/files/…") => "file_update",
        _ => "google_other",
    }
}

/// The value as it is on the list, or "other"
fn listed(values: &[&'static str], value: &str) -> &'static str {
    values.iter().find(|listed| **listed == value).copied().unwrap_or("other")
}

/// The props of the error event: codes from fixed lists, never the text of the error.
/// None — a failure that is part of normal use: the sign-in expired or the person cancelled
fn error_props(op: &'static str, error: &Error) -> Option<[(&'static str, &'static str); 4]> {
    if matches!(error, Error::NotSignedIn | Error::Cancelled) {
        return None;
    }
    let (status, reason) = match error {
        Error::Google { status, reason, .. } => {
            (listed(ERROR_STATUSES, &status.to_string()), reason.as_deref().map_or("none", |r| listed(ERROR_REASONS, r)))
        }
        _ => ("none", "none"),
    };
    Some([("op", op), ("kind", error.kind()), ("status", status), ("reason", reason)])
}

/// The file of a panic relative to its crate, and its line. A path outside our sources, crates.io and the standard
/// library could carry the name of a folder of the person: it goes as "other"
fn panic_place(file: &str, line: u32) -> String {
    let file = file.replace('\\', "/");
    let relative = if file.starts_with("src/") {
        Some(file.as_str())
    } else if let Some((_, rest)) = file.split_once("/registry/src/") {
        rest.split_once('/').map(|(_index, krate)| krate)
    } else if let Some(rest) = file.strip_prefix("/rustc/") {
        rest.find("/library/").map(|at| &rest[at + 1..])
    } else {
        None
    };
    relative.map(|path| format!("{path}:{line}")).filter(|place| PLACE.is_match(place)).unwrap_or_else(|| "other".into())
}

/// The props of a window error without its count: the type and the window from their lists, the frames only when
/// they are positions in the app's script files
fn window_error_props<'a>(window: &str, kind: &str, frames: &'a str) -> [(&'static str, &'a str); 3] {
    let frames = if FRAMES.is_match(frames) { frames } else { "none" };
    [("type", listed(WINDOW_ERROR_TYPES, kind)), ("window", listed(WINDOWS, window)), ("frames", frames)]
}

/// The notice is for an install that already existed when statistics appeared (there is no statistics file,
/// but the app has run before) and only in a build that sends at all. A new install is told on the sign-in screen
fn needs_notice(created: bool, first_run: bool, sends: bool) -> bool {
    created && !first_run && sends
}

/// Why a sign-in did not end with an account: the value of sign_in_failed.kind
fn sign_in_failure(error: &Error) -> &'static str {
    match error {
        Error::Cancelled => "cancelled",
        Error::Timeout => "timeout",
        Error::Denied(_) => "denied",
        Error::MissingScope => "missing_scope",
        Error::Google { .. } => "google_error",
        Error::Network(_) => "network",
        _ => "other",
    }
}

/// The key the official build signs its batches with. It is built in at compile time (CALM_STATS_KEY, a
/// repository secret) and kept out of the source: a build somebody compiled for themselves has none
fn stats_key() -> Option<&'static str> {
    usable_key(option_env!("CALM_STATS_KEY"))
}

/// A secret pasted with a line break around it is still the same key; an empty one is no key
fn usable_key(key: Option<&'static str>) -> Option<&'static str> {
    key.map(str::trim).filter(|key| !key.is_empty())
}

/// What goes into the x-calm-signature header: HMAC-SHA256 of the body under the key, in hex.
/// The server makes the same check in analytics/src/signature.ts
fn signature(key: &str, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).expect("HMAC takes a key of any length");
    mac.update(body);
    mac.finalize().into_bytes().iter().map(|byte| format!("{byte:02x}")).collect()
}

/// Only the released app sends: a development or test build has another identifier or is a debug build,
/// and a build somebody compiled for themselves has no signing key
fn sends(identifier: &str, debug_build: bool, official_build: bool) -> bool {
    identifier == RELEASE_IDENTIFIER && !debug_build && official_build
}

#[derive(Debug, PartialEq)]
enum Outcome {
    /// stored, or refused by our server for good: the same batch would be refused again, so it is not kept either
    Done,
    Retry,
}

/// 400 and 413 are the only refusals our server gives. Any other answer (a failure, or a block page or
/// a redirect that something in front of the server put there) keeps the batch for the next try
fn outcome(status: u16) -> Outcome {
    match status {
        200..=299 | 400 | 413 => Outcome::Done,
        _ => Outcome::Retry,
    }
}

/// When to send next: every half an hour, sooner after a failure, backing off up to the usual half an hour
fn next_send(failures: u32) -> Duration {
    match failures {
        0 => SEND_EVERY,
        n => FIRST_RETRY.saturating_mul(1u32 << (n - 1).min(16)).min(SEND_EVERY),
    }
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

fn build_sends(app: &AppHandle) -> bool {
    sends(&app.config().identifier, cfg!(debug_assertions), stats_key().is_some())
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

fn save(app: &AppHandle, state: &State) {
    if let Err(e) = config::config_dir(app).and_then(|dir| config::write_json(&dir, FILE, state)) {
        log::warn!("statistics queue was not saved: {e}");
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

/// Sends the queue batch by batch. false — the server could not be reached, try again sooner
async fn flush(app: &AppHandle) -> bool {
    let telemetry = app.state::<Telemetry>();
    let Some(key) = stats_key() else { return true };
    loop {
        if !enabled(app) {
            return true;
        }
        let (body, batch) = match telemetry.state.lock() {
            Ok(state) if !state.queue.is_empty() => (state.body().to_string().into_bytes(), state.batch().to_vec()),
            _ => return true,
        };
        // the exact bytes that are signed are the bytes that are sent
        let request = telemetry
            .http
            .post(ENDPOINT)
            .header("content-type", "application/json")
            .header("x-calm-signature", signature(key, &body))
            .body(body);
        let status = match request.send().await {
            Ok(response) => response.status().as_u16(),
            Err(_) => return false,
        };
        if outcome(status) == Outcome::Retry {
            return false;
        }
        if let Ok(mut state) = telemetry.state.lock() {
            state.sent(&batch);
            save(app, &state);
        }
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

    fn event(name: &str, at: i64) -> Event {
        Event {
            name: name.into(),
            at,
            version: "0.16.0".into(),
            lang: "ru".into(),
            os: "10.0.26100".into(),
            pkg: "store".into(),
            props: Props::new(),
        }
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-telemetry-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn identifier(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["identifier"].as_str().unwrap().to_owned()
    }

    #[test]
    fn a_new_install_gets_a_random_version_4_uuid() {
        let (a, b) = (State::new(), State::new());
        let id = uuid::Uuid::parse_str(&a.install_id).unwrap();
        assert_eq!(id.get_version_num(), 4);
        assert_eq!(a.install_id, id.hyphenated().to_string());
        assert_ne!(a.install_id, b.install_id);
        assert!(a.queue.is_empty());
        assert_eq!(a.started_day, None);
    }

    #[test]
    fn only_the_released_app_sends() {
        let released = identifier(include_str!("../tauri.conf.json"));
        assert!(sends(&released, false, true));
        // a debug build, and a build without the signing key that somebody compiled for themselves
        assert!(!sends(&released, true, true));
        assert!(!sends(&released, false, false));
        assert!(!sends(&identifier(include_str!("../tauri.dev.conf.json")), false, true));
        assert!(!sends(&identifier(include_str!("../tauri.e2e.conf.json")), false, true));
        assert!(!sends("", false, true));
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
        assert!(!State::new().notice_pending);
    }

    #[test]
    fn the_unanswered_notice_survives_a_restart_and_old_files_have_none() {
        let dir = temp_dir("notice");
        let mut state = State::new();
        state.notice_pending = true;
        config::write_json(&dir, FILE, &state).unwrap();
        let (again, created) = load(&dir);
        assert!(!created);
        assert!(again.notice_pending);
        std::fs::write(dir.join(FILE), r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b"}"#).unwrap();
        assert!(!load(&dir).0.notice_pending);
    }

    #[test]
    fn a_batch_is_signed_with_hmac_sha256_in_hex_as_the_server_checks_it() {
        // the well-known test vector; the server checks the same one (analytics/test/ingest.test.ts)
        assert_eq!(
            signature("key", b"The quick brown fox jumps over the lazy dog"),
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8"
        );
        assert_ne!(signature("kez", b"The quick brown fox jumps over the lazy dog"), signature("key", b"The quick brown fox jumps over the lazy dog"));
        assert_ne!(signature("key", b"the quick brown fox jumps over the lazy dog"), signature("key", b"The quick brown fox jumps over the lazy dog"));
        assert_eq!(signature("key", b"").len(), 64);
    }

    #[test]
    fn a_build_without_a_key_or_with_an_empty_one_has_no_key() {
        assert_eq!(usable_key(None), None);
        assert_eq!(usable_key(Some("")), None);
        assert_eq!(usable_key(Some(" \r\n")), None);
        assert_eq!(usable_key(Some("3f2b8c1e")), Some("3f2b8c1e"));
        // a secret pasted together with its line break
        assert_eq!(usable_key(Some("3f2b8c1e\r\n")), Some("3f2b8c1e"));
    }

    #[test]
    fn a_full_queue_drops_the_oldest_events() {
        let mut state = State::new();
        for at in 0..MAX_QUEUE as i64 {
            state.push(event("app_started", at));
        }
        assert_eq!(state.queue.len(), MAX_QUEUE);
        assert_eq!(state.queue[0].at, 0);
        state.push(event("app_started", 1000));
        state.push(event("app_started", 1001));
        assert_eq!(state.queue.len(), MAX_QUEUE);
        assert_eq!(state.queue[0].at, 2);
        assert_eq!(state.queue[MAX_QUEUE - 1].at, 1001);
    }

    #[test]
    fn events_go_in_batches_of_fifty_oldest_first() {
        let mut state = State::new();
        assert!(state.batch().is_empty());
        for at in 0..120 {
            state.push(event("app_started", at));
        }
        assert_eq!(state.batch().len(), MAX_BATCH);
        assert_eq!((state.batch()[0].at, state.batch()[49].at), (0, 49));
        let first = state.batch().to_vec();
        state.sent(&first);
        assert_eq!((state.queue.len(), state.batch()[0].at), (70, 50));
        let second = state.batch().to_vec();
        state.sent(&second);
        assert_eq!(state.batch().len(), 20);
        let rest = state.batch().to_vec();
        state.sent(&rest);
        assert!(state.queue.is_empty());
    }

    #[test]
    fn only_events_that_were_sent_leave_the_queue() {
        let sent: Vec<Event> = (0..3).map(|at| event("app_started", at)).collect();
        // the switch was turned off and on while the batch was on its way: other events wait now
        let mut cleared = State::new();
        cleared.push(event("sign_in_ok", 10));
        cleared.push(event("event_created", 11));
        cleared.sent(&sent);
        assert_eq!(cleared.queue.len(), 2);
        // the full queue dropped its two oldest events meanwhile: only the third of the batch is still there
        let mut shifted = State::new();
        shifted.push(event("app_started", 2));
        shifted.push(event("sign_in_ok", 10));
        shifted.sent(&sent[2..]);
        assert_eq!(shifted.queue, [event("sign_in_ok", 10)]);
        let mut stale = State::new();
        stale.push(event("app_started", 2));
        stale.push(event("sign_in_ok", 10));
        stale.sent(&sent);
        assert_eq!(stale.queue.len(), 2);
        // nothing was sent: nothing leaves
        stale.sent(&[]);
        assert_eq!(stale.queue.len(), 2);
    }

    #[test]
    fn turning_the_switch_off_deletes_the_waiting_events_and_keeps_the_install_id() {
        let mut state = State::new();
        let id = state.install_id.clone();
        state.push(event("app_started", 1));
        state.push(event("sign_in_ok", 2));
        state.switch_set(false);
        assert!(state.queue.is_empty());
        assert!(state.batch().is_empty());
        assert_eq!(state.install_id, id);
    }

    #[test]
    fn turning_the_switch_on_keeps_what_was_waiting() {
        let mut state = State::new();
        state.push(event("app_started", 1));
        state.switch_set(true);
        assert_eq!(state.queue.len(), 1);
    }

    #[test]
    fn using_the_switch_in_settings_answers_the_notice_after_an_update() {
        for enabled in [false, true] {
            let mut state = State::new();
            state.notice_pending = true;
            state.switch_set(enabled);
            assert!(!state.notice_pending, "switch set to {enabled}");
        }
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
    fn the_request_body_is_what_the_server_expects() {
        let mut state = State::new();
        state.install_id = "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b".into();
        state.push(event("sign_in_ok", 1_796_040_000_000));
        state.push(Event { props: clean("sign_in_failed", &[("kind", "timeout")]).unwrap(), ..event("sign_in_failed", 1_796_040_000_001) });
        assert_eq!(
            state.body(),
            serde_json::json!({
                "installId": "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b",
                "events": [
                    { "name": "sign_in_ok", "at": 1_796_040_000_000_i64, "version": "0.16.0", "lang": "ru", "os": "10.0.26100", "pkg": "store", "props": {} },
                    { "name": "sign_in_failed", "at": 1_796_040_000_001_i64, "version": "0.16.0", "lang": "ru", "os": "10.0.26100", "pkg": "store", "props": { "kind": "timeout" } },
                ]
            })
        );
    }

    #[test]
    fn the_body_carries_one_batch_not_the_whole_queue() {
        let mut state = State::new();
        for at in 0..60 {
            state.push(event("app_started", at));
        }
        assert_eq!(state.body()["events"].as_array().unwrap().len(), MAX_BATCH);
    }

    #[test]
    fn only_listed_events_and_prop_values_pass() {
        assert_eq!(clean("app_started", &[]), Some(Props::new()));
        assert_eq!(clean("calendar_opened", &[]), None);
        assert_eq!(clean("", &[]), None);
        assert_eq!(clean("event_created", &[("via", "quick_add")]), Some(Props::from([("via".into(), "quick_add".into())])));
        assert_eq!(clean("event_created", &[("via", "Dentist at 5")]), None);
        assert_eq!(clean("event_created", &[]), None);
        assert_eq!(clean("event_created", &[("kind", "form")]), None);
        assert_eq!(clean("settings_changed", &[("key", "style")]).unwrap().len(), 1);
    }

    #[test]
    fn props_that_are_not_on_the_list_are_dropped() {
        assert_eq!(clean("app_started", &[("email", "me@gmail.com")]), Some(Props::new()));
        assert_eq!(
            clean("sign_in_failed", &[("email", "me@gmail.com"), ("kind", "network")]),
            Some(Props::from([("kind".into(), "network".into())]))
        );
    }

    #[test]
    fn the_server_knows_every_event_and_value_the_app_sends() {
        let server = include_str!("../../analytics/src/events.ts");
        let list = server.split("export const EVENTS").nth(1).unwrap().split("\n};").next().unwrap();
        let compact: String = list.chars().filter(|c| !c.is_whitespace()).collect::<String>().replace(",]", "]").replace(",}", "}");
        for (name, props) in EVENTS {
            let listed = props
                .iter()
                .map(|(key, allowed)| match allowed {
                    Listed(values) => format!("{key}:[{}]", values.iter().map(|v| format!("\"{v}\"")).collect::<Vec<_>>().join(",")),
                    Matching(pattern) => format!("{key}:matching(String.raw`{}`)", pattern.text),
                })
                .collect::<Vec<_>>()
                .join(",");
            assert!(compact.contains(&format!("{name}:{{{listed}}}")), "{name}");
        }
        let names = list.lines().filter(|line| line.starts_with("  ") && !line.starts_with("   ") && line.contains(": {")).count();
        assert_eq!(names, EVENTS.len(), "the server lists other events");
    }

    #[test]
    fn a_failed_google_request_is_named_by_what_it_did_without_any_id() {
        let cases = [
            ("GET", "/calendar/v3/users/me/calendarList", "calendar_list"),
            ("GET", "/calendar/v3/calendars/me%40gmail.com/events", "events_list"),
            ("POST", "/calendar/v3/calendars/primary/events", "event_create"),
            ("GET", "/calendar/v3/calendars/primary/events/abc", "event_get"),
            ("PATCH", "/calendar/v3/calendars/primary/events/abc", "event_update"),
            ("DELETE", "/calendar/v3/calendars/primary/events/abc", "event_delete"),
            ("GET", "/calendar/v3/calendars/primary/events/abc/instances", "event_instances"),
            ("POST", "/calendar/v3/calendars/primary/events/abc/move", "event_move"),
            ("POST", "/calendar/v3/freeBusy", "free_busy"),
            ("GET", "/tasks/v1/users/@me/lists", "task_lists"),
            ("GET", "/tasks/v1/lists/MTIz/tasks", "tasks_list"),
            ("POST", "/tasks/v1/lists/MTIz/tasks", "task_create"),
            ("PATCH", "/tasks/v1/lists/MTIz/tasks/abc", "task_update"),
            ("DELETE", "/tasks/v1/lists/MTIz/tasks/abc", "task_delete"),
            ("POST", "/drive/v3/files/1AbC/permissions", "file_share"),
            ("PATCH", "/drive/v3/files/1AbC", "file_update"),
            ("get", "/calendar/v3/calendars/primary/events", "events_list"),
            ("DELETE", "/calendar/v3/users/me/calendarList", "google_other"),
            ("POST", "/tasks/v1/lists/MTIz/clear", "google_other"),
            ("GET", "/calendar/v3/calendars/me@gmail.com/acl", "google_other"),
        ];
        for (method, path, op) in cases {
            assert_eq!(google_op(method, path), op, "{method} {path}");
            assert!(ERROR_OPS.contains(&op), "{op}");
        }
    }

    #[test]
    fn a_failed_operation_is_recorded_by_codes_from_fixed_lists_and_never_by_its_text() {
        let google = |status, reason: Option<&str>| Error::Google {
            status,
            message: "me@gmail.com: Dentist at 5".into(),
            reason: reason.map(str::to_owned),
        };
        let cases = [
            (google(403, Some("rateLimitExceeded")), ["events_list", "google", "403", "rateLimitExceeded"]),
            (google(429, Some("RATE_LIMIT_EXCEEDED")), ["events_list", "google", "429", "RATE_LIMIT_EXCEEDED"]),
            (google(404, None), ["events_list", "google", "404", "none"]),
            (google(418, Some("me@gmail.com")), ["events_list", "google", "other", "other"]),
            (Error::Network("dns error: me@gmail.com".into()), ["events_list", "network", "none", "none"]),
            (Error::NoAccess, ["events_list", "no_access", "none", "none"]),
            (Error::Other(r"C:\Users\Arseni\a.wav".into()), ["events_list", "other", "none", "none"]),
        ];
        for (error, [op, kind, status, reason]) in cases {
            let props = error_props("events_list", &error).unwrap();
            assert_eq!(props, [("op", op), ("kind", kind), ("status", status), ("reason", reason)], "{error:?}");
            assert_eq!(clean("error", &props).map(|p| p.len()), Some(4), "{error:?}");
        }
    }

    #[test]
    fn every_kind_status_and_reason_the_app_gives_is_on_the_list() {
        for error in [
            Error::NotConfigured,
            Error::Denied("x".into()),
            Error::Timeout,
            Error::MissingScope,
            Error::NoAccess,
            Error::FileTooLarge,
            Error::UnsupportedFile,
            Error::Network("x".into()),
            Error::Other("x".into()),
        ] {
            assert!(clean("error", &error_props("drive_upload", &error).unwrap()).is_some(), "{error:?}");
        }
        for status in [400, 401, 403, 404, 409, 410, 412, 413, 429, 500, 502, 503] {
            let error = Error::Google { status, message: String::new(), reason: None };
            assert_eq!(error_props("reminder_sound", &error).unwrap()[2], ("status", status.to_string().as_str()));
        }
        for reason in ERROR_REASONS {
            let error = Error::Google { status: 400, message: String::new(), reason: Some((*reason).into()) };
            assert_eq!(error_props("file_share", &error).unwrap()[3], ("reason", *reason));
        }
    }

    #[test]
    fn the_interface_sends_its_own_events_but_not_errors() {
        for name in ["event_created", "alert_shown", "settings_changed", "calendar_opened"] {
            assert!(sent_by_interface(name), "{name}");
        }
        assert!(!sent_by_interface("error"));
    }

    #[test]
    fn a_sign_in_that_expired_or_was_cancelled_is_not_an_error() {
        assert_eq!(error_props("events_list", &Error::NotSignedIn), None);
        assert_eq!(error_props("drive_upload", &Error::Cancelled), None);
    }

    #[test]
    fn an_error_event_with_a_free_text_value_is_not_sent() {
        let props = [("op", "events_list"), ("kind", "google"), ("status", "403"), ("reason", "rateLimitExceeded")];
        assert!(clean("error", &props).is_some());
        for at in 0..4 {
            let mut broken = props;
            broken[at].1 = "me@gmail.com";
            assert_eq!(clean("error", &broken), None, "{}", broken[at].0);
        }
        assert_eq!(clean("error", &props[..3]), None);
    }

    #[test]
    fn the_same_error_is_sent_once_a_utc_day() {
        let mut state = State::new();
        let midnight = 1_728_000_000_000;
        assert!(state.first_today("events_list network none none", midnight));
        assert!(!state.first_today("events_list network none none", midnight + 86_399_999));
        assert!(state.first_today("events_list google 403 rateLimitExceeded", midnight + 1));
        assert!(state.first_today("events_list network none none", midnight + 86_400_000));
        assert_eq!(state.errors_today.len(), 1);
    }

    #[test]
    fn the_errors_sent_today_survive_a_restart() {
        let dir = temp_dir("errors");
        let mut state = State::new();
        state.first_today("drive_upload network none none", 5 * DAY_MS);
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir);
        assert!(!again.first_today("drive_upload network none none", 5 * DAY_MS + 1));
    }

    fn crash(place: &str, at: i64) -> Event {
        Event { props: clean("panic", &[("place", place), ("count", "1")]).unwrap(), ..event("panic", at) }
    }

    fn count(event: &Event) -> &str {
        &event.props["count"]
    }

    #[test]
    fn free_form_values_pass_only_when_they_match_the_same_patterns_as_on_the_server() {
        let fixture: serde_json::Value = serde_json::from_str(include_str!("../../analytics/test/crash-values.json")).unwrap();
        for (prop, allowed) in [("place", &PLACE), ("frames", &FRAMES), ("count", &COUNT)] {
            for value in fixture[prop]["valid"].as_array().unwrap() {
                assert!(allowed.is_match(value.as_str().unwrap()), "{prop}: {value}");
            }
            for value in fixture[prop]["invalid"].as_array().unwrap() {
                assert!(!allowed.is_match(value.as_str().unwrap()), "{prop}: {value}");
            }
        }
    }

    #[test]
    fn a_panic_is_placed_by_its_file_relative_to_the_crate_and_its_line() {
        let cases = [
            (r"src\sync.rs", 214, "src/sync.rs:214"),
            ("src/google/client.rs", 9, "src/google/client.rs:9"),
            (r"C:\Users\Arseni\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tokio-1.48.0\src\runtime\park.rs", 12, "tokio-1.48.0/src/runtime/park.rs:12"),
            ("/rustc/90b35a6239c3d8bdabc530a6a0816f7ff89a0aaf/library/core/src/option.rs", 2011, "library/core/src/option.rs:2011"),
            (r"C:\Users\Arseni\projects\calm\src\sync.rs", 1, "other"),
            (r"C:\Users\Arseni\.cargo\git\checkouts\tray-1a2b\3c4d\src\lib.rs", 1, "other"),
            ("src/sync.rs", 0, "other"),
            ("src/Dentist at 5.rs", 3, "other"),
            ("", 1, "other"),
        ];
        for (file, line, place) in cases {
            assert_eq!(panic_place(file, line), place, "{file}:{line}");
            assert!(clean("panic", &[("place", &panic_place(file, line)), ("count", "1")]).is_some(), "{file}");
        }
    }

    #[test]
    fn a_panic_in_this_crate_is_placed_in_its_sources() {
        let here = std::panic::Location::caller();
        assert_eq!(panic_place(here.file(), here.line()), format!("src/telemetry.rs:{}", here.line()));
    }

    #[test]
    fn a_window_error_is_recorded_by_type_window_and_bundle_frames_from_fixed_lists() {
        let frames = "index-B1a2.js:1:2345,index-B1a2.js:1:99";
        assert_eq!(window_error_props("widget", "TypeError", frames), [("type", "TypeError"), ("window", "widget"), ("frames", frames)]);
        assert_eq!(
            window_error_props("me@gmail.com", "Cannot read properties of undefined", "index.js:1:2 me@gmail.com"),
            [("type", "other"), ("window", "other"), ("frames", "none")]
        );
        for window in [crate::desktop::MAIN, crate::desktop::WIDGET, crate::desktop::ALERT, crate::desktop::AGENDA, crate::quick::QUICK, crate::settings::SETTINGS] {
            assert_eq!(window_error_props(window, "Error", "none")[1], ("window", window));
        }
        for kind in WINDOW_ERROR_TYPES {
            let mut props = window_error_props("main", kind, "none").to_vec();
            props.push(("count", "1"));
            assert!(clean("window_error", &props).is_some(), "{kind}");
        }
    }

    #[test]
    fn the_first_crash_of_a_day_is_queued_and_a_repeat_raises_its_count_while_it_waits() {
        let mut state = State::new();
        let midnight = 1_728_000_000_000;
        assert!(state.crashed(crash("src/sync.rs:214", midnight + 5)));
        // only the count of a waiting event changed: no new event to keep at once
        assert!(!state.crashed(crash("src/sync.rs:214", midnight + 9)));
        assert!(state.crashed(crash("src/tray.rs:5", midnight + 10)));
        assert_eq!(state.queue.len(), 2);
        assert_eq!((state.queue[0].at, count(&state.queue[0])), (midnight + 5, "2"));
        assert_eq!(count(&state.queue[1]), "1");
    }

    #[test]
    fn a_crash_that_repeats_after_its_event_left_goes_again_with_the_time_of_the_first_and_the_day_count() {
        let mut state = State::new();
        let midnight = 1_728_000_000_000;
        state.crashed(crash("src/sync.rs:214", midnight + 5));
        let batch = state.batch().to_vec();
        state.sent(&batch);
        assert!(state.crashed(crash("src/sync.rs:214", midnight + 60_000)));
        assert!(!state.crashed(crash("src/sync.rs:214", midnight + 70_000)));
        assert_eq!(state.queue.len(), 1);
        assert_eq!((state.queue[0].at, count(&state.queue[0])), (midnight + 5, "3"));
        // a new UTC day starts a new count
        state.crashed(crash("src/sync.rs:214", midnight + DAY_MS));
        assert_eq!((state.queue[1].at, count(&state.queue[1])), (midnight + DAY_MS, "1"));
    }

    #[test]
    fn two_different_crashes_in_the_same_millisecond_are_both_kept() {
        let mut state = State::new();
        let midnight = 1_728_000_000_000;
        assert!(state.crashed(crash("src/sync.rs:214", midnight + 5)));
        assert!(state.crashed(crash("src/tray.rs:5", midnight + 5)));
        assert!(!state.crashed(crash("src/sync.rs:214", midnight + 6)));
        assert!(!state.crashed(crash("src/tray.rs:5", midnight + 6)));
        let queued: Vec<_> = state.queue.iter().map(|e| (e.props["place"].as_str(), e.at, count(e))).collect();
        assert_eq!(queued, [("src/sync.rs:214", midnight + 5, "2"), ("src/tray.rs:5", midnight + 6, "2")]);
    }

    #[test]
    fn a_crash_raised_while_its_batch_was_on_the_way_stays_for_the_next_one() {
        let mut state = State::new();
        state.crashed(crash("src/sync.rs:214", 5));
        let batch = state.batch().to_vec();
        state.crashed(crash("src/sync.rs:214", 9));
        state.sent(&batch);
        assert_eq!(state.queue.iter().map(count).collect::<Vec<_>>(), ["2"]);
    }

    #[test]
    fn the_count_of_a_crash_stops_at_the_highest_number_the_server_takes() {
        let mut state = State::new();
        state.crashed(crash("src/sync.rs:214", 5));
        state.crashes_today.values_mut().for_each(|e| {
            e.props.insert("count".into(), "999999".into());
        });
        state.crashed(crash("src/sync.rs:214", 9));
        assert_eq!(count(&state.queue[0]), "999999");
    }

    #[test]
    fn the_crashes_of_the_day_survive_a_restart() {
        let dir = temp_dir("crashes");
        let mut state = State::new();
        state.crashed(crash("src/sync.rs:214", 5 * DAY_MS));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir);
        again.crashed(crash("src/sync.rs:214", 5 * DAY_MS + 1));
        assert_eq!(again.queue.iter().map(count).collect::<Vec<_>>(), ["2"]);
    }

    #[test]
    fn the_interface_cannot_send_crashes_itself() {
        assert!(!sent_by_interface("panic"));
        assert!(!sent_by_interface("window_error"));
    }

    #[test]
    fn a_failed_sign_in_is_recorded_by_kind_without_the_error_text() {
        let failures = [
            (Error::Cancelled, "cancelled"),
            (Error::Timeout, "timeout"),
            (Error::Denied("access_denied".into()), "denied"),
            (Error::MissingScope, "missing_scope"),
            (Error::Google { status: 400, message: "me@gmail.com is not allowed".into(), reason: None }, "google_error"),
            (Error::Network("dns".into()), "network"),
            (Error::NotConfigured, "other"),
            (Error::Other("Google did not return a refresh token".into()), "other"),
        ];
        for (error, kind) in failures {
            assert_eq!(sign_in_failure(&error), kind);
            assert_eq!(clean("sign_in_failed", &[("kind", sign_in_failure(&error))]), Some(Props::from([("kind".into(), kind.into())])));
        }
    }

    #[test]
    fn every_sign_in_step_is_recorded_by_its_name() {
        let steps = [
            (SignInStep::BrowserOpened, "browser_opened"),
            (SignInStep::PageReopened, "page_reopened"),
            (SignInStep::CodeReceived, "code_received"),
        ];
        for (step, name) in steps {
            assert_eq!(clean("sign_in_step", &[("step", step.code())]), Some(Props::from([("step".into(), name.into())])));
        }
        assert_eq!(clean("sign_in_step", &[("step", "me@gmail.com")]), None);
    }

    #[test]
    fn app_start_is_counted_once_a_utc_day() {
        let mut state = State::new();
        // 20 000 days after 1970, to the millisecond; a day is 86 400 000 ms
        let midnight = 1_728_000_000_000;
        assert!(state.starts_day(midnight));
        assert_eq!(state.started_day, Some(20_000));
        assert!(!state.starts_day(midnight + 1));
        assert!(!state.starts_day(midnight + 86_399_999));
        assert!(state.starts_day(midnight + 86_400_000));
        assert_eq!(state.started_day, Some(20_001));
        // a clock set back to another day counts as a new day too
        assert!(state.starts_day(midnight));
    }

    #[test]
    fn the_install_id_and_the_queue_survive_a_restart() {
        let dir = temp_dir("restart");
        let (mut state, created) = load(&dir);
        assert!(created);
        state.push(event("first_launch", 1));
        state.starts_day(5 * DAY_MS);
        config::write_json(&dir, FILE, &state).unwrap();
        let (again, created) = load(&dir);
        assert!(!created);
        assert_eq!(again, state);
    }

    #[test]
    fn a_broken_file_or_a_wrong_id_starts_a_new_install() {
        let dir = temp_dir("broken");
        std::fs::write(dir.join(FILE), "{not json").unwrap();
        assert!(load(&dir).1);
        std::fs::write(dir.join(FILE), r#"{"install_id":"me@gmail.com","queue":[]}"#).unwrap();
        let (state, created) = load(&dir);
        assert!(created);
        assert!(uuid::Uuid::parse_str(&state.install_id).is_ok());
    }

    #[test]
    fn a_file_with_only_the_id_is_enough() {
        let dir = temp_dir("id-only");
        std::fs::write(dir.join(FILE), r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b"}"#).unwrap();
        let (state, created) = load(&dir);
        assert!(!created);
        assert_eq!(state.install_id, "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b");
        assert!(state.queue.is_empty());
    }

    #[test]
    fn a_batch_is_done_when_our_server_stored_or_refused_it_and_kept_otherwise() {
        for status in [200, 204, 299, 400, 413] {
            assert_eq!(outcome(status), Outcome::Done, "{status}");
        }
        // 302 and 403 come from what stands in front of the server, never from the server itself
        for status in [199, 300, 302, 399, 401, 403, 404, 408, 412, 414, 429, 499, 500, 502, 503] {
            assert_eq!(outcome(status), Outcome::Retry, "{status}");
        }
    }

    #[test]
    fn retries_back_off_from_a_minute_to_half_an_hour() {
        let minutes = |failures| next_send(failures).as_secs() / 60;
        assert_eq!(minutes(0), 30);
        assert_eq!([1, 2, 3, 4, 5].map(minutes), [1, 2, 4, 8, 16]);
        assert_eq!(minutes(6), 30);
        assert_eq!(minutes(40), 30);
        assert_eq!(minutes(u32::MAX), 30);
    }

    #[test]
    fn windows_version_is_three_numbers() {
        let version = os_version();
        let parts: Vec<&str> = version.split('.').collect();
        assert_eq!(parts.len(), 3, "{version}");
        assert!(parts.iter().all(|p| p.parse::<u32>().is_ok()), "{version}");
    }
}
