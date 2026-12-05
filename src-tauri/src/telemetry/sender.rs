//! Sending: only the released app does, every batch signed, to our own server and nowhere else

use super::state::save;
use super::{Telemetry, enabled};
use hmac::{Hmac, Mac};
use sha2::Sha256;
use std::time::Duration;
use tauri::{AppHandle, Manager};

const ENDPOINT: &str = "https://stats.calmcalendar.co.uk/v1/events";
const RELEASE_IDENTIFIER: &str = "com.arseni.calmcalendar";

pub(super) const FIRST_SEND: Duration = Duration::from_secs(15);
const SEND_EVERY: Duration = Duration::from_secs(30 * 60);
const FIRST_RETRY: Duration = Duration::from_secs(60);

/// The key the official build signs its batches with. It is built in at compile time (CALM_STATS_KEY, a
/// repository secret) and kept out of the source: a build somebody compiled for themselves has none
fn stats_key() -> Option<&'static str> {
    usable_key(option_env!("CALM_STATS_KEY"))
}

/// A secret pasted with a line break around it is still the same key; an empty one is no key
fn usable_key(key: Option<&'static str>) -> Option<&'static str> {
    key.map(str::trim).filter(|key| !key.is_empty())
}

/// What goes into the x-calm-signature header: HMAC-SHA256 of the body under the key, in hex.
/// The server makes the same check in analytics/src/signature.ts
fn signature(key: &str, body: &[u8]) -> Option<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(key.as_bytes()).ok()?;
    mac.update(body);
    Some(mac.finalize().into_bytes().iter().map(|byte| format!("{byte:02x}")).collect())
}

/// Only the released app sends: a development or test build has another identifier or is a debug build,
/// and a build somebody compiled for themselves has no signing key
fn sends(identifier: &str, debug_build: bool, official_build: bool) -> bool {
    identifier == RELEASE_IDENTIFIER && !debug_build && official_build
}

#[derive(Debug, PartialEq)]
enum Outcome {
    /// stored, or refused by our server for good: the same batch would be refused again, so it is not kept either
    Done,
    Retry,
}

/// 400 and 413 are the only refusals our server gives. Any other answer (a failure, or a block page or
/// a redirect that something in front of the server put there) keeps the batch for the next try
fn outcome(status: u16) -> Outcome {
    match status {
        200..=299 | 400 | 413 => Outcome::Done,
        _ => Outcome::Retry,
    }
}

/// When to send next: every half an hour, sooner after a failure, backing off up to the usual half an hour
pub(super) fn next_send(failures: u32) -> Duration {
    match failures {
        0 => SEND_EVERY,
        n => FIRST_RETRY.saturating_mul(1u32 << (n - 1).min(16)).min(SEND_EVERY),
    }
}

pub(super) fn build_sends(app: &AppHandle) -> bool {
    sends(&app.config().identifier, cfg!(debug_assertions), stats_key().is_some())
}

/// Sends the queue batch by batch. false — the server could not be reached, try again sooner
pub(super) async fn flush(app: &AppHandle) -> bool {
    let Some(telemetry) = app.try_state::<Telemetry>() else { return true };
    let Some(http) = &telemetry.http else { return true };
    let Some(key) = stats_key() else { return true };
    loop {
        if !enabled(app) {
            return true;
        }
        let (body, batch) = match telemetry.state.lock() {
            Ok(state) if !state.batch().is_empty() => (state.body().to_string().into_bytes(), state.batch().to_vec()),
            _ => return true,
        };
        let Some(signed) = signature(key, &body) else { return true };
        // the exact bytes that are signed are the bytes that are sent
        let request = http
            .post(ENDPOINT)
            .header("content-type", "application/json")
            .header("x-calm-signature", signed)
            .body(body);
        let status = match request.send().await {
            Ok(response) => response.status().as_u16(),
            Err(_) => return false,
        };
        if outcome(status) == Outcome::Retry {
            return false;
        }
        if let Ok(mut state) = telemetry.state.lock() {
            state.sent(&batch);
            save(app, &state);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identifier(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["identifier"].as_str().unwrap().to_owned()
    }

    #[test]
    fn only_the_released_app_sends() {
        let released = identifier(include_str!("../../tauri.conf.json"));
        assert!(sends(&released, false, true));
        // a debug build, and a build without the signing key that somebody compiled for themselves
        assert!(!sends(&released, true, true));
        assert!(!sends(&released, false, false));
        assert!(!sends(&identifier(include_str!("../../tauri.dev.conf.json")), false, true));
        assert!(!sends(&identifier(include_str!("../../tauri.e2e.conf.json")), false, true));
        assert!(!sends("", false, true));
    }

    #[test]
    fn a_batch_is_signed_with_hmac_sha256_in_hex_as_the_server_checks_it() {
        // the well-known test vector; the server checks the same one (analytics/test/ingest.test.ts)
        assert_eq!(
            signature("key", b"The quick brown fox jumps over the lazy dog").as_deref(),
            Some("f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8")
        );
        assert_ne!(signature("kez", b"The quick brown fox jumps over the lazy dog"), signature("key", b"The quick brown fox jumps over the lazy dog"));
        assert_ne!(signature("key", b"the quick brown fox jumps over the lazy dog"), signature("key", b"The quick brown fox jumps over the lazy dog"));
        assert_eq!(signature("key", b"").map(|hex| hex.len()), Some(64));
    }

    #[test]
    fn a_build_without_a_key_or_with_an_empty_one_has_no_key() {
        assert_eq!(usable_key(None), None);
        assert_eq!(usable_key(Some("")), None);
        assert_eq!(usable_key(Some(" \r\n")), None);
        assert_eq!(usable_key(Some("3f2b8c1e")), Some("3f2b8c1e"));
        // a secret pasted together with its line break
        assert_eq!(usable_key(Some("3f2b8c1e\r\n")), Some("3f2b8c1e"));
    }

    #[test]
    fn a_batch_is_done_when_our_server_stored_or_refused_it_and_kept_otherwise() {
        for status in [200, 204, 299, 400, 413] {
            assert_eq!(outcome(status), Outcome::Done, "{status}");
        }
        // 302 and 403 come from what stands in front of the server, never from the server itself
        for status in [199, 300, 302, 399, 401, 403, 404, 408, 412, 414, 429, 499, 500, 502, 503] {
            assert_eq!(outcome(status), Outcome::Retry, "{status}");
        }
    }

    #[test]
    fn retries_back_off_from_a_minute_to_half_an_hour() {
        let minutes = |failures| next_send(failures).as_secs() / 60;
        assert_eq!(minutes(0), 30);
        assert_eq!([1, 2, 3, 4, 5].map(minutes), [1, 2, 4, 8, 16]);
        assert_eq!(minutes(6), 30);
        assert_eq!(minutes(40), 30);
        assert_eq!(minutes(u32::MAX), 30);
    }
}
