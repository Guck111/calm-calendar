use crate::mine::Mine;
use crate::oauth::Auth;
use crate::telemetry;
use tauri::{AppHandle, Manager};
use tauri_plugin_window_state::AppHandleExt;

/// The app quits, by Exit or by the installer of an update: the copied sign-in link, which carries the email, leaves
/// the clipboard before the wait for the statistics, as Windows may end the process during that wait. So is mine.db
/// closed: the app started next, after an installer that failed too, finds it free
pub(crate) fn prepare(host: &impl telemetry::Host, mine: &Mine, auth: &Auth) {
    auth.take_off_copied_link();
    mine.close();
    telemetry::save_waiting(host);
}

/// Windows ends the session or an installer closes the app: the exit work is done before Windows may end the process,
/// then the app quits through its event loop, as by Exit. An installer waits for that, a shutdown or a sign-out may
/// end the process as soon as the app answers, so then the places of the windows are saved here too. Not for an
/// installer: it closes the windows first, and a window being destroyed holds the runtime's list of windows, which
/// saving them reads
pub(crate) fn end_session(app: &AppHandle, ended_on_return: bool) {
    end_in_order(
        ended_on_return,
        || prepare(app, &app.state::<Mine>(), &app.state::<Auth>()),
        || app.save_window_state(crate::SAVED_WINDOW_STATE),
        || app.exit(0),
    );
}

fn end_in_order<E: std::fmt::Display>(
    ended_on_return: bool,
    prepare: impl FnOnce(),
    save_windows: impl FnOnce() -> Result<(), E>,
    exit: impl FnOnce(),
) {
    prepare();
    if ended_on_return && let Err(e) = save_windows() {
        log::warn!("the places of the windows were not saved before the session ended: {e}");
    }
    exit();
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::oauth::CopiedLink;
    use crate::telemetry::FakeApp;
    use std::sync::{Arc, Mutex};

    struct Copied {
        app: FakeApp,
        saved_when_taken_off: Arc<Mutex<Option<Vec<String>>>>,
    }

    impl CopiedLink for Copied {
        fn take_off_now(self: Box<Self>) {
            *self.saved_when_taken_off.lock().unwrap() = Some(self.app.saved());
        }
    }

    fn ended(ended_on_return: bool, saved: Result<(), &str>) -> Vec<&'static str> {
        let done = std::cell::RefCell::new(Vec::new());
        end_in_order(
            ended_on_return,
            || done.borrow_mut().push("exit work"),
            || {
                done.borrow_mut().push("windows saved");
                saved
            },
            || done.borrow_mut().push("quit"),
        );
        done.into_inner()
    }

    #[test]
    fn a_session_ending_on_return_does_the_exit_work_saves_the_windows_and_then_quits() {
        assert_eq!(ended(true, Ok(())), ["exit work", "windows saved", "quit"]);
    }

    #[test]
    fn windows_that_were_not_saved_do_not_keep_the_app_from_quitting() {
        assert_eq!(ended(true, Err("no window")), ["exit work", "windows saved", "quit"]);
    }

    #[test]
    fn an_installer_closing_the_app_leaves_the_windows_unsaved() {
        assert_eq!(ended(false, Ok(())), ["exit work", "quit"]);
    }

    #[test]
    fn the_copied_sign_in_link_leaves_the_clipboard_before_the_wait_for_the_statistics() {
        let app = FakeApp::new("exit");
        let auth = Auth::new("test");
        let _waiting = auth.begin_pending("link".into(), Arc::new(|_| {}));
        let saved_when_taken_off = Arc::new(Mutex::new(None));
        let link = Copied { app: app.clone(), saved_when_taken_off: saved_when_taken_off.clone() };
        auth.copy_sign_in_link(move |_| Some(Box::new(link) as Box<dyn CopiedLink>));
        crate::counted(&app, telemetry::Op::SettingsSave, &crate::error::Error::Timeout);
        let dir = std::env::temp_dir().join(format!("calm-calendar-exit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let mine = Mine::default();
        mine.open(&dir);
        assert!(mine.read().is_ok());
        // from here on it is a matter of time: a slow disk has had its turn
        let worker = app.clone();
        let working = std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(100));
            worker.work();
        });
        prepare(&app, &mine, &auth);
        assert!(mine.read().is_err());
        std::fs::remove_dir_all(&dir).unwrap();
        assert_eq!(*saved_when_taken_off.lock().unwrap(), Some(Vec::<String>::new()));
        assert_eq!(app.saved(), ["error"]);
        working.join().unwrap();
    }
}
