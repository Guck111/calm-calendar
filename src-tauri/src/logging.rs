// Work log: a file in the app's log folder (%LOCALAPPDATA%\<id>\logs), to investigate failures
// on users' machines. Release builds keep diagnostic metadata only.
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_opener::OpenerExt;

use crate::error::{Error, Result};

/// log file name without extension
const FILE_NAME: &str = "calm-calendar";
/// size of one file; old files are renamed with a date, the last few are kept
const MAX_FILE_SIZE: u128 = 1_000_000;
const KEEP_FILES: usize = 5;

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    // verbose records — only from the app's code and only in a debug build; libraries get warnings
    // and errors: their debug lines may contain personal data (keyring writes the email in the entry name)
    let own = if cfg!(debug_assertions) { log::LevelFilter::Debug } else { log::LevelFilter::Info };
    let builder = tauri_plugin_log::Builder::new()
        .clear_targets()
        .targets([
            Target::new(TargetKind::LogDir { file_name: Some(FILE_NAME.into()) }),
            Target::new(TargetKind::Stdout),
        ])
        .level(log::LevelFilter::Warn)
        .level_for(env!("CARGO_CRATE_NAME"), own)
        // window messages (log_message) come with target "ui"
        .level_for("ui", log::LevelFilter::Info)
        .max_file_size(MAX_FILE_SIZE)
        .rotation_strategy(RotationStrategy::KeepSome(KEEP_FILES))
        .level_for("lifecycle", log::LevelFilter::Info)
        .timezone_strategy(TimezoneStrategy::UseLocal);
    if cfg!(debug_assertions) {
        return builder.build();
    }
    builder.format(|out, _, record| {
        out.finish(format_args!("[{}] Calm Calendar {} {}", TimezoneStrategy::UseLocal.get_now(), env!("CARGO_PKG_VERSION"), release_summary(record)));
    }).build()
}

// Never format arbitrary messages, targets or paths in a release. Module names come from
// the compiler. A version and source line identify the call site in the matching tag.
fn release_summary(record: &log::Record<'_>) -> String {
    let level = record.level();
    if record.target() == "ui" {
        return format!("{level} ui");
    }
    if record.target() == "lifecycle" && let Some(event @ ("started" | "signed in" | "signed out")) = record.args().as_str() {
        return format!("{level} {event}");
    }
    let module = record.module_path_static().unwrap_or("external");
    format!("{level} {module}:{}", record.line().unwrap_or_default())
}

/// A panic in a release build closes the app (panic = "abort"); before that we manage to write it to the log
pub fn install_panic_hook() {
    let default = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        log::error!("panic: {info}");
        if let Some(location) = info.location() {
            crate::telemetry::panicked(location.file(), location.line());
        }
        if cfg!(debug_assertions) {
            default(info);
        }
    }));
}

/// "a***@gmail.com": the log shows which account it is, but not the address itself
pub fn mask(email: &str) -> String {
    match email.split_once('@') {
        Some((name, domain)) => {
            let first: String = name.chars().take(1).collect();
            format!("{first}***@{domain}")
        }
        None if email.is_empty() => String::new(),
        None => "***".into(),
    }
}

/// Google request path without calendar, event, task and file ids: "calendars/…/events/…/instances"
pub fn path_shape(path: &str) -> String {
    let mut out = Vec::new();
    let mut hide_next = false;
    for (i, part) in path.trim_start_matches('/').split('/').enumerate() {
        if hide_next {
            out.push("…");
            hide_next = false;
            continue;
        }
        // the first "tasks" is the name of the API, not a collection
        hide_next = matches!(part, "calendars" | "events" | "calendarList" | "lists" | "files") || (part == "tasks" && i > 0);
        out.push(part);
    }
    out.join("/")
}

/// Message from the UI: windows write their own errors to the log
pub fn from_ui(level: &str, window: &str, message: &str) {
    // a string from the UI can be long (call stack): limit it
    let text: String = message.chars().take(4000).collect();
    match level {
        "error" => log::error!(target: "ui", "[{window}] {text}"),
        "warn" => log::warn!(target: "ui", "[{window}] {text}"),
        _ => log::info!(target: "ui", "[{window}] {text}"),
    }
}

/// Open the log folder in Explorer
pub fn open_folder(app: &AppHandle) -> Result<()> {
    let dir = app.path().app_log_dir().map_err(|e| Error::other(e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    app.opener()
        .open_path(dir.to_string_lossy(), None::<&str>)
        .map_err(|e| Error::other(format!("Could not open the logs folder: {e}")))
}

/// Command error record: the error kind and text without personal data
pub fn command_failed(what: &str, e: &Error) {
    match e {
        // sign-in expired is normal, the UI will offer to sign in again; cancelling sign-in was the person's choice
        Error::NotSignedIn | Error::Cancelled => log::info!("{what}: {e}"),
        _ => match e.place() {
            Some(at) => log::warn!("{what}: {} — {e} (at {}:{})", e.kind(), at.file().replace('\\', "/"), at.line()),
            None => log::warn!("{what}: {} — {e}", e.kind()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_log::{capture, logged};
    use log::Level;

    #[test]
    fn release_records_exclude_message_text_paths_and_dynamic_targets() {
        let private = "Private appointment, work@example.com";
        let message = format_args!("{private}");
        let record = log::Record::builder()
            .args(message)
            .target(private)
            .module_path_static(Some("calm_calendar_lib::oauth"))
            .file(Some("C:/Users/Example/private.rs"))
            .line(Some(123))
            .level(Level::Warn)
            .build();
        assert_eq!(release_summary(&record), "WARN calm_calendar_lib::oauth:123");
        let ui = log::Record::builder().args(format_args!("Private appointment")).target("ui").level(Level::Error).build();
        assert_eq!(release_summary(&ui), "ERROR ui");
        for (message, expected) in [
            (format_args!("started"), "INFO started"),
            (format_args!("signed in"), "INFO signed in"),
            (format_args!("signed out"), "INFO signed out"),
        ] {
            let record = log::Record::builder().target("lifecycle").args(message).level(Level::Info).build();
            assert_eq!(release_summary(&record), expected);
        }
        let external = log::Record::builder().target("other").args(format_args!("started")).level(Level::Info).build();
        assert_eq!(release_summary(&external), "INFO external:0");
        let other = log::Record::builder().target("lifecycle").args(format_args!("unexpected")).level(Level::Info).build();
        assert_eq!(release_summary(&other), "INFO external:0");
    }

    #[test]
    fn interface_messages_keep_their_level() {
        capture();
        from_ui("error", "main", "ui-level-error");
        from_ui("warn", "main", "ui-level-warn");
        from_ui("debug", "main", "ui-level-other");
        assert_eq!(logged("ui-level-error"), [(Level::Error, String::from("ui"), String::from("[main] ui-level-error"))]);
        assert_eq!(logged("ui-level-warn")[0].0, Level::Warn);
        assert_eq!(logged("ui-level-other")[0].0, Level::Info);
    }

    #[test]
    fn long_interface_message_is_cut() {
        capture();
        from_ui("error", "w", &format!("ui-long{}", "x".repeat(5000)));
        assert_eq!(logged("ui-long")[0].2.chars().count(), "[w] ".len() + 4000);
    }

    #[test]
    fn expected_command_errors_are_only_info() {
        capture();
        command_failed("cmd-signed-out", &Error::NotSignedIn);
        command_failed("cmd-cancelled", &Error::Cancelled);
        let line = line!() + 1;
        command_failed("cmd-broken", &Error::other("disk full".into()));
        command_failed("cmd-late", &Error::Timeout);
        assert_eq!(logged("cmd-signed-out")[0].0, Level::Info);
        assert_eq!(logged("cmd-cancelled")[0].0, Level::Info);
        let broken = &logged("cmd-broken")[0];
        assert_eq!((broken.0, broken.2.clone()), (Level::Warn, format!("cmd-broken: other — disk full (at src/logging.rs:{line})")));
        assert_eq!(logged("cmd-late")[0].2, "cmd-late: timeout — Sign-in timed out");
    }

    #[test]
    fn masks_emails() {
        assert_eq!(mask("arseni@gmail.com"), "a***@gmail.com");
        assert_eq!(mask("x@y.z"), "x***@y.z");
        assert_eq!(mask(""), "");
        assert_eq!(mask("not-an-email"), "***");
    }

    #[test]
    fn hides_ids_in_paths() {
        assert_eq!(
            path_shape("/calendar/v3/calendars/me%40gmail.com/events/abc123/instances"),
            "calendar/v3/calendars/…/events/…/instances"
        );
        assert_eq!(path_shape("/calendar/v3/calendars/primary/events"), "calendar/v3/calendars/…/events");
        assert_eq!(path_shape("/calendar/v3/users/me/calendarList"), "calendar/v3/users/me/calendarList");
        assert_eq!(path_shape("/tasks/v1/users/@me/lists"), "tasks/v1/users/@me/lists");
        assert_eq!(path_shape("/tasks/v1/lists/MTIz/tasks/abc"), "tasks/v1/lists/…/tasks/…");
        assert_eq!(path_shape("/tasks/v1/lists/MTIz/clear"), "tasks/v1/lists/…/clear");
        assert_eq!(path_shape("/drive/v3/files/1AbC/permissions"), "drive/v3/files/…/permissions");
    }
}
