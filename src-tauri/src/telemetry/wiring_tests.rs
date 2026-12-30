use super::fake::FakeApp;
use super::*;
use super::catalog::TASKS_STATE;

fn queued_event(app: &FakeApp, name: &str) -> Event {
    app.stats().state.lock().unwrap().batch().iter().find(|event| event.name == name).unwrap().clone()
}

fn farewell_waiting(app: &FakeApp) -> Vec<String> {
    app.stats().state.lock().unwrap().next_batch(false).iter().map(|event| event.name.clone()).collect()
}

fn saved_state(app: &FakeApp) -> State {
    assert!(app.dir().join("telemetry.json").exists());
    load(app.dir()).unwrap().0
}

#[test]
fn a_run_starts_with_its_own_switch_notice_language_and_launch() {
    let mut state = State::new().unwrap();
    state.not_told();
    let (mailbox, _worker) = mpsc::channel(MAILBOX);
    let start = Start {
        state,
        dir: None,
        sends: true,
        at_sign_in: true,
        switch_on: false,
        lang: "be",
        http: None,
        version: "1.2.3".to_owned(),
        os: "10.0.26100".to_owned(),
        pkg: "installer",
    };
    let telemetry = Telemetry::new(start, mailbox);
    assert!(!telemetry.switch_on.load(Ordering::Relaxed));
    assert_eq!(telemetry.terms_seen.load(Ordering::Relaxed), NEVER_TOLD);
    assert_eq!(*telemetry.lang.lock().unwrap(), "be");
    assert_eq!(*telemetry.launch.lock().unwrap(), Some("startup"));
}

#[test]
fn a_fact_joins_the_queue_in_the_app_language_and_is_written_to_the_file() {
    let app = FakeApp::new("fact");
    record(&app, Fact::SignInOk);
    assert!(app.queued().is_empty());
    app.work();
    assert_eq!(app.queued(), ["sign_in_ok"]);
    assert_eq!(app.saved(), ["sign_in_ok"]);
    assert_eq!(queued_event(&app, "sign_in_ok").lang, "uk");
    assert_eq!(*app.stats().lang.lock().unwrap(), "uk");
    assert!(!app.asked_to_send());
}

#[test]
fn nothing_is_counted_while_the_switch_is_off_or_the_owner_was_not_told() {
    let app = FakeApp::new("switch-off");
    app.stats().switch_on.store(false, Ordering::Relaxed);
    record(&app, Fact::SignInOk);
    assert!(!app.posted());
    app.stats().switch_on.store(true, Ordering::Relaxed);
    app.stats().terms_seen.store(NEVER_TOLD, Ordering::Relaxed);
    record(&app, Fact::SignInOk);
    assert!(!app.posted());
}

#[test]
fn a_fact_posted_before_the_switch_went_off_is_not_queued() {
    let app = FakeApp::new("off-meanwhile");
    record(&app, Fact::SignInOk);
    app.stats().switch_on.store(false, Ordering::Relaxed);
    app.work();
    assert!(app.queued().is_empty());
    assert!(app.saved().is_empty());
}

#[test]
fn the_first_launch_is_sent_at_once_and_other_events_wait() {
    let app = FakeApp::new("first-launch");
    record_from_interface(&app, "event_created", &[("via", "form")]);
    app.work();
    assert!(!app.asked_to_send());
    record_from_interface(&app, "first_launch", &[]);
    app.work();
    assert_eq!(app.queued(), ["event_created", "first_launch"]);
    assert!(app.asked_to_send());
}

#[test]
fn a_window_names_neither_an_error_nor_a_crash() {
    let app = FakeApp::new("interface");
    for name in ["error", "panic", "window_error", "stats_off"] {
        record_from_interface(&app, name, &[]);
    }
    assert!(!app.posted());
}

#[test]
fn a_failure_is_queued_once_with_its_operation_and_a_repeat_raises_its_count() {
    let app = FakeApp::new("failure");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    app.work();
    let error = queued_event(&app, "error");
    assert_eq!(error.props["op"], "settings_save");
    assert_eq!(error.props["count"], "1");
    assert_eq!(app.saved(), ["error"]);
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    app.work();
    assert_eq!(app.queued(), ["error"]);
    assert_eq!(queued_event(&app, "error").props["count"], "2");
    let written_count = || saved_state(&app).batch()[0].props["count"].clone();
    let deadline = std::time::Instant::now() + SAVE_DELAY * 3;
    while written_count() != "2" && std::time::Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(100));
    }
    assert_eq!(written_count(), "2");
}

#[test]
fn a_count_raised_just_before_the_app_quits_is_written_when_it_quits() {
    let app = FakeApp::new("quit");
    save_within(&app, Duration::ZERO);
    assert!(!app.dir().join("telemetry.json").exists());
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    app.work();
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    app.work();
    assert_eq!(saved_state(&app).batch()[0].props["count"], "1");
    save_within(&app, Duration::ZERO);
    assert_eq!(saved_state(&app).batch()[0].props["count"], "2");
}

#[test]
fn quitting_waits_for_the_worker_to_take_what_was_posted_before() {
    let app = FakeApp::new("quit-posted");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    let worker = app.clone();
    let working = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        worker.work();
    });
    save_waiting(&app);
    assert_eq!(app.saved(), ["error"]);
    working.join().unwrap();
}

#[test]
fn quitting_waits_for_a_worker_that_does_not_answer_only_so_long() {
    let app = FakeApp::new("quit-stuck");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    let started = std::time::Instant::now();
    save_within(&app, Duration::from_millis(200));
    assert!(started.elapsed() >= Duration::from_millis(200));
    assert!(started.elapsed() < Duration::from_secs(2));
    assert!(app.saved().is_empty());
}

fn a_raised_count_waiting_to_be_written(app: &FakeApp) {
    for _ in 0..2 {
        record(app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
        app.work();
    }
    assert_eq!(saved_state(app).batch()[0].props["count"], "1");
}

/// The worker would be waited for far longer than the slowest disk takes to write the queue
fn quits_at_once_writing_the_raised_count(app: &FakeApp) {
    let started = std::time::Instant::now();
    save_within(app, Duration::from_secs(20));
    assert!(started.elapsed() < Duration::from_secs(10));
    assert_eq!(saved_state(app).batch()[0].props["count"], "2");
}

#[test]
fn quitting_after_the_worker_stopped_does_not_wait_for_it() {
    let app = FakeApp::new("quit-closed");
    a_raised_count_waiting_to_be_written(&app);
    app.close_worker();
    quits_at_once_writing_the_raised_count(&app);
}

#[test]
fn quitting_with_a_full_mailbox_does_not_wait_for_the_worker() {
    let app = FakeApp::new("quit-full");
    a_raised_count_waiting_to_be_written(&app);
    while app.stats().mailbox.capacity() > 0 {
        record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    }
    quits_at_once_writing_the_raised_count(&app);
}

fn send_answered(app: &FakeApp, answer: fn() -> Option<Outcome>, on_the_way: impl FnMut()) -> (bool, usize) {
    send_at(app, now_ms, answer, on_the_way)
}

fn send_at(app: &FakeApp, clock: fn() -> i64, answer: fn() -> Option<Outcome>, mut on_the_way: impl FnMut()) -> (bool, usize) {
    let mut posts = 0;
    let all_sent = tauri::async_runtime::block_on(send_queue(app.stats(), clock, |_| {
        posts += 1;
        on_the_way();
        std::future::ready(answer())
    }));
    (all_sent, posts)
}

fn send_all(app: &FakeApp, on_the_way: impl FnMut()) -> (bool, usize) {
    send_answered(app, || Some(Outcome::Done), on_the_way)
}

#[test]
fn a_batch_the_server_did_not_take_stays_and_the_next_send_comes_sooner() {
    let app = FakeApp::new("retry");
    record(&app, Fact::SignInOk);
    app.work();
    assert_eq!(send_answered(&app, || Some(Outcome::Retry), || {}), (false, 1));
    assert_eq!(app.queued(), ["sign_in_ok"]);
}

#[test]
fn a_build_that_cannot_sign_keeps_the_queue_without_retrying_sooner() {
    let app = FakeApp::new("not-sent");
    record(&app, Fact::SignInOk);
    app.work();
    assert_eq!(send_answered(&app, || None, || {}), (true, 1));
    assert_eq!(app.queued(), ["sign_in_ok"]);
}

#[test]
fn a_long_queue_leaves_in_several_batches_in_one_send() {
    let app = FakeApp::new("batches");
    for _ in 0..60 {
        record(&app, Fact::SignInOk);
    }
    app.work();
    assert_eq!(send_all(&app, || {}), (true, 2));
    assert!(app.queued().is_empty());
}

#[test]
fn a_count_raised_while_its_batch_is_on_the_way_waits_and_the_send_goes_on() {
    let app = FakeApp::new("raised-on-the-way");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    for _ in 0..60 {
        record(&app, Fact::SignInOk);
    }
    app.work();
    let mut raised = false;
    let (all_sent, posts) = send_all(&app, || {
        if !std::mem::replace(&mut raised, true) {
            record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
            app.work();
        }
    });
    assert_eq!((all_sent, posts), (true, 2));
    assert!(app.queued().is_empty());
}

#[test]
fn the_wait_before_a_count_goes_again_starts_when_the_send_took_its_event() {
    const HOUR_MS: i64 = 60 * 60 * 1000;
    let app = FakeApp::new("sent-when");
    let at = 1_728_000_000_000 + HOUR_MS;
    let crash = |at| new_event(&app, app.stats(), "panic", clean("panic", &[("place", "src/sync.rs:214"), ("count", "1")]).unwrap(), at);
    app.stats().state.lock().unwrap().counted(crash(at));
    send_at(&app, || 1_728_000_000_000 + 5 * 60 * 60 * 1000, || Some(Outcome::Done), || {});
    assert!(!app.stats().state.lock().unwrap().counted(crash(at + 4 * HOUR_MS + 60_000)));
    assert!(app.queued().is_empty());
    let send_clock = 1_728_000_000_000 + 5 * HOUR_MS;
    assert!(!app.stats().state.lock().unwrap().release_waiting(send_clock + 3 * HOUR_MS - 1));
    assert!(app.stats().state.lock().unwrap().release_waiting(send_clock + 3 * HOUR_MS));
    assert_eq!(app.queued(), ["panic"]);
}

#[test]
fn a_window_error_is_counted() {
    let app = FakeApp::new("window-error");
    record(&app, Fact::WindowFailed { window: "main", kind: "TypeError", frames: "index-B1a2.js:1:2" });
    app.work();
    assert_eq!(queued_event(&app, "window_error").props["window"], "main");
    assert_eq!(app.saved(), ["window_error"]);
}

#[test]
fn a_wake_puts_a_count_that_waited_long_enough_in_the_queue_and_writes_it() {
    let app = FakeApp::new("waiting-count");
    let at = 1_728_000_000_000;
    {
        let mut state = app.stats().state.lock().unwrap();
        state.starts_day(at);
        let crash = || new_event(&app, app.stats(), "panic", clean("panic", &[("place", "src/sync.rs:214"), ("count", "1")]).unwrap(), at);
        state.counted(crash());
        let batch = state.batch().to_vec();
        state.sent(&batch, at);
        state.counted(crash());
    }
    handle(&app, Message { at: at + 3 * 60 * 60 * 1000, counted: Counted::StartOfDay });
    assert_eq!(app.queued(), ["panic"]);
    assert_eq!(app.saved(), ["panic"]);
    assert!(app.asked_to_send());
}

#[test]
fn a_wake_that_waited_for_the_switch_going_off_leaves_the_day_untouched() {
    let app = FakeApp::new("wake-while-off");
    let at = 1_728_000_000_000;
    let started = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let mut state = app.stats().state.lock().unwrap();
        let wake = scope.spawn(|| {
            started.wait();
            handle(&app, Message { at, counted: Counted::StartOfDay });
        });
        started.wait();
        std::thread::sleep(Duration::from_millis(200));
        app.stats().switch_on.store(false, Ordering::Relaxed);
        state.turned_off(None);
        drop(state);
        wake.join().unwrap();
    });
    assert!(app.stats().state.lock().unwrap().starts_day(at));
}

#[test]
fn a_failure_that_waited_for_the_switch_going_off_is_not_queued() {
    let app = FakeApp::new("failure-while-off");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    let started = std::sync::Barrier::new(2);
    std::thread::scope(|scope| {
        let mut state = app.stats().state.lock().unwrap();
        let worker = scope.spawn(|| {
            started.wait();
            app.work();
        });
        started.wait();
        std::thread::sleep(Duration::from_millis(200));
        app.stats().switch_on.store(false, Ordering::Relaxed);
        state.turned_off(None);
        drop(state);
        worker.join().unwrap();
    });
    assert!(app.queued().is_empty());
}

#[test]
fn the_first_wake_of_a_day_counts_a_start_and_the_shown_widget_once() {
    let app = FakeApp::new("start-of-day");
    app.show_widget();
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert_eq!(app.queued(), ["app_started", "widget_on"]);
    assert_eq!(app.saved(), ["app_started", "widget_on"]);
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert_eq!(app.queued(), ["app_started", "widget_on"]);
}

const DAY: i64 = 24 * 60 * 60 * 1000;
const DARK_CALM: [(&str, &str); 5] = [("style", "calm"), ("palette", "violet"), ("theme", "dark"), ("sounds", "on"), ("widget", "compact")];
const LIGHT_PAPER: [(&str, &str); 5] = [("style", "paper"), ("palette", "yellow"), ("theme", "light"), ("sounds", "off"), ("widget", "full")];

fn look_told(app: &FakeApp, look: &[(&str, &str)], at: i64) {
    remember_look(app.stats(), look);
    handle(app, Message { at, counted: event_of(LOOK, look) });
}

fn looks_queued(app: &FakeApp) -> Vec<Props> {
    app.stats().state.lock().unwrap().batch().iter().filter(|event| event.name == LOOK).map(|event| event.props.clone()).collect()
}

fn props_of(look: &[(&str, &str)]) -> Props {
    look.iter().map(|(key, value)| ((*key).to_owned(), (*value).to_owned())).collect()
}

#[test]
fn the_look_the_window_tells_goes_once_a_utc_day_as_last_told_before_it_leaves() {
    let app = FakeApp::new("look-once-a-day");
    let today = now_ms();
    look_told(&app, &DARK_CALM, today);
    look_told(&app, &LIGHT_PAPER, today + 1);
    assert_eq!(looks_queued(&app), [props_of(&LIGHT_PAPER)]);
    assert_eq!(app.saved(), [LOOK]);
    assert_eq!(saved_state(&app).batch()[0].props, props_of(&LIGHT_PAPER));
}

#[test]
fn a_look_told_while_its_batch_is_on_the_way_keeps_its_time_so_the_rest_of_the_batch_leaves() {
    let app = FakeApp::new("look-on-the-way");
    let today = now_ms();
    look_told(&app, &DARK_CALM, today);
    handle(&app, Message { at: today + 1, counted: Counted::StartOfDay });
    let batch = app.stats().state.lock().unwrap().batch().to_vec();
    assert!(batch.iter().any(|event| event.name == "app_started"));
    look_told(&app, &LIGHT_PAPER, today + 2);
    app.stats().state.lock().unwrap().sent(&batch, today + 3);
    let left: Vec<_> = app.stats().state.lock().unwrap().batch().iter().map(|event| (event.name.clone(), event.at, event.props.clone())).collect();
    assert_eq!(left, [(LOOK.to_owned(), today, props_of(&LIGHT_PAPER))]);
}

#[test]
fn a_look_told_after_the_day_s_look_left_waits_for_the_next_day() {
    let app = FakeApp::new("look-after-sent");
    let today = now_ms();
    look_told(&app, &DARK_CALM, today);
    {
        let mut state = app.stats().state.lock().unwrap();
        let batch = state.batch().to_vec();
        state.sent(&batch, today);
    }
    look_told(&app, &LIGHT_PAPER, today + 1);
    assert_eq!(looks_queued(&app), Vec::<Props>::new());
    handle(&app, Message { at: today + DAY, counted: Counted::StartOfDay });
    assert_eq!(looks_queued(&app), [props_of(&LIGHT_PAPER)]);
}

#[test]
fn a_new_day_of_a_long_run_sends_the_look_the_window_told_last() {
    let app = FakeApp::new("look-next-day");
    let today = now_ms();
    look_told(&app, &DARK_CALM, today);
    look_told(&app, &LIGHT_PAPER, today);
    handle(&app, Message { at: today + DAY, counted: Counted::StartOfDay });
    handle(&app, Message { at: today + 2 * DAY, counted: Counted::StartOfDay });
    assert_eq!(looks_queued(&app), [props_of(&LIGHT_PAPER), props_of(&LIGHT_PAPER), props_of(&LIGHT_PAPER)]);
}

#[test]
fn a_day_that_starts_before_the_window_tells_the_look_sends_it_when_told_and_a_new_look_replaces_only_it() {
    let app = FakeApp::new("look-after-start");
    let today = now_ms();
    handle(&app, Message { at: today, counted: Counted::StartOfDay });
    assert_eq!(app.queued(), ["app_started"]);
    look_told(&app, &DARK_CALM, today);
    assert_eq!(app.queued(), ["app_started", LOOK]);
    look_told(&app, &LIGHT_PAPER, today + 1);
    assert_eq!(app.queued(), ["app_started", LOOK]);
    assert_eq!(looks_queued(&app), [props_of(&LIGHT_PAPER)]);
}

fn tasks_queued(app: &FakeApp) -> Vec<Props> {
    app.stats().state.lock().unwrap().batch().iter().filter(|event| event.name == TASKS_STATE).map(|event| event.props.clone()).collect()
}

#[test]
fn the_tasks_of_the_day_go_once_a_utc_day_as_last_told_before_they_leave_and_not_again_after() {
    let app = FakeApp::new("tasks-once-a-day");
    let today = now_ms();
    let none = [("open", "none"), ("panel", "calendars")];
    let some = [("open", "1-9"), ("panel", "tasks")];
    handle(&app, Message { at: today, counted: event_of(TASKS_STATE, &none) });
    handle(&app, Message { at: today + 1, counted: event_of(TASKS_STATE, &some) });
    assert_eq!(tasks_queued(&app), [props_of(&some)]);
    {
        let mut state = app.stats().state.lock().unwrap();
        let batch = state.batch().to_vec();
        state.sent(&batch, today + 2);
    }
    handle(&app, Message { at: today + 3, counted: event_of(TASKS_STATE, &none) });
    assert_eq!(tasks_queued(&app), Vec::<Props>::new());
    handle(&app, Message { at: today + DAY, counted: Counted::StartOfDay });
    assert_eq!(tasks_queued(&app), Vec::<Props>::new());
}

#[test]
fn a_look_off_the_list_is_neither_sent_nor_kept_for_the_next_day() {
    let app = FakeApp::new("look-off-list");
    let today = now_ms();
    look_told(&app, &DARK_CALM, today);
    let mut neon = LIGHT_PAPER;
    neon[0].1 = "neon";
    look_told(&app, &neon, today + DAY);
    assert_eq!(looks_queued(&app), [props_of(&DARK_CALM)]);
    handle(&app, Message { at: today + DAY, counted: Counted::StartOfDay });
    assert_eq!(looks_queued(&app), [props_of(&DARK_CALM), props_of(&DARK_CALM)]);
}

#[test]
fn a_look_told_while_statistics_are_off_goes_on_the_first_day_they_are_on() {
    let app = FakeApp::new("look-while-off");
    app.stats().switch_on.store(false, Ordering::Relaxed);
    record_from_interface(&app, LOOK, &DARK_CALM);
    app.work();
    assert!(looks_queued(&app).is_empty());
    set_enabled(&app, true, "settings").unwrap();
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert_eq!(looks_queued(&app), [props_of(&DARK_CALM)]);
}

#[test]
fn a_look_told_before_the_notice_is_answered_goes_once_it_is() {
    let app = FakeApp::new("look-before-notice");
    app.not_told();
    record_from_interface(&app, LOOK, &DARK_CALM);
    app.work();
    assert!(looks_queued(&app).is_empty());
    notice_answered(&app);
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert_eq!(looks_queued(&app), [props_of(&DARK_CALM)]);
}

#[test]
fn the_start_of_a_day_is_sent_at_once_and_a_later_wake_waits() {
    let app = FakeApp::new("start-sent-at-once");
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert!(app.asked_to_send());
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert!(!app.asked_to_send());
}

#[test]
fn a_start_by_hand_with_autostart_off_says_so() {
    let app = FakeApp::new("start-by-hand");
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    let props = queued_event(&app, "app_started").props;
    assert_eq!((props["autostart"].as_str(), props["launch"].as_str()), ("off", "manual"));
}

#[test]
fn a_start_by_windows_at_sign_in_with_autostart_on_says_so() {
    let app = FakeApp::started_at_sign_in("start-at-sign-in");
    app.turn_autostart_on();
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    let props = queued_event(&app, "app_started").props;
    assert_eq!((props["autostart"].as_str(), props["launch"].as_str()), ("on", "startup"));
}

#[test]
fn a_run_says_how_it_was_launched_only_on_the_day_it_started() {
    let app = FakeApp::started_at_sign_in("launch-once");
    let today = now_ms();
    handle(&app, Message { at: today, counted: Counted::StartOfDay });
    handle(&app, Message { at: today + 24 * 60 * 60 * 1000, counted: Counted::StartOfDay });
    let starts: Vec<Props> = app.stats().state.lock().unwrap().batch().iter().map(|event| event.props.clone()).collect();
    assert_eq!(starts.len(), 2);
    assert_eq!(starts[0].get("launch").map(String::as_str), Some("startup"));
    assert_eq!(starts[1].get("launch"), None);
    assert_eq!(starts[1]["autostart"], "off");
}

#[test]
fn a_run_keeps_how_it_was_launched_until_statistics_are_allowed() {
    let app = FakeApp::started_at_sign_in("launch-kept");
    let today = now_ms();
    app.stats().switch_on.store(false, Ordering::Relaxed);
    handle(&app, Message { at: today, counted: Counted::StartOfDay });
    app.stats().switch_on.store(true, Ordering::Relaxed);
    handle(&app, Message { at: today, counted: Counted::StartOfDay });
    assert_eq!(queued_event(&app, "app_started").props.get("launch").map(String::as_str), Some("startup"));
}

#[test]
fn a_run_that_starts_on_a_day_already_counted_tells_no_launch_later() {
    let app = FakeApp::new("launch-day-counted");
    let today = now_ms();
    app.stats().state.lock().unwrap().starts_day(today);
    handle(&app, Message { at: today, counted: Counted::StartOfDay });
    handle(&app, Message { at: today + 24 * 60 * 60 * 1000, counted: Counted::StartOfDay });
    assert_eq!(queued_event(&app, "app_started").props.get("launch"), None);
}

#[test]
fn the_first_focus_of_the_main_window_in_a_day_is_queued_as_its_opening() {
    let app = FakeApp::new("window-opened");
    crate::desktop::main_focused(&app);
    crate::desktop::main_focused(&app);
    app.work();
    assert_eq!(app.queued(), ["window_opened"]);
    assert_eq!(app.saved(), ["window_opened"]);
    assert_eq!(queued_event(&app, "window_opened").props, Props::new());
}

#[test]
fn a_window_opened_while_counting_went_off_leaves_the_day_to_a_later_opening() {
    let app = FakeApp::new("window-opened-off");
    crate::desktop::main_focused(&app);
    app.stats().switch_on.store(false, Ordering::Relaxed);
    app.work();
    app.stats().switch_on.store(true, Ordering::Relaxed);
    crate::desktop::main_focused(&app);
    app.work();
    assert_eq!(app.queued(), ["window_opened"]);
}

#[test]
fn showing_the_main_window_opens_the_day_asked_for_and_leaves_the_count_to_its_focus() {
    let app = FakeApp::new("show-main");
    crate::desktop::show_main(&app, Some("2026-11-05".into()));
    crate::desktop::show_main(&app, None);
    app.work();
    assert_eq!(app.shown_days(), [Some("2026-11-05".into()), None]);
    assert!(app.queued().is_empty());
}

#[test]
fn a_start_at_sign_in_keeps_the_main_window_hidden() {
    let hidden = FakeApp::started_at_sign_in("start-hidden");
    crate::desktop::show_at_start(&hidden, true);
    assert!(hidden.shown_days().is_empty());

    let by_hand = FakeApp::new("start-shown");
    crate::desktop::show_at_start(&by_hand, false);
    assert_eq!(by_hand.shown_days(), [None]);
}

#[cfg(windows)]
#[test]
fn every_click_on_a_reminder_notification_is_queued_and_opens_the_day_of_its_event() {
    let app = FakeApp::new("notification-clicked");
    let reminder = |day: Option<&str>| -> crate::reminders::Reminder {
        serde_json::from_value(serde_json::json!({ "key": "k", "title": "Dentist", "body": "", "at": 0, "day": day })).unwrap()
    };
    let dentist = crate::reminders::opener(app.clone(), &reminder(Some("2026-11-05")));
    let without_day = crate::reminders::opener(app.clone(), &reminder(None));
    dentist();
    without_day();
    dentist();
    app.work();
    assert_eq!(app.shown_days(), [Some("2026-11-05".into()), None, Some("2026-11-05".into())]);
    assert_eq!(app.queued(), ["notification_clicked", "notification_clicked", "notification_clicked"]);
    assert_eq!(queued_event(&app, "notification_clicked").props["action"], "open");
}

#[test]
fn a_start_handed_over_with_a_wrong_link_does_nothing() {
    let app = FakeApp::new("link-refused");
    for args in crate::link::tests::refused() {
        assert!(!crate::link::handed_over(&app, &args, || panic!("a waiting quit was called off")));
    }
    app.work();
    assert!(app.shown_days().is_empty());
    assert!(app.queued().is_empty());
}

#[test]
fn a_start_handed_over_with_a_day_counts_as_a_click_on_a_notification_and_any_other_only_shows_the_window() {
    let app = FakeApp::new("link-opened");
    let mut called_off = 0;
    for args in [&["calmcalendar:open?day=2026-11-05"], &["--hidden"]] {
        assert!(crate::link::handed_over(&app, &crate::link::tests::started_with(args), || called_off += 1));
    }
    assert_eq!(called_off, 2);
    app.work();
    assert_eq!(app.shown_days(), [Some("2026-11-05".into()), None]);
    assert_eq!(app.queued(), ["notification_clicked"]);
}

#[test]
fn the_first_load_of_the_calendar_is_queued_once_whatever_the_window_says() {
    let app = FakeApp::new("calendar-loaded");
    record_from_interface(&app, "calendar_loaded", &[]);
    app.work();
    record_from_interface(&app, "calendar_loaded", &[]);
    app.work();
    assert_eq!(app.queued(), ["calendar_loaded"]);
    assert_eq!(app.saved(), ["calendar_loaded"]);
    assert!(!app.asked_to_send());
}

#[test]
fn a_hidden_widget_is_not_counted_at_the_start_of_a_day() {
    let app = FakeApp::new("start-no-widget");
    send_to_worker(app.stats(), Counted::StartOfDay);
    app.work();
    assert_eq!(app.queued(), ["app_started"]);
}

#[test]
fn the_panics_of_the_last_run_join_the_queue() {
    let app = FakeApp::new("last-run");
    let crash = event_in(app.stats(), "en", "panic", clean("panic", &[("place", "src/lib.rs:1"), ("count", "1")]).unwrap(), now_ms());
    write_crash(app.dir(), crash).unwrap();
    post(&app.stats().mailbox, Message { at: now_ms(), counted: Counted::LastRun });
    app.work();
    assert_eq!(app.queued(), ["panic"]);
    assert_eq!(app.saved(), ["panic"]);
    assert!(take_crashes(app.dir()).is_empty());
}

#[test]
fn the_panics_of_the_last_run_are_dropped_while_the_switch_is_off() {
    let app = FakeApp::new("last-run-off");
    let crash = event_in(app.stats(), "en", "panic", clean("panic", &[("place", "src/lib.rs:1"), ("count", "1")]).unwrap(), now_ms());
    write_crash(app.dir(), crash).unwrap();
    app.stats().switch_on.store(false, Ordering::Relaxed);
    post(&app.stats().mailbox, Message { at: now_ms(), counted: Counted::LastRun });
    app.work();
    assert!(app.queued().is_empty());
    assert!(take_crashes(app.dir()).is_empty());
}

#[test]
fn turning_statistics_off_saves_the_switch_and_sends_the_farewell_at_once() {
    let app = FakeApp::new("turn-off");
    record(&app, Fact::SignInOk);
    app.work();
    set_enabled(&app, false, "settings").unwrap();
    assert_eq!(app.switch_saved(), Some(false));
    assert!(!app.stats().switch_on.load(Ordering::Relaxed));
    assert_eq!(farewell_waiting(&app), ["stats_off"]);
    assert_eq!(saved_state(&app).next_batch(false).len(), 1);
    assert_eq!(app.stats().state.lock().unwrap().next_batch(false)[0].props["where"], "settings");
    assert!(app.queued().is_empty());
    assert!(app.asked_to_send());
}

/// An install that updated from a version without statistics has sent nothing yet: turning them off on the notice
/// sends one event, the farewell, as the notice says
#[test]
fn turning_statistics_off_on_the_notice_after_an_update_sends_the_farewell_alone() {
    let app = FakeApp::new("turn-off-on-notice");
    app.not_told();
    record(&app, Fact::SignInOk);
    app.work();
    set_enabled(&app, false, "notice").unwrap();
    assert!(app.queued().is_empty());
    assert_eq!(farewell_waiting(&app), ["stats_off"]);
    assert_eq!(app.stats().state.lock().unwrap().next_batch(false)[0].props["where"], "notice");
    assert!(app.asked_to_send());
}

#[test]
fn turning_statistics_on_answers_the_notice_and_starts_the_day_at_once_without_a_farewell() {
    let app = FakeApp::new("turn-on");
    app.stats().switch_on.store(false, Ordering::Relaxed);
    app.not_told();
    set_enabled(&app, true, "notice").unwrap();
    assert_eq!(app.switch_saved(), Some(true));
    assert!(app.stats().switch_on.load(Ordering::Relaxed));
    assert!(!notice_pending(&app));
    assert_eq!(saved_state(&app).terms_seen(), TERMS);
    assert!(farewell_waiting(&app).is_empty());
    assert!(app.asked_to_send());
}

#[test]
fn turning_statistics_on_again_takes_back_the_farewell_not_sent_yet() {
    let app = FakeApp::new("turn-on-again");
    set_enabled(&app, false, "settings").unwrap();
    assert!(app.asked_to_send());
    set_enabled(&app, true, "settings").unwrap();
    assert!(farewell_waiting(&app).is_empty());
    assert!(saved_state(&app).next_batch(false).is_empty());
}

#[test]
fn statistics_that_could_not_be_saved_off_stop_until_the_app_quits_and_keep_the_queue_for_the_next_start() {
    let app = FakeApp::new("switch-refused");
    record(&app, Fact::SignInOk);
    app.work();
    app.refuse_switch(true);
    assert!(set_enabled(&app, false, "notice").is_err());
    assert!(!app.stats().switch_on.load(Ordering::Relaxed));
    assert!(farewell_waiting(&app).is_empty());
    assert!(!app.posted());
    assert!(!app.asked_to_send());
    record(&app, Fact::SignInOk);
    assert!(!app.posted());
    assert_eq!(send_all(&app, || {}), (true, 0));
    assert_eq!(app.queued(), ["sign_in_ok"]);
    assert_eq!(app.saved(), ["sign_in_ok"]);
}

#[test]
fn statistics_turned_off_once_more_after_a_save_that_failed_send_the_farewell() {
    let app = FakeApp::new("switch-refused-then-saved");
    app.refuse_switch(true);
    assert!(set_enabled(&app, false, "settings").is_err());
    app.refuse_switch(false);
    set_enabled(&app, false, "settings").unwrap();
    assert_eq!(farewell_waiting(&app), ["stats_off"]);
    send_all(&app, || {});
    set_enabled(&app, false, "settings").unwrap();
    assert!(farewell_waiting(&app).is_empty());
}

#[test]
fn statistics_turned_on_after_a_save_that_failed_send_one_farewell_when_turned_off_again() {
    let app = FakeApp::new("switch-refused-then-on");
    app.refuse_switch(true);
    assert!(set_enabled(&app, false, "settings").is_err());
    app.refuse_switch(false);
    set_enabled(&app, true, "settings").unwrap();
    set_enabled(&app, false, "settings").unwrap();
    send_all(&app, || {});
    set_enabled(&app, false, "sign_in").unwrap();
    assert!(farewell_waiting(&app).is_empty());
}

#[test]
fn statistics_that_could_not_be_saved_on_stay_off() {
    let app = FakeApp::new("switch-on-refused");
    app.stats().switch_on.store(false, Ordering::Relaxed);
    app.refuse_switch(true);
    assert!(set_enabled(&app, true, "settings").is_err());
    assert!(!app.stats().switch_on.load(Ordering::Relaxed));
    assert!(!app.asked_to_send());
}

#[test]
fn a_failure_or_a_window_error_posted_before_the_switch_went_off_is_not_queued() {
    let app = FakeApp::new("failure-off-meanwhile");
    record(&app, Fact::Failed(Op::SettingsSave, &Error::Timeout));
    record(&app, Fact::WindowFailed { window: "main", kind: "TypeError", frames: "index-B1a2.js:1:2" });
    app.stats().switch_on.store(false, Ordering::Relaxed);
    app.work();
    assert!(app.queued().is_empty());
    assert!(app.saved().is_empty());
}

#[test]
fn the_notice_waits_for_an_answer_only_in_a_build_that_sends() {
    let app = FakeApp::new("notice");
    app.not_told();
    assert!(notice_pending(&app));
    assert!(!app.asked_to_send());
    notice_answered(&app);
    assert!(!notice_pending(&app));
    assert_eq!(saved_state(&app).terms_seen(), TERMS);
    assert!(app.asked_to_send());
    let development = FakeApp::development("notice-development");
    development.not_told();
    assert!(!notice_pending(&development));
}

#[test]
fn nothing_is_counted_in_a_build_that_does_not_send() {
    let app = FakeApp::development("development");
    record(&app, Fact::SignInOk);
    assert!(!app.posted());
    set_enabled(&app, false, "settings").unwrap();
    assert!(farewell_waiting(&app).is_empty());
}

#[test]
fn a_stopped_worker_is_noted_once() {
    crate::test_log::capture();
    let stopped = || crate::test_log::logged_here("statistics: the worker has stopped");
    let app = FakeApp::new("worker-gone");
    record(&app, Fact::SignInOk);
    assert!(stopped().is_empty());
    app.close_worker();
    for _ in 0..3 {
        record(&app, Fact::SignInOk);
    }
    assert!(app.stats().worker_gone.load(Ordering::Relaxed));
    assert_eq!(stopped().len(), 1);
    assert_eq!(stopped()[0].0, log::Level::Warn);
}

#[test]
fn the_queue_is_written_even_after_its_folder_was_removed() {
    let app = FakeApp::new("folder-removed");
    std::fs::remove_dir_all(app.dir()).unwrap();
    record(&app, Fact::SignInOk);
    app.work();
    assert_eq!(app.saved(), ["sign_in_ok"]);
}
