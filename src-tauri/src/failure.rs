use crate::error::{Error, Result};
use crate::{logging, telemetry};

/// A failed operation of the app: a line in the log and an error in the statistics. A sign-in that expired and a
/// cancelled action are only noted in the log
pub(crate) fn failed(app: &impl telemetry::Host, op: telemetry::Op, what: &str, e: &Error) {
    logging::operation_failed(op.code(), what, e);
    counted(app, op, e);
}

/// A failed operation counted in the statistics only, where the log line is written by its own code
pub(crate) fn counted(app: &impl telemetry::Host, op: telemetry::Op, e: &Error) {
    telemetry::record(app, telemetry::Fact::Failed(op, e));
}

/// A failed operation right before the app ends: counted and saved before this returns
pub(crate) fn failed_before_exit(app: &impl telemetry::Host, op: telemetry::Op, what: &str, e: &Error) {
    logging::operation_failed(op.code(), what, e);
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
    fn the_release_log_names_a_counted_failure_by_its_statistics_code() {
        use crate::test_log::{capture, release_lines};
        capture();
        let app = FakeApp::new("logged-by-code");
        failed(&app, telemetry::Op::DriveUpload, "private upload of report.pdf", &Error::Timeout);
        failed_before_exit(&app, telemetry::Op::UpdateInstall, "private update", &Error::Timeout);
        assert_eq!(release_lines("private upload of report.pdf"), ["WARN drive_upload timeout"]);
        assert_eq!(release_lines("private update"), ["WARN update_install timeout"]);
    }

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
