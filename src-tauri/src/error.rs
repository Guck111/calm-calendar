use serde::{Serialize, Serializer, ser::SerializeStruct};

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
    #[error("Network: {0}")]
    Network(String),
    #[error("{0}")]
    Other(String),
}

impl Error {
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
            Error::Network(_) => "network",
            Error::Other(_) => "other",
        }
    }
}

// The error goes to the frontend as a { kind, message } object
impl Serialize for Error {
    fn serialize<S: Serializer>(&self, s: S) -> std::result::Result<S::Ok, S::Error> {
        let mut st = s.serialize_struct("Error", 2)?;
        st.serialize_field("kind", self.kind())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

impl From<reqwest::Error> for Error {
    fn from(e: reqwest::Error) -> Self {
        let e = e.without_url();
        let mut text = e.to_string();
        let mut cause = std::error::Error::source(&e);
        while let Some(c) = cause {
            text = format!("{text}: {c}");
            cause = c.source();
        }
        Error::Network(text)
    }
}

impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Other(e.to_string())
    }
}

impl From<keyring::Error> for Error {
    fn from(e: keyring::Error) -> Self {
        Error::Other(format!("Credential store: {e}"))
    }
}

impl From<serde_json::Error> for Error {
    fn from(e: serde_json::Error) -> Self {
        Error::Other(e.to_string())
    }
}

impl From<url::ParseError> for Error {
    fn from(e: url::ParseError) -> Self {
        Error::Other(e.to_string())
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
            (Error::Network("x".into()), "network"),
            (Error::Other("x".into()), "other"),
        ];
        for (error, kind) in cases {
            assert_eq!(error.kind(), kind);
        }
    }

    #[tokio::test]
    async fn network_error_leaves_the_request_address_out() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/calendars/someone%40gmail.com/events", listener.local_addr().unwrap());
        drop(listener);
        let error: Error = reqwest::get(&url).await.unwrap_err().into();
        let message = error.to_string();
        assert!(message.starts_with("Network: "), "{message}");
        assert!(!message.contains("gmail"), "{message}");
        assert!(!message.contains("127.0.0.1"), "{message}");
    }

    #[test]
    fn reaches_the_interface_as_kind_and_message() {
        let error = Error::Google { status: 403, message: "Rate limit".into(), reason: Some("rateLimitExceeded".into()) };
        assert_eq!(
            serde_json::to_value(&error).unwrap(),
            serde_json::json!({ "kind": "google", "message": "403: Rate limit" })
        );
    }
}
