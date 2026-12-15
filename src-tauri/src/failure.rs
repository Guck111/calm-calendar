use crate::error::{Error, Result};
use crate::{logging, telemetry};

/// A failed operation of the app: a line in the log and an error in the statistics. A sign-in that expired and a
/// cancelled action are only noted in the log
pub(crate) fn failed(app: &impl telemetry::Host, op: telemetry::Op, what: &'static str, e: &Error) {
    logging::command_failed(what, e);
    counted(app, op, e);
}

/// A failed operation counted in the statistics only, where the log line is written by its own code
pub(crate) fn counted(app: &impl telemetry::Host, op: telemetry::Op, e: &Error) {
    telemetry::record(app, telemetry::Fact::Failed(op, e));
}

/// A failed operation right before the app ends: counted and saved before this returns
pub(crate) fn failed_before_exit(app: &impl telemetry::Host, op: telemetry::Op, what: &'static str, e: &Error) {
    logging::command_failed(what, e);
    telemetry::record_before_exit(app, telemetry::Fact::Failed(op, e));
}

/// The result as it was, with a failure logged and counted
pub(crate) fn checked<T>(app: &impl telemetry::Host, op: telemetry::Op, what: &'static str, result: Result<T>) -> Result<T> {
    if let Err(e) = &result {
        failed(app, op, what, e);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::FakeApp;

    #[test]
    fn a_failed_result_is_counted_and_returned_as_it_was() {
        let app = FakeApp::new("checked-failed");
        let result = checked(&app, telemetry::Op::SettingsSave, "save settings", Err::<(), _>(Error::Timeout));
        assert!(matches!(result, Err(Error::Timeout)));
        app.work();
        assert_eq!(app.queued(), ["error"]);
    }

    #[test]
    fn a_result_that_worked_is_not_counted() {
        let app = FakeApp::new("checked-ok");
        assert_eq!(checked(&app, telemetry::Op::SettingsSave, "save settings", Ok(7)).unwrap(), 7);
        assert!(!app.posted());
    }

    #[test]
    fn a_failure_counted_apart_from_the_log_joins_the_statistics() {
        let app = FakeApp::new("counted");
        counted(&app, telemetry::Op::DriveUpload, &Error::Timeout);
        app.work();
        assert_eq!(app.queued(), ["error"]);
    }

    #[test]
    fn a_failure_right_before_the_app_ends_is_saved_without_waiting_for_the_worker() {
        let app = FakeApp::new("before-exit");
        failed_before_exit(&app, telemetry::Op::UpdateInstall, "update", &Error::other("no installer".into()));
        assert_eq!(app.saved(), ["error"]);
    }

    #[test]
    fn a_failure_right_before_the_app_ends_counts_nothing_in_a_build_that_never_sends() {
        let app = FakeApp::development("before-exit-development");
        failed_before_exit(&app, telemetry::Op::UpdateInstall, "update", &Error::other("no installer".into()));
        assert_eq!(app.saved(), Vec::<String>::new());
    }
}
