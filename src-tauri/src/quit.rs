//! Quit in the tray menu. A change of an event may wait in its page for the answer to the one before it, and would be
//! lost with the app: the windows and the tray icon go at once, and the pages get a short time to send what waits.
//! Not for the end of a Windows session or an installer (session_end.rs): those do not wait.

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use tokio::sync::Notify;

/// A network that does not answer, or a page that does not, keeps the app no longer than this
const SEND_LIMIT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub struct Quit {
    /// the windows that have not said yet that nothing waits in them; none: the app is not quitting
    unanswered: Mutex<Option<HashSet<String>>>,
    changed: Notify,
}

impl Quit {
    /// false: the app is quitting already
    fn begin(&self, windows: impl Iterator<Item = String>) -> bool {
        let mut unanswered = self.unanswered.lock().unwrap();
        let begins = unanswered.is_none();
        if begins {
            *unanswered = Some(windows.collect());
        }
        begins
    }

    fn answered(&self, window: &str) {
        if let Some(unanswered) = self.unanswered.lock().unwrap().as_mut() {
            unanswered.remove(window);
            self.changed.notify_one();
        }
    }

    /// true: the app was quitting and stays
    fn call_off(&self) -> bool {
        let was_quitting = self.unanswered.lock().unwrap().take().is_some();
        self.changed.notify_one();
        was_quitting
    }

    /// Once every window has answered or the time is up. false: called off meanwhile
    async fn may_go(&self, limit: Duration) -> bool {
        let settled = || self.unanswered.lock().unwrap().as_ref().is_none_or(HashSet::is_empty);
        let all_answered = async {
            while !settled() {
                self.changed.notified().await;
            }
        };
        if tokio::time::timeout(limit, all_answered).await.is_err() {
            log::warn!("quit: not every window sent its changes in time");
        }
        self.unanswered.lock().unwrap().is_some()
    }
}

pub fn leave(app: &AppHandle) {
    let windows = app.webview_windows();
    if !app.state::<Quit>().begin(windows.keys().cloned()) {
        return;
    }
    for window in windows.values() {
        let _ = window.hide();
    }
    crate::desktop::show_tray(app, false);
    let _ = app.emit("quit-asked", ());
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if app.state::<Quit>().may_go(SEND_LIMIT).await {
            app.exit(0);
        }
    });
}

/// The app was started again while it was still sending: this run goes on instead
pub fn call_off(app: &AppHandle) {
    if app.state::<Quit>().call_off() {
        crate::desktop::show_tray(app, true);
        crate::desktop::apply_widget(app, crate::config::load_widget(app));
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            if !app.state::<crate::reminders::Reminders>().open_alerts().await.is_empty() {
                crate::desktop::show_alert(&app);
            }
        });
    }
}

/// Every change of this window has reached Google or failed
#[tauri::command]
pub fn quit_ready(window: WebviewWindow, quit: tauri::State<'_, Quit>) {
    quit.answered(window.label());
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(60);
    const SHORT: Duration = Duration::from_millis(50);

    fn quitting(windows: &[&str]) -> Quit {
        let quit = Quit::default();
        assert!(quit.begin(windows.iter().map(ToString::to_string)));
        quit
    }

    #[tokio::test]
    async fn the_app_goes_as_soon_as_every_window_has_answered() {
        let quit = quitting(&["main", "widget"]);
        let started = std::time::Instant::now();
        let (goes, ()) = tokio::join!(quit.may_go(LONG), async {
            quit.answered("widget");
            tokio::time::sleep(SHORT).await;
            quit.answered("main");
        });
        assert!(goes);
        assert!((SHORT..LONG / 2).contains(&started.elapsed()));
    }

    #[tokio::test]
    async fn a_window_that_does_not_answer_holds_the_app_no_longer_than_the_limit() {
        let quit = quitting(&["main", "widget"]);
        quit.answered("widget");
        let started = std::time::Instant::now();
        assert!(quit.may_go(SHORT).await);
        assert!(started.elapsed() >= SHORT);
    }

    #[tokio::test]
    async fn an_app_without_windows_goes_at_once() {
        let started = std::time::Instant::now();
        assert!(quitting(&[]).may_go(LONG).await);
        assert!(started.elapsed() < LONG / 2);
    }

    #[tokio::test]
    async fn an_app_started_again_meanwhile_stays_and_can_quit_later() {
        let quit = quitting(&["main"]);
        let started = std::time::Instant::now();
        let (goes, called_off) = tokio::join!(quit.may_go(LONG), async { quit.call_off() });
        assert_eq!((goes, called_off), (false, true));
        assert!(started.elapsed() < LONG / 2);
        assert!(!quit.call_off());
        assert!(quit.begin(std::iter::empty()));
    }

    #[test]
    fn a_second_quit_starts_nothing_and_an_answer_without_a_quit_changes_nothing() {
        let quit = Quit::default();
        quit.answered("main");
        assert!(quit.begin(["main".to_owned()].into_iter()));
        assert!(!quit.begin(["main".to_owned()].into_iter()));
    }
}
