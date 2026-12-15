//! What an install keeps between starts: its id, the events waiting to be sent and what was counted today

use super::catalog::{MAX_COUNT, Props};
use crate::config;
use serde::{Deserialize, Serialize};
use std::collections::btree_map::Entry;
use std::collections::BTreeMap;
use std::path::Path;

const FILE: &str = "telemetry.json";
const CRASH_FILE: &str = "telemetry-crash.json";
/// events kept while the server cannot be reached; beyond that the oldest are dropped
const MAX_QUEUE: usize = 200;
/// the server refuses longer batches
const MAX_BATCH: usize = 50;
/// what the events of one batch may weigh as JSON: the server takes up to 16 KB with the install id around them
const MAX_BATCH_BYTES: usize = 12 * 1024;

const DAY_MS: i64 = 24 * 60 * 60 * 1000;
/// An error or a crash whose event has left goes again at most this often: a count raised meanwhile waits
const RESEND_AFTER_MS: i64 = 3 * 60 * 60 * 1000;

/// What the statistics send, as told to the owner in the notice or on the sign-in screen. Raising it shows the notice
/// again to every install, so it is raised only for a change that must be asked about again, not for every new event
pub(super) const TERMS: u32 = 2;
/// An install updated from a version without statistics: it sends nothing until its owner answers the notice
pub(super) const NEVER_TOLD: u32 = 0;

/// The files of 0.16 to 0.18 have no terms_seen: their owners were told what those versions sent
const fn terms_of_older_files() -> u32 {
    1
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct Event {
    pub(super) name: String,
    /// milliseconds since 1970
    pub(super) at: i64,
    pub(super) version: String,
    pub(super) lang: String,
    pub(super) os: String,
    pub(super) pkg: String,
    pub(super) props: Props,
}

/// When the event of an error or a crash of the day last joined the queue, and whether a raised count waits
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
struct Queued {
    at: i64,
    waiting: bool,
}

#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub(super) struct State {
    install_id: String,
    /// the UTC day (days since 1970) of the last app_started: it is sent once a day
    #[serde(default)]
    started_day: Option<i64>,
    #[serde(default)]
    opened_day: Option<i64>,
    #[serde(default)]
    look_day: Option<i64>,
    #[serde(default)]
    tasks_day: Option<i64>,
    #[serde(default)]
    calendar_loaded: bool,
    #[serde(default)]
    queue: Vec<Event>,
    /// the TERMS its owner was told about
    #[serde(default = "terms_of_older_files")]
    terms_seen: u32,
    /// terms_seen == NEVER_TOLD, kept for 0.16 to 0.18: they read only this, and a file they wrote has only this
    #[serde(default)]
    notice_pending: bool,
    /// the UTC day of counted_today
    #[serde(default, alias = "errors_day")]
    counted_day: Option<i64>,
    /// the event of each error and crash of that day, by what tells it from the others, with the count so far
    #[serde(default, alias = "crashes_today")]
    counted_today: BTreeMap<String, Event>,
    /// for each of counted_today
    #[serde(default)]
    queued_today: BTreeMap<String, Queued>,
    /// stats_off, the one event that goes after statistics were turned off, until it has left
    #[serde(default)]
    farewell: Option<Event>,
}

/// A random version 4 UUID. None: the system gave no random bytes
fn install_id(random: Result<[u8; 16], getrandom::Error>) -> Option<String> {
    random.ok().map(|bytes| uuid::Builder::from_random_bytes(bytes).into_uuid().to_string())
}

fn random_bytes() -> Result<[u8; 16], getrandom::Error> {
    let mut bytes = [0; 16];
    getrandom::fill(&mut bytes)?;
    Ok(bytes)
}

/// What is posted to the server
#[derive(Serialize)]
struct Body<'a> {
    #[serde(rename = "installId")]
    install_id: &'a str,
    events: &'a [Event],
}

impl State {
    /// None: there is no random id to give the install
    pub(super) fn new() -> Option<Self> {
        Some(Self {
            install_id: install_id(random_bytes())?,
            started_day: None,
            opened_day: None,
            look_day: None,
            tasks_day: None,
            calendar_loaded: false,
            queue: Vec::new(),
            terms_seen: TERMS,
            notice_pending: false,
            counted_day: None,
            counted_today: BTreeMap::new(),
            queued_today: BTreeMap::new(),
            farewell: None,
        })
    }

    pub(super) fn push(&mut self, event: Event) {
        self.queue.push(event);
        let extra = self.queue.len().saturating_sub(MAX_QUEUE);
        self.queue.drain(..extra);
    }

    /// The oldest events, as many as fit in one request; the first goes even alone
    pub(super) fn batch(&self) -> &[Event] {
        let mut bytes = 0usize;
        let fit = self.queue.iter().take(MAX_BATCH).take_while(|event| {
            bytes = bytes.saturating_add(serde_json::to_vec(event).map_or(usize::MAX, |json| json.len()));
            bytes <= MAX_BATCH_BYTES
        });
        self.queue.get(..fit.count().max(1).min(self.queue.len())).unwrap_or_default()
    }

    /// What goes next: the queue batch by batch while counting is on, only the farewell once it is off
    pub(super) fn next_batch(&self, counting: bool) -> &[Event] {
        if counting { self.batch() } else { self.farewell.as_slice() }
    }

    /// Removes the events that were just sent. While the request was on its way the queue may have been
    /// cleared or have dropped its oldest events: only what is still at its start and was sent goes. The wait before a
    /// count goes again starts when its event left, also for a count that rose while it was on its way: that count
    /// leaves the queue and waits like any other, or a failure that keeps repeating would go with every send. One of a
    /// UTC day that ended while it was on its way stays in the queue: that day's counts are forgotten
    pub(super) fn sent(&mut self, sent: &[Event], now_ms: i64) {
        let still_there = self.queue.iter().zip(sent).take_while(|(waiting, sent)| same_event(waiting, sent)).count();
        let counted_today = &self.counted_today;
        let of_today = |event: &Event| counted_today.get(&signature(event)).is_some_and(|seen| same_event(seen, event));
        let queued_today = &mut self.queued_today;
        for event in sent.iter().take(still_there).filter(|event| of_today(event)) {
            if let Some(queued) = queued_today.get_mut(&signature(event)) {
                queued.at = now_ms;
            }
        }
        let mut batch = sent.iter().take(still_there);
        self.queue.retain(|waiting| match batch.next() {
            None => true,
            Some(sent) if waiting == sent => false,
            Some(_) => match queued_today.get_mut(&signature(waiting)) {
                Some(queued) if of_today(waiting) => {
                    queued.waiting = true;
                    false
                }
                _ => true,
            },
        });
        if self.farewell.as_slice() == sent {
            self.farewell = None;
        }
    }

    /// The switch was turned on. That answers the notice after an update too, and takes back a farewell not sent yet
    pub(super) fn turned_on(&mut self) {
        self.told();
        self.farewell = None;
    }

    /// The switch was turned off. That answers the notice after an update too. Nothing waits to be sent any more but
    /// the farewell, and turning it off once more keeps one not sent yet; the install id stays for the day it is turned
    /// on again
    pub(super) fn turned_off(&mut self, farewell: Option<Event>) {
        self.told();
        self.queue.clear();
        self.counted_today.clear();
        self.queued_today.clear();
        self.farewell = farewell.or(self.farewell.take());
    }

    /// The notice after an update was answered: from now on the switch in Settings decides
    pub(super) fn notice_answered(&mut self) {
        self.told();
    }

    pub(super) fn terms_seen(&self) -> u32 {
        self.terms_seen
    }

    /// An install updated from a version without statistics: nothing is sent until the notice is answered
    pub(super) fn not_told(&mut self) {
        self.terms_seen = NEVER_TOLD;
        self.notice_pending = true;
    }

    fn told(&mut self) {
        self.terms_seen = TERMS;
        self.notice_pending = false;
    }

    fn told_by_an_older_file(mut self) -> Self {
        if self.notice_pending {
            self.terms_seen = NEVER_TOLD;
        }
        self
    }

    /// true once per UTC day
    pub(super) fn starts_day(&mut self, now_ms: i64) -> bool {
        fresh_day(&mut self.started_day, now_ms)
    }

    pub(super) fn renew_waiting(&mut self, event: Event) -> bool {
        let day = event.at.div_euclid(DAY_MS);
        let Some(waiting) = self.queue.iter_mut().find(|waiting| waiting.name == event.name && waiting.at.div_euclid(DAY_MS) == day) else {
            return false;
        };
        waiting.props = event.props;
        true
    }

    pub(super) fn first_of(&mut self, name: &str, now_ms: i64) -> bool {
        match name {
            "window_opened" => fresh_day(&mut self.opened_day, now_ms),
            "look" => fresh_day(&mut self.look_day, now_ms),
            "tasks_state" => fresh_day(&mut self.tasks_day, now_ms),
            "calendar_loaded" => !std::mem::replace(&mut self.calendar_loaded, true),
            _ => true,
        }
    }

    /// What was seen on another UTC day is forgotten, once the counts that waited have joined the queue. true: the
    /// queue changed
    fn start_day(&mut self, now_ms: i64) -> bool {
        let day = now_ms.div_euclid(DAY_MS);
        if self.counted_day == Some(day) {
            return false;
        }
        let changed = self.queue_waiting(|_| true, now_ms);
        self.counted_day = Some(day);
        self.counted_today.clear();
        self.queued_today.clear();
        changed
    }

    /// The counts that waited long enough join the queue. true: the queue changed
    pub(super) fn release_waiting(&mut self, now_ms: i64) -> bool {
        let new_day = self.start_day(now_ms);
        self.queue_waiting(|queued| now_ms - queued.at >= RESEND_AFTER_MS, now_ms) || new_day
    }

    fn queue_waiting(&mut self, due: impl Fn(&Queued) -> bool, now_ms: i64) -> bool {
        let waiting: Vec<String> = self.queued_today.iter().filter(|(_, queued)| queued.waiting && due(queued)).map(|(signature, _)| signature.clone()).collect();
        for signature in &waiting {
            if let Some(event) = self.counted_today.get(signature).cloned() {
                self.push(event);
            }
            self.queued_today.insert(signature.clone(), Queued { at: now_ms, waiting: false });
        }
        !waiting.is_empty()
    }

    /// An error or a crash goes once a UTC day with the number of times it happened. The first of the day is queued;
    /// a repeat raises the count of the day's event. Once that event has left, it is queued again with the time of the
    /// first, at most once in RESEND_AFTER_MS, and the server puts the new count in place of the old one. true: an
    /// event joined the queue
    pub(super) fn counted(&mut self, mut event: Event) -> bool {
        let now = event.at;
        let new_day = self.start_day(now);
        let signature = signature(&event);
        let times = count_of(&event);
        // the queue and the server tell events apart by name and time: another one keeps its own millisecond
        if !self.counted_today.contains_key(&signature) {
            while self.counted_today.values().any(|seen| seen.name == event.name && seen.at == event.at) {
                event.at += 1;
            }
        }
        let of_the_day = match self.counted_today.entry(signature.clone()) {
            Entry::Vacant(entry) => entry.insert(event).clone(),
            Entry::Occupied(mut entry) => {
                let seen = entry.get_mut();
                raise_count(seen, times);
                seen.clone()
            }
        };
        if let Some(waiting) = self.queue.iter_mut().find(|waiting| same_event(waiting, &of_the_day)) {
            *waiting = of_the_day;
            return new_day;
        }
        match self.queued_today.get_mut(&signature) {
            Some(queued) if now - queued.at < RESEND_AFTER_MS => {
                queued.waiting = true;
                new_day
            }
            _ => {
                self.queued_today.insert(signature, Queued { at: now, waiting: false });
                self.push(of_the_day);
                true
            }
        }
    }

    /// The panics the last run wrote apart from the queue, only while counting. One from an earlier day than the
    /// counts kept joins the queue as it is: counting it would start that day again and lose the counts of today.
    /// true: the queue changed
    pub(super) fn add_crashes_of_last_run(&mut self, crashes: Vec<Event>, counting: bool) -> bool {
        if !counting || crashes.is_empty() {
            return false;
        }
        for crash in crashes {
            if self.counted_day.is_some_and(|day| crash.at.div_euclid(DAY_MS) < day) {
                self.push(crash);
            } else {
                self.counted(crash);
            }
        }
        true
    }

    /// What is posted to the server
    pub(super) fn body(&self, events: &[Event]) -> Option<Vec<u8>> {
        serde_json::to_vec(&Body { install_id: &self.install_id, events }).ok()
    }
}

fn fresh_day(kept: &mut Option<i64>, now_ms: i64) -> bool {
    let day = now_ms.div_euclid(DAY_MS);
    kept.replace(day) != Some(day)
}

/// The queue and the server tell events apart by name and time
fn same_event(a: &Event, b: &Event) -> bool {
    a.name == b.name && a.at == b.at
}

/// What tells a counted event from another of its day: all but its time and count, so after an update or another
/// change of the app the repeats count for what the app is now
fn signature(event: &Event) -> String {
    let Event { name, version, lang, os, pkg, props, .. } = event;
    let props: Vec<_> = props.iter().filter(|(key, _)| *key != "count").collect();
    format!("{name} {version} {lang} {os} {pkg} {props:?}")
}

fn count_of(event: &Event) -> u32 {
    event.props.get("count").and_then(|c| c.parse().ok()).unwrap_or(1)
}

fn raise_count(event: &mut Event, by: u32) {
    event.props.insert("count".into(), count_of(event).saturating_add(by).min(MAX_COUNT).to_string());
}

/// The saved state, or a new install id. true — there was no usable file. None: no file and no new id
pub(super) fn load(dir: &Path) -> Option<(State, bool)> {
    match config::read_json::<State>(dir, FILE).filter(|s| uuid::Uuid::parse_str(&s.install_id).is_ok()) {
        Some(state) => Some((state.told_by_an_older_file(), false)),
        None => State::new().map(|state| (state, true)),
    }
}

/// A panic, written apart from the queue: the panic hook takes no lock, and the app ends right after it. The same
/// panic on the same day raises the count of the one written before
pub(super) fn write_crash(dir: &Path, crash: Event) -> crate::error::Result<()> {
    let mut crashes = config::read_json::<Vec<Event>>(dir, CRASH_FILE).unwrap_or_default();
    let same = |seen: &&mut Event| signature(seen) == signature(&crash) && seen.at.div_euclid(DAY_MS) == crash.at.div_euclid(DAY_MS);
    match crashes.iter_mut().find(same) {
        Some(seen) => raise_count(seen, count_of(&crash)),
        None => crashes.push(crash),
    }
    config::write_json(dir, CRASH_FILE, &crashes)
}

/// The panics the last run wrote. The file goes with them
pub(super) fn take_crashes(dir: &Path) -> Vec<Event> {
    let crashes = config::read_json(dir, CRASH_FILE).unwrap_or_default();
    taken(crashes, std::fs::remove_file(dir.join(CRASH_FILE)))
}

/// A file that could not be removed keeps its panics for a later start: counting them now would count them again
/// at every start
fn taken(crashes: Vec<Event>, removed: std::io::Result<()>) -> Vec<Event> {
    match removed {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            log::warn!("statistics: the panics of the last run stay on disk: {e}");
            Vec::new()
        }
        _ => crashes,
    }
}

/// The folder is made again if it was removed while the app runs
pub(super) fn save(dir: &Path, state: &State) {
    let written = std::fs::create_dir_all(dir).map_err(Into::into).and_then(|()| config::write_json(dir, FILE, state));
    if let Err(e) = written {
        log::warn!("statistics queue was not saved: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::catalog::clean;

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

    fn fresh() -> State {
        State::new().unwrap()
    }

    fn temp_dir(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-telemetry-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn an_install_id_is_a_version_4_uuid_from_random_bytes_and_none_without_them() {
        let id = install_id(Ok([0x5a; 16])).unwrap();
        assert_eq!(uuid::Uuid::parse_str(&id).unwrap().get_version_num(), 4);
        assert_eq!(install_id(Err(getrandom::Error::UNSUPPORTED)), None);
    }

    #[test]
    fn a_new_install_gets_a_random_version_4_uuid() {
        let (a, b) = (fresh(), fresh());
        let id = uuid::Uuid::parse_str(&a.install_id).unwrap();
        assert_eq!(id.get_version_num(), 4);
        assert_eq!(a.install_id, id.hyphenated().to_string());
        assert_ne!(a.install_id, b.install_id);
        assert!(a.queue.is_empty());
        assert_eq!(a.started_day, None);
    }

    #[test]
    fn what_the_owner_was_told_survives_a_restart() {
        let dir = temp_dir("terms");
        assert_eq!(fresh().terms_seen(), TERMS);
        let mut state = fresh();
        state.not_told();
        config::write_json(&dir, FILE, &state).unwrap();
        let (again, created) = load(&dir).unwrap();
        assert!(!created);
        assert_eq!(again.terms_seen(), NEVER_TOLD);
    }

    #[test]
    fn a_file_of_an_older_version_says_what_its_owner_was_told() {
        let dir = temp_dir("old-terms");
        let terms_in = |file: &str| {
            std::fs::write(dir.join(FILE), file).unwrap();
            load(&dir).unwrap().0.terms_seen
        };
        assert_eq!(terms_in(r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b"}"#), 1);
        assert_eq!(terms_in(r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b","notice_pending":false}"#), 1);
        assert_eq!(terms_in(r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b","notice_pending":true}"#), NEVER_TOLD);
        let (unanswered, _) = load(&dir).unwrap();
        assert_eq!(serde_json::to_value(&unanswered).unwrap()["notice_pending"], true);
        config::write_json(&dir, FILE, &unanswered).unwrap();
        assert_eq!(load(&dir).unwrap().0.terms_seen, NEVER_TOLD);
    }

    #[test]
    fn an_older_version_reads_from_the_file_whether_the_notice_waits() {
        let waits = |state: &State| serde_json::to_value(state).unwrap()["notice_pending"].clone();
        let mut state = fresh();
        assert_eq!(waits(&state), false);
        state.not_told();
        assert_eq!(waits(&state), true);
        state.notice_answered();
        assert_eq!(waits(&state), false);
        state.not_told();
        state.turned_on();
        assert_eq!(waits(&state), false);
        state.not_told();
        state.turned_off(None);
        assert_eq!(waits(&state), false);
    }

    #[test]
    fn a_full_queue_drops_the_oldest_events() {
        let mut state = fresh();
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
    fn a_full_queue_fits_the_daily_share_of_an_install_on_the_server() {
        let limits = include_str!("../../../analytics/src/limits.ts");
        let share = limits.split("installEvents:").nth(1).unwrap().split(',').next().unwrap();
        let share: usize = share.trim().replace('_', "").parse().unwrap();
        assert!(share >= MAX_QUEUE, "the server drops the rest of a full queue sent in one day");
    }

    #[test]
    fn events_go_in_batches_of_fifty_oldest_first() {
        let mut state = fresh();
        assert!(state.batch().is_empty());
        for at in 0..120 {
            state.push(event("app_started", at));
        }
        assert_eq!(state.batch().len(), MAX_BATCH);
        assert_eq!((state.batch()[0].at, state.batch()[49].at), (0, 49));
        let first = state.batch().to_vec();
        state.sent(&first, 0);
        assert_eq!((state.queue.len(), state.batch()[0].at), (70, 50));
        let second = state.batch().to_vec();
        state.sent(&second, 0);
        assert_eq!(state.batch().len(), 20);
        let rest = state.batch().to_vec();
        state.sent(&rest, 0);
        assert!(state.queue.is_empty());
    }

    #[test]
    fn only_events_that_were_sent_leave_the_queue() {
        let sent: Vec<Event> = (0..3).map(|at| event("app_started", at)).collect();
        // the switch was turned off and on while the batch was on its way: other events wait now
        let mut cleared = fresh();
        cleared.push(event("sign_in_ok", 10));
        cleared.push(event("event_created", 11));
        cleared.sent(&sent, 0);
        assert_eq!(cleared.queue.len(), 2);
        // the full queue dropped its two oldest events meanwhile: only the third of the batch is still there
        let mut shifted = fresh();
        shifted.push(event("app_started", 2));
        shifted.push(event("sign_in_ok", 10));
        shifted.sent(&sent[2..], 0);
        assert_eq!(shifted.queue, [event("sign_in_ok", 10)]);
        let mut stale = fresh();
        stale.push(event("app_started", 2));
        stale.push(event("sign_in_ok", 10));
        stale.sent(&sent, 0);
        assert_eq!(stale.queue.len(), 2);
        // nothing was sent: nothing leaves
        stale.sent(&[], 0);
        assert_eq!(stale.queue.len(), 2);
        // an event in its place in the batch stays behind one that was not sent
        let mut behind = fresh();
        behind.push(event("app_started", 5));
        behind.push(event("app_started", 1));
        behind.sent(&sent[..2], 0);
        assert_eq!(behind.queue.len(), 2);
    }

    #[test]
    fn turning_the_switch_off_deletes_the_waiting_events_and_keeps_the_install_id() {
        let mut state = fresh();
        let id = state.install_id.clone();
        state.push(event("app_started", 1));
        state.push(event("sign_in_ok", 2));
        state.turned_off(None);
        assert!(state.queue.is_empty());
        assert!(state.batch().is_empty());
        assert_eq!(state.install_id, id);
    }

    #[test]
    fn turning_the_switch_on_keeps_what_was_waiting() {
        let mut state = fresh();
        state.push(event("app_started", 1));
        state.turned_on();
        assert_eq!(state.queue.len(), 1);
    }

    #[test]
    fn using_the_switch_in_settings_answers_the_notice_after_an_update() {
        for enabled in [false, true] {
            let mut state = fresh();
            state.not_told();
            if enabled { state.turned_on() } else { state.turned_off(None) }
            assert_eq!(state.terms_seen, TERMS, "switch set to {enabled}");
        }
    }

    #[test]
    fn answering_the_notice_lets_counting_start_and_keeps_what_waits() {
        let mut state = fresh();
        state.not_told();
        state.push(event("first_launch", 1));
        state.notice_answered();
        assert_eq!(state.terms_seen, TERMS);
        assert_eq!(state.queue.len(), 1);
    }

    #[test]
    fn once_statistics_are_off_only_the_farewell_goes_and_then_nothing() {
        let mut state = fresh();
        state.push(event("app_started", 1));
        state.turned_off(Some(event("stats_off", 2)));
        assert!(state.next_batch(false) == [event("stats_off", 2)]);
        let farewell = state.next_batch(false).to_vec();
        state.sent(&farewell, 0);
        assert!(state.next_batch(false).is_empty());
        assert!(state.queue.is_empty());
    }

    #[test]
    fn the_farewell_waits_for_the_next_try_and_a_restart() {
        let dir = temp_dir("farewell");
        let mut state = fresh();
        state.turned_off(Some(event("stats_off", 2)));
        state.sent(&[], 0);
        config::write_json(&dir, FILE, &state).unwrap();
        let (again, _) = load(&dir).unwrap();
        assert_eq!(again.next_batch(false), [event("stats_off", 2)]);
    }

    #[test]
    fn turning_statistics_off_once_more_keeps_the_farewell_that_has_not_left() {
        let mut state = fresh();
        state.turned_off(Some(event("stats_off", 2)));
        state.turned_off(None);
        assert_eq!(state.next_batch(false), [event("stats_off", 2)]);
    }

    #[test]
    fn turning_statistics_on_again_before_the_farewell_left_takes_it_back() {
        let mut state = fresh();
        state.turned_off(Some(event("stats_off", 2)));
        state.turned_on();
        assert!(state.next_batch(false).is_empty());
        state.push(event("app_started", 3));
        assert_eq!(state.next_batch(true), [event("app_started", 3)]);
    }

    #[test]
    fn the_request_body_is_what_the_server_expects() {
        let mut state = fresh();
        state.install_id = "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b".into();
        state.push(event("sign_in_ok", 1_796_040_000_000));
        state.push(Event { props: clean("sign_in_failed", &[("kind", "timeout")]).unwrap(), ..event("sign_in_failed", 1_796_040_000_001) });
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&state.body(state.batch()).unwrap()).unwrap(),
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
        let mut state = fresh();
        for at in 0..60 {
            state.push(event("app_started", at));
        }
        let body: serde_json::Value = serde_json::from_slice(&state.body(state.batch()).unwrap()).unwrap();
        assert_eq!(body["events"].as_array().unwrap().len(), MAX_BATCH);
    }

    #[test]
    fn a_batch_holds_at_most_as_many_events_as_the_server_takes() {
        let server = include_str!("../../../analytics/src/events.ts").lines().find(|line| line.starts_with("export const MAX_BATCH = "));
        assert_eq!(server, Some(format!("export const MAX_BATCH = {MAX_BATCH};").as_str()));
    }

    /// The largest body the server takes, from analytics/src/index.ts
    fn server_body_limit() -> usize {
        let line = include_str!("../../../analytics/src/index.ts").lines().find(|line| line.starts_with("const MAX_BODY_BYTES = ")).unwrap();
        let product = line.trim_start_matches("const MAX_BODY_BYTES = ").trim_end_matches(';');
        product.split(" * ").map(|factor| factor.parse::<usize>().unwrap()).product()
    }

    #[test]
    fn a_batch_of_the_longest_events_still_fits_what_the_server_takes() {
        let longest_place = format!("{}-9999.9999.9999/src{}.rs:999999", "a".repeat(64), format!("/{}", "b".repeat(64)).repeat(8));
        let mut state = fresh();
        for at in 0..60 {
            state.push(crash(&longest_place, at));
        }
        let batch = state.batch();
        assert!(!batch.is_empty());
        assert!(state.body(batch).unwrap().len() <= server_body_limit());
    }

    #[test]
    fn a_batch_takes_as_many_events_as_fit_and_the_rest_go_next() {
        let place = format!("src{}.rs:1", format!("/{}", "c".repeat(64)).repeat(4));
        let size = serde_json::to_vec(&crash(&place, 1_000)).unwrap().len();
        let mut state = fresh();
        for at in 1_000..1_060 {
            state.push(crash(&place, at));
        }
        assert_eq!(state.batch().len(), MAX_BATCH_BYTES / size);
        let first = state.batch().to_vec();
        state.sent(&first, 0);
        assert_eq!(state.batch().first().map(|event| event.at), Some(1_000 + i64::try_from(first.len()).unwrap()));
    }

    fn crash(place: &str, at: i64) -> Event {
        Event { props: clean("panic", &[("place", place), ("count", "1")]).unwrap(), ..event("panic", at) }
    }

    fn failure(reason: &str, at: i64) -> Event {
        let props = [("op", "events_list"), ("kind", "google"), ("status", "403"), ("reason", reason), ("count", "1")];
        Event { props: clean("error", &props).unwrap(), ..event("error", at) }
    }

    fn count(event: &Event) -> &str {
        &event.props["count"]
    }

    #[test]
    fn an_error_goes_once_a_utc_day_with_the_number_of_times_it_happened() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.counted(failure("rateLimitExceeded", midnight + 5)));
        assert!(!state.counted(failure("rateLimitExceeded", midnight + 86_399_999)));
        assert!(state.counted(failure("forbidden", midnight + 6)));
        let queued: Vec<_> = state.queue.iter().map(|e| (e.props["reason"].as_str(), e.at, count(e))).collect();
        assert_eq!(queued, [("rateLimitExceeded", midnight + 5, "2"), ("forbidden", midnight + 6, "1")]);
        assert!(state.counted(failure("rateLimitExceeded", midnight + DAY_MS)));
        assert_eq!(count(&state.queue[2]), "1");
    }

    #[test]
    fn the_count_an_event_comes_with_does_not_make_it_another_error() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS));
        let mut again = crash("src/sync.rs:214", 5 * DAY_MS + 1);
        again.props.insert("count".into(), "5".into());
        assert!(!state.counted(again));
        assert_eq!(state.queue.iter().map(count).collect::<Vec<_>>(), ["6"]);
    }

    #[test]
    fn a_panic_of_the_last_run_adds_its_whole_count_to_the_one_of_the_day() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS));
        let mut written = crash("src/sync.rs:214", 5 * DAY_MS + 9);
        written.props.insert("count".into(), "3".into());
        assert!(state.add_crashes_of_last_run(vec![written], true));
        assert_eq!(state.queue.iter().map(count).collect::<Vec<_>>(), ["4"]);
    }

    #[test]
    fn with_counting_off_the_panics_of_the_last_run_leave_the_queue_alone() {
        let mut state = fresh();
        assert!(!state.add_crashes_of_last_run(vec![crash("src/sync.rs:214", 5 * DAY_MS)], false));
        assert!(!state.add_crashes_of_last_run(vec![], true));
        assert!(state.queue.is_empty());
    }

    #[test]
    fn panics_whose_file_stays_wait_for_a_start_that_can_remove_it() {
        let crashes = || vec![crash("src/sync.rs:214", 5 * DAY_MS)];
        assert_eq!(taken(crashes(), Ok(())), crashes());
        assert_eq!(taken(crashes(), Err(std::io::ErrorKind::NotFound.into())), crashes());
        assert!(taken(crashes(), Err(std::io::ErrorKind::PermissionDenied.into())).is_empty());
    }

    #[test]
    fn the_same_panic_on_the_same_day_is_written_once_with_its_count() {
        let dir = temp_dir("crash-count");
        write_crash(&dir, crash("src/sync.rs:214", 5 * DAY_MS)).unwrap();
        write_crash(&dir, crash("src/sync.rs:214", 5 * DAY_MS + 7)).unwrap();
        write_crash(&dir, crash("src/sync.rs:214", 6 * DAY_MS)).unwrap();
        let written: Vec<_> = take_crashes(&dir).iter().map(|e| (e.at, count(e).to_owned())).collect();
        assert_eq!(written, [(5 * DAY_MS, "2".to_owned()), (6 * DAY_MS, "1".to_owned())]);
    }

    #[test]
    fn a_panic_is_kept_apart_from_the_queue_until_the_next_start_takes_it() {
        let dir = temp_dir("crash-file");
        assert!(take_crashes(&dir).is_empty());
        write_crash(&dir, crash("src/sync.rs:214", 5 * DAY_MS)).unwrap();
        write_crash(&dir, crash("src/auth.rs:9", 5 * DAY_MS + 1)).unwrap();
        assert_eq!(take_crashes(&dir), [crash("src/sync.rs:214", 5 * DAY_MS), crash("src/auth.rs:9", 5 * DAY_MS + 1)]);
        assert!(take_crashes(&dir).is_empty());
        assert!(!dir.join(CRASH_FILE).exists());
    }

    #[test]
    fn a_panic_of_the_last_run_on_the_same_day_raises_the_count_of_the_day() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS));
        assert!(state.add_crashes_of_last_run(vec![crash("src/sync.rs:214", 5 * DAY_MS + 9)], true));
        assert_eq!(state.queue.iter().map(|e| (e.at, count(e))).collect::<Vec<_>>(), [(5 * DAY_MS, "2")]);
    }

    #[test]
    fn a_panic_of_the_last_run_from_an_earlier_day_leaves_the_counts_of_today_alone() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS));
        assert!(state.add_crashes_of_last_run(vec![crash("src/sync.rs:214", 4 * DAY_MS)], true));
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS + 9));
        let queued: Vec<_> = state.queue.iter().map(|e| (e.at, count(e))).collect();
        assert_eq!(queued, [(5 * DAY_MS, "2"), (4 * DAY_MS, "1")]);
    }

    #[test]
    fn a_file_of_0_18_keeps_its_crash_waiting_and_the_new_version_counts_its_own() {
        let dir = temp_dir("before-counts");
        let mut state = fresh();
        let crash_in = |version: &str, at| Event { version: version.into(), ..crash("src/sync.rs:214", at) };
        let before = crash_in("0.18.0", 5 * DAY_MS);
        state.counted(before.clone());
        let mut old = serde_json::to_value(&state).unwrap();
        let fields = old.as_object_mut().unwrap();
        let day = fields.remove("counted_day").unwrap();
        fields.remove("counted_today");
        fields.remove("queued_today");
        fields.insert("errors_day".into(), day);
        // 0.18 told crashes apart by name and props alone
        fields.insert("crashes_today".into(), serde_json::json!({ "panic [(\"place\", \"src/sync.rs:214\")]": before }));
        fields.insert("errors_today".into(), serde_json::json!(["drive_upload network none none"]));
        std::fs::write(dir.join(FILE), old.to_string()).unwrap();
        let (mut again, created) = load(&dir).unwrap();
        assert!(!created);
        assert!(again.counted(crash_in("0.19.0", 5 * DAY_MS)));
        assert!(!again.counted(crash_in("0.19.0", 5 * DAY_MS + 2)));
        let queued: Vec<_> = again.queue.iter().map(|e| (e.version.as_str(), e.at, count(e))).collect();
        assert_eq!(queued, [("0.18.0", 5 * DAY_MS, "1"), ("0.19.0", 5 * DAY_MS + 1, "2")]);
    }

    #[test]
    fn the_first_crash_of_a_day_is_queued_and_a_repeat_raises_its_count_while_it_waits() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.counted(crash("src/sync.rs:214", midnight + 5)));
        // only the count of a waiting event changed: no new event to keep at once
        assert!(!state.counted(crash("src/sync.rs:214", midnight + 9)));
        assert!(state.counted(crash("src/tray.rs:5", midnight + 10)));
        assert_eq!(state.queue.len(), 2);
        assert_eq!((state.queue[0].at, count(&state.queue[0])), (midnight + 5, "2"));
        assert_eq!(count(&state.queue[1]), "1");
    }

    #[test]
    fn a_crash_that_repeats_after_its_event_left_goes_again_with_the_time_of_the_first_and_the_day_count() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        state.counted(crash("src/sync.rs:214", midnight + 5));
        let batch = state.batch().to_vec();
        state.sent(&batch, midnight + 5);
        assert!(state.counted(crash("src/sync.rs:214", midnight + 5 + RESEND_AFTER_MS)));
        assert!(!state.counted(crash("src/sync.rs:214", midnight + 5 + RESEND_AFTER_MS + 10_000)));
        assert_eq!(state.queue.len(), 1);
        assert_eq!((state.queue[0].at, count(&state.queue[0])), (midnight + 5, "3"));
        // a new UTC day starts a new count
        state.counted(crash("src/sync.rs:214", midnight + DAY_MS));
        assert_eq!((state.queue[1].at, count(&state.queue[1])), (midnight + DAY_MS, "1"));
    }

    #[test]
    fn the_three_hours_before_a_count_goes_again_start_when_its_event_left() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        state.counted(crash("src/sync.rs:214", midnight + 5));
        let batch = state.batch().to_vec();
        let left = midnight + 5 + 4 * 60 * 60 * 1000;
        state.sent(&batch, left);
        assert!(!state.counted(crash("src/sync.rs:214", left + 60_000)));
        assert!(state.queue.is_empty());
        assert!(state.release_waiting(left + RESEND_AFTER_MS));
    }

    #[test]
    fn an_error_after_an_update_on_the_same_day_counts_for_the_new_version() {
        let midnight = 1_728_000_000_000;
        let first = failure("rateLimitExceeded", midnight + 5);
        let later = failure("rateLimitExceeded", midnight + 60_000);
        let changes = [
            Event { version: "0.17.0".into(), ..later.clone() },
            Event { lang: "en".into(), ..later.clone() },
            Event { os: "10.0.26200".into(), ..later.clone() },
            Event { pkg: "github".into(), ..later.clone() },
        ];
        for changed in changes {
            let mut state = fresh();
            state.counted(first.clone());
            let batch = state.batch().to_vec();
            state.sent(&batch, midnight + 5);
            assert!(state.counted(changed.clone()));
            assert_eq!(state.queue, [changed]);
        }
    }

    fn left(state: &mut State) {
        let batch = state.batch().to_vec();
        state.sent(&batch, batch[0].at);
    }

    #[test]
    fn a_count_raised_within_three_hours_after_its_event_left_waits_for_them() {
        const HOUR_MS: i64 = 60 * 60 * 1000;
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        state.counted(failure("rateLimitExceeded", midnight + 5));
        left(&mut state);
        assert!(!state.counted(failure("rateLimitExceeded", midnight + 5 + 3 * HOUR_MS - 60_000)));
        assert!(state.queue.is_empty());
        assert!(state.counted(failure("rateLimitExceeded", midnight + 5 + 3 * HOUR_MS)));
        assert_eq!((state.queue[0].at, count(&state.queue[0])), (midnight + 5, "3"));
    }

    #[test]
    fn a_waiting_count_goes_once_it_may_without_another_repeat() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        state.counted(failure("rateLimitExceeded", midnight + 5));
        left(&mut state);
        state.counted(failure("rateLimitExceeded", midnight + 60_000));
        assert!(!state.release_waiting(midnight + 4 + RESEND_AFTER_MS));
        assert!(state.queue.is_empty());
        assert!(state.release_waiting(midnight + 5 + RESEND_AFTER_MS));
        assert_eq!(state.queue.iter().map(count).collect::<Vec<_>>(), ["2"]);
        left(&mut state);
        assert!(!state.release_waiting(midnight + 10 * RESEND_AFTER_MS / 3));
        assert!(state.queue.is_empty());
    }

    #[test]
    fn turning_the_switch_off_deletes_the_waiting_counts_too() {
        let midnight = 1_728_000_000_000;
        let waiting_then_off = || {
            let mut state = fresh();
            state.counted(failure("rateLimitExceeded", midnight + 5));
            left(&mut state);
            state.counted(failure("rateLimitExceeded", midnight + 60_000));
            state.turned_off(None);
            state.turned_on();
            state
        };
        let mut days_later = waiting_then_off();
        days_later.release_waiting(midnight + 4 * DAY_MS);
        assert!(days_later.queue.is_empty());
        let mut same_day = waiting_then_off();
        assert!(same_day.counted(failure("rateLimitExceeded", midnight + 120_000)));
        assert_eq!(same_day.queue.iter().map(count).collect::<Vec<_>>(), ["1"]);
    }

    #[test]
    fn a_count_that_waited_on_the_day_before_goes_before_the_counts_of_that_day_are_forgotten() {
        let midnight = 1_728_000_000_000;
        let late = midnight + DAY_MS - 60_000;
        let waiting = || {
            let mut state = fresh();
            state.counted(failure("rateLimitExceeded", late - 60_000));
            left(&mut state);
            state.counted(failure("rateLimitExceeded", late));
            state
        };
        let mut woken = waiting();
        assert!(woken.release_waiting(midnight + DAY_MS));
        assert_eq!(woken.queue.iter().map(count).collect::<Vec<_>>(), ["2"]);
        let mut failed_again = waiting();
        assert!(failed_again.counted(failure("forbidden", midnight + DAY_MS)));
        let queued: Vec<_> = failed_again.queue.iter().map(|e| (e.props["reason"].as_str(), count(e))).collect();
        assert_eq!(queued, [("rateLimitExceeded", "2"), ("forbidden", "1")]);
    }

    #[test]
    fn two_different_crashes_in_the_same_millisecond_are_both_kept() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.counted(crash("src/sync.rs:214", midnight + 5)));
        assert!(state.counted(crash("src/tray.rs:5", midnight + 5)));
        assert!(!state.counted(crash("src/sync.rs:214", midnight + 6)));
        assert!(!state.counted(crash("src/tray.rs:5", midnight + 6)));
        let queued: Vec<_> = state.queue.iter().map(|e| (e.props["place"].as_str(), e.at, count(e))).collect();
        assert_eq!(queued, [("src/sync.rs:214", midnight + 5, "2"), ("src/tray.rs:5", midnight + 6, "2")]);
    }

    #[test]
    fn a_count_raised_while_its_batch_was_on_the_way_waits_three_hours_from_the_send() {
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        state.counted(crash("src/sync.rs:214", midnight + 5));
        let batch = state.batch().to_vec();
        state.counted(crash("src/sync.rs:214", midnight + 9));
        state.sent(&batch, midnight + 20);
        assert!(state.queue.is_empty());
        assert!(!state.release_waiting(midnight + 19 + RESEND_AFTER_MS));
        assert!(state.release_waiting(midnight + 20 + RESEND_AFTER_MS));
        assert_eq!(state.queue.iter().map(|e| (e.at, count(e))).collect::<Vec<_>>(), [(midnight + 5, "2")]);
    }

    #[test]
    fn a_count_raised_while_its_batch_was_on_the_way_over_midnight_goes_with_the_next_send() {
        let midnight = 1_728_000_000_000;
        let late = midnight + DAY_MS - 10_000;
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", late));
        let batch = state.batch().to_vec();
        state.counted(crash("src/sync.rs:214", late + 5_000));
        state.counted(crash("src/sync.rs:214", midnight + DAY_MS + 2_000));
        state.sent(&batch, midnight + DAY_MS + 3_000);
        let queued: Vec<_> = state.queue.iter().map(|e| (e.at, count(e))).collect();
        assert_eq!(queued, [(late, "2"), (midnight + DAY_MS + 2_000, "1")]);
        let next = state.batch().to_vec();
        state.sent(&next, midnight + DAY_MS + 4_000);
        assert!(!state.release_waiting(midnight + DAY_MS + 4_000 + RESEND_AFTER_MS));
        assert!(state.queue.is_empty());
    }

    #[test]
    fn a_count_raised_while_its_batch_was_on_the_way_lets_the_rest_of_the_batch_leave() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5));
        state.push(event("app_started", 6));
        let batch = state.batch().to_vec();
        state.counted(crash("src/sync.rs:214", 9));
        state.push(event("sign_in_ok", 10));
        state.sent(&batch, 0);
        let left: Vec<_> = state.queue.iter().map(|e| (e.name.as_str(), e.at)).collect();
        assert_eq!(left, [("sign_in_ok", 10)]);
    }

    #[test]
    fn the_count_of_a_crash_stops_at_the_highest_number_the_server_takes() {
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5));
        state.counted_today.values_mut().for_each(|e| {
            e.props.insert("count".into(), "999999".into());
        });
        state.counted(crash("src/sync.rs:214", 9));
        assert_eq!(count(&state.queue[0]), "999999");
    }

    #[test]
    fn the_crashes_of_the_day_survive_a_restart() {
        let dir = temp_dir("crashes");
        let mut state = fresh();
        state.counted(crash("src/sync.rs:214", 5 * DAY_MS));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir).unwrap();
        again.counted(crash("src/sync.rs:214", 5 * DAY_MS + 1));
        assert_eq!(again.queue.iter().map(count).collect::<Vec<_>>(), ["2"]);
    }

    #[test]
    fn app_start_is_counted_once_a_utc_day() {
        let mut state = fresh();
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
    fn the_main_window_opened_is_counted_once_a_utc_day_and_the_day_survives_a_restart() {
        let dir = temp_dir("opened-day");
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.first_of("window_opened", midnight + 5));
        assert!(!state.first_of("window_opened", midnight + 86_399_999));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir).unwrap();
        assert!(!again.first_of("window_opened", midnight + 60_000));
        assert!(again.first_of("window_opened", midnight + DAY_MS));
        assert!(again.starts_day(midnight + DAY_MS));
    }

    #[test]
    fn the_look_is_counted_once_a_utc_day_apart_from_the_window_and_the_day_survives_a_restart() {
        let dir = temp_dir("look-day");
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.first_of("window_opened", midnight + 5));
        assert!(state.first_of("look", midnight + 5));
        assert!(!state.first_of("look", midnight + 86_399_999));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir).unwrap();
        assert!(!again.first_of("look", midnight + 60_000));
        assert!(again.first_of("look", midnight + DAY_MS));
    }

    #[test]
    fn the_tasks_of_the_day_are_counted_once_a_utc_day_apart_from_the_look_and_the_day_survives_a_restart() {
        let dir = temp_dir("tasks-day");
        let mut state = fresh();
        let midnight = 1_728_000_000_000;
        assert!(state.first_of("look", midnight + 5));
        assert!(state.first_of("tasks_state", midnight + 5));
        assert!(!state.first_of("tasks_state", midnight + 86_399_999));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir).unwrap();
        assert!(!again.first_of("tasks_state", midnight + 60_000));
        assert!(again.first_of("tasks_state", midnight + DAY_MS));
    }

    #[test]
    fn the_first_load_of_the_calendar_is_counted_once_ever_also_after_a_restart() {
        let dir = temp_dir("calendar-loaded");
        let mut state = fresh();
        assert!(state.first_of("calendar_loaded", 5));
        assert!(!state.first_of("calendar_loaded", 5 + 2 * DAY_MS));
        config::write_json(&dir, FILE, &state).unwrap();
        let (mut again, _) = load(&dir).unwrap();
        assert!(!again.first_of("calendar_loaded", 5 + 3 * DAY_MS));
    }

    #[test]
    fn other_events_go_every_time() {
        let mut state = fresh();
        for name in ["event_created", "event_changed", "event_deleted", "notification_clicked", "task_created", "task_completed", "task_changed", "tasks_panel_opened"] {
            assert!(state.first_of(name, 5), "{name}");
            assert!(state.first_of(name, 6), "{name}");
        }
    }

    #[test]
    fn a_file_of_0_19_0_has_neither_window_nor_load_counted() {
        let dir = temp_dir("older-marks");
        std::fs::write(dir.join(FILE), r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b","started_day":20000}"#).unwrap();
        let (mut state, _) = load(&dir).unwrap();
        assert!(state.first_of("window_opened", 20_000 * DAY_MS));
        assert!(state.first_of("calendar_loaded", 20_000 * DAY_MS));
        assert!(state.first_of("look", 20_000 * DAY_MS));
        assert!(state.first_of("tasks_state", 20_000 * DAY_MS));
    }

    #[test]
    fn the_install_id_and_the_queue_survive_a_restart() {
        let dir = temp_dir("restart");
        let (mut state, created) = load(&dir).unwrap();
        assert!(created);
        state.push(event("first_launch", 1));
        state.starts_day(5 * DAY_MS);
        config::write_json(&dir, FILE, &state).unwrap();
        let (again, created) = load(&dir).unwrap();
        assert!(!created);
        assert_eq!(again, state);
    }

    #[test]
    fn a_broken_file_or_a_wrong_id_starts_a_new_install() {
        let dir = temp_dir("broken");
        std::fs::write(dir.join(FILE), "{not json").unwrap();
        assert!(load(&dir).unwrap().1);
        std::fs::write(dir.join(FILE), r#"{"install_id":"me@gmail.com","queue":[]}"#).unwrap();
        let (state, created) = load(&dir).unwrap();
        assert!(created);
        assert!(uuid::Uuid::parse_str(&state.install_id).is_ok());
    }

    #[test]
    fn a_file_with_only_the_id_is_enough() {
        let dir = temp_dir("id-only");
        std::fs::write(dir.join(FILE), r#"{"install_id":"3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b"}"#).unwrap();
        let (state, created) = load(&dir).unwrap();
        assert!(!created);
        assert_eq!(state.install_id, "3f2b8c1e-9a4d-4e6f-8b2a-1c5d7e9f0a3b");
        assert!(state.queue.is_empty());
    }
}
