//! Narrow proxy to the Google Calendar, Tasks and Drive APIs. Tokens never leave the Rust side:
//! the frontend passes only the method, path, parameters and request body.

use crate::error::{Error, Result};
use crate::oauth::{Auth, Feature};
use crate::traffic::{Purpose, Traffic};
use reqwest::Method;
use serde_json::Value;
use tauri::{AppHandle, Manager};
use url::Url;

const API_BASE: &str = "https://www.googleapis.com";
const CALENDAR_PREFIX: &str = "/calendar/v3/";
const TASKS_PREFIX: &str = "/tasks/v1/";
/// only the files themselves (sharing, trash); uploads go through their own command
const DRIVE_PREFIX: &str = "/drive/v3/files/";
const ALLOWED_PREFIXES: [&str; 3] = [CALENDAR_PREFIX, TASKS_PREFIX, DRIVE_PREFIX];
const FREEBUSY_PATH: &str = "/calendar/v3/freeBusy";

fn allowed(path: &str) -> bool {
    ALLOWED_PREFIXES.iter().any(|p| path.starts_with(p))
}

/// The optional permission a path needs; None — the calendar permissions every account has
fn feature_for(path: &str) -> Option<Feature> {
    if path.starts_with(TASKS_PREFIX) {
        Some(Feature::Tasks)
    } else if path.starts_with(DRIVE_PREFIX) {
        Some(Feature::Drive)
    } else if path == FREEBUSY_PATH {
        Some(Feature::Freebusy)
    } else {
        None
    }
}

/// The lists of calendars, events and tasks fill the windows. A list of events by iCalUID is a step of changing a series
fn purpose(method: &Method, url: &Url) -> Purpose {
    let path = url.path();
    let events = path.ends_with("/events") && !url.query_pairs().any(|(name, _)| name == "iCalUID");
    let list = events || path.ends_with("/users/me/calendarList") || path.starts_with(TASKS_PREFIX);
    if method == Method::GET && list { Purpose::Screen } else { Purpose::Action }
}

/// Whether the failure is Google's or the network's: a request the app held back did not fail
pub fn counts(error: &Error) -> bool {
    !matches!(error, Error::Paused { .. })
}

/// The failure for the window. A calendar read Google refused for too many requests waits like the ones held back after it
pub fn for_window(traffic: &Traffic, account: &str, method: &str, path: &str, error: Error) -> Error {
    if method.eq_ignore_ascii_case("GET") && path.starts_with(CALENDAR_PREFIX) { traffic.with_pause(account, error) } else { error }
}

fn parse_method(method: &str) -> Result<Method> {
    match method.to_ascii_uppercase().as_str() {
        "GET" => Ok(Method::GET),
        "POST" => Ok(Method::POST),
        "PATCH" => Ok(Method::PATCH),
        "PUT" => Ok(Method::PUT),
        "DELETE" => Ok(Method::DELETE),
        other => Err(Error::other(format!("Method {other} is not supported"))),
    }
}

fn build_url(path: &str, query: &[(String, String)]) -> Result<Url> {
    #[track_caller]
    fn rejected() -> Error {
        Error::other("API path is not allowed".into())
    }
    // calendar and event ids are encoded whole, so dot segments,
    // backslashes, "?" and "#" can't be in the path — neither raw nor encoded
    let lower = path.to_ascii_lowercase();
    if !allowed(path)
        || path.contains("..")
        || path.contains("://")
        || lower.contains("%2e")
        || lower.contains("%2f%2e")
        || path.contains('\\')
        || path.contains('?')
        || path.contains('#')
    {
        return Err(rejected());
    }
    let mut url = Url::parse(&format!("{API_BASE}{path}"))?;
    // the final check is on the already parsed URL: the parser drops tabs and newlines and then resolves
    // the dot segments they hid. The scheme and host can't change: the path starts with "/" after a fixed base
    if !allowed(url.path()) {
        return Err(rejected());
    }
    if !query.is_empty() {
        url.query_pairs_mut().extend_pairs(query.iter());
    }
    Ok(url)
}

/// Google refused because the token lacks the permission (it was not ticked at sign-in)
fn lacks_permission(status: u16, body: &Value) -> bool {
    let reason = |pointer: &str, field: &str, wanted: &str| {
        body.pointer(pointer)
            .and_then(Value::as_array)
            .is_some_and(|list| list.iter().any(|e| e.get(field).and_then(Value::as_str) == Some(wanted)))
    };
    status == 403
        && (reason("/error/errors", "reason", "insufficientPermissions")
            || reason("/error/details", "reason", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"))
}

pub(crate) async fn google_error(resp: reqwest::Response) -> Error {
    let status = resp.status().as_u16();
    let body: Value = resp.json().await.unwrap_or(Value::Null);
    if lacks_permission(status, &body) {
        return Error::NoAccess;
    }
    Error::Google { status, message: error_message(&body), reason: error_reason(&body) }
}

/// Google's code for why it refused ("rateLimitExceeded"): the older APIs give it in errors, the newer in details
fn error_reason(body: &Value) -> Option<String> {
    ["/error/errors/0/reason", "/error/details/0/reason"]
        .iter()
        .find_map(|pointer| body.pointer(pointer).and_then(Value::as_str))
        .map(str::to_owned)
}

fn error_message(body: &Value) -> String {
    body.pointer("/error/message")
        .and_then(Value::as_str)
        .unwrap_or("unknown error")
        .to_owned()
}

fn prepared(http: &reqwest::Client, method: &Method, url: &Url, token: &str, body: Option<&Value>) -> reqwest::RequestBuilder {
    let req = http.request(method.clone(), url.clone()).bearer_auth(token);
    match body {
        Some(b) => req.json(b),
        None => req.header(reqwest::header::CONTENT_LENGTH, 0),
    }
}

/// What Google answered to the request with a token of the account: one retry if the token suddenly became invalid.
/// Google refusing the fresh one too means a new sign-in
pub(crate) async fn authorized<T, Token, Sent>(
    auth: &Auth,
    account: &str,
    token: impl Fn() -> Token,
    send: impl Fn(String) -> Sent,
) -> Result<T>
where
    Token: Future<Output = Result<String>>,
    Sent: Future<Output = Result<T>>,
{
    for _ in 0..2 {
        match send(token().await?).await {
            Err(Error::Google { status: 401, .. }) => auth.forget_access_token(account).await,
            answer => return answer,
        }
    }
    Err(Error::NotSignedIn)
}

pub async fn request(
    app: &AppHandle,
    auth: &Auth,
    account: &str,
    method: &str,
    path: &str,
    query: Vec<(String, String)>,
    body: Option<Value>,
) -> Result<Value> {
    let method = parse_method(method)?;
    let url = build_url(path, &query)?;
    // no request for what the account did not allow: the interface offers "Give access" instead
    if let Some(feature) = feature_for(path)
        && !auth.has_feature(app, account, feature)?
    {
        return Err(Error::NoAccess);
    }

    ask(&app.state::<Traffic>(), auth, account, || auth.access_token(app, account), &method, &url, body.as_ref()).await
}

/// Every request to Google goes through here, so that a pause of the account holds back its reads
async fn ask<Token: Future<Output = Result<String>>>(
    traffic: &Traffic,
    auth: &Auth,
    account: &str,
    token: impl Fn() -> Token,
    method: &Method,
    url: &Url,
    body: Option<&Value>,
) -> Result<Value> {
    let limited = url.path().starts_with(CALENDAR_PREFIX).then_some(account);
    let send = |token: String| {
        let request = prepared(auth.http(), method, url, &token, body);
        traffic.send(purpose(method, url), limited, async { read(request.send().await?).await })
    };
    authorized(auth, account, token, send).await
}

async fn read(resp: reqwest::Response) -> Result<Value> {
    let status = resp.status();
    if !status.is_success() {
        return Err(google_error(resp).await);
    }
    if status == reqwest::StatusCode::NO_CONTENT {
        return Ok(Value::Null);
    }
    let text = resp.text().await?;
    Ok(if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text)? })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// the outcome when Google answers with these statuses in turn, and the tokens it was asked with
    async fn asked(statuses: &[u16]) -> (Result<&'static str>, Vec<String>) {
        let auth = Auth::new(String::new());
        let given = std::cell::Cell::new(0);
        let sent = std::cell::RefCell::new(vec![]);
        let token = || {
            given.set(given.get() + 1);
            std::future::ready(Ok(format!("token {}", given.get())))
        };
        let send = |token: String| {
            let status = statuses[sent.borrow().len()];
            sent.borrow_mut().push(token);
            std::future::ready(if status == 200 { Ok("answer") } else { Err(Error::Google { status, message: String::new(), reason: None }) })
        };
        let result = authorized(&auth, "me@gmail.com", token, send).await;
        (result, sent.into_inner())
    }

    #[tokio::test]
    async fn a_token_google_refuses_is_renewed_once_and_a_fresh_one_refused_too_asks_to_sign_in() {
        assert!(matches!(asked(&[200]).await, (Ok("answer"), sent) if sent == ["token 1"]));
        assert!(matches!(asked(&[401, 200]).await, (Ok("answer"), sent) if sent == ["token 1", "token 2"]));
        assert!(matches!(asked(&[401, 401]).await, (Err(Error::NotSignedIn), sent) if sent.len() == 2));
        assert!(matches!(asked(&[403]).await, (Err(Error::Google { status: 403, .. }), sent) if sent.len() == 1));
    }

    #[tokio::test]
    async fn an_answer_without_a_body_is_empty_and_a_refusal_keeps_its_status() {
        let answered = async |status: &'static str, body: &'static str| {
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let url = format!("http://{}/", listener.local_addr().unwrap());
            tokio::spawn(async move {
                let (mut stream, _) = listener.accept().await.unwrap();
                crate::test_server::read_request(&mut stream).await;
                let answer = format!("HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
                tokio::io::AsyncWriteExt::write_all(&mut stream, answer.as_bytes()).await.unwrap();
            });
            read(reqwest::Client::builder().no_proxy().build().unwrap().get(url).send().await.unwrap()).await
        };
        assert_eq!(answered("200 OK", r#"{"id":"e"}"#).await.unwrap(), serde_json::json!({ "id": "e" }));
        assert_eq!(answered("200 OK", " ").await.unwrap(), Value::Null);
        assert_eq!(answered("204 No Content", "").await.unwrap(), Value::Null);
        assert!(matches!(answered("410 Gone", "{}").await, Err(Error::Google { status: 410, .. })));
        assert!(matches!(answered("200 OK", "x").await, Err(Error::Other { .. })));
    }

    #[tokio::test]
    async fn after_google_refused_too_many_requests_the_reads_of_that_account_do_not_leave_and_its_changes_do() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let (tell, mut told) = tokio::sync::mpsc::unbounded_channel();
        tokio::spawn(async move {
            for status in std::iter::once("429 Too Many Requests").chain(std::iter::repeat("200 OK")) {
                let (mut stream, _) = listener.accept().await.unwrap();
                let seen = crate::test_server::read_request(&mut stream).await;
                tell.send(format!("{} {} {}", seen.method, seen.target, seen.headers["authorization"])).unwrap();
                let answer = format!("HTTP/1.1 {status}\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}");
                tokio::io::AsyncWriteExt::write_all(&mut stream, answer.as_bytes()).await.unwrap();
            }
        });
        let (traffic, auth) = (Traffic::default(), Auth::new(String::new()));
        let asked = async |account: &str, method: Method, path: &str| {
            let url = Url::parse(&format!("{server}{path}")).unwrap();
            let token = || std::future::ready(Ok(account.to_owned()));
            let body = serde_json::json!({});
            ask(&traffic, &auth, account, token, &method, &url, (method != Method::GET).then_some(&body)).await.map_err(|e| e.kind())
        };
        let events = "/calendar/v3/calendars/primary/events";
        assert_eq!(asked("me", Method::GET, events).await, Err("google"));
        assert_eq!(asked("me", Method::GET, events).await, Err("paused"));
        assert!(asked("me", Method::PATCH, &format!("{events}/e")).await.is_ok());
        assert!(asked("work", Method::GET, events).await.is_ok());
        assert!(asked("me", Method::GET, "/tasks/v1/users/@me/lists").await.is_ok());
        let mut left = vec![];
        while let Ok(request) = told.try_recv() {
            left.push(request);
        }
        assert_eq!(left, [
            format!("GET {events} Bearer me"),
            format!("PATCH {events}/e Bearer me"),
            format!("GET {events} Bearer work"),
            "GET /tasks/v1/users/@me/lists Bearer me".to_owned(),
        ]);
    }

    #[test]
    fn only_the_lists_the_windows_show_wait_out_a_pause() {
        let of = |method, path: &str, query: &[(&str, &str)]| {
            let query: Vec<_> = query.iter().map(|(name, value)| ((*name).to_owned(), (*value).to_owned())).collect();
            purpose(&method, &build_url(path, &query).unwrap())
        };
        for path in ["/calendar/v3/users/me/calendarList", "/calendar/v3/calendars/me%40gmail.com/events", "/tasks/v1/lists/MTIz/tasks"] {
            assert_eq!(of(Method::GET, path, &[("maxResults", "2500")]), Purpose::Screen, "{path}");
        }
        for (method, path) in [
            (Method::POST, "/calendar/v3/calendars/primary/events"),
            (Method::GET, "/calendar/v3/calendars/primary/events/abc"),
            (Method::GET, "/calendar/v3/calendars/primary/events/abc/instances"),
            (Method::DELETE, "/calendar/v3/calendars/primary/events/abc"),
            (Method::POST, "/calendar/v3/freeBusy"),
            (Method::PATCH, "/tasks/v1/lists/MTIz/tasks/abc"),
        ] {
            assert_eq!(of(method, path, &[]), Purpose::Action, "{path}");
        }
        assert_eq!(of(Method::GET, "/calendar/v3/calendars/primary/events", &[("iCalUID", "abc@google.com")]), Purpose::Action);
    }

    #[test]
    fn a_request_the_app_held_back_is_no_failure() {
        assert!(!counts(&Error::Paused { left: std::time::Duration::from_secs(1) }));
        assert!(counts(&Error::Google { status: 403, message: String::new(), reason: Some("rateLimitExceeded".into()) }));
    }

    #[tokio::test]
    async fn a_refused_calendar_read_tells_the_window_how_long_to_wait_and_a_change_or_a_task_list_its_own_reason() {
        let traffic = Traffic::default();
        let refused = || Error::Google { status: 429, message: String::new(), reason: None };
        assert!(traffic.send(Purpose::Screen, Some("me@gmail.com"), std::future::ready(Err::<(), _>(refused()))).await.is_err());
        let kind = |method, path| for_window(&traffic, "me@gmail.com", method, path, refused()).kind();
        assert_eq!(kind("get", "/calendar/v3/calendars/primary/events"), "paused");
        assert_eq!(kind("PATCH", "/calendar/v3/calendars/primary/events/e"), "google");
        assert_eq!(kind("GET", "/tasks/v1/users/@me/lists"), "google");
    }

    #[test]
    fn rejects_foreign_paths() {
        assert!(build_url("/oauth2/v1/userinfo", &[]).is_err());
        assert!(build_url("/calendar/v3/../../x", &[]).is_err());
        assert!(build_url("/calendar/v3/@evil.com/x", &[]).is_ok_and(|u| u.host_str() == Some("www.googleapis.com")));
    }

    #[test]
    fn allows_tasks_drive_files_and_free_busy() {
        for p in [
            "/tasks/v1/users/@me/lists",
            "/tasks/v1/lists/MTIz/tasks",
            "/tasks/v1/lists/MTIz/tasks/abc",
            "/tasks/v1/lists/MTIz/clear",
            "/drive/v3/files/1AbC/permissions",
            "/drive/v3/files/1AbC",
            "/calendar/v3/freeBusy",
        ] {
            assert!(build_url(p, &[]).is_ok(), "{p} must be allowed");
        }
        for p in [
            "/upload/drive/v3/files",
            "/drive/v3/files",
            "/drive/v3/about",
            "/drive/v2/files/1AbC",
            "/tasks/v2/lists/x",
            "/tasks/v1/../../drive/v3/about",
            "/gmail/v1/users/me/messages",
        ] {
            assert!(build_url(p, &[]).is_err(), "{p} must be rejected");
        }
    }

    #[test]
    fn each_optional_api_needs_its_own_permission() {
        assert_eq!(feature_for("/tasks/v1/lists/MTIz/tasks"), Some(Feature::Tasks));
        assert_eq!(feature_for("/drive/v3/files/1AbC/permissions"), Some(Feature::Drive));
        assert_eq!(feature_for("/calendar/v3/freeBusy"), Some(Feature::Freebusy));
        assert_eq!(feature_for("/calendar/v3/calendars/primary/events"), None);
        assert_eq!(feature_for("/calendar/v3/users/me/calendarList"), None);
    }

    #[test]
    fn a_refusal_for_a_missing_permission_is_told_apart_from_other_refusals() {
        let old: Value = serde_json::from_str(
            r#"{"error":{"code":403,"message":"Insufficient Permission","errors":[{"reason":"insufficientPermissions"}]}}"#,
        )
        .unwrap();
        let new: Value = serde_json::from_str(
            r#"{"error":{"code":403,"status":"PERMISSION_DENIED","details":[{"reason":"ACCESS_TOKEN_SCOPE_INSUFFICIENT"}]}}"#,
        )
        .unwrap();
        let limit: Value =
            serde_json::from_str(r#"{"error":{"code":403,"errors":[{"reason":"rateLimitExceeded"}]}}"#).unwrap();
        assert!(lacks_permission(403, &old));
        assert!(lacks_permission(403, &new));
        assert!(!lacks_permission(403, &limit));
        assert!(!lacks_permission(401, &old));
        assert!(!lacks_permission(403, &Value::Null));
    }

    #[test]
    fn rejects_encoded_dot_segments() {
        for p in [
            "/calendar/v3/%2e%2e/%2e%2e/oauth2/v2/userinfo",
            "/calendar/v3/%2E%2E/x",
            "/calendar/v3/.%2e/x",
            "/calendar/v3/calendars\\..\\x",
            "/calendar/v3/x?alt=media",
            "/calendar/v3/x#frag",
        ] {
            assert!(build_url(p, &[]).is_err(), "{p} must be rejected");
        }
    }

    #[test]
    fn keeps_encoded_calendar_id() {
        let url = build_url(
            "/calendar/v3/calendars/en.polish%23holiday%40group.v.calendar.google.com/events",
            &[("singleEvents".into(), "true".into())],
        )
        .unwrap();
        assert!(url.as_str().contains("en.polish%23holiday%40group"));
        assert!(url.as_str().ends_with("?singleEvents=true"));
    }

    #[test]
    fn accepts_only_the_methods_the_calendar_uses() {
        for (name, method) in [
            ("get", Method::GET),
            ("POST", Method::POST),
            ("patch", Method::PATCH),
            ("PUT", Method::PUT),
            ("Delete", Method::DELETE),
        ] {
            assert_eq!(parse_method(name).unwrap(), method);
        }
        assert!(matches!(parse_method("head"), Err(Error::Other { text: m, .. }) if m == "Method HEAD is not supported"));
    }

    #[test]
    fn dot_segments_hidden_by_tabs_or_newlines_are_refused() {
        for p in ["/calendar/v3/.\t./.\t./oauth2/v2/userinfo", "/calendar/v3/.\n./.\r./x"] {
            assert!(build_url(p, &[]).is_err(), "{p:?} must be rejected");
        }
        assert!(build_url("/calendar/v3/a\t/b", &[]).is_ok_and(|u| u.path() == "/calendar/v3/a/b"));
    }

    #[test]
    fn the_two_checks_of_a_path_tell_which_one_refused_it() {
        let line = |path| build_url(path, &[]).unwrap_err().place().unwrap().line();
        assert_ne!(line("/calendar/v3/a..b"), line("/calendar/v3/.\t./.\t./oauth2/v2/userinfo"));
    }

    /// each piece alone, in a path that would otherwise stay inside /calendar/v3/
    #[test]
    fn every_forbidden_piece_is_refused_on_its_own() {
        for p in [
            "/calendar/v3/a..b",
            "/calendar/v3/https://evil.com/x",
            "/calendar/v3/a/%2E%2e/b",
            "/calendar/v3/a\\b",
            "/calendar/v3/a?b",
            "/calendar/v3/a#b",
        ] {
            assert!(build_url(p, &[]).is_err(), "{p} must be rejected");
        }
    }

    #[test]
    fn no_query_leaves_no_question_mark() {
        let url = build_url("/calendar/v3/users/me/calendarList", &[]).unwrap();
        assert_eq!(url.as_str(), "https://www.googleapis.com/calendar/v3/users/me/calendarList");
    }

    #[test]
    fn the_code_google_gives_for_a_refusal_is_kept_apart_from_the_text() {
        let old: Value = serde_json::from_str(r#"{"error":{"message":"Rate Limit Exceeded","errors":[{"reason":"rateLimitExceeded"}]}}"#).unwrap();
        let new: Value = serde_json::from_str(r#"{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"reason":"RATE_LIMIT_EXCEEDED"}]}}"#).unwrap();
        let both: Value = serde_json::from_str(r#"{"error":{"errors":[{"reason":"notFound"}],"details":[{"reason":"RATE_LIMIT_EXCEEDED"}]}}"#).unwrap();
        assert_eq!(error_reason(&old).as_deref(), Some("rateLimitExceeded"));
        assert_eq!(error_reason(&new).as_deref(), Some("RATE_LIMIT_EXCEEDED"));
        assert_eq!(error_reason(&both).as_deref(), Some("notFound"));
        assert_eq!(error_reason(&serde_json::json!({ "error": { "message": "x" } })), None);
        assert_eq!(error_reason(&Value::Null), None);
    }

    #[test]
    fn google_error_text_is_passed_to_the_interface() {
        let body = serde_json::json!({ "error": { "code": 403, "message": "Rate Limit Exceeded" } });
        assert_eq!(error_message(&body), "Rate Limit Exceeded");
        assert_eq!(error_message(&Value::Null), "unknown error");
    }

    const TRICKY: [&str; 16] = ["..", ".", "%2e", "%2E", "%2f", "%2F", "/", "//", "\\", "?", "#", "@", ":", "a", "evil.com", "%00"];

    proptest::proptest! {
        /// whatever path the interface sends, the request stays on the allowed APIs with nothing extra
        #[test]
        fn any_path_stays_inside_the_allowed_apis(
            prefix in proptest::sample::select(ALLOWED_PREFIXES.to_vec()),
            pieces in proptest::collection::vec(proptest::sample::select(TRICKY.to_vec()), 0..12),
            noise in "\\PC{0,12}",
        ) {
            let path = format!("{prefix}{}{noise}", pieces.concat());
            if let Ok(url) = build_url(&path, &[]) {
                proptest::prop_assert_eq!(url.scheme(), "https");
                proptest::prop_assert_eq!(url.host_str(), Some("www.googleapis.com"));
                proptest::prop_assert!(allowed(url.path()));
                proptest::prop_assert!(!url.path().split('/').any(|seg| seg == "." || seg == ".."));
                proptest::prop_assert_eq!(url.query(), None);
                proptest::prop_assert_eq!(url.fragment(), None);
            }
        }
    }

    /// series occurrences and its master event: needed for "this and following"
    #[test]
    fn allows_series_instances() {
        let url = build_url(
            "/calendar/v3/calendars/primary/events/abc123/instances",
            &[("showDeleted".into(), "true".into()), ("timeMax".into(), "2026-11-11T11:00:00.000Z".into())],
        )
        .unwrap();
        assert_eq!(url.path(), "/calendar/v3/calendars/primary/events/abc123/instances");
        assert!(url.as_str().contains("timeMax=2026-11-11T11%3A00%3A00.000Z"));
        assert!(build_url("/calendar/v3/calendars/primary/events/abc_20261111T110000Z", &[]).is_ok());
    }

    /// Sends the request to a stand-in for Google and returns the headers and the body it got
    async fn what_google_gets(method: Method, body: Option<Value>) -> (std::collections::HashMap<String, String>, String) {
        use tokio::io::AsyncWriteExt;
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let url = Url::parse(&format!("http://127.0.0.1:{port}/tasks/v1/lists/l/tasks/t/move")).unwrap();
        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let seen = crate::test_server::read_request(&mut stream).await;
            stream.write_all(b"HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n").await.unwrap();
            (seen.headers, String::from_utf8(seen.body).unwrap())
        });
        prepared(&reqwest::Client::builder().no_proxy().build().unwrap(), &method, &url, "token", body.as_ref()).send().await.unwrap();
        server.await.unwrap()
    }

    /// Google refuses a POST that does not say how long its body is (411 Length Required), and moving a task or an
    /// event to another calendar sends no body
    #[tokio::test]
    async fn a_post_without_a_body_tells_google_its_length_is_zero() {
        let (headers, body) = what_google_gets(Method::POST, None).await;
        assert_eq!(headers.get("content-length").map(String::as_str), Some("0"));
        assert_eq!(body, "");
    }

    #[tokio::test]
    async fn a_body_goes_to_google_as_json() {
        let (headers, body) = what_google_gets(Method::POST, Some(serde_json::json!({ "title": "Call" }))).await;
        assert_eq!(headers.get("content-type").map(String::as_str), Some("application/json"));
        assert_eq!(body, r#"{"title":"Call"}"#);
    }
}
