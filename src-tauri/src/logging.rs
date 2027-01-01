// Work log: a file in the app's log folder (%LOCALAPPDATA%\<id>\logs), to investigate failures
// on users' machines. Release builds keep diagnostic metadata only.
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};
use tauri_plugin_opener::OpenerExt;

use std::path::{Path, PathBuf};

use crate::error::{Error, Result};

/// log file name without extension
const FILE_NAME: &str = "calm-calendar";
/// size of one file; old files are renamed with a date, the last few are kept
const MAX_FILE_SIZE: u128 = 1_000_000;
const KEEP_FILES: usize = 5;

const RELEASE: bool = !cfg!(debug_assertions);

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri::plugin::Builder::new("log")
        .setup(|app, _| {
            let (level, logger) = logger(app, app.path().app_log_dir(), &|| Target::new(TargetKind::Stdout))?;
            Ok(tauri_plugin_log::attach_logger(level, logger)?)
        })
        .build()
}

type Logger = (log::LevelFilter, Box<dyn log::Log>);

/// The app starts without the log file when Windows does not let it open, a full one be renamed or an old one deleted
fn logger<R: Runtime>(app: &AppHandle<R>, dir: tauri::Result<PathBuf>, output: &dyn Fn() -> Target) -> std::result::Result<Logger, tauri_plugin_log::Error> {
    let split = |targets| builder(RELEASE, targets).split(app).map(|(_, level, logger)| (level, logger));
    dir.map_err(Into::into).and_then(|dir| split(vec![log_file(&dir)?, output()])).or_else(|_| split(vec![output()]))
}

/// The log goes by the real path of its file. When Windows keeps apps on another drive, a rename by the usual path is
/// refused (see `replace.rs`): a full log would take no more lines
fn log_file(dir: &Path) -> std::io::Result<Target> {
    std::fs::create_dir_all(dir)?;
    // only a file that is there tells where it lies
    std::fs::OpenOptions::new().create(true).append(true).open(dir.join(format!("{FILE_NAME}.log")))?;
    Ok(Target::new(TargetKind::Folder { path: real_folder(dir), file_name: Some(FILE_NAME.into()) }))
}

fn builder(release: bool, targets: impl IntoIterator<Item = Target>) -> tauri_plugin_log::Builder {
    // verbose records — only from the app's code and only in a debug build; libraries get warnings
    // and errors: their debug lines may contain personal data (keyring writes the email in the entry name)
    let own = if release { log::LevelFilter::Info } else { log::LevelFilter::Debug };
    let builder = tauri_plugin_log::Builder::new()
        .clear_targets()
        .targets(targets)
        .level(log::LevelFilter::Warn)
        .level_for(env!("CARGO_CRATE_NAME"), own)
        // window messages (log_message) come with target "ui"
        .level_for("ui", log::LevelFilter::Info)
        .level_for("diagnostic", log::LevelFilter::Info)
        .max_file_size(MAX_FILE_SIZE)
        .rotation_strategy(RotationStrategy::KeepSome(KEEP_FILES))
        .timezone_strategy(TimezoneStrategy::UseLocal);
    if !release {
        return builder;
    }
    builder.format(|out, _, record| out.finish(format_args!("{}", release_line(TimezoneStrategy::UseLocal.get_now(), record))))
}

fn release_line(now: time::OffsetDateTime, record: &log::Record<'_>) -> String {
    let stamp = now.format(time::macros::format_description!("[[[year]-[month]-[day]][[[hour]:[minute]:[second]]")).unwrap_or_default();
    format!("{stamp} Calm Calendar {} {}", env!("CARGO_PKG_VERSION"), release_summary(record))
}

pub(crate) fn release_summary(record: &log::Record<'_>) -> String {
    let level = record.level();
    if record.module_path_static() == Some(module_path!())
        && let ("diagnostic" | "ui", Some(detail)) = (record.target(), record.key_values().get("diagnostic".into()))
    {
        return format!("{level} {detail}");
    }
    if record.target() == "ui" {
        return format!("{level} ui");
    }
    let module = record.module_path_static().unwrap_or("external");
    format!("{level} {module}:{}", record.line().unwrap_or_default())
}

pub enum Lifecycle {
    Started,
    SignedIn,
    SignedOut,
}

pub fn lifecycle(event: Lifecycle, details: &str) {
    let name = match event {
        Lifecycle::Started => "started",
        Lifecycle::SignedIn => "signed in",
        Lifecycle::SignedOut => "signed out",
    };
    log::info!(target: "diagnostic", diagnostic = name; "{name}: {details}");
}

/// What a check for updates found, in words a reader of the log understands
pub fn update_check(answer: &str) {
    let answer = format!("update check: {answer}");
    log::info!(target: "diagnostic", diagnostic = answer.as_str(); "{answer}");
}

/// A window Windows or WebView2 refused, with the reason in codes
pub fn window_not_made(window: &str, e: &tauri::Error) {
    let diagnostic = format!("{} window not made: {}", crate::telemetry::window_label(window), names_and_code(&format!("{e:?}")));
    log::error!(target: "diagnostic", diagnostic = diagnostic.as_str(); "{diagnostic}: {e}");
}

/// The names of an error in our and the library's code and the code of Windows, without any text: that may have a path
/// with the name of the person
fn names_and_code(error: &str) -> String {
    let names = error.split(|c: char| !c.is_ascii_alphanumeric() && c != '(').next().unwrap_or_default().trim_end_matches('(').replace('(', " ");
    let code = error.match_indices("0x").map(|(at, _)| &error[at + 2..]).find_map(|rest| rest.get(..8).filter(|code| code.chars().all(|c| c.is_ascii_hexdigit())));
    code.map_or(names.clone(), |code| format!("{names} 0x{code}"))
}

/// WebView2 lost the page of a window: codes only
pub fn page_failed(window: &str, what: &str) {
    coded_line(format!("page of {}: {what}", crate::telemetry::window_label(window)));
}

pub fn windows_made_anew(what: &str) {
    coded_line(format!("windows made anew: {what}"));
}

/// The file of what has not reached Google yet: codes only
pub fn base_file(what: &str) {
    coded_line(format!("mine.db {what}"));
}

fn coded_line(diagnostic: String) {
    log::warn!(target: "diagnostic", diagnostic = diagnostic.as_str(); "{diagnostic}");
}

type PanicHook = Box<dyn Fn(&std::panic::PanicHookInfo<'_>) + Sync + Send + 'static>;

/// A panic in a release build closes the app (panic = "abort"); before that we manage to write it to the log
pub fn install_panic_hook() {
    std::panic::set_hook(panic_hook(std::panic::take_hook(), RELEASE));
}

fn panic_hook(default: PanicHook, release: bool) -> PanicHook {
    Box::new(move |info| {
        let place = info.location().map(|at| (at.file(), at.line()));
        log_panic(place, info);
        if let Some(location) = info.location() {
            crate::telemetry::panicked(location.file(), location.line());
        }
        if !release {
            default(info);
        }
    })
}

fn log_panic(location: Option<(&str, u32)>, info: &dyn std::fmt::Display) {
    let place = location.map_or_else(|| "unknown".to_owned(), |(file, line)| crate::telemetry::source_place(file, line));
    let diagnostic = format!("panic {place}");
    log::error!(target: "diagnostic", diagnostic = diagnostic.as_str(); "panic: {info}");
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

/// Message from the UI: windows write their own errors to the log, with the type of the error when there is one
pub fn from_ui(level: &str, window: &str, error_type: Option<&str>, message: &str) {
    // a string from the UI can be long (call stack): limit it
    let text: String = message.chars().take(4000).collect();
    let level = match level {
        "error" => log::Level::Error,
        "warn" => log::Level::Warn,
        _ => log::Level::Info,
    };
    let mut diagnostic = format!("ui {}", crate::telemetry::window_label(window));
    if let Some(error_type) = error_type {
        diagnostic.push(' ');
        diagnostic.push_str(crate::telemetry::window_error_type(error_type));
    }
    log::log!(target: "ui", level, diagnostic = diagnostic.as_str(); "[{window}] {text}");
}

/// Where the logs really lie, for a rename and for Explorer. Windows keeps new files of a packaged app in a folder of
/// the package and shows them under the usual path to the app alone, but a usual folder that was there before the
/// package stays in use: only the log file itself tells where it lies
fn real_folder(dir: &Path) -> PathBuf {
    let log = std::fs::canonicalize(dir.join(format!("{FILE_NAME}.log")));
    let on_a_drive = |file: PathBuf| file.to_str()?.strip_prefix(r"\\?\").filter(|path| path.as_bytes().get(1) == Some(&b':')).map(PathBuf::from);
    log.ok().and_then(on_a_drive).and_then(|file| file.parent().map(Path::to_owned)).unwrap_or_else(|| dir.to_owned())
}

/// Open the log folder in Explorer
pub fn open_folder(app: &AppHandle) -> Result<()> {
    let dir = app.path().app_log_dir().map_err(|e| Error::other(e.to_string()))?;
    std::fs::create_dir_all(&dir)?;
    app.opener()
        .open_path(real_folder(&dir).to_string_lossy(), None::<&str>)
        .map_err(|e| Error::other(format!("Could not open the logs folder: {e}")))
}

pub fn command_failed(what: &'static str, e: &Error) {
    operation_failed(what, what, e);
}

pub fn operation_failed(operation: &'static str, what: &str, e: &Error) {
    let mut diagnostic = format!("{operation} {}", e.kind());
    if let Error::Google { status, reason, .. } = e {
        diagnostic.push_str(&format!(" {status}"));
        if let Some(reason) = reason {
            diagnostic.push(' ');
            diagnostic.push_str(crate::telemetry::google_reason(reason));
        }
    }
    match crate::telemetry::error_cause(e) {
        "none" => {}
        cause => {
            diagnostic.push(' ');
            diagnostic.push_str(cause);
        }
    }
    if let Some(at) = e.place() {
        diagnostic.push(' ');
        diagnostic.push_str(&crate::telemetry::source_place(at.file(), at.line()));
    }
    match e {
        Error::NotSignedIn | Error::Cancelled => log::info!(target: "diagnostic", diagnostic = diagnostic.as_str(); "{what}: {e}"),
        _ => match e.place() {
            Some(at) => log::warn!(target: "diagnostic", diagnostic = diagnostic.as_str(); "{what}: {} — {e} (at {}:{})", e.kind(), at.file().replace('\\', "/"), at.line()),
            None => log::warn!(target: "diagnostic", diagnostic = diagnostic.as_str(); "{what}: {} — {e}", e.kind()),
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_log::{capture, logged, release_lines};
    use log::Level;
    use std::sync::{Arc, Mutex};
    use tauri_plugin_log::fern;

    const LOGGING: &str = "calm_calendar_lib::logging";

    /// A folder of a package, `real`, and the usual path that leads to it, `shown`
    #[cfg(windows)]
    fn package_folder(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let home = std::env::temp_dir().join(format!("calm-calendar-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let (real, shown) = (home.join("package"), home.join("usual"));
        std::fs::create_dir_all(&real).unwrap();
        let mut cmd = std::process::Command::new("cmd");
        std::os::windows::process::CommandExt::creation_flags(&mut cmd, crate::updater::CREATE_NO_WINDOW);
        let link = cmd.args(["/c", "mklink", "/J"]).args([&shown, &real]).output().unwrap();
        assert!(link.status.success(), "{link:?}");
        (home, real, shown)
    }

    /// Windows refuses a rename by the usual path when it leads to another drive. Here that path is gone once the log
    /// is found, so only a log that goes by its real path is renamed and written on
    #[cfg(windows)]
    #[test]
    fn a_log_on_another_drive_goes_on_past_its_limit_while_the_app_runs_and_at_its_start() {
        let limit = MAX_FILE_SIZE as usize;
        for (case, size, dated) in [("new", 0, None), ("nearly full", limit - 10, Some(limit - 10)), ("full", limit, Some(limit)), ("past the limit", limit + 200_000, Some(limit + 200_000))] {
            let (home, real, shown) = package_folder("log-limit");
            let live = real.join("calm-calendar.log");
            if size > 0 {
                std::fs::write(&live, "x".repeat(size)).unwrap();
            }
            let file = log_file(&shown).unwrap();
            std::fs::remove_dir(&shown).unwrap();
            let app = tauri::test::mock_app();
            let (_, _, logger) = builder(true, [file]).split(app.handle()).unwrap();
            logger.log(&log::Record::builder().level(Level::Info).target("diagnostic").module_path_static(Some(LOGGING)).key_values(&[("diagnostic", "newest")]).build());
            drop(logger);
            let written = std::fs::read_to_string(&live).unwrap_or_default();
            let others: Vec<_> = std::fs::read_dir(&real).unwrap().map(|entry| entry.unwrap()).filter(|entry| entry.path() != live).map(|entry| entry.metadata().unwrap().len() as usize).collect();
            std::fs::remove_dir_all(&home).unwrap();
            assert!(written.ends_with("INFO newest\n") && written.lines().count() == 1, "{case}: {} bytes", written.len());
            assert_eq!(others, Vec::from_iter(dated), "{case}");
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_app_starts_without_the_log_file_that_windows_does_not_let_it_open_rename_or_clear() {
        use std::os::windows::fs::OpenOptionsExt;
        let home = std::env::temp_dir().join(format!("calm-calendar-no-log-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        let folder = |name: &str| {
            let dir = home.join(name);
            std::fs::create_dir_all(&dir).unwrap();
            dir
        };
        let held_file = |dir: PathBuf, file: &str, size: usize, share: u32| {
            let file = dir.join(file);
            std::fs::write(&file, "x".repeat(size)).unwrap();
            (dir, std::fs::OpenOptions::new().read(true).share_mode(share).open(file).unwrap())
        };
        let held = |name: &str, size: usize, share: u32| held_file(folder(name), "calm-calendar.log", size, share);
        std::fs::write(folder("blocked").join("logs"), "a file in place of the folder").unwrap();
        std::fs::create_dir_all(folder("taken").join("calm-calendar.log")).unwrap();
        let (locked, _locked) = held("locked", 1, 0);
        // others may read and write it, as an editor lets them, but not rename it
        let (full, _full) = held("full", MAX_FILE_SIZE as usize, 1 | 2);
        let old = folder("old");
        for day in 2..=KEEP_FILES + 1 {
            std::fs::write(old.join(format!("calm-calendar_2026-12-0{day}_10-00-00.log")), "old").unwrap();
        }
        let (old, _old) = held_file(old, "calm-calendar_2026-12-01_10-00-00.log", 1, 1 | 2);
        let asked = [
            ("a file in place of the folder", Ok(home.join("blocked").join("logs"))),
            ("a folder in place of the file", Ok(home.join("taken"))),
            ("held by another program", Ok(locked)),
            ("full and held by another program", Ok(full)),
            ("an old one to delete is held by another program", Ok(old)),
            ("no folder from Windows", Err(tauri::Error::UnknownPath)),
        ];
        for (case, dir) in asked {
            let lines = written_with(|app, lines| logger(app, dir, lines).unwrap().1);
            assert!(lines.len() == 1 && lines[0].ends_with("still here"), "{case}: {lines:?}");
        }
        let usual = folder("usual");
        let lines = written_with(|app, lines| logger(app, Ok(usual.clone()), lines).unwrap().1);
        assert!(lines.len() == 1 && lines[0].ends_with("still here"), "{lines:?}");
        assert!(std::fs::read_to_string(usual.join("calm-calendar.log")).unwrap().ends_with("still here\n"));
        drop((_locked, _full, _old));
        std::fs::remove_dir_all(&home).unwrap();
    }

    type MockApp = AppHandle<tauri::test::MockRuntime>;

    /// The lines that one record leaves outside the file
    fn written_with(made: impl FnOnce(&MockApp, &dyn Fn() -> Target) -> Box<dyn log::Log>) -> Vec<String> {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let app = tauri::test::mock_app();
        made(app.handle(), &|| collecting(&lines)).log(&log::Record::builder().level(Level::Info).target("diagnostic").args(format_args!("still here")).build());
        let lines = lines.lock().unwrap();
        lines.clone()
    }

    fn collecting(lines: &Arc<Mutex<Vec<String>>>) -> Target {
        let sink = lines.clone();
        Target::new(TargetKind::Dispatch(fern::Dispatch::new().chain(fern::Output::call(move |record| sink.lock().unwrap().push(record.args().to_string())))))
    }

    fn written(release: bool, write: impl FnOnce(&dyn log::Log)) -> Vec<String> {
        let lines = Arc::new(Mutex::new(Vec::new()));
        let app = tauri::test::mock_app();
        let (_, _, logger) = builder(release, [collecting(&lines)]).split(app.handle()).unwrap();
        write(logger.as_ref());
        lines.lock().unwrap().clone()
    }

    #[test]
    fn a_window_that_was_not_made_is_logged_by_names_and_a_code_without_the_text() {
        let refused = r#"Runtime(CreateWebview(WebView2Error(WindowsError(Error { code: HRESULT(0x8007139F), message: "C:\Users\Anna" }))))"#;
        assert_eq!(names_and_code(refused), "Runtime CreateWebview WebView2Error WindowsError Error 0x8007139F");
        assert_eq!(names_and_code(r#"Io("C:\Users\Anna 0xZZ")"#), "Io");
        assert_eq!(names_and_code("WindowNotFound"), "WindowNotFound");
        capture();
        window_not_made("settings", &tauri::Error::WindowLabelAlreadyExists("private".into()));
        assert_eq!(release_lines("settings window not made"), ["ERROR settings window not made: WindowLabelAlreadyExists"]);
    }

    #[test]
    fn a_lost_page_is_in_the_release_log_with_its_window_and_codes() {
        capture();
        page_failed("widget", "Page kind 1 reason 3 exit code 0x1 -> Reload");
        assert_eq!(release_lines("reason 3 exit"), ["WARN page of widget: Page kind 1 reason 3 exit code 0x1 -> Reload"]);
        windows_made_anew("true -> Nothing");
        assert_eq!(release_lines("made anew"), ["WARN windows made anew: true -> Nothing"]);
    }

    #[test]
    fn the_release_log_writes_a_dated_line_of_codes_for_what_passes_its_levels() {
        let line = regex::Regex::new(r"^\[\d{4}-\d{2}-\d{2}\]\[\d{2}:\d{2}:\d{2}\] Calm Calendar (\S+) (.+)$").unwrap();
        let lines = written(true, |log| {
            let started = [("diagnostic", "started")];
            let ui = [("diagnostic", "ui main")];
            let own = Some(LOGGING);
            let records = [
                (Level::Info, "diagnostic", own, None, &started[..], format_args!("started: private details")),
                (Level::Info, "ui", own, None, &ui[..], format_args!("[main] private window text")),
                (Level::Info, "calm_calendar_lib::google", Some("calm_calendar_lib::google"), Some(12), &[], format_args!("private request")),
                (Level::Debug, "calm_calendar_lib::google", Some("calm_calendar_lib::google"), Some(13), &[], format_args!("private debug")),
                (Level::Info, "reqwest::connect", Some("reqwest::connect"), Some(4), &[], format_args!("private library info")),
                (Level::Warn, "reqwest::connect", Some("reqwest::connect"), Some(5), &[], format_args!("private library warning")),
            ];
            for (level, target, module, at, fields, args) in records {
                log.log(&log::Record::builder().level(level).target(target).module_path_static(module).line(at).key_values(&fields).args(args).build());
            }
        });
        let parts: Vec<_> = lines.iter().map(|text| line.captures(text).map(|c| (c[1].to_owned(), c[2].to_owned()))).collect();
        let version = || env!("CARGO_PKG_VERSION").to_owned();
        assert_eq!(
            parts,
            [
                Some((version(), "INFO started".to_owned())),
                Some((version(), "INFO ui main".to_owned())),
                Some((version(), "INFO calm_calendar_lib::google:12".to_owned())),
                Some((version(), "WARN reqwest::connect:5".to_owned())),
            ],
            "{lines:?}"
        );
    }

    #[test]
    fn a_debug_build_like_the_tests_keeps_the_text_and_the_debug_records_of_the_app() {
        let lines = written(RELEASE, |log| {
            log.log(&log::Record::builder().level(Level::Debug).target("calm_calendar_lib::google").args(format_args!("loaded 3 calendars")).build());
            log.log(&log::Record::builder().level(Level::Info).target("reqwest::connect").args(format_args!("library info")).build());
        });
        assert_eq!(lines.len(), 1, "{lines:?}");
        assert!(lines[0].ends_with("loaded 3 calendars"), "{lines:?}");
    }

    #[test]
    fn a_release_line_starts_with_a_sortable_local_time_and_the_version() {
        let fields = [("diagnostic", "started")];
        let record = log::Record::builder().level(Level::Info).target("diagnostic").module_path_static(Some(LOGGING)).key_values(&fields).build();
        let now = time::macros::datetime!(2026-12-16 0:29:53.123456789 +1);
        assert_eq!(release_line(now, &record), format!("[2026-12-16][00:29:53] Calm Calendar {} INFO started", env!("CARGO_PKG_VERSION")));
    }

    #[test]
    fn the_start_and_the_sign_in_and_out_are_written_by_name_without_their_details() {
        capture();
        lifecycle(Lifecycle::Started, "private start details");
        lifecycle(Lifecycle::SignedIn, "private signed-in account");
        lifecycle(Lifecycle::SignedOut, "private signed-out account");
        assert_eq!(release_lines("private start details"), ["INFO started"]);
        assert_eq!(release_lines("private signed-in account"), ["INFO signed in"]);
        assert_eq!(release_lines("private signed-out account"), ["INFO signed out"]);
    }

    #[test]
    fn the_panic_hook_logs_the_place_and_calls_the_default_hook_only_in_a_debug_build() {
        use std::sync::atomic::{AtomicBool, Ordering};
        capture();
        for (release, marker) in [(true, "private release panic"), (false, "private debug panic")] {
            let called = Arc::new(AtomicBool::new(false));
            let seen = called.clone();
            let previous: Arc<PanicHook> = Arc::new(std::panic::take_hook());
            let ours = panic_hook(Box::new(move |_| seen.store(true, Ordering::SeqCst)), release);
            let others = previous.clone();
            std::panic::set_hook(Box::new(move |info| match info.payload_as_str() {
                Some(text) if text.contains(marker) => ours(info),
                _ => others(info),
            }));
            let line = line!() + 1;
            let _ = std::panic::catch_unwind(|| panic!("{marker}"));
            std::panic::set_hook(Box::new(move |info| previous(info)));
            assert_eq!(release_lines(marker), [format!("ERROR panic src/logging.rs:{line}")]);
            assert_eq!(called.load(Ordering::SeqCst), !release);
        }
    }

    #[test]
    fn release_logs_tell_google_failures_apart_by_status_and_reason() {
        capture();
        let operation = crate::telemetry::google_op("GET", "/calendar/v3/calendars/private/events");
        let google = |status, reason: Option<&str>, message: &str| Error::Google { status, message: message.into(), reason: reason.map(str::to_owned) };
        operation_failed(operation, "Google", &google(429, Some("rateLimitExceeded"), "private rate limit text"));
        operation_failed(operation, "Google", &google(401, Some("private@example.com"), "private unknown reason text"));
        operation_failed(operation, "Google", &google(500, None, "private server text"));
        assert_eq!(release_lines("private rate limit text"), ["WARN events_list google 429 rateLimitExceeded"]);
        assert_eq!(release_lines("private unknown reason text"), ["WARN events_list google 401 other"]);
        assert_eq!(release_lines("private server text"), ["WARN events_list google 500"]);
    }

    #[test]
    fn release_logs_name_why_a_network_or_system_call_failed_without_its_text() {
        capture();
        let operation = crate::telemetry::google_op("GET", "/calendar/v3/calendars/private/events");
        let line = line!() + 1;
        operation_failed(operation, "Google", &Error::network("dns error: private.example.com".into()));
        operation_failed("settings_save", "save", &Error::other("private settings file (os error 5)".into()));
        assert_eq!(release_lines("private.example.com"), [format!("WARN events_list network dns src/logging.rs:{line}")]);
        assert_eq!(release_lines("private settings file"), [format!("WARN settings_save other os_5 src/logging.rs:{}", line + 1)]);
    }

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
        let fields = [("diagnostic", private)];
        let foreign = log::Record::builder().key_values(&fields).target("diagnostic").level(Level::Warn).build();
        assert_eq!(release_summary(&foreign), "WARN external:0");
        let ui = log::Record::builder().args(format_args!("Private appointment")).target("ui").level(Level::Error).build();
        assert_eq!(release_summary(&ui), "ERROR ui");
        let external = log::Record::builder().target("other").args(format_args!("started")).level(Level::Info).build();
        assert_eq!(release_summary(&external), "INFO external:0");
    }

    #[test]
    fn release_logs_distinguish_operations_and_windows_without_their_messages() {
        capture();
        let line = line!() + 1;
        command_failed("sign-in", &Error::other("private command text".into()));
        assert_eq!(release_lines("private command text"), [format!("WARN sign-in other src/logging.rs:{line}")]);
        command_failed("open the sign-in page", &Error::Timeout);
        assert_eq!(release_lines("open the sign-in page:"), ["WARN open the sign-in page timeout"]);
        from_ui("warn", "widget", None, "private widget message");
        from_ui("error", "private label", None, "private unknown window message");
        from_ui("error", "main", Some("TypeError"), "private type error message");
        from_ui("error", "agenda", Some("private@example.com"), "private unknown type message");
        assert_eq!(release_lines("private widget message"), ["WARN ui widget"]);
        assert_eq!(release_lines("private unknown window message"), ["ERROR ui other"]);
        assert_eq!(release_lines("private type error message"), ["ERROR ui main TypeError"]);
        assert_eq!(release_lines("private unknown type message"), ["ERROR ui agenda other"]);
    }

    #[test]
    fn the_release_log_says_in_words_what_a_check_for_updates_found() {
        capture();
        update_check("Microsoft Store has an update and names 9.8.7.0");
        assert_eq!(release_lines("9.8.7.0"), ["INFO update check: Microsoft Store has an update and names 9.8.7.0"]);
    }

    #[cfg(windows)]
    #[test]
    fn the_folder_opened_is_the_one_the_log_really_lies_in_the_usual_one_or_the_one_of_the_package() {
        let (home, real, shown) = package_folder("logs");
        assert_eq!(real_folder(&shown), shown, "no log yet");
        let usual = std::fs::canonicalize(&home).unwrap().join("before the package");
        std::fs::create_dir_all(&usual).unwrap();
        std::fs::write(usual.join("calm-calendar.log"), "started").unwrap();
        let usual_opened = real_folder(&usual);
        std::fs::write(real.join("calm-calendar.log"), "started").unwrap();
        let opened = real_folder(&shown);
        let same = std::fs::canonicalize(&real).unwrap();
        std::fs::remove_dir_all(&home).unwrap();
        assert_eq!(format!(r"\\?\{}", opened.display()), same.display().to_string());
        assert_eq!(format!(r"\\?\{}", usual_opened.display()), usual.display().to_string());
    }

    #[test]
    fn release_logs_use_operation_codes_and_panic_locations_without_private_details() {
        capture();
        let operation = crate::telemetry::google_op("GET", "/calendar/v3/calendars/private/events");
        operation_failed(operation, "Google private@example.com", &Error::Timeout);
        assert_eq!(release_lines("Google private@example.com"), ["WARN events_list timeout"]);
        command_failed("sign-in", &Error::Cancelled);
        assert_eq!(release_lines("sign-in: Sign-in cancelled"), ["INFO sign-in cancelled"]);
        log_panic(Some(("src/oauth.rs", 88)), &"private panic message");
        log_panic(Some(("C:/Users/Example/private.rs", 99)), &"private panic path");
        log_panic(None, &"private panic without location");
        assert_eq!(release_lines("private panic message"), ["ERROR panic src/oauth.rs:88"]);
        assert_eq!(release_lines("private panic path"), ["ERROR panic other"]);
        assert_eq!(release_lines("private panic without location"), ["ERROR panic unknown"]);
    }

    #[test]
    fn interface_messages_keep_their_level() {
        capture();
        from_ui("error", "main", None, "ui-level-error");
        from_ui("warn", "main", None, "ui-level-warn");
        from_ui("debug", "main", None, "ui-level-other");
        assert_eq!(logged("ui-level-error"), [(Level::Error, String::from("ui"), String::from("[main] ui-level-error"))]);
        assert_eq!(logged("ui-level-warn")[0].0, Level::Warn);
        assert_eq!(logged("ui-level-other")[0].0, Level::Info);
    }

    #[test]
    fn long_interface_message_is_cut() {
        capture();
        from_ui("error", "w", None, &format!("ui-long{}", "x".repeat(5000)));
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
