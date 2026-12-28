//! Quit in the tray menu. A change of an event may wait in its page for the answer to the one before it, and would be
//! lost with the app: the windows and the tray icon go at once, and the pages get a short time to send what waits.
//! Not for the end of a Windows session or an installer (session_end.rs): those do not wait.

use std::collections::HashSet;
use std::sync::Mutex;
use std::time::Duration;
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
    pub(crate) fn begin(&self, windows: impl Iterator<Item = String>) -> bool {
        let mut unanswered = self.unanswered.lock().unwrap();
        let begins = unanswered.is_none();
        if begins {
            *unanswered = Some(windows.collect());
        }
        begins
    }

    pub fn is_quitting(&self) -> bool {
        self.unanswered.lock().unwrap().is_some()
    }

    pub fn answered(&self, window: &str) {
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
    pub(crate) async fn may_go(&self, limit: Duration) -> bool {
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

/// The windows and the tray icon of the running app (desktop.rs)
pub trait Host {
    fn quit(&self) -> &Quit;
    fn windows(&self) -> Vec<String>;
    fn take_off_screen(&self);
    /// what was on the screen before, an open reminder too
    fn put_back(&self);
    /// each page answers with `Quit::answered` once its changes are sent
    fn ask_pages(&self);
    fn end(&self);
}

/// false: the app is quitting already. On the main thread, where a second start is handled too: it cannot come between
/// these steps, or the app would stay without its windows and its tray icon
pub fn begin(host: &impl Host) -> bool {
    let begins = host.quit().begin(host.windows().into_iter());
    if begins {
        host.take_off_screen();
        host.ask_pages();
    }
    begins
}

/// After `begin`: once the pages have sent their changes, or the time is up
pub async fn end(host: &impl Host) {
    if host.quit().may_go(SEND_LIMIT).await {
        host.end();
    }
}

/// The app was started again while it was still sending: this run goes on instead
pub fn call_off(host: &impl Host) {
    if host.quit().call_off() {
        host.put_back();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LONG: Duration = Duration::from_secs(60);
    const SHORT: Duration = Duration::from_millis(50);

    #[derive(Default)]
    struct App {
        quit: Quit,
        windows: Vec<&'static str>,
        done: Mutex<Vec<&'static str>>,
    }

    impl App {
        fn did(&self, what: &'static str) {
            self.done.lock().unwrap().push(what);
        }

        fn done(&self) -> Vec<&'static str> {
            std::mem::take(&mut *self.done.lock().unwrap())
        }
    }

    impl Host for App {
        fn quit(&self) -> &Quit {
            &self.quit
        }

        fn windows(&self) -> Vec<String> {
            self.windows.iter().map(ToString::to_string).collect()
        }

        fn take_off_screen(&self) {
            self.did("off the screen");
        }

        fn put_back(&self) {
            self.did("back");
        }

        fn ask_pages(&self) {
            self.did("asked");
        }

        fn end(&self) {
            self.did("ended");
        }
    }

    #[tokio::test]
    async fn a_quit_takes_the_app_off_the_screen_then_asks_the_pages_and_ends_after_their_answer() {
        let app = App { windows: vec!["main"], ..App::default() };
        assert!(begin(&app));
        assert_eq!(app.done(), ["off the screen", "asked"]);
        assert!(!begin(&app));
        tokio::join!(end(&app), async {
            tokio::time::sleep(SHORT).await;
            assert_eq!(app.done(), [""; 0], "a second quit, and no answer yet");
            app.quit.answered("main");
        });
        assert_eq!(app.done(), ["ended"]);
    }

    #[tokio::test]
    async fn a_start_during_a_quit_brings_the_app_back_and_a_start_without_one_changes_nothing() {
        let app = App { windows: vec!["main"], ..App::default() };
        call_off(&app);
        assert_eq!(app.done(), [""; 0]);
        assert!(begin(&app));
        call_off(&app);
        end(&app).await;
        assert_eq!(app.done(), ["off the screen", "asked", "back"]);
    }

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
        assert!(quit.is_quitting());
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
        assert!(!quit.is_quitting());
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
