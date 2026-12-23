use serde::{Serialize, Serializer, ser::SerializeStruct};
use std::panic::Location;

/// The line of our code where a failure was made, or where `?` or `.into()` passed it on. Made only by the
/// constructors and the `From` conversions here: `map_err(Error::from)` would give a line inside `core`
#[derive(Clone, Copy, Debug)]
pub struct Place(&'static Location<'static>);

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("Google OAuth client is not configured")]
    NotConfigured,
    #[error("Not signed in to Google")]
    NotSignedIn,
    #[error("Sign-in denied: {0}")]
    Denied(String),
    #[error("Sign-in timed out")]
    Timeout,
    #[error("Sign-in cancelled")]
    Cancelled,
    #[error("Calendar scopes were not granted")]
    MissingScope,
    #[error("The account has not given the permission for this")]
    NoAccess,
    #[error("The file is too large")]
    FileTooLarge,
    #[error("The file is not a WAV or MP3 sound")]
    UnsupportedFile,
    // the UI parses "403: text" and writes its own message with the code
    // reason: Google's own code for the refusal ("rateLimitExceeded"), never shown
    #[error("{status}: {message}")]
    Google { status: u16, message: String, reason: Option<String> },
    /// the app itself held the request back: Google refused the account for too many of them a little earlier
    #[error("Google asked the app to wait")]
    Paused { left: std::time::Duration },
    #[error("Network: {text}")]
    Network { text: String, at: Place },
    /// what the computer keeps for the app, the saved sign-ins and the list of accounts, was not given out now:
    /// it says nothing about the accounts, and the same may work a little later
    #[error("{text}")]
    Unavailable { text: String, at: Place },
    /// the computer did not let the app write or delete what it keeps for the accounts: the change was not made
    #[error("{text}")]
    NotSaved { text: String, at: Place },
    #[error("{text}")]
    Other { text: String, at: Place },
}

impl Error {
    #[track_caller]
    pub fn network(text: String) -> Self {
        Error::Network { text, at: Place(Location::caller()) }
    }

    #[track_caller]
    pub fn unavailable(text: String) -> Self {
        Error::Unavailable { text, at: Place(Location::caller()) }
    }

    #[track_caller]
    pub fn not_saved(text: String) -> Self {
        Error::NotSaved { text, at: Place(Location::caller()) }
    }

    #[track_caller]
    pub fn other(text: String) -> Self {
        Error::Other { text, at: Place(Location::caller()) }
    }

    /// Where a network or other failure came from. The other kinds are told by the operation itself
    pub fn place(&self) -> Option<&'static Location<'static>> {
        match self {
            Error::Network { at, .. } | Error::Unavailable { at, .. } | Error::NotSaved { at, .. } | Error::Other { at, .. } => Some(at.0),
            _ => None,
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Error::NotConfigured => "not_configured",
            Error::NotSignedIn => "not_signed_in",
            Error::Denied(_) => "denied",
            Error::Timeout => "timeout",
            Error::Cancelled => "cancelled",
            Error::MissingScope => "missing_scope",
            Error::NoAccess => "no_access",
            Error::FileTooLarge => "file_too_large",
            Error::UnsupportedFile => "unsupported_file",
            Error::Google { .. } => "google",
            Error::Paused { .. } => "paused",
            Error::Network { .. } => "network",
            Error::Unavailable { .. } => "unavailable",
            Error::NotSaved { .. } => "not_saved",
            Error::Other { .. } => "other",
        }
    }
}

// The error goes to the frontend as a { kind, message } object, with Google's reason when it gave one and the
// milliseconds left of a pause
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let mut st = s.serialize_struct("Error", 4)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        match self {
            Error::Google { reason: Some(reason), .. } => st.serialize_field("reason", reason)?,
            _ => st.skip_field("reason")?,
        }
        match self {
            Error::Paused { left } => st.serialize_field("retryIn", &left.as_nanos().div_ceil(1_000_000))?,
            _ => st.skip_field("retryIn")?,
        }
        st.end()
    }
}

impl From<reqwest::Error> for Error {
    #[track_caller]
    fn from(e: reqwest::Error) -> Self {
        let e = e.without_url();
        let mut text = e.to_string();
        let mut cause = std::error::Error::source(&e);
        while let Some(c) = cause {
            text = format!("{text}: {c}");
            cause = c.source();
        }
        Error::network(text)
    }
}

impl From<std::io::Error> for Error {
    #[track_caller]
    fn from(e: std::io::Error) -> Self {
        Error::other(e.to_string())
    }
}

impl From<keyring::Error> for Error {
    #[track_caller]
    fn from(e: keyring::Error) -> Self {
        Error::unavailable(format!("Credential store: {e}"))
    }
}

impl From<serde_json::Error> for Error {
    #[track_caller]
    fn from(e: serde_json::Error) -> Self {
        Error::other(e.to_string())
    }
}

impl From<url::ParseError> for Error {
    #[track_caller]
    fn from(e: url::ParseError) -> Self {
        Error::other(e.to_string())
    }
}

pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_kind_matches_the_name_the_interface_checks() {
        let cases = [
            (Error::NotConfigured, "not_configured"),
            (Error::NotSignedIn, "not_signed_in"),
            (Error::Denied("access_denied".into()), "denied"),
            (Error::Timeout, "timeout"),
            (Error::Cancelled, "cancelled"),
            (Error::MissingScope, "missing_scope"),
            (Error::NoAccess, "no_access"),
            (Error::FileTooLarge, "file_too_large"),
            (Error::UnsupportedFile, "unsupported_file"),
            (Error::Google { status: 403, message: "x".into(), reason: None }, "google"),
            (Error::Paused { left: std::time::Duration::ZERO }, "paused"),
            (Error::network("x".into()), "network"),
            (Error::unavailable("x".into()), "unavailable"),
            (Error::not_saved("x".into()), "not_saved"),
            (Error::other("x".into()), "other"),
        ];
        for (error, kind) in cases {
            assert_eq!(error.kind(), kind);
        }
    }

    #[test]
    fn a_network_or_other_failure_knows_the_line_that_made_it() {
        let line = line!() + 1;
        let made = [Error::other("disk full".into()), Error::network("dns error".into()), Error::unavailable("locked".into()), Error::not_saved("full".into())];
        for error in made {
            let at = error.place().unwrap();
            assert_eq!((at.file().replace('\\', "/"), at.line()), ("src/error.rs".to_owned(), line));
        }
        assert!(Error::Timeout.place().is_none());
        assert!(Error::Google { status: 403, message: "x".into(), reason: None }.place().is_none());
    }

    fn line_of(error: Error) -> (String, u32) {
        let at = error.place().unwrap();
        (at.file().replace('\\', "/"), at.line())
    }

    #[tokio::test]
    async fn a_failure_of_every_library_passed_on_by_the_question_mark_knows_that_line() {
        let here = |line| ("src/error.rs".to_owned(), line);
        let first = line!() + 1;
        fn io() -> Result<Vec<u8>> { Ok(std::fs::read("no such file here")?) }
        fn json() -> Result<u8> { Ok(serde_json::from_str("x")?) }
        fn url() -> Result<url::Url> { Ok(url::Url::parse("")?) }
        fn keyring() -> Result<()> { Err(keyring::Error::NoEntry)? }
        async fn network(url: &str) -> Result<reqwest::Response> { Ok(reqwest::Client::builder().no_proxy().build()?.get(url).send().await?) }
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed = format!("http://{}/", listener.local_addr().unwrap());
        drop(listener);
        assert_eq!(line_of(io().unwrap_err()), here(first));
        assert_eq!(line_of(json().unwrap_err()), here(first + 1));
        assert_eq!(line_of(url().unwrap_err()), here(first + 2));
        assert_eq!(line_of(keyring().unwrap_err()), here(first + 3));
        assert_eq!(line_of(network(&closed).await.unwrap_err()), here(first + 4));
    }

    #[test]
    fn the_place_stays_out_of_what_the_interface_gets() {
        let error = Error::other("disk full".into());
        assert_eq!(serde_json::to_value(&error).unwrap(), serde_json::json!({ "kind": "other", "message": "disk full" }));
    }

    #[tokio::test]
    async fn network_error_leaves_the_request_address_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/calendars/someone%40gmail.com/events", listener.local_addr().unwrap());
        drop(listener);
        let error: Error = reqwest::Client::builder().no_proxy().build().unwrap().get(&url).send().await.unwrap_err().into();
        let message = error.to_string();
        assert!(message.starts_with("Network: "), "{message}");
        assert!(!message.contains("gmail"), "{message}");
        assert!(!message.contains("127.0.0.1"), "{message}");
    }

    #[test]
    fn a_pause_tells_the_interface_how_long_it_lasts() {
        let paused = Error::Paused { left: std::time::Duration::from_secs(90) };
        assert_eq!(
            serde_json::to_value(&paused).unwrap(),
            serde_json::json!({ "kind": "paused", "message": "Google asked the app to wait", "retryIn": 90_000 })
        );
        let almost = Error::Paused { left: std::time::Duration::from_micros(1_500) };
        assert_eq!(serde_json::to_value(&almost).unwrap()["retryIn"], 2);
    }

    #[test]
    fn reaches_the_interface_as_kind_message_and_googles_reason() {
        let error = Error::Google { status: 403, message: "Rate limit".into(), reason: Some("rateLimitExceeded".into()) };
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "kind": "google", "message": "403: Rate limit", "reason": "rateLimitExceeded" })
        );
        let without = Error::Google { status: 404, message: "Not Found".into(), reason: None };
        assert_eq!(serde_json::to_value(&without).unwrap(), serde_json::json!({ "kind": "google", "message": "404: Not Found" }));
    }
}
