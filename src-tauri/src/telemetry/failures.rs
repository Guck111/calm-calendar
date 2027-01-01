//! Errors and crashes, by codes from fixed lists and places in our own code, never by their text

use super::catalog::{ERROR_CAUSES, ERROR_KINDS, ERROR_REASONS, ERROR_STATUSES, FRAMES, PLACE, WINDOW_ERROR_TYPES, WINDOWS, listed};
use crate::error::Error;
use crate::logging;
use std::io::ErrorKind;

/// What a failed Google request did, by its method and the shape of its path without ids
pub(crate) fn google_op(method: &str, path: &str) -> &'static str {
    let method = method.to_ascii_uppercase();
    match (method.as_str(), logging::path_shape(path).as_str()) {
        ("GET", "calendar/v3/users/me/calendarList") => "calendar_list",
        ("GET", "calendar/v3/calendars/…/events") => "events_list",
        ("POST", "calendar/v3/calendars/…/events") => "event_create",
        ("GET", "calendar/v3/calendars/…/events/…") => "event_get",
        ("PATCH", "calendar/v3/calendars/…/events/…") => "event_update",
        ("DELETE", "calendar/v3/calendars/…/events/…") => "event_delete",
        ("GET", "calendar/v3/calendars/…/events/…/instances") => "event_instances",
        ("POST", "calendar/v3/calendars/…/events/…/move") => "event_move",
        ("POST", "calendar/v3/freeBusy") => "free_busy",
        ("GET", "tasks/v1/users/@me/lists") => "task_lists",
        ("GET", "tasks/v1/lists/…/tasks") => "tasks_list",
        ("POST", "tasks/v1/lists/…/tasks") => "task_create",
        ("PATCH", "tasks/v1/lists/…/tasks/…") => "task_update",
        ("DELETE", "tasks/v1/lists/…/tasks/…") => "task_delete",
        ("POST", "tasks/v1/lists/…/tasks/…/move") => "task_move",
        ("POST", "drive/v3/files/…/permissions") => "file_share",
        ("PATCH", "drive/v3/files/…") => "file_update",
        _ => "google_other",
    }
}

/// The props of the error event without its count: codes from fixed lists and the line of our code the failure came
/// from, never the text of the error. None — a failure that is part of normal use: the sign-in expired or the person
/// cancelled
pub(super) fn error_props(op: &'static str, error: &Error) -> Option<[(&'static str, String); 6]> {
    if matches!(error, Error::NotSignedIn | Error::Cancelled) {
        return None;
    }
    let (status, reason) = match error {
        Error::Google { status, reason, .. } => {
            (listed(ERROR_STATUSES, &status.to_string()), reason.as_deref().map_or("none", |r| listed(ERROR_REASONS, r)))
        }
        _ => ("none", "none"),
    };
    let place = error.place().map_or_else(|| "none".to_owned(), |at| source_place(at.file(), at.line()));
    Some([
        ("op", op.to_owned()),
        ("kind", listed(ERROR_KINDS, error.kind()).to_owned()),
        ("status", status.to_owned()),
        ("reason", reason.to_owned()),
        ("cause", error_cause(error).to_owned()),
        ("place", place),
    ])
}

/// Why a network, system or credential store failure happened, by the codes and the English words the libraries put
/// in its text. The text is read here and never leaves the computer; what the system adds is in its own language
pub(super) fn error_cause(error: &Error) -> &'static str {
    match error {
        Error::Network { text, .. } => network_cause(text),
        Error::Other { text, .. } | Error::Unavailable { text, .. } | Error::NotSaved { text, .. } => match text.strip_prefix("Credential store: ") {
            Some(store) => store_cause(store),
            None => os_code(text).map_or("none", os_cause),
        },
        _ => "none",
    }
}

/// The Windows error code at the end of a system error: "(os error 5)", or of a Windows API error: "(0x80070005)", or
/// "0xC00D36B4" as the whole text when Windows has no words for it. An HRESULT that wraps a Win32 code goes by that code
fn os_code(text: &str) -> Option<i64> {
    let code_in = |opening: &str| text.rsplit_once(opening).and_then(|(_, rest)| rest.split(')').next());
    let code = match code_in("(os error ") {
        Some(decimal) => decimal.parse().ok()?,
        None => {
            let whole = text.trim().strip_prefix("0x").filter(|hex| hex.chars().all(|c| c.is_ascii_hexdigit()));
            let hex = whole.or_else(|| code_in("(0x"))?;
            i64::from(u32::from_str_radix(hex, 16).ok()?)
        }
    };
    Some(win32_code(code))
}

const FACILITY_WIN32: u32 = 0x8007_0000;

fn win32_code(code: i64) -> i64 {
    let hresult = code as u32;
    if hresult & 0xFFFF_0000 == FACILITY_WIN32 { i64::from(hresult & 0xFFFF) } else { code }
}

fn os_cause(code: i64) -> &'static str {
    let cause = format!("os_{code}");
    ERROR_CAUSES.iter().find(|listed| **listed == cause).copied().unwrap_or("os_other")
}

/// The codes of Windows Sockets. Other Windows codes, such as 995 for an aborted operation, share their kinds
const WINDOWS_SOCKETS: std::ops::RangeInclusive<i64> = 10_000..=11_999;

/// What the code of a socket error means on this system: the codes differ between Windows and macOS
fn socket_kind(code: i64) -> Option<ErrorKind> {
    let socket = !cfg!(windows) || WINDOWS_SOCKETS.contains(&code);
    i32::try_from(code).ok().filter(|_| socket).map(|code| std::io::Error::from_raw_os_error(code).kind())
}

fn network_cause(text: &str) -> &'static str {
    let has = |words: &str| text.contains(words);
    let connecting = has("client error (Connect)");
    let socket = os_code(text).and_then(socket_kind);
    if has("dns error") {
        "dns"
    } else if has("tunnel error") {
        "proxy"
    } else if has("invalid peer certificate") {
        "tls_cert"
    } else if socket == Some(ErrorKind::ConnectionRefused) {
        "connect_refused"
    } else if socket == Some(ErrorKind::TimedOut) {
        "connect_timeout"
    } else if has("timed out") {
        "timeout"
    } else if matches!(socket, Some(ErrorKind::ConnectionReset | ErrorKind::ConnectionAborted))
        || has("connection closed before message completed")
    {
        "reset"
    } else if has("error reading a body") {
        "body"
    } else if has("error decoding response body") {
        "bad_response"
    } else if has("tcp connect error") {
        "unreachable"
    } else if connecting {
        "tls"
    } else {
        "other"
    }
}

fn store_cause(text: &str) -> &'static str {
    if text.starts_with("No matching credential") {
        "no_entry"
    } else if text.starts_with("Couldn't access platform storage") {
        "no_storage_access"
    } else if text.starts_with("Platform failure") {
        "platform"
    } else if text.starts_with("Password data is not valid UTF-8") {
        "bad_encoding"
    } else {
        "other"
    }
}

/// The file of a panic or a failure relative to its crate, and its line. A path outside our sources, crates.io and the standard
/// library could carry the name of a folder of the person: it goes as "other"
pub(crate) fn source_place(file: &str, line: u32) -> String {
    let file = file.replace('\\', "/");
    let relative = if file.starts_with("src/") {
        Some(file.as_str())
    } else if let Some((_, rest)) = file.split_once("/registry/src/") {
        rest.split_once('/').map(|(_index, krate)| krate)
    } else if let Some(rest) = file.strip_prefix("/rustc/") {
        rest.find("/library/").and_then(|at| rest.get(at + 1..))
    } else {
        None
    };
    relative.map(|path| format!("{path}:{line}")).filter(|place| PLACE.is_match(place)).unwrap_or_else(|| "other".into())
}

/// The props of a window error without its count: the type and the window from their lists, the frames only when
/// they are positions in the app's script files
pub(super) fn window_error_props<'a>(window: &str, kind: &str, frames: &'a str) -> [(&'static str, &'a str); 3] {
    let frames = if FRAMES.is_match(frames) { frames } else { "none" };
    [("type", listed(WINDOW_ERROR_TYPES, kind)), ("window", listed(WINDOWS, window)), ("frames", frames)]
}

/// Why a sign-in did not end with an account: the value of sign_in_failed.kind
pub(super) fn sign_in_failure(error: &Error) -> &'static str {
    match error {
        Error::Cancelled => "cancelled",
        Error::Timeout => "timeout",
        Error::Denied(_) => "denied",
        Error::MissingScope => "missing_scope",
        Error::Google { .. } => "google_error",
        Error::Network { .. } => "network",
        _ => "other",
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::telemetry::borrowed;
    use crate::telemetry::catalog::{ERROR_OPS, Props, clean};

    #[test]
    fn a_failed_google_request_is_named_by_what_it_did_without_any_id() {
        let cases = [
            ("GET", "/calendar/v3/users/me/calendarList", "calendar_list"),
            ("GET", "/calendar/v3/calendars/me%40gmail.com/events", "events_list"),
            ("POST", "/calendar/v3/calendars/primary/events", "event_create"),
            ("GET", "/calendar/v3/calendars/primary/events/abc", "event_get"),
            ("PATCH", "/calendar/v3/calendars/primary/events/abc", "event_update"),
            ("DELETE", "/calendar/v3/calendars/primary/events/abc", "event_delete"),
            ("GET", "/calendar/v3/calendars/primary/events/abc/instances", "event_instances"),
            ("POST", "/calendar/v3/calendars/primary/events/abc/move", "event_move"),
            ("POST", "/calendar/v3/freeBusy", "free_busy"),
            ("GET", "/tasks/v1/users/@me/lists", "task_lists"),
            ("GET", "/tasks/v1/lists/MTIz/tasks", "tasks_list"),
            ("POST", "/tasks/v1/lists/MTIz/tasks", "task_create"),
            ("PATCH", "/tasks/v1/lists/MTIz/tasks/abc", "task_update"),
            ("DELETE", "/tasks/v1/lists/MTIz/tasks/abc", "task_delete"),
            ("POST", "/tasks/v1/lists/MTIz/tasks/abc/move", "task_move"),
            ("POST", "/drive/v3/files/1AbC/permissions", "file_share"),
            ("PATCH", "/drive/v3/files/1AbC", "file_update"),
            ("get", "/calendar/v3/calendars/primary/events", "events_list"),
            ("DELETE", "/calendar/v3/users/me/calendarList", "google_other"),
            ("POST", "/tasks/v1/lists/MTIz/clear", "google_other"),
            ("GET", "/calendar/v3/calendars/me@gmail.com/acl", "google_other"),
        ];
        for (method, path, op) in cases {
            assert_eq!(google_op(method, path), op, "{method} {path}");
            assert!(ERROR_OPS.contains(&op), "{op}");
        }
    }

    #[test]
    fn a_failed_operation_is_recorded_by_codes_from_fixed_lists_and_never_by_its_text() {
        let google = |status, reason: Option<&str>| Error::Google {
            status,
            message: "me@gmail.com: Dentist at 5".into(),
            reason: reason.map(str::to_owned),
        };
        let cases = [
            (google(403, Some("rateLimitExceeded")), ["events_list", "google", "403", "rateLimitExceeded"]),
            (google(429, Some("RATE_LIMIT_EXCEEDED")), ["events_list", "google", "429", "RATE_LIMIT_EXCEEDED"]),
            (google(404, None), ["events_list", "google", "404", "none"]),
            (google(418, Some("me@gmail.com")), ["events_list", "google", "other", "other"]),
            (Error::network("dns error: me@gmail.com".into()), ["events_list", "network", "none", "none"]),
            (Error::NoAccess, ["events_list", "no_access", "none", "none"]),
            (Error::other(r"C:\Users\Arseni\a.wav".into()), ["events_list", "other", "none", "none"]),
            (Error::unavailable(r"C:\Users\Arseni\accounts.json".into()), ["events_list", "other", "none", "none"]),
            (Error::not_saved(r"C:\Users\Arseni\accounts.json".into()), ["events_list", "other", "none", "none"]),
        ];
        for (error, [op, kind, status, reason]) in cases {
            let props = error_props("events_list", &error).unwrap();
            assert_eq!(borrowed(&props)[..4], [("op", op), ("kind", kind), ("status", status), ("reason", reason)], "{error:?}");
            assert_eq!(clean("error", &borrowed(&props)).map(|p| p.len()), Some(6), "{error:?}");
        }
    }

    #[test]
    fn every_kind_status_and_reason_the_app_gives_is_on_the_list() {
        for error in [
            Error::NotConfigured,
            Error::Denied("x".into()),
            Error::Timeout,
            Error::MissingScope,
            Error::NoAccess,
            Error::FileTooLarge,
            Error::UnsupportedFile,
            Error::network("x".into()),
            Error::other("x".into()),
        ] {
            assert!(clean("error", &borrowed(&error_props("drive_upload", &error).unwrap())).is_some(), "{error:?}");
        }
        for status in [400, 401, 403, 404, 409, 410, 411, 412, 413, 429, 500, 502, 503] {
            let error = Error::Google { status, message: String::new(), reason: None };
            assert_eq!(error_props("reminder_sound", &error).unwrap()[2], ("status", status.to_string()));
        }
        for reason in ERROR_REASONS {
            let error = Error::Google { status: 400, message: String::new(), reason: Some((*reason).into()) };
            assert_eq!(error_props("file_share", &error).unwrap()[3], ("reason", (*reason).to_owned()));
        }
    }

    #[test]
    fn an_error_goes_with_the_line_of_our_code_it_came_from() {
        let line = line!() + 1;
        let made = Error::other("C:\\Users\\Arseni\\a.wav".into());
        assert_eq!(error_props("drive_upload", &made).unwrap()[5], ("place", format!("src/telemetry/failures.rs:{line}")));
        assert_eq!(error_props("drive_upload", &Error::Timeout).unwrap()[5], ("place", "none".to_owned()));
    }

    fn cause(error: impl Into<Error>) -> &'static str {
        let cause = error_cause(&error.into());
        assert!(ERROR_CAUSES.contains(&cause), "{cause}");
        cause
    }

    async fn served(answer: &'static [u8]) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        tokio::spawn(async move {
            use tokio::io::{AsyncReadExt, AsyncWriteExt};
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = [0; 1024];
            let _ = socket.read(&mut request).await;
            let _ = socket.write_all(answer).await;
            tokio::time::sleep(std::time::Duration::from_millis(if answer.is_empty() { 2000 } else { 0 })).await;
        });
        address.to_string()
    }

    #[tokio::test]
    async fn a_network_failure_is_told_by_what_the_connection_did() {
        let direct = reqwest::Client::builder().no_proxy().build().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);
        assert_eq!(cause(direct.get(&closed).send().await.unwrap_err()), "connect_refused");
        assert_eq!(cause(direct.get("http://calm-calendar.invalid/").send().await.unwrap_err()), "dns");
        let silent = served(b"").await;
        let impatient = reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_millis(300)).build().unwrap();
        assert_eq!(cause(impatient.get(format!("http://{silent}/")).send().await.unwrap_err()), "timeout");
        let hanging_up = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hung_up = format!("http://{}/", hanging_up.local_addr().unwrap());
        tokio::spawn(async move { drop(hanging_up.accept().await) });
        assert_eq!(cause(direct.get(&hung_up).send().await.unwrap_err()), "reset");
        let short = served(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc").await;
        assert_eq!(cause(direct.get(format!("http://{short}/")).send().await.unwrap().text().await.unwrap_err()), "body");
        let portal = served(b"HTTP/1.1 200 OK\r\nContent-Length: 6\r\n\r\n<html>").await;
        let not_json = direct.get(format!("http://{portal}/")).send().await.unwrap().json::<serde_json::Value>().await.unwrap_err();
        assert_eq!(cause(not_json), "bad_response");
        assert_eq!(cause(direct.get("http://0.0.0.1/").send().await.unwrap_err()), "unreachable");
        let proxy = served(b"HTTP/1.1 407 Proxy Authentication Required\r\n\r\n").await;
        let behind_proxy = reqwest::Client::builder().proxy(reqwest::Proxy::all(format!("http://{proxy}")).unwrap()).build().unwrap();
        assert_eq!(cause(behind_proxy.get("https://example.com/").send().await.unwrap_err()), "proxy");
        let plain = served(b"HTTP/1.1 200 OK\r\n\r\n").await;
        assert_eq!(cause(direct.get(format!("https://{plain}/")).send().await.unwrap_err()), "tls");
    }

    #[tokio::test]
    async fn a_failed_calendar_feed_keeps_what_the_connection_did() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = format!("http://{}/a.ics", listener.local_addr().unwrap());
        drop(listener);
        assert_eq!(cause(crate::feeds::fetch(&closed).await.unwrap_err()), "connect_refused");
        let short = served(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nabc").await;
        assert_eq!(cause(crate::feeds::fetch(&format!("http://{short}/a.ics")).await.unwrap_err()), "body");
    }

    #[tokio::test]
    async fn a_failed_update_download_keeps_what_the_connection_did() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = format!("http://{}/setup.exe", listener.local_addr().unwrap());
        drop(listener);
        let refused = reqwest::Client::builder().no_proxy().build().unwrap().get(&closed).send().await.unwrap_err();
        assert_eq!(cause(crate::updater::app_error(tauri_plugin_updater::Error::Reqwest(refused))), "connect_refused");
    }

    /// A server whose certificate no authority signed: Windows' store does not trust it
    fn served_with_unknown_certificate() -> u16 {
        use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
        let certificate = CertificateDer::from(include_bytes!("../../tests/fixtures/self-signed.der").to_vec());
        let key = PrivatePkcs8KeyDer::from(include_bytes!("../../tests/fixtures/self-signed.key.der").to_vec());
        let config = rustls::ServerConfig::builder_with_provider(std::sync::Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![certificate], key.into())
            .unwrap();
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            let mut connection = rustls::ServerConnection::new(std::sync::Arc::new(config)).unwrap();
            let _ = connection.complete_io(&mut socket);
        });
        port
    }

    #[tokio::test]
    async fn a_certificate_windows_does_not_trust_is_told_apart_from_other_tls_failures() {
        let port = served_with_unknown_certificate();
        let direct = reqwest::Client::builder().no_proxy().build().unwrap();
        assert_eq!(cause(direct.get(format!("https://localhost:{port}/")).send().await.unwrap_err()), "tls_cert");
    }

    #[test]
    fn a_network_failure_seen_only_out_there_is_told_by_its_words() {
        let network = |text: &str| cause(Error::network(text.into()));
        let cases = [
            ("error sending request: client error (Connect): invalid peer certificate: UnknownIssuer", "tls_cert"),
            ("builder error", "other"),
        ];
        for (text, expected) in cases {
            assert_eq!(network(text), expected, "{text}");
        }
    }

    /// The words and socket codes of Windows
    #[cfg(windows)]
    #[test]
    fn a_socket_failure_seen_only_out_there_is_told_by_its_windows_code() {
        let network = |text: &str| cause(Error::network(text.into()));
        let cases = [
            ("error sending request: client error (Connect): tcp connect error: Превышен таймаут. (os error 10060)", "connect_timeout"),
            ("error sending request: client error (SendRequest): connection error: Удалённый хост принудительно разорвал существующее подключение. (os error 10054)", "reset"),
            ("error sending request: client error (SendRequest): connection error: Программа на вашем хост-компьютере разорвала установленное подключение. (os error 10053)", "reset"),
            ("error sending request: client error (SendRequest): connection error: Операция ввода/вывода была прервана из-за завершения потока команд или по запросу приложения. (os error 995)", "other"),
        ];
        for (text, expected) in cases {
            assert_eq!(network(text), expected, "{text}");
        }
    }

    #[test]
    fn a_system_failure_goes_by_its_windows_code() {
        let io = |code| cause(std::io::Error::from_raw_os_error(code));
        for (code, expected) in [(2, "os_2"), (5, "os_5"), (17, "os_17"), (32, "os_32"), (112, "os_112"), (1450, "os_1450"), (87, "os_other")] {
            assert_eq!(io(code), expected, "{code}");
        }
        assert_eq!(io(0x8007_0005_u32 as i32), "os_5");
        assert_eq!(io(0x8000_4005_u32 as i32), "os_other");
        assert_eq!(cause(std::io::Error::other("no code")), "none");
    }

    #[cfg(windows)]
    #[test]
    fn a_windows_failure_with_a_win32_code_goes_by_that_code() {
        use windows::core::{Error as WindowsError, HRESULT};
        let refused = || WindowsError::from_hresult(HRESULT(0x8007_0005_u32 as i32));
        assert_eq!(cause(std::io::Error::from(refused())), "os_5");
        assert_eq!(cause(Error::other(refused().to_string())), "os_5");
        let unspecified = WindowsError::from_hresult(HRESULT(0x8000_4005_u32 as i32));
        assert_eq!(cause(Error::other(unspecified.to_string())), "os_other");
        let without_text = WindowsError::from_hresult(HRESULT(0xA000_1234_u32 as i32));
        assert_eq!(without_text.to_string(), "0xA0001234");
        assert_eq!(cause(Error::other(without_text.to_string())), "os_other");
    }

    #[test]
    fn a_hex_code_counts_only_as_the_whole_text_or_in_brackets() {
        let other = |text: &str| cause(Error::other(text.into()));
        assert_eq!(other("unexpected byte 0x1F"), "none");
        assert_eq!(other("0x80070005"), "os_5");
        assert_eq!(other("0x1F: access denied (0x80070005)"), "os_5");
    }

    #[test]
    fn a_credential_store_failure_goes_by_what_the_store_said() {
        let refused = || Box::new(std::io::Error::from_raw_os_error(5));
        assert_eq!(cause(keyring::Error::NoEntry), "no_entry");
        assert_eq!(cause(keyring::Error::NoStorageAccess(refused())), "no_storage_access");
        assert_eq!(cause(keyring::Error::PlatformFailure(refused())), "platform");
        assert_eq!(cause(keyring::Error::BadEncoding(vec![0xff])), "bad_encoding");
        assert_eq!(cause(keyring::Error::TooLong("x".into(), 1)), "other");
    }

    #[test]
    fn every_cause_goes_with_the_error_and_is_on_the_list() {
        let errors = [
            Error::from(std::io::Error::from_raw_os_error(5)),
            Error::from(keyring::Error::NoEntry),
            Error::network("error sending request: operation timed out".into()),
            Error::other("Google did not return a refresh token".into()),
            Error::Google { status: 403, message: "x".into(), reason: None },
            Error::Timeout,
        ];
        let causes: Vec<String> = errors.iter().map(|e| error_props("drive_upload", e).unwrap()[4].1.clone()).collect();
        assert_eq!(causes, ["os_5", "no_entry", "timeout", "none", "none", "none"]);
        for error in &errors {
            assert!(clean("error", &borrowed(&error_props("drive_upload", error).unwrap())).is_some(), "{error:?}");
        }
    }

    #[test]
    fn a_sign_in_that_expired_or_was_cancelled_is_not_an_error() {
        assert_eq!(error_props("events_list", &Error::NotSignedIn), None);
        assert_eq!(error_props("drive_upload", &Error::Cancelled), None);
    }

    #[test]
    fn a_panic_is_placed_by_its_file_relative_to_the_crate_and_its_line() {
        let cases = [
            (r"src\sync.rs", 214, "src/sync.rs:214"),
            ("src/google/client.rs", 9, "src/google/client.rs:9"),
            (r"C:\Users\Arseni\.cargo\registry\src\index.crates.io-1949cf8c6b5b557f\tokio-1.48.0\src\runtime\park.rs", 12, "tokio-1.48.0/src/runtime/park.rs:12"),
            ("/rustc/90b35a6239c3d8bdabc530a6a0816f7ff89a0aaf/library/core/src/option.rs", 2011, "library/core/src/option.rs:2011"),
            (r"C:\Users\Arseni\projects\calm\src\sync.rs", 1, "other"),
            (r"C:\Users\Arseni\.cargo\git\checkouts\tray-1a2b\3c4d\src\lib.rs", 1, "other"),
            ("src/sync.rs", 0, "other"),
            ("src/Dentist at 5.rs", 3, "other"),
            ("", 1, "other"),
        ];
        for (file, line, place) in cases {
            assert_eq!(source_place(file, line), place, "{file}:{line}");
            assert!(clean("panic", &[("place", &source_place(file, line)), ("count", "1")]).is_some(), "{file}");
        }
    }

    #[test]
    fn a_panic_in_this_crate_is_placed_in_its_sources() {
        let here = std::panic::Location::caller();
        assert_eq!(source_place(here.file(), here.line()), format!("src/telemetry/failures.rs:{}", here.line()));
    }

    #[test]
    fn a_window_error_is_recorded_by_type_window_and_bundle_frames_from_fixed_lists() {
        let frames = "index-B1a2.js:1:2345,index-B1a2.js:1:99";
        assert_eq!(window_error_props("widget", "TypeError", frames), [("type", "TypeError"), ("window", "widget"), ("frames", frames)]);
        assert_eq!(
            window_error_props("me@gmail.com", "Cannot read properties of undefined", "index.js:1:2 me@gmail.com"),
            [("type", "other"), ("window", "other"), ("frames", "none")]
        );
        for window in [crate::desktop::MAIN, crate::desktop::WIDGET, crate::desktop::ALERT, crate::desktop::AGENDA, crate::quick::QUICK, crate::settings::SETTINGS] {
            assert_eq!(window_error_props(window, "Error", "none")[1], ("window", window));
        }
        for kind in WINDOW_ERROR_TYPES {
            let mut props = window_error_props("main", kind, "none").to_vec();
            props.push(("count", "1"));
            assert!(clean("window_error", &props).is_some(), "{kind}");
        }
    }

    #[test]
    fn a_failed_sign_in_is_recorded_by_kind_without_the_error_text() {
        let failures = [
            (Error::Cancelled, "cancelled"),
            (Error::Timeout, "timeout"),
            (Error::Denied("access_denied".into()), "denied"),
            (Error::MissingScope, "missing_scope"),
            (Error::Google { status: 400, message: "me@gmail.com is not allowed".into(), reason: None }, "google_error"),
            (Error::network("dns".into()), "network"),
            (Error::NotConfigured, "other"),
            (Error::other("Google did not return a refresh token".into()), "other"),
        ];
        for (error, kind) in failures {
            assert_eq!(sign_in_failure(&error), kind);
            assert_eq!(clean("sign_in_failed", &[("kind", sign_in_failure(&error))]), Some(Props::from([("kind".into(), kind.into())])));
        }
    }
}
