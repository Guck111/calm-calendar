//! Event reminders. The UI sends the schedule (reminder times
//! from Google Calendar), and the Rust side shows the notifications: Windows may throttle timers in a hidden
//! window.

use crate::config::AlertMode;
use crate::sound::Sound;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_notification::NotificationExt;
use tokio::sync::{Mutex, Notify, RwLock, RwLockReadGuard};

#[derive(Clone, Deserialize, Serialize)]
pub struct Reminder {
    /// unique for the "event + reminder" pair, so it isn't shown twice
    pub key: String,
    pub title: String,
    pub body: String,
    /// title and text without the event title and location — for the "hide titles" mode
    #[serde(default)]
    pub private_title: Option<String>,
    #[serde(default)]
    pub private_body: Option<String>,
    /// the text and its private form without how soon the event starts: a snoozed copy is shown at another time
    #[serde(default)]
    pub detail: Option<String>,
    #[serde(default)]
    pub private_detail: Option<String>,
    /// show time, Unix milliseconds
    pub at: i64,
    /// video meeting link and the "Join" button label in the UI language
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub join_label: Option<String>,
    /// prominent reminder: a window on top of all windows instead of a notification
    #[serde(default)]
    pub alert: bool,
    /// event start and end, Unix milliseconds: the reminder window writes "in 1 min" itself
    #[serde(default)]
    pub start: i64,
    #[serde(default)]
    pub end: i64,
    #[serde(default)]
    pub day: Option<String>,
    /// video meeting service: Google Meet, Zoom…
    #[serde(default)]
    pub provider: Option<String>,
    /// the event's color: it lights the reminder window's entry, as it lights the event card
    #[serde(default)]
    pub color: Option<String>,
    /// the event is marked to remind even while Windows keeps notifications quiet: the window opens instead
    #[serde(default)]
    pub remind_in_quiet: bool,
    /// accounts whose calendars have the event: a meeting of two accounts is reminded of once
    #[serde(default)]
    pub accounts: Vec<String>,
    /// calendars of all copies of the event, each with its account before a zero character (src/shared/api/ref.ts)
    #[serde(default)]
    pub calendars: Vec<String>,
    /// those of them whose copy asks for a reminder at this time
    #[serde(default)]
    pub asked_by: Vec<String>,
    /// snoozed copy: the person asked to be reminded again, the setting is not checked
    #[serde(skip)]
    pub snoozed: bool,
}

#[derive(Default)]
pub struct Reminders {
    /// no account is added: the windows show examples, and nothing is reminded of
    preview: RwLock<bool>,
    items: Mutex<Vec<Reminder>>,
    /// snoozed prominent reminders: a new schedule from the UI doesn't erase them
    snoozed: Mutex<Vec<Reminder>>,
    /// prominent reminders currently in the window on top of all windows
    open: Mutex<Vec<Reminder>>,
    /// when each was due, by its key
    shown: Mutex<HashMap<String, i64>>,
    changed: Notify,
}

/// a reminder late by more than this (the computer was asleep) is no longer shown
const LATE_LIMIT_MS: i64 = 5 * 60_000;
/// even without changes wake up once a minute: the clock may have shifted after sleep
const MAX_SLEEP: Duration = Duration::from_secs(60);

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Whether to show this prominent reminder with this setting
pub fn alert_allowed(mode: AlertMode, r: &Reminder) -> bool {
    match mode {
        AlertMode::Off => false,
        AlertMode::Calls => r.url.is_some(),
        AlertMode::All => true,
    }
}

/// Where a due reminder is shown
#[derive(Debug, PartialEq)]
enum Route {
    Notification,
    Window,
}

/// quiet — Windows keeps notifications quiet now (Do not disturb, a presentation, a full-screen game): then a reminder
/// goes silently to the notification center, unless its event is marked to remind anyway; with notifications turned
/// off an alert that would go there is dropped. None — not shown
fn route(r: &Reminder, mode: AlertMode, quiet: bool, notifications: bool) -> Option<Route> {
    let window = r.snoozed || (r.alert && alert_allowed(mode, r));
    if r.alert && !window {
        return None;
    }
    Some(if quiet && !r.remind_in_quiet {
        if r.alert && !notifications {
            return None;
        }
        Route::Notification
    } else if window || quiet {
        Route::Window
    } else {
        Route::Notification
    })
}

/// The event a reminder belongs to: its key without the last part (minutes before the start, or "alert")
fn event_of(r: &Reminder) -> &str {
    r.key.rsplit_once('\0').map_or(r.key.as_str(), |(event, _)| event)
}

fn account_of(calendar: &str) -> Option<&str> {
    calendar.split_once('\0').map(|(account, _)| account)
}

/// An alert shown the same way as a reminder of its event due at the same moment says the same: one is enough
fn without_repeated_alerts(list: Vec<Reminder>) -> Vec<Reminder> {
    let reminded: HashSet<(String, i64)> =
        list.iter().filter(|r| !r.alert).map(|r| (event_of(r).to_owned(), r.at)).collect();
    list.into_iter().filter(|r| !r.alert || !reminded.contains(&(event_of(r).to_owned(), r.at))).collect()
}

/// A notification plays no sound of its own while Windows keeps notifications quiet
fn toast_silent(sound: Sound, quiet: bool) -> bool {
    sound.silences_toast() || quiet
}

/// The sound named for the plugin's notification shown when the app's own failed: none while Windows is quiet
fn fallback_sound(sound: Sound, quiet: bool) -> Option<&'static str> {
    sound.fallback_toast_sound().filter(|_| !quiet)
}

/// Snoozed copy: a new key so it is shown again, and the text without the countdown, which would be out of date by then
fn snoozed_copy(r: &Reminder, now: i64, minutes: i64) -> Reminder {
    let at = now + minutes * 60_000;
    Reminder {
        key: format!("{}|snooze|{at}", r.key),
        at,
        snoozed: true,
        body: r.detail.clone().unwrap_or_else(|| r.body.clone()),
        private_body: r.private_detail.clone().or_else(|| r.private_body.clone()),
        ..r.clone()
    }
}

/// The sample of `CALM_DEMO_ALERT`, no event of an account: a key of those has the event's parts in it
const SAMPLE_KEY: &str = "demo";

impl Reminders {
    pub(crate) async fn auth_status<R: Runtime>(&self, app: &AppHandle<R>, read: impl FnOnce() -> crate::Result<crate::AuthStatus>) -> crate::Result<crate::AuthStatus> {
        let mut preview = self.preview.write().await;
        let status = read()?;
        *preview = status.accounts.is_empty();
        if *preview {
            self.items.lock().await.clear();
            self.snoozed.lock().await.clear();
            self.shown.lock().await.clear();
            let mut open = self.open.lock().await;
            open.retain(|r| r.key == SAMPLE_KEY);
            if open.is_empty() {
                crate::desktop::close_alert(app);
            }
            self.changed.notify_one();
        }
        Ok(status)
    }

    /// The whole new schedule from the UI. With notifications off only prominent reminders remain:
    /// they have their own setting, checked at show time.
    /// unread — calendars, or whole accounts, the window has not read since its page started: a page brought back after a
    /// crash without a network knows nothing of them, and what was scheduled for them stays. Of a meeting with a copy
    /// that was read, only while that copy still has it at the same time.
    /// notifications — the setting as it is once the schedule is free: it may have changed while this waited
    pub async fn schedule(&self, items: Vec<Reminder>, unread: &[String], notifications: impl FnOnce() -> bool) {
        let preview = self.preview.read().await;
        if *preview {
            return;
        }
        let mut scheduled = self.items.lock().await;
        let notifications = notifications();
        let known: HashSet<&str> = items.iter().map(|r| r.key.as_str()).collect();
        let events: HashSet<&str> = items.iter().map(event_of).collect();
        let is_unread = |calendar: &String| unread.iter().any(|u| u == calendar || Some(u.as_str()) == account_of(calendar));
        scheduled.retain(|r| {
            let asked_unread = r.asked_by.iter().any(is_unread);
            asked_unread && !known.contains(r.key.as_str()) && (r.calendars.iter().all(is_unread) || events.contains(event_of(r)))
        });
        scheduled.extend(items);
        scheduled.retain(|r| notifications || r.alert);
        self.changed.notify_one();
    }

    /// Notifications turned off: only prominent reminders remain, they have their own setting.
    /// Turned on again meanwhile, the schedule stays as it is
    pub async fn keep_alerts_only(&self, notifications: impl FnOnce() -> bool) {
        let mut scheduled = self.items.lock().await;
        if !notifications() {
            scheduled.retain(|r| r.alert);
            self.changed.notify_one();
        }
    }

    /// Signed out of one of the accounts: what was reminded of for it alone goes, the snoozed and the open ones too.
    /// true — no more open ones
    pub async fn forget_account(&self, account: &str) -> bool {
        let _shown = self.preview.write().await;
        let stays = |r: &mut Reminder| {
            let of_accounts = !r.accounts.is_empty();
            r.accounts.retain(|a| !a.eq_ignore_ascii_case(account));
            for calendars in [&mut r.calendars, &mut r.asked_by] {
                calendars.retain(|c| account_of(c).is_none_or(|a| !a.eq_ignore_ascii_case(account)));
            }
            !of_accounts || !r.accounts.is_empty()
        };
        self.items.lock().await.retain_mut(stays);
        self.snoozed.lock().await.retain_mut(stays);
        let mut open = self.open.lock().await;
        open.retain_mut(stays);
        self.changed.notify_one();
        open.is_empty()
    }

    pub async fn open_alerts(&self) -> Vec<Reminder> {
        self.open.lock().await.clone()
    }

    /// Close a reminder; true — no more open ones
    pub async fn dismiss(&self, key: &str) -> bool {
        let mut open = self.open.lock().await;
        open.retain(|r| r.key != key);
        open.is_empty()
    }

    /// The window was closed entirely (Alt+F4): all open reminders count as closed
    pub async fn dismiss_all(&self) {
        self.open.lock().await.clear();
    }

    /// Snooze for minutes minutes (1 to 60); true — no more open ones
    pub async fn snooze(&self, key: &str, minutes: i64) -> bool {
        let minutes = minutes.clamp(1, 60);
        let _account = self.preview.read().await;
        let mut open = self.open.lock().await;
        if let Some(pos) = open.iter().position(|r| r.key == key) {
            let r = open.remove(pos);
            self.snoozed.lock().await.push(snoozed_copy(&r, now_ms(), minutes));
            self.changed.notify_one();
        }
        open.is_empty()
    }

    /// Marks due reminders as shown and puts new prominent ones into the open list
    async fn take_due(&self, now: i64, mode: AlertMode, quiet: bool, notifications_on: bool) -> Pass<'_> {
        let preview = self.preview.read().await;
        if *preview {
            return Pass { notifications: vec![], alerted: false, next: None, _preview: preview };
        }
        let mut items = self.items.lock().await.clone();
        items.extend(self.snoozed.lock().await.iter().cloned());
        let mut notifications = Vec::new();
        let mut new_alerts = Vec::new();
        {
            let mut shown = self.shown.lock().await;
            for r in items.iter().filter(|r| r.at <= now) {
                if shown.insert(r.key.clone(), r.at).is_some() || now - r.at > LATE_LIMIT_MS {
                    continue;
                }
                match route(r, mode, quiet, notifications_on) {
                    Some(Route::Notification) => notifications.push(r.clone()),
                    Some(Route::Window) => new_alerts.push(r.clone()),
                    None => {}
                }
            }
            // snoozed ones are shown once; so the set doesn't grow forever,
            // forget keys that are not in the schedule. One taken out right after it was shown may come back while it could
            // still be shown: notifications turned off and on again
            self.snoozed.lock().await.retain(|r| r.at > now);
            let keys: HashSet<&String> = items.iter().map(|r| &r.key).collect();
            shown.retain(|k, at| keys.contains(k) || now - *at <= LATE_LIMIT_MS);
        }
        let notifications = without_repeated_alerts(notifications);
        let alerted = !new_alerts.is_empty();
        let mut open = self.open.lock().await;
        // an event has one card: a later reminder of it, a snoozed one too, brings the window back with its sound.
        // A scheduled one also brings the card up to date, keeping the key the window answers with; a snoozed copy
        // is older than the card
        for r in new_alerts {
            match open.iter_mut().find(|o| event_of(o) == event_of(&r)) {
                Some(card) if !r.snoozed => *card = Reminder { key: std::mem::take(&mut card.key), ..r },
                Some(_) => {}
                None => open.push(r),
            }
        }
        Pass { notifications, alerted, next: items.iter().filter(|r| r.at > now).map(|r| r.at).min(), _preview: preview }
    }

    async fn fire_due(&self, app: &AppHandle) -> Option<i64> {
        let settings = crate::config::load_settings(app);
        let quiet = crate::sound::windows_quiet();
        let pass = self.take_due(now_ms(), settings.alerts, quiet, settings.notifications).await;
        let silent = toast_silent(settings.sound, quiet);
        for r in &pass.notifications {
            let (title, body) = notification_text(r, settings.private_notifications);
            match show_toast(app, r, title, body, silent) {
                Ok(true) => continue,
                Ok(false) => {}
                Err(e) => notification_failed(app, &e),
            }
            let mut fallback = app.notification().builder().title(title).body(body);
            if let Some(sound) = fallback_sound(settings.sound, quiet) {
                fallback = fallback.sound(sound);
            }
            if let Err(e) = fallback.show() {
                notification_failed(app, &crate::error::Error::other(e.to_string()));
            }
        }
        if pass.alerted {
            crate::desktop::show_alert(app);
            crate::telemetry::record(app, crate::telemetry::Fact::AlertShown);
        }
        crate::sound::reminder_fired(app, &settings, !pass.notifications.is_empty(), pass.alerted, quiet);
        pass.next
    }
}

/// One scheduler pass: notifications to show now, whether the prominent reminder window is needed, the next reminder time
struct Pass<'a> {
    notifications: Vec<Reminder>,
    alerted: bool,
    next: Option<i64>,
    /// a sign-out waits until what is due is on screen, and then takes it off
    _preview: RwLockReadGuard<'a, bool>,
}

/// In the "hide titles" mode the notification has no event title and location
fn notification_text(r: &Reminder, private: bool) -> (&str, &str) {
    if private {
        (r.private_title.as_deref().unwrap_or("Calm Calendar"), r.private_body.as_deref().unwrap_or(""))
    } else {
        (r.title.as_str(), r.body.as_str())
    }
}

/// How long the scheduler sleeps: until the next reminder, but no longer than MAX_SLEEP
fn sleep_time(next: Option<i64>, now: i64) -> Duration {
    next.map(|at| Duration::from_millis((at - now).max(0) as u64)).unwrap_or(MAX_SLEEP).min(MAX_SLEEP)
}

/// The "Join" button of a notification: only for an event with a video meeting
fn join_action(r: &Reminder) -> Option<(&str, &str)> {
    Some((r.join_label.as_deref()?, r.url.as_deref()?))
}

fn notification_failed(app: &AppHandle, e: &crate::error::Error) {
    crate::failed(app, crate::telemetry::Op::NotificationShow, "notification", e);
}

/// What a click on the notification of a reminder does: it is counted, and the main window opens the day of its event
#[cfg(windows)]
pub(crate) fn opener(app: impl crate::desktop::MainWindow, r: &Reminder) -> impl Fn() + Send + 'static {
    let day = r.day.clone();
    move || {
        crate::telemetry::record(&app, crate::telemetry::Fact::NotificationOpened);
        crate::desktop::show_main(&app, day.clone());
    }
}

/// scheme: `link::scheme`. Without it, or without a day, the running app has to hear the click itself
#[cfg(windows)]
fn toast_xml(r: &Reminder, title: &str, body: &str, silent: bool, scheme: Option<&str>) -> String {
    let link = scheme.zip(r.day.as_deref()).and_then(|(scheme, day)| crate::link::link(scheme, day));
    crate::toast::xml(title, body, join_action(r), silent, link.as_deref())
}

/// Our own notification: with a "Join" button for a video meeting, silent when the sound is not left to Windows.
/// true — it was shown; false or an error — the notification plugin shows a plain one
#[cfg(windows)]
fn show_toast(app: &AppHandle, r: &Reminder, title: &str, body: &str, silent: bool) -> crate::error::Result<bool> {
    let content = toast_xml(r, title, body, silent, crate::link::scheme(app));
    crate::toast::show(&app.config().identifier, &content, opener(app.clone(), r))
        .map(|()| true)
        .map_err(|e| crate::error::Error::other(e.to_string()))
}

#[cfg(not(windows))]
fn show_toast(_: &AppHandle, _: &Reminder, _: &str, _: &str, _: bool) -> crate::error::Result<bool> {
    Ok(false)
}

/// Development build only: `CALM_DEMO_ALERT=1 npx tauri dev` immediately shows the
/// prominent reminder window with a sample, to check it without an event in Google
#[cfg(debug_assertions)]
async fn demo_alert(app: &AppHandle) {
    if std::env::var_os("CALM_DEMO_ALERT").is_none() {
        return;
    }
    let start = now_ms() + 60_000;
    let demo = Reminder {
        key: SAMPLE_KEY.into(),
        title: "Design sync".into(),
        body: String::new(),
        private_title: None,
        private_body: None,
        detail: None,
        private_detail: None,
        at: now_ms(),
        url: Some("https://calmcalendar.co.uk/".into()),
        join_label: None,
        alert: true,
        start,
        end: start + 30 * 60_000,
        provider: Some("Google Meet".into()),
        day: None,
        color: Some("#039be5".into()),
        remind_in_quiet: false,
        accounts: vec![],
        calendars: vec![],
        asked_by: vec![],
        snoozed: false,
    };
    app.state::<Reminders>().open.lock().await.push(demo);
    crate::desktop::show_alert(app);
    crate::sound::reminder_fired(app, &crate::config::load_settings(app), false, true, crate::sound::windows_quiet());
    log::info!("demo alert shown");
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        #[cfg(debug_assertions)]
        demo_alert(&app).await;
        loop {
            let state = app.state::<Reminders>();
            let next = state.fire_due(&app).await;
            let wait = sleep_time(next, now_ms());
            tokio::select! {
                _ = tokio::time::sleep(wait) => {}
                _ = state.changed.notified() => {}
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{AuthStatus, ClientSource, oauth::AccountStatus};

    impl Reminders {
        async fn replace(&self, items: Vec<Reminder>) {
            self.schedule(items, &[], || true).await;
        }
    }

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder().build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap()
    }

    fn status(client_source: ClientSource, signed_in: &[bool]) -> crate::Result<AuthStatus> {
        let account = |signed_in: &bool| AccountStatus { email: "work@example.com".into(), signed_in: *signed_in, features: vec![] };
        Ok(AuthStatus { client_source, accounts: signed_in.iter().map(account).collect() })
    }

    async fn reminding(app: &AppHandle<tauri::test::MockRuntime>, now: i64) -> Reminders {
        let state = Reminders::default();
        state.auth_status(app, || status(ClientSource::Build, &[true])).await.unwrap();
        state.replace(vec![r("private", now + MIN), alert("later", now + MIN), alert("open", now), alert("sleep", now)]).await;
        assert!(state.take_due(now, AlertMode::All, false, true).await.alerted);
        state.snooze("sleep", 1).await;
        state
    }

    fn in_calendars(key: &str, calendars: &[&str]) -> Reminder {
        let calendars: Vec<_> = calendars.iter().map(ToString::to_string).collect();
        Reminder { asked_by: calendars.clone(), calendars, ..r(key, now_ms() + MIN) }
    }

    fn asked_by(calendar: &str, reminder: Reminder) -> Reminder {
        Reminder { asked_by: vec![calendar.into()], ..reminder }
    }

    async fn left_after(before: Vec<Reminder>, now: Vec<Reminder>, unread: &[&str]) -> Vec<String> {
        let state = Reminders::default();
        state.replace(before).await;
        let unread: Vec<_> = unread.iter().map(ToString::to_string).collect();
        state.schedule(now, &unread, || true).await;
        state.items.into_inner().into_iter().map(|r| r.key).collect()
    }

    #[tokio::test]
    async fn a_page_brought_back_without_a_network_keeps_the_reminders_of_the_calendars_it_has_not_read() {
        let before = || vec![in_calendars("mine", &["me\0a"]), in_calendars("other", &["me\0b"]), in_calendars("work", &["work\0a"]), r("of no calendar", now_ms() + MIN)];
        assert_eq!(left_after(before(), vec![], &["me\0a"]).await, ["mine"]);
        assert_eq!(left_after(before(), vec![], &["me"]).await, ["mine", "other"]);
        assert_eq!(left_after(before(), vec![in_calendars("mine", &["me\0a"])], &["me\0a"]).await, ["mine"]);
        assert_eq!(left_after(before(), vec![], &[]).await, [""; 0]);
        let state = Reminders::default();
        state.replace(before()).await;
        state.schedule(vec![], &["me".to_owned()], || false).await;
        assert!(state.items.lock().await.is_empty());
    }

    #[tokio::test]
    async fn a_calendar_that_never_answers_keeps_no_old_reminder_of_the_others() {
        let before = vec![in_calendars("moved\x0013:00\x0010", &["me\0a"]), in_calendars("silent\x0013:00\x0010", &["me\0b"])];
        let now = vec![in_calendars("moved\x0015:00\x0010", &["me\0a"])];
        assert_eq!(left_after(before, now, &["me\0b"]).await, ["silent\x0013:00\x0010", "moved\x0015:00\x0010"]);
    }

    #[tokio::test]
    async fn a_shared_meeting_keeps_the_reminder_of_its_unread_copy_while_the_other_copy_has_it_at_the_same_time() {
        let both = ["me\0a", "work\0a"];
        let before = || vec![asked_by("me\0a", in_calendars("uid\x0013:00\x0030", &both)), asked_by("work\0a", in_calendars("uid\x0013:00\x0010", &both))];
        let same_time = || vec![in_calendars("uid\x0013:00\x0010", &["work\0a"])];
        assert_eq!(left_after(before(), same_time(), &["me"]).await, ["uid\x0013:00\x0030", "uid\x0013:00\x0010"]);
        let moved = vec![in_calendars("uid\x0015:00\x0010", &["work\0a"])];
        assert_eq!(left_after(before(), moved, &["me"]).await, ["uid\x0015:00\x0010"]);
        assert_eq!(left_after(before(), vec![], &["me"]).await, [""; 0]);
        // the copy that was read asked for it, and does no more
        let taken_off = vec![asked_by("work\0a", in_calendars("uid\x0013:00\x0060", &both))];
        assert_eq!(left_after(taken_off, same_time(), &["me"]).await, ["uid\x0013:00\x0010"]);
    }

    #[tokio::test]
    async fn after_a_sign_out_of_one_account_a_shared_meeting_is_of_the_other_alone() {
        let state = Reminders::default();
        state.replace(vec![of(&["me", "work"], in_calendars("shared", &["me\0a", "work\0a"]))]).await;
        state.forget_account("WORK").await;
        state.schedule(vec![], &["me\0a".to_owned()], || true).await;
        assert_eq!(keys(&state.items.lock().await), ["shared"]);
    }

    #[tokio::test]
    async fn the_preview_discards_even_open_snoozed_and_late_reminders_with_and_without_a_client() {
        for client in [ClientSource::Build, ClientSource::None] {
            let app = app();
            let now = now_ms();
            let state = reminding(app.handle(), now).await;
            state.auth_status(app.handle(), || status(client, &[])).await.unwrap();
            assert!(state.open_alerts().await.is_empty());
            state.replace(vec![r("late", now + MIN)]).await;
            state.auth_status(app.handle(), || status(ClientSource::Build, &[true])).await.unwrap();
            let due = state.take_due(now_ms() + 2 * MIN, AlertMode::All, false, true).await;
            assert!(due.notifications.is_empty());
            assert!(!due.alerted);
            assert_eq!(due.next, None);
            drop(due);
            state.replace(vec![r("new", now)]).await;
            assert_eq!(keys(&state.take_due(now, AlertMode::All, false, true).await.notifications), ["new"]);
        }
    }

    /// Windows asked to close while the status is read: the test runtime closes them only in its event loop
    fn closed_by(accounts: &'static [bool]) -> Vec<String> {
        let app = app();
        tauri::WebviewWindowBuilder::new(&app, crate::desktop::ALERT, Default::default()).build().unwrap();
        let closed = std::sync::Arc::new(std::sync::Mutex::new(vec![]));
        let seen = closed.clone();
        app.run_return(move |app, event| match event {
            tauri::RunEvent::Ready => {
                let app = app.clone();
                std::thread::spawn(move || {
                    tauri::async_runtime::block_on(Reminders::default().auth_status(&app, || status(ClientSource::Build, accounts))).unwrap();
                    app.get_webview_window(crate::desktop::ALERT).map(|alert| alert.destroy());
                });
            }
            tauri::RunEvent::WindowEvent { label, event: tauri::WindowEvent::CloseRequested { .. }, .. } => seen.lock().unwrap().push(label),
            _ => {}
        });
        closed.lock().unwrap().clone()
    }

    #[test]
    fn the_preview_closes_the_window_of_the_reminders_and_an_expired_sign_in_does_not() {
        assert_eq!(closed_by(&[]), [crate::desktop::ALERT]);
        assert!(closed_by(&[false]).is_empty());
    }

    #[tokio::test]
    async fn the_preview_leaves_the_sample_of_a_development_build_on_screen() {
        let app = app();
        let state = reminding(app.handle(), now_ms()).await;
        state.open.lock().await.push(alert(SAMPLE_KEY, 0));
        state.auth_status(app.handle(), || status(ClientSource::Build, &[])).await.unwrap();
        assert_eq!(keys(&state.open_alerts().await), [SAMPLE_KEY]);
    }

    #[tokio::test]
    async fn an_expired_sign_in_or_a_missing_client_keeps_the_reminders() {
        for (client, signed_in) in [(ClientSource::Build, false), (ClientSource::None, true), (ClientSource::None, false)] {
            let app = app();
            let now = now_ms();
            let state = reminding(app.handle(), now).await;
            state.auth_status(app.handle(), || status(client, &[signed_in])).await.unwrap();
            assert_eq!(keys(&state.open_alerts().await), ["open"]);
            let due = state.take_due(now_ms() + MIN, AlertMode::All, false, true).await;
            assert_eq!(keys(&due.notifications), ["private"]);
            assert!(due.alerted);
            drop(due);
            assert!(keys(&state.open_alerts().await).contains(&"later"));
        }
    }

    #[tokio::test]
    async fn accounts_that_were_not_read_change_nothing() {
        let app = app();
        let now = now_ms();
        let state = reminding(app.handle(), now).await;
        let unread = state.auth_status(app.handle(), || Err(crate::error::Error::other("locked".into()))).await;
        assert!(unread.is_err());
        assert_eq!(keys(&state.open_alerts().await), ["open"]);
        assert_eq!(keys(&state.take_due(now_ms() + MIN, AlertMode::All, false, true).await.notifications), ["private"]);
    }

    #[tokio::test]
    async fn the_preview_shows_no_reminder_that_is_due() {
        let app = app();
        let state = Reminders::default();
        state.auth_status(app.handle(), || status(ClientSource::Build, &[])).await.unwrap();
        state.items.lock().await.extend([r("due", 0), alert("window", 0), r("next", MIN)]);
        let due = state.take_due(0, AlertMode::All, false, true).await;
        assert!(due.notifications.is_empty());
        assert!(!due.alerted);
        assert_eq!(due.next, None);
        assert!(state.open_alerts().await.is_empty());
    }

    #[tokio::test]
    async fn a_sign_out_waits_for_the_reminders_being_shown_and_takes_them_off() {
        let app = app();
        let state = Reminders::default();
        state.replace(vec![alert("open", 0)]).await;
        let showing = state.take_due(0, AlertMode::All, false, true).await;
        assert!(showing.alerted);
        let mut sign_out = std::pin::pin!(state.auth_status(app.handle(), || status(ClientSource::Build, &[])));
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut sign_out).await.is_err());
        assert_eq!(keys(&state.open_alerts().await), ["open"]);
        drop(showing);
        sign_out.await.unwrap();
        assert!(state.open_alerts().await.is_empty());
    }

    fn r(key: &str, at: i64) -> Reminder {
        Reminder {
            key: key.into(),
            title: String::new(),
            body: String::new(),
            private_title: None,
            private_body: None,
            detail: None,
            private_detail: None,
            at,
            url: None,
            join_label: None,
            alert: false,
            start: 0,
            end: 0,
            provider: None,
            day: None,
            color: None,
            remind_in_quiet: false,
            accounts: vec![],
            calendars: vec![],
            asked_by: vec![],
            snoozed: false,
        }
    }

    fn of(accounts: &[&str], r: Reminder) -> Reminder {
        Reminder { accounts: accounts.iter().map(|a| (*a).to_owned()).collect(), ..r }
    }

    #[tokio::test]
    async fn signing_out_of_one_account_takes_off_what_is_reminded_of_for_it_alone() {
        let (me, work) = ("me@gmail.com", "work@gmail.com");
        let state = Reminders::default();
        let alerts = |of_work, of_me, of_both, at| vec![of(&[work], alert(of_work, at)), of(&[me], alert(of_me, at)), of(&[work, me], alert(of_both, at)), alert("unnamed", at)];
        let now = now_ms();
        state.replace(alerts("snoozed work", "snoozed me", "snoozed both", now)).await;
        drop(state.take_due(now, AlertMode::All, false, true).await);
        for key in ["snoozed work", "snoozed me", "snoozed both"] {
            state.snooze(key, 5).await;
        }
        state.replace(alerts("work", "me", "both", now + MIN)).await;
        drop(state.take_due(now + MIN, AlertMode::All, false, true).await);
        state.replace(vec![of(&[work], r("next work", now + 2 * MIN)), of(&[me], r("next me", now + 2 * MIN))]).await;
        assert!(!state.forget_account("Work@gmail.com").await);
        let mut open = state.open_alerts().await;
        open.sort_by(|a, b| a.key.cmp(&b.key));
        assert_eq!(keys(&open), ["both", "me", "unnamed"]);
        assert_eq!(state.snoozed.lock().await.iter().map(|r| r.accounts.clone()).collect::<Vec<_>>(), [[me], [me]]);
        assert_eq!(keys(&state.items.lock().await), ["next me"]);
        state.dismiss("unnamed").await;
        assert!(state.forget_account(me).await);
    }

    #[tokio::test]
    async fn a_snooze_waits_for_a_sign_out_on_its_way() {
        let state = Reminders::default();
        let sign_out = state.preview.write().await;
        let mut snooze = std::pin::pin!(state.snooze("open", 5));
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut snooze).await.is_err());
        drop(sign_out);
        assert!(snooze.await);
    }

    #[tokio::test]
    async fn a_sign_out_of_one_account_waits_for_the_reminders_being_shown() {
        let state = Reminders::default();
        state.replace(vec![of(&["me@gmail.com"], alert("open", 0))]).await;
        let showing = state.take_due(0, AlertMode::All, false, true).await;
        let mut sign_out = std::pin::pin!(state.forget_account("me@gmail.com"));
        assert!(tokio::time::timeout(Duration::from_millis(20), &mut sign_out).await.is_err());
        drop(showing);
        assert!(sign_out.await);
    }

    #[test]
    fn deserializes_from_frontend_shape() {
        let v: Vec<Reminder> =
            serde_json::from_str(r#"[{"key":"a","title":"t","body":"b","at":1700000000000}]"#).unwrap();
        assert_eq!(v[0].at, 1_700_000_000_000);
        assert_eq!(v[0].url, None);
        let _ = r("x", 0);
    }

    #[test]
    fn an_alert_window_gets_back_its_event_color() {
        let v: Vec<Reminder> =
            serde_json::from_str(r##"[{"key":"a","title":"t","body":"b","at":0,"color":"#d50000"}]"##).unwrap();
        assert_eq!(serde_json::to_value(&v[0]).unwrap()["color"], "#d50000");
    }

    #[test]
    fn the_join_button_needs_both_the_link_and_its_label() {
        let call = Reminder { url: Some("https://meet.google.com/abc".into()), join_label: Some("Join".into()), ..r("a", 0) };
        assert_eq!(join_action(&call), Some(("Join", "https://meet.google.com/abc")));
        assert_eq!(join_action(&Reminder { join_label: None, ..call.clone() }), None);
        assert_eq!(join_action(&Reminder { url: None, ..call }), None);
        assert_eq!(join_action(&r("a", 0)), None);
    }

    #[cfg(windows)]
    #[test]
    fn a_click_on_a_reminder_opens_the_link_of_its_day_and_without_a_day_or_a_working_link_the_app_hears_it() {
        let call = Reminder {
            day: Some("2026-12-31".into()),
            url: Some("https://meet.google.com/abc".into()),
            join_label: Some("Join".into()),
            ..r("a", 0)
        };
        let xml = |r: &Reminder, scheme| toast_xml(r, "Call", "Now", true, scheme);
        let rest = "<visual><binding template=\"ToastGeneric\"><text>Call</text><text>Now</text></binding></visual><actions><action content=\"Join\" activationType=\"protocol\" arguments=\"https://meet.google.com/abc\"/></actions><audio silent=\"true\"/></toast>";
        let linked = format!("<toast activationType=\"protocol\" launch=\"calmcalendar:open?day=2026-12-31\">{rest}");
        let heard = format!("<toast launch=\"open\">{rest}");
        assert_eq!(xml(&call, Some("calmcalendar")), linked);
        assert_eq!(xml(&call, None), heard);
        assert_eq!(xml(&Reminder { day: None, ..call }, Some("calmcalendar")), heard);
    }

    #[test]
    fn alert_mode_filters_by_video_call() {
        let plain = Reminder { alert: true, ..r("a", 0) };
        let call = Reminder { url: Some("https://meet.google.com/abc-defg-hij".into()), ..plain.clone() };
        assert!(!alert_allowed(AlertMode::Off, &call));
        assert!(alert_allowed(AlertMode::Calls, &call));
        assert!(!alert_allowed(AlertMode::Calls, &plain));
        assert!(alert_allowed(AlertMode::All, &plain));
    }

    #[test]
    fn snoozed_copy_gets_a_new_key_and_time() {
        let copy = snoozed_copy(&Reminder { alert: true, ..r("a", 0) }, 1_000, 5);
        assert_eq!(copy.at, 301_000);
        assert_ne!(copy.key, "a");
        assert!(copy.alert);
        assert!(copy.snoozed);
    }

    fn counting_down(key: &str) -> Reminder {
        Reminder {
            body: "In 1 min · 10:00–11:00 · Room 4".into(),
            private_body: Some("In 1 min · 10:00–11:00".into()),
            detail: Some("10:00–11:00 · Room 4".into()),
            private_detail: Some("10:00–11:00".into()),
            alert: true,
            ..r(key, 0)
        }
    }

    #[test]
    fn a_snoozed_copy_drops_the_countdown_it_was_shown_with() {
        let copy = snoozed_copy(&counting_down("a"), 1_000, 5);
        assert_eq!(copy.body, "10:00–11:00 · Room 4");
        assert_eq!(copy.private_body.as_deref(), Some("10:00–11:00"));
        let without = Reminder { detail: None, private_detail: None, ..counting_down("a") };
        let kept = snoozed_copy(&without, 1_000, 5);
        assert_eq!((kept.body, kept.private_body), (without.body, without.private_body));
    }

    #[test]
    fn every_field_the_frontend_sends_is_read() {
        let v: Vec<Reminder> = serde_json::from_str(
            r#"[{"key":"ev","title":"Call","body":"In 1 min · 10:00","private_title":"Event","private_body":"In 1 min",
                "detail":"10:00","private_detail":"10:00 private","at":1,"start":2,"end":3,
                "url":"https://meet.google.com/abc","join_label":"Join","provider":"Google Meet",
                "remind_in_quiet":true,"alert":true,"day":"2026-11-18"}]"#,
        )
        .unwrap();
        let r = &v[0];
        assert_eq!(r.day.as_deref(), Some("2026-11-18"));
        assert_eq!((r.key.as_str(), r.title.as_str(), r.body.as_str()), ("ev", "Call", "In 1 min · 10:00"));
        assert_eq!((r.private_title.as_deref(), r.private_body.as_deref()), (Some("Event"), Some("In 1 min")));
        assert_eq!((r.detail.as_deref(), r.private_detail.as_deref()), (Some("10:00"), Some("10:00 private")));
        assert_eq!((r.at, r.start, r.end), (1, 2, 3));
        assert_eq!(r.url.as_deref(), Some("https://meet.google.com/abc"));
        assert_eq!((r.join_label.as_deref(), r.provider.as_deref()), (Some("Join"), Some("Google Meet")));
        assert!(r.remind_in_quiet && r.alert && !r.snoozed);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_snoozed_reminder_notifies_without_the_old_countdown() {
        let state = Reminders::default();
        state.open.lock().await.push(counting_down("call"));
        state.snooze("call", 5).await;
        let at = state.snoozed.lock().await[0].at;
        let pass = state.take_due(at, AlertMode::All, true, true).await;
        assert_eq!(notification_text(&pass.notifications[0], false).1, "10:00–11:00 · Room 4");
        assert_eq!(notification_text(&pass.notifications[0], true).1, "10:00–11:00");
    }

    #[test]
    fn snooze_and_dismiss_report_when_nothing_is_open() {
        tauri::async_runtime::block_on(async {
            let state = Reminders::default();
            state.open.lock().await.extend([r("a", 0), r("b", 0)]);
            assert!(!state.snooze("a", 5).await);
            assert_eq!(state.snoozed.lock().await.len(), 1);
            assert!(state.dismiss("b").await);
        });
    }

    const MIN: i64 = 60_000;

    fn alert(key: &str, at: i64) -> Reminder {
        Reminder { alert: true, url: Some("https://meet.google.com/abc-defg-hij".into()), ..r(key, at) }
    }

    fn keys(list: &[Reminder]) -> Vec<&str> {
        list.iter().map(|r| r.key.as_str()).collect()
    }

    async fn open_keys(state: &Reminders) -> Vec<String> {
        state.open_alerts().await.into_iter().map(|r| r.key).collect()
    }

    #[tokio::test]
    async fn due_reminder_is_shown_once_and_the_next_one_sets_the_wake_up() {
        let state = Reminders::default();
        state.replace(vec![r("now", 10 * MIN), r("later", 20 * MIN), r("soon", 15 * MIN)]).await;
        let pass = state.take_due(10 * MIN, AlertMode::Off, false, true).await;
        assert_eq!(keys(&pass.notifications), ["now"]);
        assert!(!pass.alerted);
        assert_eq!(pass.next, Some(15 * MIN));
        let again = state.take_due(11 * MIN, AlertMode::Off, false, true).await;
        assert!(again.notifications.is_empty());
    }

    #[tokio::test]
    async fn nothing_ahead_leaves_no_wake_up_time() {
        let state = Reminders::default();
        state.replace(vec![r("past", MIN)]).await;
        assert_eq!(state.take_due(2 * MIN, AlertMode::Off, false, true).await.next, None);
    }

    #[tokio::test]
    async fn reminder_late_after_sleep_is_skipped_for_good() {
        let state = Reminders::default();
        state.replace(vec![r("on_limit", 0), r("too_late", -1)]).await;
        let pass = state.take_due(LATE_LIMIT_MS, AlertMode::Off, false, true).await;
        assert_eq!(keys(&pass.notifications), ["on_limit"]);
        assert!(state.shown.lock().await.contains_key("too_late"));
    }

    #[tokio::test]
    async fn reminder_up_to_five_minutes_late_is_still_shown() {
        let state = Reminders::default();
        state.replace(vec![r("four", 0), r("six", -2 * MIN)]).await;
        let pass = state.take_due(4 * MIN, AlertMode::Off, false, true).await;
        assert_eq!(keys(&pass.notifications), ["four"]);
    }

    #[tokio::test]
    async fn a_reminder_is_not_shown_again_when_notifications_are_turned_off_and_on_right_after_it() {
        let state = Reminders::default();
        let due = 100 * MIN;
        for late in [0, MIN, LATE_LIMIT_MS] {
            state.replace(vec![r("a", due)]).await;
            let shown = state.take_due(due + late, AlertMode::Off, false, true).await;
            assert_eq!(keys(&shown.notifications), if late == 0 { vec!["a"] } else { vec![] }, "{late}");
            drop(shown);
            state.keep_alerts_only(|| false).await;
            state.take_due(due + late, AlertMode::Off, false, true).await;
        }
    }

    #[tokio::test]
    async fn a_reminder_out_of_the_schedule_is_forgotten_once_it_would_be_too_late_to_show() {
        let state = Reminders::default();
        let due = 100 * MIN;
        state.replace(vec![r("a", due)]).await;
        state.take_due(due, AlertMode::Off, false, true).await;
        state.replace(vec![]).await;
        state.take_due(due + LATE_LIMIT_MS + 1, AlertMode::Off, false, true).await;
        assert!(state.shown.lock().await.is_empty());
    }

    #[tokio::test]
    async fn prominent_reminder_opens_the_window_only_when_the_setting_allows() {
        let state = Reminders::default();
        state.replace(vec![alert("call", 0), Reminder { url: None, ..alert("plain", 0) }]).await;
        let pass = state.take_due(0, AlertMode::Calls, false, true).await;
        assert!(pass.notifications.is_empty());
        assert!(pass.alerted);
        assert_eq!(open_keys(&state).await, ["call"]);

        let off = Reminders::default();
        off.replace(vec![alert("call", 0)]).await;
        assert!(!off.take_due(0, AlertMode::Off, false, true).await.alerted);
        assert!(off.open_alerts().await.is_empty());
    }

    #[tokio::test]
    async fn snoozed_reminder_comes_back_once_whatever_the_setting() {
        let state = Reminders::default();
        state.open.lock().await.push(alert("call", 0));
        state.snooze("call", 5).await;
        let at = state.snoozed.lock().await[0].at;
        state.replace(vec![]).await;
        assert_eq!(state.take_due(at - 1, AlertMode::Off, false, true).await.next, Some(at));
        assert!(state.take_due(at, AlertMode::Off, false, true).await.alerted);
        assert_eq!(state.open_alerts().await.len(), 1);
        assert!(state.snoozed.lock().await.is_empty());
    }

    #[tokio::test]
    async fn already_open_reminder_is_not_added_twice() {
        let state = Reminders::default();
        state.open.lock().await.push(alert("call", 0));
        state.replace(vec![alert("call", 0)]).await;
        state.take_due(0, AlertMode::All, false, true).await;
        assert_eq!(open_keys(&state).await, ["call"]);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_prominent_reminder_goes_silently_to_the_notification_center() {
        let state = Reminders::default();
        state.replace(vec![alert("call", 0), r("plain", 0)]).await;
        let pass = state.take_due(0, AlertMode::All, true, true).await;
        assert_eq!(keys(&pass.notifications), ["call", "plain"]);
        assert!(!pass.alerted);
        assert!(state.open_alerts().await.is_empty());
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_snoozed_reminder_goes_to_the_notification_center_too() {
        let state = Reminders::default();
        state.open.lock().await.push(alert("call", 0));
        state.snooze("call", 5).await;
        let at = state.snoozed.lock().await[0].at;
        let pass = state.take_due(at, AlertMode::All, true, true).await;
        assert_eq!(pass.notifications.len(), 1);
        assert!(!pass.alerted);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_snoozed_reminder_of_a_marked_event_opens_the_window_again() {
        let state = Reminders::default();
        state.open.lock().await.push(Reminder { remind_in_quiet: true, ..alert("call", 0) });
        state.snooze("call", 5).await;
        let at = state.snoozed.lock().await[0].at;
        let pass = state.take_due(at, AlertMode::Off, true, false).await;
        assert!(pass.notifications.is_empty());
        assert!(pass.alerted);
        assert_eq!(open_keys(&state).await.len(), 1);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_prominent_reminder_the_setting_turns_off_stays_hidden() {
        let state = Reminders::default();
        state.replace(vec![alert("call", 0)]).await;
        let pass = state.take_due(0, AlertMode::Off, true, true).await;
        assert!(pass.notifications.is_empty());
        assert!(!pass.alerted);
    }

    #[tokio::test]
    async fn an_event_marked_to_remind_while_windows_is_quiet_opens_the_window_instead_of_a_notification() {
        let state = Reminders::default();
        let loud = |r: Reminder| Reminder { remind_in_quiet: true, ..r };
        state.replace(vec![loud(alert("call", 0)), loud(r("plain", 0)), loud(alert("hidden", 0))]).await;
        state.items.lock().await[2].url = None;
        let pass = state.take_due(0, AlertMode::Calls, true, true).await;
        assert!(pass.notifications.is_empty());
        assert!(pass.alerted);
        assert_eq!(open_keys(&state).await, ["call", "plain"]);
    }

    #[tokio::test]
    async fn the_mark_changes_nothing_while_windows_is_not_quiet() {
        let state = Reminders::default();
        state.replace(vec![Reminder { remind_in_quiet: true, ..r("plain", 0) }]).await;
        let pass = state.take_due(0, AlertMode::All, false, true).await;
        assert_eq!(keys(&pass.notifications), ["plain"]);
        assert!(!pass.alerted);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_an_alert_at_the_time_of_a_reminder_of_its_event_is_not_a_second_notification() {
        let state = Reminders::default();
        state.replace(vec![r("ev\u{0}1\u{0}1", 0), alert("ev\u{0}1\u{0}alert", 0), alert("other\u{0}1\u{0}alert", 0)]).await;
        let pass = state.take_due(0, AlertMode::All, true, true).await;
        assert_eq!(keys(&pass.notifications), ["ev\u{0}1\u{0}1", "other\u{0}1\u{0}alert"]);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_an_alert_and_a_reminder_of_its_event_at_other_times_both_notify() {
        let state = Reminders::default();
        state.replace(vec![r("ev\u{0}1\u{0}2", -MIN), alert("ev\u{0}1\u{0}alert", 0)]).await;
        let pass = state.take_due(0, AlertMode::All, true, true).await;
        assert_eq!(keys(&pass.notifications), ["ev\u{0}1\u{0}2", "ev\u{0}1\u{0}alert"]);
    }

    #[tokio::test]
    async fn while_windows_is_quiet_a_marked_alert_at_the_time_of_a_reminder_of_its_event_is_not_a_second_card() {
        let state = Reminders::default();
        let loud = |r: Reminder| Reminder { remind_in_quiet: true, ..r };
        state.replace(vec![loud(r("ev\u{0}1\u{0}1", 0)), loud(alert("ev\u{0}1\u{0}alert", 0))]).await;
        state.take_due(0, AlertMode::All, true, true).await;
        assert_eq!(open_keys(&state).await, ["ev\u{0}1\u{0}1"]);
    }

    #[tokio::test]
    async fn a_later_reminder_of_an_event_with_an_open_card_brings_the_window_back_without_a_second_card() {
        let state = Reminders::default();
        let loud = |r: Reminder| Reminder { remind_in_quiet: true, ..r };
        state.replace(vec![loud(r("ev\u{0}1\u{0}10", 0)), loud(alert("ev\u{0}1\u{0}alert", 9 * MIN))]).await;
        state.take_due(0, AlertMode::All, true, true).await;
        let pass = state.take_due(9 * MIN, AlertMode::All, true, true).await;
        assert!(pass.alerted);
        assert_eq!(open_keys(&state).await, ["ev\u{0}1\u{0}10"]);
    }

    #[tokio::test]
    async fn the_open_card_takes_the_newer_title_and_call_link_and_keeps_its_key() {
        let state = Reminders::default();
        state.open.lock().await.push(Reminder { title: "Call".into(), ..r("ev\u{0}1\u{0}10", 0) });
        state.replace(vec![Reminder { title: "Renamed".into(), ..alert("ev\u{0}1\u{0}alert", 9 * MIN) }]).await;
        state.take_due(9 * MIN, AlertMode::All, false, true).await;
        let open = state.open_alerts().await;
        assert_eq!(keys(&open), ["ev\u{0}1\u{0}10"]);
        assert_eq!(open[0].title, "Renamed");
        assert!(open[0].url.is_some());
    }

    #[tokio::test]
    async fn a_snoozed_reminder_back_while_its_event_has_a_card_brings_the_window_back_without_a_second_card() {
        let state = Reminders::default();
        state.open.lock().await.push(Reminder { title: "Old".into(), alert: true, ..r("ev\u{0}1\u{0}10", 0) });
        state.snooze("ev\u{0}1\u{0}10", 5).await;
        let at = state.snoozed.lock().await[0].at;
        state.open.lock().await.push(Reminder { title: "Renamed".into(), ..alert("ev\u{0}1\u{0}5", 0) });
        let pass = state.take_due(at, AlertMode::All, false, true).await;
        assert!(pass.alerted);
        let open = state.open_alerts().await;
        assert_eq!(keys(&open), ["ev\u{0}1\u{0}5"]);
        assert_eq!(open[0].title, "Renamed", "a snoozed copy is older than the open card");
        assert!(open[0].url.is_some());
        assert!(state.snoozed.lock().await.is_empty());
    }

    #[tokio::test]
    async fn two_reminders_of_one_event_due_in_one_pass_make_one_card() {
        let state = Reminders::default();
        state.replace(vec![alert("ev\u{0}1\u{0}10", 0), alert("ev\u{0}1\u{0}5", 4 * MIN)]).await;
        state.take_due(4 * MIN, AlertMode::All, false, true).await;
        assert_eq!(open_keys(&state).await, ["ev\u{0}1\u{0}10"]);
    }

    #[tokio::test]
    async fn a_reminder_of_an_event_whose_card_was_closed_opens_a_new_card() {
        let state = Reminders::default();
        state.replace(vec![alert("ev\u{0}1\u{0}10", 0), alert("ev\u{0}1\u{0}alert", 9 * MIN)]).await;
        state.take_due(0, AlertMode::All, false, true).await;
        state.dismiss("ev\u{0}1\u{0}10").await;
        state.take_due(9 * MIN, AlertMode::All, false, true).await;
        assert_eq!(open_keys(&state).await, ["ev\u{0}1\u{0}alert"]);
    }

    #[tokio::test]
    async fn with_notifications_off_a_quiet_windows_drops_the_alert_instead_of_notifying() {
        let state = Reminders::default();
        let marked = Reminder { remind_in_quiet: true, ..alert("marked", 0) };
        state.schedule(vec![alert("call", 0), marked], &[], || false).await;
        let pass = state.take_due(0, AlertMode::All, true, false).await;
        assert!(pass.notifications.is_empty());
        assert_eq!(open_keys(&state).await, ["marked"]);
    }

    #[test]
    fn a_notification_is_silent_while_windows_is_quiet_even_with_the_windows_sound() {
        assert!(!toast_silent(Sound::Windows, false));
        assert!(toast_silent(Sound::Windows, true));
        assert!(toast_silent(Sound::Chime, false));
    }

    #[test]
    fn the_fallback_notification_sounds_only_when_the_notification_would() {
        assert_eq!(fallback_sound(Sound::Windows, false), Some("Default"));
        for sound in crate::sound::tests::ALL {
            for quiet in [false, true] {
                assert_eq!(fallback_sound(sound, quiet).is_some(), !toast_silent(sound, quiet), "{sound:?}, quiet {quiet}");
            }
        }
    }

    #[tokio::test]
    async fn turning_notifications_off_keeps_only_prominent_reminders() {
        let state = Reminders::default();
        state.replace(vec![r("plain", MIN), alert("call", MIN)]).await;
        state.keep_alerts_only(|| true).await;
        assert_eq!(keys(&state.items.lock().await), ["plain", "call"]);
        state.keep_alerts_only(|| false).await;
        assert_eq!(keys(&state.items.lock().await), ["call"]);
    }

    #[tokio::test]
    async fn notifications_switched_while_the_schedule_is_busy_count_as_they_are_when_it_is_free() {
        use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
        let state = Reminders::default();
        let on = AtomicBool::new(true);
        let busy = state.items.lock().await;
        tokio::join!(state.schedule(vec![r("plain", MIN), alert("call", MIN)], &[], || on.load(SeqCst)), async {
            on.store(false, SeqCst);
            drop(busy);
        });
        assert_eq!(keys(&state.items.lock().await), ["call"]);
        state.replace(vec![r("plain", MIN)]).await;
        let busy = state.items.lock().await;
        tokio::join!(state.keep_alerts_only(|| on.load(SeqCst)), async {
            on.store(true, SeqCst);
            drop(busy);
        });
        assert_eq!(keys(&state.items.lock().await), ["plain"]);
    }

    #[tokio::test]
    async fn closing_the_window_closes_every_reminder() {
        let state = Reminders::default();
        state.open.lock().await.extend([alert("a", 0), alert("b", 0)]);
        assert!(!state.dismiss("a").await);
        assert_eq!(open_keys(&state).await, ["b"]);
        state.dismiss_all().await;
        assert!(state.open_alerts().await.is_empty());
    }

    #[tokio::test]
    async fn snoozing_an_unknown_reminder_changes_nothing() {
        let state = Reminders::default();
        state.open.lock().await.push(alert("a", 0));
        assert!(!state.snooze("gone", 5).await);
        assert!(state.snoozed.lock().await.is_empty());
    }

    #[test]
    fn private_mode_hides_the_event_title() {
        let rem = Reminder { title: "Doctor".into(), body: "Clinic".into(), ..r("a", 0) };
        assert_eq!(notification_text(&rem, false), ("Doctor", "Clinic"));
        assert_eq!(notification_text(&rem, true), ("Calm Calendar", ""));
        let with_private = Reminder { private_title: Some("Event".into()), private_body: Some("in 5 min".into()), ..rem };
        assert_eq!(notification_text(&with_private, true), ("Event", "in 5 min"));
    }

    #[tokio::test]
    async fn with_notifications_off_only_prominent_reminders_are_scheduled() {
        let state = Reminders::default();
        state.schedule(vec![r("plain", MIN), alert("call", MIN)], &[], || false).await;
        assert_eq!(keys(&state.items.lock().await), ["call"]);
        state.schedule(vec![r("plain", MIN), alert("call", MIN)], &[], || true).await;
        assert_eq!(keys(&state.items.lock().await), ["plain", "call"]);
    }

    #[tokio::test]
    async fn snooze_is_between_one_minute_and_an_hour() {
        let state = Reminders::default();
        state.open.lock().await.extend([alert("short", 0), alert("long", 0), alert("ok", 0)]);
        let before = now_ms();
        state.snooze("short", 0).await;
        state.snooze("long", 600).await;
        state.snooze("ok", 15).await;
        let after = now_ms();
        let snoozed = state.snoozed.lock().await;
        for (r, minutes) in snoozed.iter().zip([1, 60, 15]) {
            assert!((before + minutes * MIN..=after + minutes * MIN).contains(&r.at), "{} must wait {minutes} min", r.key);
        }
    }

    #[test]
    fn scheduler_sleeps_until_the_next_reminder_but_at_most_a_minute() {
        assert_eq!(sleep_time(Some(10_500), 10_000), Duration::from_millis(500));
        assert_eq!(sleep_time(Some(9_000), 10_000), Duration::ZERO);
        assert_eq!(sleep_time(Some(10 * MIN), 0), MAX_SLEEP);
        assert_eq!(sleep_time(None, 0), MAX_SLEEP);
    }
}
