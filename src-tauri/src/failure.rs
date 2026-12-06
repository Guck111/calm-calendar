use crate::error::{Error, Result};
use crate::{logging, telemetry};

/// A failed operation of the app: a line in the log and an error in the statistics. A sign-in that expired and a
/// cancelled action are only noted in the log
pub(crate) fn failed(app: &impl telemetry::Host, op: telemetry::Op, what: &str, e: &Error) {
    logging::command_failed(what, e);
    counted(app, op, e);
}

/// A failed operation counted in the statistics only, where the log line is written by its own code
pub(crate) fn counted(app: &impl telemetry::Host, op: telemetry::Op, e: &Error) {
    telemetry::record(app, telemetry::Fact::Failed(op, e));
}

/// The result as it was, with a failure logged and counted
pub(crate) fn checked<T>(app: &impl telemetry::Host, op: telemetry::Op, what: &str, result: Result<T>) -> Result<T> {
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
}
