//! What another window, the tray or a notification asks of the main window while its page is not there: the day to open,
//! the draft to show in the form. The page takes it once it listens. A day asked for long ago must not open after a
//! sign-in, so it is kept a short time; a draft is what the person typed, and stays until it is shown

use serde::Serialize;
use std::sync::Mutex;
use std::time::{Duration, Instant};
use tauri::{Listener, Manager, Runtime};

const ASKED: [&str; 4] = ["open-date", "open-draft", "open-tasks", "open-sign-in"];
const DRAFT: &str = "open-draft";
const KEPT_FOR: Duration = Duration::from_secs(60);

#[derive(Debug, PartialEq, Serialize)]
pub struct Message {
    name: &'static str,
    payload: serde_json::Value,
}

#[derive(Default)]
struct State {
    page_listens: bool,
    messages: Vec<(Message, Instant)>,
}

#[derive(Default)]
pub struct Held(Mutex<State>);

impl Held {
    fn heard(&self, name: &'static str, payload: &str, now: Instant) {
        let mut state = self.0.lock().unwrap();
        if state.page_listens {
            return;
        }
        state.messages.retain(|(m, _)| m.name != name);
        let payload = serde_json::from_str(payload).unwrap_or_default();
        state.messages.push((Message { name, payload }, now));
    }

    pub fn page_gone(&self) {
        self.0.lock().unwrap().page_listens = false;
    }

    /// The page listens from now on
    pub fn take(&self, now: Instant) -> Vec<Message> {
        let mut state = self.0.lock().unwrap();
        state.page_listens = true;
        std::mem::take(&mut state.messages).into_iter().filter(|(m, at)| m.name == DRAFT || now.duration_since(*at) < KEPT_FOR).map(|(m, _)| m).collect()
    }

    /// Signed out of the account, or of all: a draft for its calendar goes
    pub fn forget(&self, account: Option<&str>) {
        self.0.lock().unwrap().messages.retain(|(m, _)| m.name != DRAFT || account.is_some_and(|account| !is_for(&m.payload, account)));
    }
}

/// The calendar of a draft has its account before a zero character (src/shared/api/ref.ts)
fn is_for(draft: &serde_json::Value, account: &str) -> bool {
    let calendar = draft["calendarId"].as_str().unwrap_or_default();
    calendar.split_once('\0').is_none_or(|(of, _)| of.eq_ignore_ascii_case(account))
}

pub fn watch<R: Runtime>(app: &tauri::AppHandle<R>) {
    for name in ASKED {
        let host = app.clone();
        app.listen_any(name, move |event| host.state::<Held>().heard(name, event.payload(), Instant::now()));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tauri::Emitter;

    fn message(name: &'static str, payload: serde_json::Value) -> Message {
        Message { name, payload }
    }

    #[test]
    fn what_the_windows_and_rust_ask_while_the_page_is_not_there_waits_for_it_in_order() {
        let app = tauri::test::mock_app();
        app.manage(Held::default());
        watch(app.handle());
        app.emit_to("main", "open-date", json!({ "date": "2026-12-30" })).unwrap();
        app.emit("open-draft", json!({ "title": "Lunch" })).unwrap();
        app.emit("open-sign-in", ()).unwrap();
        app.emit("theme-changed", ()).unwrap();
        let held = app.state::<Held>();
        assert_eq!(held.take(Instant::now()), [
            message("open-date", json!({ "date": "2026-12-30" })),
            message("open-draft", json!({ "title": "Lunch" })),
            message("open-sign-in", json!(null)),
        ]);
        app.emit("open-draft", json!({ "title": "heard by the page itself" })).unwrap();
        assert_eq!(held.take(Instant::now()), []);
        held.page_gone();
        app.emit("open-tasks", json!({})).unwrap();
        assert_eq!(held.take(Instant::now()), [message("open-tasks", json!({}))]);
    }

    #[test]
    fn only_the_last_request_of_a_kind_is_kept_and_not_for_long() {
        let (held, now) = (Held::default(), Instant::now());
        held.heard("open-draft", r#"{"title":"first"}"#, now);
        held.heard("open-date", r#"{"date":"2026-12-30"}"#, now);
        held.heard("open-draft", r#"{"title":"second"}"#, now + Duration::from_secs(1));
        held.heard("open-tasks", "{}", now + Duration::from_secs(1));
        assert_eq!(held.take(now + KEPT_FOR), [message("open-draft", json!({ "title": "second" })), message("open-tasks", json!({}))]);
    }

    #[test]
    fn a_draft_typed_by_the_person_waits_as_long_as_it_takes() {
        let (held, now) = (Held::default(), Instant::now());
        held.heard("open-draft", r#"{"title":"typed"}"#, now);
        held.heard("open-date", r#"{"date":"2026-12-30"}"#, now);
        assert_eq!(held.take(now + 60 * KEPT_FOR), [message("open-draft", json!({ "title": "typed" }))]);
    }

    #[test]
    fn a_sign_out_forgets_the_draft_of_that_account_alone() {
        let draft = json!({ "calendarId": "work@gmail.com\u{0}primary" });
        for (account, kept) in [(Some("WORK@gmail.com"), false), (Some("me@gmail.com"), true), (None, false)] {
            let held = Held::default();
            held.heard("open-draft", &draft.to_string(), Instant::now());
            held.heard("open-tasks", "{}", Instant::now());
            held.forget(account);
            assert_eq!(held.take(Instant::now()).len(), 1 + usize::from(kept), "{account:?}");
        }
    }
}
