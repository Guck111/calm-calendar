//! Google sign-in for a desktop app:
//! system browser + receiving the code on 127.0.0.1 + PKCE (RFC 7636).
//! There may be several accounts. Each one's refresh token is stored in the system
//! password store (on Windows it's Credential Manager), not in a file.

use crate::config::{self, Account, ClientConfig};
use crate::demo::SignedIn;
use crate::error::{Error, Result};
use crate::i18n::{self, Lang};
use crate::telemetry;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngExt, distr::Alphanumeric};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::time::{Duration, Instant};
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use std::future::Future;
use std::path::Path;
use std::sync::Arc;
use tokio::sync::{Mutex, Notify};
use url::Url;

const AUTH_URL: &str = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL: &str = "https://oauth2.googleapis.com/token";
const REVOKE_URL: &str = "https://oauth2.googleapis.com/revoke";

const CALENDAR_SCOPES: [&str; 2] = [
    "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
    "https://www.googleapis.com/auth/calendar.events",
];
const ID_SCOPES: [&str; 2] = ["openid", "email"];

/// What an account may do beyond the calendar. Each one is its own Google permission that the person
/// can leave unticked on the consent screen: the app then works without that feature
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Feature {
    Tasks,
    Drive,
    Freebusy,
}

impl Feature {
    pub const ALL: [Feature; 3] = [Feature::Tasks, Feature::Drive, Feature::Freebusy];

    pub fn scope(self) -> &'static str {
        match self {
            Feature::Tasks => "https://www.googleapis.com/auth/tasks",
            Feature::Drive => "https://www.googleapis.com/auth/drive.file",
            Feature::Freebusy => "https://www.googleapis.com/auth/calendar.events.freebusy",
        }
    }
}

fn has_scope(granted: &str, scope: &str) -> bool {
    granted.split(' ').any(|g| g == scope)
}

/// The calendar cannot work without these: a sign-in that lacks one is refused
fn has_calendar_scopes(granted: &str) -> bool {
    CALENDAR_SCOPES.iter().all(|s| has_scope(granted, s))
}

fn granted_features(granted: &str) -> Vec<Feature> {
    Feature::ALL.into_iter().filter(|f| has_scope(granted, f.scope())).collect()
}

/// The Google consent page. hint — the account to sign in to again (to give it one more permission)
fn auth_url(client_id: &str, redirect_uri: &str, challenge: &str, state: &str, hl: &str, hint: Option<&str>) -> Result<Url> {
    let scope = CALENDAR_SCOPES
        .iter()
        .chain(ID_SCOPES.iter())
        .copied()
        .chain(Feature::ALL.iter().map(|f| f.scope()))
        .collect::<Vec<_>>()
        .join(" ");
    let mut url = Url::parse(AUTH_URL)?;
    {
        let mut query = url.query_pairs_mut();
        query
            .append_pair("client_id", client_id)
            .append_pair("redirect_uri", redirect_uri)
            .append_pair("response_type", "code")
            .append_pair("scope", &scope)
            .append_pair("code_challenge", challenge)
            .append_pair("code_challenge_method", "S256")
            .append_pair("state", state)
            .append_pair("access_type", "offline")
            // every permission gets its own checkbox. Each sign-in asks for all of them: Google has no
            // incremental authorization for desktop apps, so what this consent gives is all the account has
            .append_pair("enable_granular_consent", "true")
            // select_account: Google lets you choose an account instead of silently signing in to the one open in the browser
            .append_pair("prompt", if hint.is_some() { "consent" } else { "select_account consent" })
            // Google consent screen in the UI language, not the browser's
            .append_pair("hl", hl);
        if let Some(email) = hint {
            query.append_pair("login_hint", email);
        }
    }
    Ok(url)
}

/// the single token of versions before 0.5; moved under a key with the email
const LEGACY_KEYRING_USER: &str = "google-refresh-token";
const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);
/// the browser sends the request right away; a connection that stays silent longer is not the browser
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);

/// a minute of margin so the token doesn't expire in the middle of a request
const TOKEN_MARGIN: Duration = Duration::from_secs(60);

struct AccessToken {
    value: String,
    expires_at: Instant,
}

impl AccessToken {
    fn issued(value: String, expires_in: u64, now: Instant) -> Self {
        Self { value, expires_at: now + Duration::from_secs(expires_in) }
    }

    fn is_fresh(&self, now: Instant) -> bool {
        self.expires_at > now + TOKEN_MARGIN
    }
}

pub struct Auth {
    http: reqwest::Client,
    /// password store service: the app identifier, so a dev build keeps its sign-ins apart from the installed app
    identifier: String,
    /// access tokens by account email
    tokens: Mutex<HashMap<String, AccessToken>>,
    /// sign-in currently waiting for the browser: its page can be opened again or cancelled
    pending: std::sync::Mutex<Option<PendingSignIn>>,
}

struct PendingSignIn {
    url: String,
    cancel: Arc<Notify>,
    report: StepReporter,
    copied: Option<Box<dyn CopiedLink>>,
}

/// The sign-in link put on the clipboard. Dropped with its sign-in, it takes the link off the clipboard again:
/// a link pasted after the sign-in ended leads nowhere
pub trait CopiedLink: Send {
    /// At the app's exit, when nothing started now would get to run
    fn take_off_now(self: Box<Self>);
}

/// How far a sign-in got. Reported as it happens, so a sign-in that never ends still shows where it stopped
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum SignInStep {
    BrowserOpened,
    PageReopened,
    CodeReceived,
}

impl SignInStep {
    pub fn code(self) -> &'static str {
        match self {
            SignInStep::BrowserOpened => "browser_opened",
            SignInStep::PageReopened => "page_reopened",
            SignInStep::CodeReceived => "code_received",
        }
    }
}

pub type StepReporter = Arc<dyn Fn(SignInStep) + Send + Sync>;

/// Removes the pending sign-in, however it ended
pub(crate) struct PendingGuard<'a> {
    pending: &'a std::sync::Mutex<Option<PendingSignIn>>,
    cancel: Arc<Notify>,
}

impl Drop for PendingGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut p) = self.pending.lock()
            && p.as_ref().is_some_and(|p| Arc::ptr_eq(&p.cancel, &self.cancel))
        {
            *p = None;
        }
    }
}

/// Waits for the code from the browser until time runs out or the person presses "Cancel"
async fn wait_or_cancel<T>(wait: impl Future<Output = Result<T>>, cancel: &Notify, limit: Duration) -> Result<T> {
    tokio::select! {
        r = tokio::time::timeout(limit, wait) => r.map_err(|_| Error::Timeout)?,
        _ = cancel.notified() => Err(Error::Cancelled),
    }
}

/// Account for the UI: signed_in false — Google revoked access, need to sign in again
#[derive(Serialize)]
pub struct AccountStatus {
    pub email: String,
    pub signed_in: bool,
    pub features: Vec<Feature>,
}

#[derive(Deserialize)]
struct TokenResponse {
    access_token: String,
    expires_in: u64,
    refresh_token: Option<String>,
    id_token: Option<String>,
    scope: Option<String>,
}

#[derive(Deserialize)]
struct TokenError {
    error: String,
    error_description: Option<String>,
}

/// invalid_grant: the token was revoked or expired; unauthorized_client on a refresh in a development profile: another
/// Google client issued it. A new sign-in to this account is needed; the account stays in the list
fn token_failure(status: u16, err: TokenError, form: &[(&str, &str)], identifier: &str) -> Error {
    let switched_client = config::is_development_profile(identifier) && form.contains(&("grant_type", "refresh_token"));
    if err.error == "invalid_grant" || (switched_client && err.error == "unauthorized_client") {
        return Error::NotSignedIn;
    }
    Error::Google {
        status,
        message: err.error_description.unwrap_or_else(|| err.error.clone()),
        reason: Some(err.error),
    }
}

fn random_string(len: usize) -> String {
    rand::rng()
        .sample_iter(&Alphanumeric)
        .take(len)
        .map(char::from)
        .collect()
}

/// password store entry key: lowercase email
fn keyring_user(email: &str) -> String {
    format!("{LEGACY_KEYRING_USER}:{}", email.to_ascii_lowercase())
}

fn keyring_entry(service: &str, user: &str) -> Result<keyring::Entry> {
    Ok(keyring::Entry::new(service, user)?)
}

#[track_caller]
fn keep_refresh_token(service: &str, email: &str, refresh: &str) -> Result<()> {
    match keyring_entry(service, &keyring_user(email)).and_then(|entry| Ok(entry.set_password(refresh)?)) {
        Ok(()) => Ok(()),
        Err(e) => Err(Error::not_saved(e.to_string())),
    }
}

fn stored_refresh_token(service: &str, email: &str) -> Result<Option<String>> {
    stored(keyring_entry(service, &keyring_user(email))?.get_password())
}

/// No entry or a damaged one is no sign-in. A store that does not answer says nothing about the sign-in
#[track_caller]
fn stored(read: keyring::Result<String>) -> Result<Option<String>> {
    match read {
        Err(keyring::Error::NoEntry | keyring::Error::BadEncoding(_)) => Ok(None),
        other => Ok(Some(other?)),
    }
}

fn counts_as_signed_in(token: &Result<Option<String>>) -> bool {
    !matches!(token, Ok(None))
}

/// The account's token leaves the credential store; a failure is logged and counted
fn forget_refresh_token(app: &impl telemetry::Host, service: &str, email: &str) {
    if let Err(e) = delete_refresh_token(service, email) {
        crate::failed(app, crate::telemetry::Op::CredentialStore, "delete the sign-in", &e);
    }
}

/// Google no longer takes this token. The one a new sign-in saved while Google was answering stays
fn forget_refused_token(app: &impl telemetry::Host, service: &str, email: &str, refused: &str) {
    if stored_refresh_token(service, email).is_ok_and(|now| now.as_deref() == Some(refused)) {
        forget_refresh_token(app, service, email);
    }
}

/// The old version's entry with the same token is removed too: otherwise sign-out would be incomplete
fn delete_refresh_token(service: &str, email: &str) -> Result<()> {
    let entry = keyring_entry(service, &keyring_user(email))?;
    let legacy = match (entry.get_password(), keyring_entry(service, LEGACY_KEYRING_USER)) {
        (Ok(token), Ok(legacy)) if legacy.get_password().is_ok_and(|old| old == token) => deleted(legacy.delete_credential()),
        _ => Ok(()),
    };
    let own = deleted(entry.delete_credential());
    legacy.and(own)
}

/// Nothing to delete is not a failure. A failure tells the line that asked to delete
#[track_caller]
fn deleted(result: keyring::Result<()>) -> Result<()> {
    match result {
        Err(keyring::Error::NoEntry) => Ok(()),
        other => Ok(other?),
    }
}

/// Migrating the old version's sign-in: one token without email in the key and the email in account.json.
/// The token is copied, not moved: version 0.4 needs the old entry if it is still installed
/// (they share the password store). If the email is unknown, there's nothing to attach the token to — then sign in again.
pub fn migrate_legacy(app: &AppHandle) {
    if let Ok(dir) = config::config_dir(app) {
        start_list(&dir, app, &app.config().identifier);
    }
}

/// The first list of accounts. It is not written while the credential store does not answer: the next start finds no
/// list and moves the old sign-in then
fn start_list(dir: &Path, app: &impl telemetry::Host, service: &str) {
    if !config::accounts_start_anew(dir) {
        return;
    }
    if let Err(e) = config::read_accounts(dir) {
        crate::logging::command_failed("read the damaged list of accounts", &e);
    }
    let mut accounts = Vec::new();
    if let Some(email) = config::read_legacy_email(dir) {
        match copy_legacy_token(service, &email) {
            Ok(true) => accounts.push(Account { email, features: vec![] }),
            Ok(false) => {}
            Err(e) => return crate::failed(app, telemetry::Op::CredentialStore, "move the old sign-in", &e),
        }
    }
    let _ = crate::checked(app, telemetry::Op::SettingsSave, "save accounts", config::write_accounts(dir, &accounts));
}

/// false: the old version left no sign-in
fn copy_legacy_token(service: &str, email: &str) -> Result<bool> {
    let Some(token) = stored(keyring_entry(service, LEGACY_KEYRING_USER)?.get_password())? else { return Ok(false) };
    keep_refresh_token(service, email, &token)?;
    Ok(true)
}

fn feature_given(dir: &Path, account: &str, feature: Feature) -> Result<bool> {
    Ok(config::read_accounts(dir)?.iter().any(|a| a.email.eq_ignore_ascii_case(account) && a.features.contains(&feature)))
}

fn accounts_in(dir: &Path, app: &impl telemetry::Host, service: &str) -> Result<Vec<AccountStatus>> {
    Ok(config::read_accounts(dir)?
        .into_iter()
        .map(|a| {
            let token = stored_refresh_token(service, &a.email);
            if let Err(e) = &token {
                crate::failed(app, telemetry::Op::CredentialStore, "read the sign-in", e);
            }
            AccountStatus { signed_in: counts_as_signed_in(&token), email: a.email, features: a.features }
        })
        .collect())
}

/// The sign-in goes to the credential store and the account to the list. An account that did not get to the list
/// leaves no sign-in behind: nothing in the app could take it off
fn add_account(dir: &Path, app: &impl telemetry::Host, service: &str, email: &str, refresh: &str, features: Vec<Feature>) -> Result<()> {
    let known = config::read_accounts(dir)?;
    let is_new = !known.iter().any(|a| a.email.eq_ignore_ascii_case(email));
    keep_refresh_token(service, email, refresh).inspect_err(|e| crate::counted(app, telemetry::Op::CredentialStore, e))?;
    config::write_accounts(dir, &config::with_account(known, email, features)).inspect_err(|e| {
        crate::counted(app, telemetry::Op::SettingsSave, e);
        if is_new {
            forget_refresh_token(app, service, email);
        }
    })
}

/// An account taken off and its refresh token
pub type SignInLeft = (String, Option<String>);

/// Takes the account, without one every account, off the list and its sign-in out of the credential store; returns the
/// sign-ins to revoke. When the computer does not do both, the accounts stay as they were
fn take_off(dir: &Path, app: &impl telemetry::Host, service: &str, account: Option<&str>) -> Result<Vec<SignInLeft>> {
    let (leaving, rest): (Vec<Account>, Vec<Account>) =
        config::read_accounts(dir)?.into_iter().partition(|a| account.is_none_or(|email| a.email.eq_ignore_ascii_case(email)));
    let store_failed = |e: &Error| crate::counted(app, telemetry::Op::CredentialStore, e);
    let leaving = leaving
        .into_iter()
        .map(|a| stored_refresh_token(service, &a.email).map(|refresh| (a.email, refresh)))
        .collect::<Result<Vec<_>>>()
        .inspect_err(store_failed)?;
    leaving
        .iter()
        .try_for_each(|(email, _)| delete_refresh_token(service, email).inspect_err(store_failed))
        .map_err(|e| Error::not_saved(e.to_string()))
        .and_then(|()| config::write_accounts(dir, &rest).inspect_err(|e| crate::counted(app, telemetry::Op::SettingsSave, e)))
        .inspect_err(|_| {
            for (email, refresh) in &leaving {
                if let Some(refresh) = refresh
                    && let Err(e) = keep_refresh_token(service, email, refresh)
                {
                    crate::failed(app, telemetry::Op::CredentialStore, "put the sign-in back", &e);
                }
            }
        })?;
    Ok(leaving)
}

/// What a sign-in needs before the browser opens
struct SignInPage {
    listener: TcpListener,
    redirect_uri: String,
    verifier: String,
    state: String,
    url: Url,
}

impl SignInPage {
    /// The account could not be added to a list that is not read: the person finds it out here, not after the whole
    /// sign-in at Google
    async fn prepare(dir: &Path, client_id: &str, hl: &str, hint: Option<&str>) -> Result<Self> {
        config::read_accounts(dir)?;
        let listener = TcpListener::bind("127.0.0.1:0").await?;
        let redirect_uri = format!("http://127.0.0.1:{}", listener.local_addr()?.port());
        let verifier = random_string(64);
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let state = random_string(32);
        let url = auth_url(client_id, &redirect_uri, &challenge, &state, hl, hint)?;
        Ok(Self { listener, redirect_uri, verifier, state, url })
    }
}

/// Gets the email from id_token. The signature isn't checked: the token was received
/// directly from Google over HTTPS and is used only for display.
fn email_from_id_token(id_token: &str) -> Option<String> {
    let payload = id_token.split('.').nth(1)?;
    let bytes = URL_SAFE_NO_PAD.decode(payload.trim_end_matches('=')).ok()?;
    let json: serde_json::Value = serde_json::from_slice(&bytes).ok()?;
    json.get("email")?.as_str().map(str::to_owned)
}

fn page(lang: Lang, ok: bool) -> String {
    format!(
        "<!doctype html><html lang={} dir={}><meta charset=utf-8><title>Calm Calendar</title>\
<body style=\"font:16px system-ui;display:grid;place-items:center;height:90vh;margin:0\">\
<p>{}</p>",
        lang.code(),
        lang.dir(),
        i18n::sign_in_page(lang, ok)
    )
}

async fn respond(stream: &mut TcpStream, status: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status}\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
    let _ = stream.shutdown().await;
}

async fn read_request_line(stream: &mut TcpStream) -> Option<String> {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];
    while !buf.windows(4).any(|w| w == b"\r\n\r\n") && buf.len() < 16 * 1024 {
        let n = stream.read(&mut chunk).await.ok()?;
        if n == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n]);
    }
    let text = String::from_utf8_lossy(&buf);
    text.lines().next().map(str::to_owned)
}

/// Parses one browser request. None — not the right request (foreign, favicon, wrong state).
async fn handle_redirect(mut stream: TcpStream, expected_state: String, lang: Lang) -> Option<Result<String>> {
    // a silent connection from another program is closed instead of waited on
    let Ok(Some(line)) = tokio::time::timeout(REQUEST_TIMEOUT, read_request_line(&mut stream)).await else {
        return None;
    };
    // "GET /?code=...&state=... HTTP/1.1"
    let target = line.split_whitespace().nth(1).unwrap_or("");
    let Ok(url) = Url::parse(&format!("http://127.0.0.1{target}")) else {
        respond(&mut stream, "400 Bad Request", &page(lang, false)).await;
        return None;
    };
    if url.path() != "/" {
        // e.g. a favicon.ico request
        respond(&mut stream, "404 Not Found", "").await;
        return None;
    }
    let param = |name: &str| {
        url.query_pairs()
            .find(|(k, _)| k == name)
            .map(|(_, v)| v.into_owned())
    };
    if param("state").as_deref() != Some(expected_state.as_str()) {
        respond(&mut stream, "400 Bad Request", &page(lang, false)).await;
        return None;
    }
    if let Some(err) = param("error") {
        respond(&mut stream, "200 OK", &page(lang, false)).await;
        return Some(Err(Error::Denied(err)));
    }
    if let Some(code) = param("code") {
        respond(&mut stream, "200 OK", &page(lang, true)).await;
        return Some(Ok(code));
    }
    respond(&mut stream, "400 Bad Request", &page(lang, false)).await;
    None
}

/// Waits until the browser comes back to 127.0.0.1 with the authorization code.
/// Each connection is handled separately, so a slow or foreign one doesn't hold up the browser.
async fn wait_for_code(listener: &TcpListener, expected_state: &str, lang: Lang) -> Result<String> {
    let (tx, mut rx) = tokio::sync::mpsc::channel::<Result<String>>(1);
    loop {
        tokio::select! {
            accepted = listener.accept() => {
                let (stream, _) = accepted?;
                let tx = tx.clone();
                let state = expected_state.to_owned();
                tokio::spawn(async move {
                    if let Some(result) = handle_redirect(stream, state, lang).await {
                        let _ = tx.send(result).await;
                    }
                });
            }
            Some(result) = rx.recv() => return result,
        }
    }
}

impl Auth {
    pub fn new(identifier: impl Into<String>) -> Self {
        Self {
            identifier: identifier.into(),
            http: crate::proxy::system(reqwest::Client::builder())
                .timeout(Duration::from_secs(30))
                .build()
                .expect("HTTP client"),
            tokens: Mutex::new(HashMap::new()),
            pending: std::sync::Mutex::new(None),
        }
    }

    pub(crate) fn begin_pending(&self, url: String, report: StepReporter) -> PendingGuard<'_> {
        let cancel = Arc::new(Notify::new());
        if let Ok(mut p) = self.pending.lock()
            && let Some(waiting) = p.replace(PendingSignIn { url, cancel: cancel.clone(), report, copied: None })
        {
            waiting.cancel.notify_one();
        }
        PendingGuard { pending: &self.pending, cancel }
    }

    /// The sign-in tab got lost: open the same Google page again (same state and PKCE)
    pub fn reopen_sign_in(&self, app: &AppHandle) -> Result<()> {
        let pending = self.pending.lock().ok().and_then(|p| p.as_ref().map(|p| (p.url.clone(), p.report.clone())));
        let Some((url, report)) = pending else { return Ok(()) };
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| Error::other(format!("Could not open the browser: {e}")))
            .inspect_err(|e| crate::failed(app, crate::telemetry::Op::BrowserOpen, "open the sign-in page again", e))?;
        report(SignInStep::PageReopened);
        Ok(())
    }

    #[cfg(test)]
    pub fn sign_in_url(&self) -> Option<String> {
        self.pending.lock().ok()?.as_ref().map(|p| p.url.clone())
    }

    /// Copies the link of the waiting sign-in: None when no sign-in waits, also when it ended or another one took
    /// its place while the clipboard was busy; otherwise whether it was copied. A copy that failed keeps the link
    /// copied before
    pub fn copy_sign_in_link(&self, copy: impl FnOnce(&str) -> Option<Box<dyn CopiedLink>>) -> Option<bool> {
        let (url, cancel) = self.pending.lock().ok()?.as_ref().map(|p| (p.url.clone(), p.cancel.clone()))?;
        let copied = copy(&url);
        let mut pending = self.pending.lock().ok()?;
        let waiting = pending.as_mut().filter(|p| Arc::ptr_eq(&p.cancel, &cancel))?;
        let done = copied.is_some();
        if done {
            waiting.copied = copied;
        }
        Some(done)
    }

    /// The app is closing: the link copied for the waiting sign-in leaves the clipboard now
    pub fn take_off_copied_link(&self) {
        let copied = self.pending.lock().ok().and_then(|mut p| p.as_mut().and_then(|p| p.copied.take()));
        if let Some(copied) = copied {
            copied.take_off_now();
        }
    }

    /// The person changed their mind: sign_in stops waiting for the browser and returns Error::Cancelled
    pub fn cancel_sign_in(&self) {
        if let Ok(p) = self.pending.lock()
            && let Some(p) = p.as_ref()
        {
            p.cancel.notify_one();
        }
    }

    pub fn http(&self) -> &reqwest::Client {
        &self.http
    }

    /// Accounts in sign-in order and whether each has a valid sign-in
    pub fn accounts(&self, app: &AppHandle) -> Result<Vec<AccountStatus>> {
        accounts_in(&config::config_dir(app)?, app, &self.identifier)
    }

    /// Whether the account gave the permission this feature needs
    pub fn has_feature(&self, app: &AppHandle, account: &str, feature: Feature) -> Result<bool> {
        feature_given(&config::config_dir(app)?, account, feature)
    }

    /// account — whose refresh token to delete if Google no longer accepts it
    async fn post_token(&self, form: &[(&str, &str)]) -> Result<TokenResponse> {
        let resp = self.http.post(TOKEN_URL).form(form).send().await?;
        if resp.status().is_success() {
            return Ok(resp.json().await?);
        }
        let status = resp.status().as_u16();
        let err: TokenError = resp.json().await.unwrap_or(TokenError {
            error: "unknown".into(),
            error_description: None,
        });
        Err(token_failure(status, err, form, &self.identifier))
    }

    /// Sign in to one more account (or again to an already added one). Returns the email.
    /// hint — the account that is asked for one more permission; report — told of each step reached
    pub(crate) async fn sign_in(&self, app: &AppHandle, hint: Option<&str>, report: StepReporter) -> Result<SignedIn> {
        let client = config::client(app)?;
        let dir = config::config_dir(app)?;
        let page = SignInPage::prepare(&dir, &client.client_id, i18n::current(app).hl(), hint).await?;

        let open = |url: &str| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|e| Error::other(format!("Could not open the browser: {e}")))
                .inspect_err(|e| crate::counted(app, crate::telemetry::Op::BrowserOpen, e))
        };
        let code = self
            .open_and_wait(page.url.to_string(), open, wait_for_code(&page.listener, &page.state, i18n::current(app)), report.clone())
            .await?;
        report(SignInStep::CodeReceived);

        let tokens = self
            .exchange_code(&client, &code, &page.verifier, &page.redirect_uri)
            .await?;

        let granted = tokens.scope.clone().unwrap_or_default();
        if !has_calendar_scopes(&granted) {
            return Err(Error::MissingScope);
        }
        let refresh = tokens
            .refresh_token
            .clone()
            .ok_or_else(|| Error::other("Google did not return a refresh token".into()))?;
        // email is the account key: without it there's nothing to attach the token to
        let email = tokens
            .id_token
            .as_deref()
            .and_then(email_from_id_token)
            .ok_or_else(|| Error::other("Google did not return the account email".into()))?;
        add_account(&dir, app, &self.identifier, &email, &refresh, granted_features(&granted))?;

        self.tokens.lock().await.insert(
            email.to_ascii_lowercase(),
            AccessToken::issued(tokens.access_token, tokens.expires_in, Instant::now()),
        );
        Ok(SignedIn::new(email))
    }

    /// Opens the sign-in page and waits for the code. A page that did not open does not end the sign-in: its link
    /// can still be copied into a browser. Once the code is here, there is nothing to cancel, reopen or copy
    async fn open_and_wait(
        &self,
        url: String,
        open: impl FnOnce(&str) -> Result<()>,
        wait: impl Future<Output = Result<String>>,
        report: StepReporter,
    ) -> Result<String> {
        let guard = self.begin_pending(url.clone(), report.clone());
        match open(&url) {
            Ok(()) => report(SignInStep::BrowserOpened),
            Err(e) => crate::logging::command_failed("open the sign-in page", &e),
        }
        wait_or_cancel(wait, &guard.cancel, SIGN_IN_TIMEOUT).await
    }

    async fn exchange_code(
        &self,
        client: &ClientConfig,
        code: &str,
        verifier: &str,
        redirect_uri: &str,
    ) -> Result<TokenResponse> {
        self.post_token(&[
            ("client_id", client.client_id.as_str()),
            ("client_secret", client.client_secret.as_str()),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", redirect_uri),
            ("grant_type", "authorization_code"),
        ])
        .await
    }

    /// A valid access token for the account; refreshes it if needed.
    /// Requests of different accounts wait for each other only during a token refresh.
    pub async fn access_token(&self, app: &AppHandle, account: &str) -> Result<String> {
        let key = account.to_ascii_lowercase();
        let mut guard = self.tokens.lock().await;
        if let Some(t) = guard.get(&key).filter(|t| t.is_fresh(Instant::now())) {
            return Ok(t.value.clone());
        }
        let refresh = stored_refresh_token(&self.identifier, account)?.ok_or(Error::NotSignedIn)?;
        let client = config::client(app)?;
        let tokens = self
            .post_token(
                &[
                    ("client_id", client.client_id.as_str()),
                    ("client_secret", client.client_secret.as_str()),
                    ("refresh_token", refresh.as_str()),
                    ("grant_type", "refresh_token"),
                ],
            )
            .await
            .inspect_err(|failure| {
                if matches!(failure, Error::NotSignedIn) {
                    forget_refused_token(app, &self.identifier, account, &refresh);
                }
            })?;
        let value = tokens.access_token.clone();
        guard.insert(key, AccessToken::issued(tokens.access_token, tokens.expires_in, Instant::now()));
        Ok(value)
    }

    pub async fn forget_access_token(&self, account: &str) {
        self.tokens.lock().await.remove(&account.to_ascii_lowercase());
    }

    /// Sign out of one account; None — of all. The sign-ins it gives are still to be revoked
    pub fn sign_out(&self, app: &AppHandle, account: Option<&str>) -> Result<Vec<SignInLeft>> {
        take_off(&config::config_dir(app)?, app, &self.identifier, account)
    }

    /// The end of a sign-out, which may wait for Google: no one waits for it
    pub async fn revoke(&self, left: Vec<SignInLeft>) {
        self.revoke_at(REVOKE_URL, left).await;
    }

    async fn revoke_at(&self, url: &str, left: Vec<SignInLeft>) {
        for (email, _) in &left {
            self.forget_access_token(email).await;
        }
        for refresh in left.into_iter().filter_map(|(_, refresh)| refresh) {
            // a network error is not considered fatal
            let _ = self.http.post(url).form(&[("token", refresh.as_str())]).send().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALENDAR: &str = "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/calendar.events openid email";

    #[test]
    fn only_a_missing_or_damaged_entry_of_the_credential_store_is_a_lost_sign_in() {
        assert!(counts_as_signed_in(&stored(Ok("1//refresh-token".into()))));
        for lost in [keyring::Error::NoEntry, keyring::Error::BadEncoding(vec![0xff])] {
            assert!(!counts_as_signed_in(&stored(Err(lost))));
        }
        let refused = || keyring::Error::PlatformFailure(Box::new(std::io::Error::from_raw_os_error(5)));
        let locked = || keyring::Error::NoStorageAccess(Box::new(std::io::Error::from_raw_os_error(1312)));
        for failure in [refused(), locked()] {
            let token = stored(Err(failure));
            assert!(counts_as_signed_in(&token));
            assert!(matches!(token, Err(Error::Unavailable { text, .. }) if text.starts_with("Credential store: ")));
        }
    }

    #[test]
    fn nothing_to_delete_is_no_failure_of_the_credential_store() {
        assert!(deleted(Ok(())).is_ok());
        assert!(deleted(Err(keyring::Error::NoEntry)).is_ok());
        let refused = deleted(Err(keyring::Error::PlatformFailure(Box::new(std::io::Error::from_raw_os_error(5)))));
        assert!(matches!(refused, Err(Error::Unavailable { text, .. }) if text.starts_with("Credential store: ")));
    }

    #[test]
    fn each_delete_from_the_credential_store_tells_its_own_place() {
        let refused = || Err(keyring::Error::PlatformFailure(Box::new(std::io::Error::from_raw_os_error(5))));
        let legacy = deleted(refused()).unwrap_err();
        let own = deleted(refused()).unwrap_err();
        assert_ne!(legacy.place().unwrap().line(), own.place().unwrap().line());
    }

    const UNREAD: &str = "{not json";

    fn unread_list(name: &str) -> (std::path::PathBuf, std::path::PathBuf) {
        let dir = std::env::temp_dir().join(format!("calm-calendar-oauth-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let list = dir.join("accounts.json");
        std::fs::write(&list, UNREAD).unwrap();
        (dir, list)
    }

    /// The Windows credential store mixes up what several threads ask at once: its tests take turns
    static CREDENTIALS: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

    #[tokio::test]
    async fn a_list_of_accounts_that_is_not_read_stops_the_sign_in_before_the_browser() {
        let (dir, list) = unread_list("prepare");
        assert!(matches!(SignInPage::prepare(&dir, "client", "en", None).await, Err(Error::Unavailable { .. })));
        std::fs::write(&list, "[]").unwrap();
        let page = SignInPage::prepare(&dir, "client", "en", Some("me@gmail.com")).await.unwrap();
        assert_eq!(query(&page.url, "redirect_uri"), Some(page.redirect_uri));
        assert_eq!(query(&page.url, "state"), Some(page.state));
        assert_eq!(query(&page.url, "login_hint").as_deref(), Some("me@gmail.com"));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[tokio::test]
    async fn a_sign_in_and_a_sign_out_do_not_write_over_a_list_that_is_not_read() {
        let _turn = CREDENTIALS.lock().await;
        let (dir, list) = unread_list("not-read");
        let app = telemetry::FakeApp::new("list-not-read");
        let service = format!("calm-calendar-test-not-read-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["new@gmail.com"]);
        let unavailable = |result: Result<()>| assert!(matches!(result, Err(Error::Unavailable { .. })));
        unavailable(accounts_in(&dir, &app, &service).map(drop));
        unavailable(add_account(&dir, &app, &service, "new@gmail.com", "1//refresh-token", vec![]));
        unavailable(take_off(&dir, &app, &service, None).map(drop));
        unavailable(take_off(&dir, &app, &service, Some("me@gmail.com")).map(drop));
        unavailable(feature_given(&dir, "me@gmail.com", Feature::Tasks).map(drop));
        assert_eq!(std::fs::read_to_string(&list).unwrap(), UNREAD);
        assert!(!app.posted(), "a list that is not read is not a failed save of the settings");
        #[cfg(windows)]
        assert!(stored_refresh_token(&service, "new@gmail.com").unwrap().is_none());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_signed_in_account_is_on_the_list_with_its_sign_in_until_the_sign_out() {
        let _turn = CREDENTIALS.lock().await;
        let (dir, list) = unread_list("added");
        std::fs::write(&list, r#"[{"email":"lost@gmail.com"}]"#).unwrap();
        let app = telemetry::FakeApp::new("account-added");
        let service = format!("calm-calendar-test-added-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["new@gmail.com"]);
        let shown = || accounts_in(&dir, &app, &service).unwrap().into_iter().map(|a| (a.email, a.signed_in, a.features)).collect::<Vec<_>>();
        let lost = ("lost@gmail.com".to_owned(), false, vec![]);
        add_account(&dir, &app, &service, "new@gmail.com", "1//refresh-token", vec![Feature::Tasks]).unwrap();
        assert_eq!(shown(), [lost.clone(), ("new@gmail.com".to_owned(), true, vec![Feature::Tasks])]);
        forget_refresh_token(&app, &service, "new@gmail.com");
        take_off(&dir, &app, &service, Some("NEW@gmail.com")).unwrap();
        assert_eq!(shown(), [lost]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    /// The credential store takes no name this long, so it answers with an error to everything about it
    fn refused_by_the_store() -> String {
        format!("{}@gmail.com", "x".repeat(600))
    }

    /// What a test put into the credential store goes with it, also when the test fails
    struct Cleaned<'a>(&'a str, &'a [&'a str]);

    impl Drop for Cleaned<'_> {
        fn drop(&mut self) {
            for email in self.1 {
                let _ = delete_refresh_token(self.0, email);
            }
            let _ = keyring_entry(self.0, LEGACY_KEYRING_USER).map(|legacy| legacy.delete_credential());
        }
    }

    fn written(list: &Path, accounts: &[&str]) {
        let accounts: Vec<Account> = accounts.iter().map(|email| Account { email: (*email).to_owned(), features: vec![] }).collect();
        std::fs::write(list, serde_json::to_string(&accounts).unwrap()).unwrap();
    }

    fn listed(dir: &Path) -> Vec<String> {
        config::read_accounts(dir).unwrap().into_iter().map(|a| a.email).collect()
    }

    /// Answers one request and gives its body
    async fn google_once() -> (String, tokio::task::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/revoke", listener.local_addr().unwrap());
        let asked = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let asked = crate::test_server::read_request(&mut stream).await;
            respond(&mut stream, "200 OK", "").await;
            String::from_utf8(asked.body).unwrap()
        });
        (url, asked)
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_sign_out_is_done_before_google_is_asked_to_revoke_the_sign_in() {
        let _turn = CREDENTIALS.lock().await;
        let (dir, list) = unread_list("revoked");
        written(&list, &["other@gmail.com"]);
        let app = telemetry::FakeApp::new("revoked");
        let service = format!("calm-calendar-test-revoked-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["me@gmail.com"]);
        add_account(&dir, &app, &service, "me@gmail.com", "refresh-token", vec![]).unwrap();
        let auth = Auth::new(&service);
        auth.tokens.lock().await.insert("me@gmail.com".into(), AccessToken::issued("access".into(), 3600, Instant::now()));
        let left = take_off(&dir, &app, &service, Some("me@gmail.com")).unwrap();
        assert_eq!(listed(&dir), ["other@gmail.com"]);
        assert!(stored_refresh_token(&service, "me@gmail.com").unwrap().is_none());
        let (url, asked) = google_once().await;
        auth.revoke_at(&url, left).await;
        let asked = tokio::time::timeout(Duration::from_secs(5), asked).await.expect("the sign-in is revoked");
        assert_eq!(asked.unwrap(), "token=refresh-token");
        assert!(auth.tokens.lock().await.is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn a_sign_out_the_computer_does_not_let_through_leaves_the_accounts_as_they_were() {
        let _turn = CREDENTIALS.lock().await;
        let (dir, list) = unread_list("stays");
        let refused = refused_by_the_store();
        written(&list, &["me@gmail.com", &refused]);
        let app = telemetry::FakeApp::new("stays");
        let service = format!("calm-calendar-test-stays-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["me@gmail.com"]);
        keep_refresh_token(&service, "me@gmail.com", "refresh-token").unwrap();
        for account in [None, Some(refused.as_str())] {
            assert!(matches!(take_off(&dir, &app, &service, account), Err(Error::Unavailable { .. })));
        }
        std::fs::create_dir(dir.join("accounts.json.tmp")).unwrap();
        assert!(matches!(take_off(&dir, &app, &service, Some("me@gmail.com")), Err(Error::NotSaved { .. })));
        assert_eq!(listed(&dir), ["me@gmail.com", &refused]);
        assert_eq!(stored_refresh_token(&service, "me@gmail.com").unwrap().as_deref(), Some("refresh-token"));
        app.work();
        assert_eq!(app.queued(), ["error", "error"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn google_refusing_an_old_token_leaves_the_one_a_new_sign_in_saved_meanwhile() {
        let _turn = CREDENTIALS.blocking_lock();
        let app = telemetry::FakeApp::new("refused-token");
        let service = format!("calm-calendar-test-refused-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["me@gmail.com"]);
        keep_refresh_token(&service, "me@gmail.com", "new").unwrap();
        forget_refused_token(&app, &service, "me@gmail.com", "old");
        let kept = stored_refresh_token(&service, "me@gmail.com").unwrap();
        forget_refused_token(&app, &service, "me@gmail.com", "new");
        assert_eq!(kept.as_deref(), Some("new"));
        assert!(stored_refresh_token(&service, "me@gmail.com").unwrap().is_none());
    }

    #[cfg(windows)]
    #[test]
    fn the_sign_in_of_the_old_version_is_moved_once_the_credential_store_answers() {
        let _turn = CREDENTIALS.blocking_lock();
        let (dir, list) = unread_list("moved");
        std::fs::remove_file(&list).unwrap();
        let app = telemetry::FakeApp::new("moved");
        let service = format!("calm-calendar-test-moved-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["me@gmail.com"]);
        let legacy = keyring_entry(&service, LEGACY_KEYRING_USER).unwrap();
        legacy.set_password("old-token").unwrap();
        let old_account = |email: &str| std::fs::write(dir.join("account.json"), serde_json::json!({ "email": email }).to_string()).unwrap();
        old_account(&refused_by_the_store());
        start_list(&dir, &app, &service);
        assert!(!list.exists());
        old_account("me@gmail.com");
        start_list(&dir, &app, &service);
        let moved = stored_refresh_token(&service, "me@gmail.com").unwrap();
        delete_refresh_token(&service, "me@gmail.com").unwrap();
        assert_eq!((listed(&dir), moved.as_deref()), (vec!["me@gmail.com".to_owned()], Some("old-token")));
        assert!(matches!(legacy.get_password(), Err(keyring::Error::NoEntry)));
        std::fs::remove_file(&list).unwrap();
        start_list(&dir, &app, &service);
        assert!(listed(&dir).is_empty());
        written(&list, &["kept@gmail.com"]);
        start_list(&dir, &app, &service);
        assert_eq!(listed(&dir), ["kept@gmail.com"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn a_sign_in_the_credential_store_does_not_take_is_not_saved_rather_than_not_read() {
        let (dir, list) = unread_list("not-kept");
        std::fs::write(&list, "[]").unwrap();
        let app = telemetry::FakeApp::new("not-kept");
        let added = add_account(&dir, &app, "calm-calendar-test-not-kept", &refused_by_the_store(), "refresh-token", vec![]);
        assert!(matches!(added, Err(Error::NotSaved { text, .. }) if text.starts_with("Credential store: ")));
        assert!(listed(&dir).is_empty());
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn a_feature_is_given_only_by_its_own_account() {
        let (dir, list) = unread_list("features");
        std::fs::write(&list, r#"[{"email":"me@gmail.com","features":["tasks"]},{"email":"work@gmail.com"}]"#).unwrap();
        let given = |account, feature| feature_given(&dir, account, feature).unwrap();
        assert!(given("ME@gmail.com", Feature::Tasks));
        assert!(!given("me@gmail.com", Feature::Drive));
        assert!(!given("work@gmail.com", Feature::Tasks));
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn an_account_that_did_not_get_to_the_list_leaves_no_sign_in_behind() {
        let _turn = CREDENTIALS.blocking_lock();
        let (dir, list) = unread_list("not-saved");
        std::fs::write(&list, r#"[{"email":"known@gmail.com"}]"#).unwrap();
        std::fs::create_dir(dir.join("accounts.json.tmp")).unwrap();
        let app = telemetry::FakeApp::new("account-not-saved");
        let service = format!("calm-calendar-test-not-saved-{}", std::process::id());
        let _cleaned = Cleaned(&service, &["new@gmail.com", "known@gmail.com"]);
        for email in ["new@gmail.com", "known@gmail.com"] {
            add_account(&dir, &app, &service, email, "1//refresh-token", vec![]).unwrap_err();
        }
        assert!(stored_refresh_token(&service, "new@gmail.com").unwrap().is_none());
        assert_eq!(stored_refresh_token(&service, "Known@gmail.com").unwrap().as_deref(), Some("1//refresh-token"));
        app.work();
        assert_eq!(app.queued(), ["error"]);
        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn optional_permissions_become_features() {
        assert_eq!(granted_features(CALENDAR), vec![]);
        assert_eq!(
            granted_features(&format!("{CALENDAR} https://www.googleapis.com/auth/tasks")),
            vec![Feature::Tasks]
        );
        let all = format!(
            "https://www.googleapis.com/auth/calendar.events.freebusy {CALENDAR} https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/tasks"
        );
        assert_eq!(granted_features(&all), vec![Feature::Tasks, Feature::Drive, Feature::Freebusy]);
        // a wider or narrower permission with a similar name is not the same permission
        assert_eq!(
            granted_features("https://www.googleapis.com/auth/tasks.readonly https://www.googleapis.com/auth/drive"),
            vec![]
        );
    }

    #[test]
    fn sign_in_needs_both_calendar_permissions_and_nothing_else() {
        assert!(has_calendar_scopes(CALENDAR));
        assert!(!has_calendar_scopes(
            "https://www.googleapis.com/auth/calendar.events openid email https://www.googleapis.com/auth/tasks"
        ));
        assert!(!has_calendar_scopes(
            "https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/tasks"
        ));
        assert!(!has_calendar_scopes(""));
    }

    #[cfg(windows)]
    #[test]
    fn a_sign_in_saved_by_the_version_before_the_update_is_still_read() {
        let _turn = CREDENTIALS.blocking_lock();
        let service = format!("calm-calendar-test-keyring3-{}", std::process::id());
        let email = "Old.Install@Example.com";
        let saved = keyring3::Entry::new(&service, &keyring_user(email)).unwrap();
        saved.set_password("1//refresh-token-é").unwrap();
        let read = stored_refresh_token(&service, email);
        saved.delete_credential().unwrap();
        assert_eq!(read.unwrap().as_deref(), Some("1//refresh-token-é"));
    }

    #[cfg(windows)]
    #[test]
    fn signing_out_deletes_a_sign_in_saved_by_the_version_before_the_update() {
        let _turn = CREDENTIALS.blocking_lock();
        let service = format!("calm-calendar-test-keyring3-delete-{}", std::process::id());
        let email = "Old.Install@Example.com";
        let saved = keyring3::Entry::new(&service, &keyring_user(email)).unwrap();
        saved.set_password("1//refresh-token-é").unwrap();
        let deleted = delete_refresh_token(&service, email);
        let left = saved.get_password();
        let _ = saved.delete_credential();
        deleted.unwrap();
        assert!(matches!(left, Err(keyring3::Error::NoEntry)), "{left:?}");
    }

    fn query(url: &Url, name: &str) -> Option<String> {
        url.query_pairs().find(|(k, _)| k == name).map(|(_, v)| v.into_owned())
    }

    #[test]
    fn consent_page_asks_for_every_permission_with_its_own_checkbox() {
        let url = auth_url("client", "http://127.0.0.1:5000", "challenge", "state", "pl", None).unwrap();
        let scope = query(&url, "scope").unwrap();
        let mut requested = scope.split_whitespace().collect::<Vec<_>>();
        requested.sort_unstable();
        assert_eq!(requested, [
            "email",
            "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
            "https://www.googleapis.com/auth/calendar.events",
            "https://www.googleapis.com/auth/calendar.events.freebusy",
            "https://www.googleapis.com/auth/drive.file",
            "https://www.googleapis.com/auth/tasks",
            "openid",
        ]);
        for s in CALENDAR_SCOPES.iter().chain(ID_SCOPES.iter()) {
            assert!(has_scope(&scope, s), "{s} is not asked for");
        }
        for f in Feature::ALL {
            assert!(has_scope(&scope, f.scope()), "{} is not asked for", f.scope());
        }
        assert_eq!(query(&url, "enable_granular_consent").as_deref(), Some("true"));
        // not supported for desktop apps: the consent of this sign-in is the whole truth
        assert_eq!(query(&url, "include_granted_scopes"), None);
        assert_eq!(query(&url, "prompt").as_deref(), Some("select_account consent"));
        assert_eq!(query(&url, "hl").as_deref(), Some("pl"));
        assert_eq!(query(&url, "login_hint"), None);
    }

    #[test]
    fn asking_one_account_for_more_goes_straight_to_that_account() {
        let url = auth_url("client", "http://127.0.0.1:5000", "challenge", "state", "en", Some("a@b.com")).unwrap();
        assert_eq!(query(&url, "login_hint").as_deref(), Some("a@b.com"));
        assert_eq!(query(&url, "prompt").as_deref(), Some("consent"));
    }

    #[test]
    fn feature_names_for_the_interface() {
        assert_eq!(serde_json::to_string(&Feature::ALL).unwrap(), r#"["tasks","drive","freebusy"]"#);
    }

    #[test]
    fn reads_email_from_id_token() {
        let payload = URL_SAFE_NO_PAD.encode(br#"{"email":"a@b.com","sub":"1"}"#);
        assert_eq!(
            email_from_id_token(&format!("h.{payload}.s")).as_deref(),
            Some("a@b.com")
        );
        assert_eq!(email_from_id_token("broken"), None);
    }

    fn identifier(config: &str) -> String {
        let config: serde_json::Value = serde_json::from_str(config).unwrap();
        config["identifier"].as_str().unwrap().to_owned()
    }

    #[test]
    fn release_reads_sign_ins_saved_by_earlier_versions() {
        assert_eq!(identifier(include_str!("../tauri.conf.json")), "com.arseni.calmcalendar");
    }

    #[test]
    fn dev_build_keeps_sign_ins_apart_from_the_installed_app() {
        assert_ne!(
            identifier(include_str!("../tauri.dev.conf.json")),
            identifier(include_str!("../tauri.conf.json"))
        );
    }

    #[test]
    fn keyring_key_per_account_ignores_case() {
        assert_eq!(keyring_user("Me@Gmail.com"), "google-refresh-token:me@gmail.com");
        assert_ne!(keyring_user("a@b.com"), LEGACY_KEYRING_USER);
    }

    #[tokio::test]
    async fn silent_connection_does_not_block_browser() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let waiter = tokio::spawn(async move { wait_for_code(&listener, "st", Lang::En).await });

        // a foreign program connected and stays silent
        let _silent = TcpStream::connect(addr).await.unwrap();
        // a foreign request with a wrong state is ignored
        let mut wrong = TcpStream::connect(addr).await.unwrap();
        wrong.write_all(b"GET /?code=evil&state=bad HTTP/1.1\r\n\r\n").await.unwrap();
        // the browser comes next and doesn't wait for the silent connection
        let mut browser = TcpStream::connect(addr).await.unwrap();
        browser.write_all(b"GET /?code=good&state=st HTTP/1.1\r\n\r\n").await.unwrap();

        let code = tokio::time::timeout(Duration::from_secs(2), waiter).await.unwrap().unwrap().unwrap();
        assert_eq!(code, "good");
    }

    #[tokio::test]
    async fn sign_in_wait_can_be_cancelled() {
        let cancel = Notify::new();
        // "Cancel" was pressed before the wait started: the cancellation is not lost
        cancel.notify_one();
        let never = std::future::pending::<Result<String>>();
        let r = wait_or_cancel(never, &cancel, Duration::from_secs(5)).await;
        assert!(matches!(r, Err(Error::Cancelled)));
    }

    #[tokio::test]
    async fn sign_in_wait_returns_code_or_times_out() {
        let cancel = Notify::new();
        let code = wait_or_cancel(async { Ok("good".to_string()) }, &cancel, Duration::from_secs(5)).await;
        assert_eq!(code.unwrap(), "good");

        let never = std::future::pending::<Result<String>>();
        let r = wait_or_cancel(never, &cancel, Duration::from_millis(20)).await;
        assert!(matches!(r, Err(Error::Timeout)));
    }

    #[test]
    fn cancelled_error_reaches_the_interface_as_its_own_kind() {
        assert_eq!(Error::Cancelled.kind(), "cancelled");
    }

    /// Sends a request to handle_redirect over a real connection; returns its result and the response text
    async fn redirect(request: &[u8]) -> (Option<Result<String>>, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (stream, _) = listener.accept().await.unwrap();
        browser.write_all(request).await.unwrap();
        let result = handle_redirect(stream, "st".into(), Lang::En).await;
        let mut response = String::new();
        browser.read_to_string(&mut response).await.unwrap();
        (result, response)
    }

    #[tokio::test]
    async fn browser_gets_the_success_page_with_the_code() {
        let (result, response) = redirect(b"GET /?code=good&state=st HTTP/1.1\r\n\r\n").await;
        assert_eq!(result.unwrap().unwrap(), "good");
        let body = page(Lang::En, true);
        assert!(response.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(response.contains(&format!("Content-Length: {}\r\n", body.len())));
        assert!(response.ends_with(&body));
    }

    #[tokio::test]
    async fn refused_consent_ends_the_sign_in() {
        let (result, response) = redirect(b"GET /?error=access_denied&state=st HTTP/1.1\r\n\r\n").await;
        assert!(matches!(result, Some(Err(Error::Denied(e))) if e == "access_denied"));
        assert!(response.ends_with(&page(Lang::En, false)));
    }

    #[tokio::test]
    async fn other_requests_are_answered_and_ignored() {
        let (result, response) = redirect(b"GET /favicon.ico HTTP/1.1\r\n\r\n").await;
        assert!(result.is_none());
        assert!(response.starts_with("HTTP/1.1 404 Not Found\r\n"));
        for request in [&b"GET /?state=st HTTP/1.1\r\n\r\n"[..], b"GET /?code=x&state=other HTTP/1.1\r\n\r\n", b"GET :99999 HTTP/1.1\r\n\r\n"] {
            let (result, response) = redirect(request).await;
            assert!(result.is_none());
            assert!(response.starts_with("HTTP/1.1 400 Bad Request\r\n"));
        }
    }

    #[tokio::test]
    async fn request_line_may_arrive_in_parts() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (mut stream, _) = listener.accept().await.unwrap();
        browser.write_all(b"GET /?code=1").await.unwrap();
        let reader = tokio::spawn(async move { read_request_line(&mut stream).await });
        tokio::time::sleep(Duration::from_millis(50)).await;
        browser.write_all(b"&state=st HTTP/1.1\r\n").await.unwrap();
        browser.shutdown().await.unwrap();
        assert_eq!(reader.await.unwrap().as_deref(), Some("GET /?code=1&state=st HTTP/1.1"));
    }

    #[tokio::test]
    async fn endless_request_is_cut_at_16_kib() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (mut stream, _) = listener.accept().await.unwrap();
        browser.write_all(&[b'a'; 20 * 1024]).await.unwrap();
        let line = tokio::time::timeout(Duration::from_secs(2), read_request_line(&mut stream)).await.unwrap().unwrap();
        assert!((16 * 1024..20 * 1024).contains(&line.len()));
    }

    /// 16 KiB and the browser goes quiet: the line is taken as it is, no waiting for more
    #[tokio::test]
    async fn exactly_16_kib_is_enough() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut browser = TcpStream::connect(listener.local_addr().unwrap()).await.unwrap();
        let (mut stream, _) = listener.accept().await.unwrap();
        browser.write_all(&[b'a'; 16 * 1024]).await.unwrap();
        let line = tokio::time::timeout(Duration::from_secs(2), read_request_line(&mut stream)).await.unwrap().unwrap();
        assert_eq!(line.len(), 16 * 1024);
    }

    #[test]
    fn sign_in_page_follows_the_language_direction() {
        let arabic = page(Lang::Ar, true);
        assert!(arabic.contains("lang=ar dir=rtl"));
        assert!(arabic.contains(i18n::sign_in_page(Lang::Ar, true)));
        assert!(page(Lang::En, false).contains("lang=en dir=ltr"));
    }

    #[test]
    fn a_revoked_token_or_in_development_one_of_another_client_means_signing_in_again() {
        let err = |error: &str, description: Option<&str>| TokenError {
            error: error.into(),
            error_description: description.map(str::to_owned),
        };
        let code = [("grant_type", "authorization_code")];
        let refresh = [("grant_type", "refresh_token")];
        let (release, development) = ("com.arseni.calmcalendar", "com.arseni.calmcalendar.dev");
        let other_client = || err("unauthorized_client", Some("Unauthorized"));
        let is_google = |e: Error, code: &str| matches!(e, Error::Google { status: 401, reason, .. } if reason.as_deref() == Some(code));
        assert!(matches!(token_failure(400, err("invalid_grant", None), &refresh, release), Error::NotSignedIn));
        assert!(matches!(token_failure(401, other_client(), &refresh, development), Error::NotSignedIn));
        assert!(matches!(token_failure(401, other_client(), &refresh, "com.arseni.calmcalendar.e2e"), Error::NotSignedIn));
        assert!(is_google(token_failure(401, other_client(), &refresh, release), "unauthorized_client"));
        assert!(is_google(token_failure(401, other_client(), &code, development), "unauthorized_client"));
        assert!(matches!(
            token_failure(401, err("invalid_client", Some("The OAuth client was not found.")), &refresh, development),
            Error::Google { status: 401, message, reason } if message == "The OAuth client was not found." && reason.as_deref() == Some("invalid_client")
        ));
        assert!(matches!(
            token_failure(500, err("server_error", None), &refresh, release),
            Error::Google { status: 500, message, reason } if message == "server_error" && reason.as_deref() == Some("server_error")
        ));
    }

    #[test]
    fn calendar_needs_every_requested_scope() {
        let all = format!("openid {} email", CALENDAR_SCOPES.join(" "));
        assert!(has_calendar_scopes(&all));
        assert!(!has_calendar_scopes(CALENDAR_SCOPES[0]));
        assert!(!has_calendar_scopes(""));
    }

    #[test]
    fn token_is_renewed_a_minute_before_it_expires() {
        let now = Instant::now();
        let token = |expires_in| AccessToken::issued(String::new(), expires_in, now);
        assert!(token(3600).is_fresh(now));
        assert!(token(61).is_fresh(now));
        assert!(!token(60).is_fresh(now));
        assert!(!token(0).is_fresh(now));
        assert!(!token(3600).is_fresh(now + Duration::from_secs(3600)));
    }

    #[test]
    fn pkce_strings_are_random_and_url_safe() {
        let a = random_string(64);
        assert_eq!(a.len(), 64);
        assert!(a.chars().all(|c| c.is_ascii_alphanumeric()));
        assert_ne!(a, random_string(64));
    }

    fn silent() -> StepReporter {
        Arc::new(|_| {})
    }

    #[test]
    fn the_link_to_copy_is_the_waiting_sign_in_and_only_while_it_waits() {
        let auth = Auth::new("test");
        assert_eq!(auth.sign_in_url(), None);

        let first = auth.begin_pending("first".into(), silent());
        assert_eq!(auth.sign_in_url().as_deref(), Some("first"));
        let second = auth.begin_pending("second".into(), silent());
        drop(first);
        assert_eq!(auth.sign_in_url().as_deref(), Some("second"));

        drop(second);
        assert_eq!(auth.sign_in_url(), None);
    }

    #[tokio::test]
    async fn cancel_reaches_the_pending_sign_in_and_the_guard_clears_it() {
        let auth = Auth::new("test");
        let guard = auth.begin_pending("u".into(), silent());
        auth.cancel_sign_in();
        tokio::time::timeout(Duration::from_secs(1), guard.cancel.notified()).await.unwrap();
        drop(guard);
        assert_eq!(auth.sign_in_url(), None);
    }

    #[tokio::test]
    async fn a_new_sign_in_cancels_the_waiting_one_and_keeps_its_own_state() {
        let auth = Auth::new("test");
        let first = auth.begin_pending("first".into(), silent());
        let second = auth.begin_pending("second".into(), silent());
        tokio::time::timeout(Duration::from_secs(1), first.cancel.notified()).await.unwrap();

        drop(first);
        assert_eq!(auth.sign_in_url().as_deref(), Some("second"));
        auth.cancel_sign_in();
        tokio::time::timeout(Duration::from_secs(1), second.cancel.notified()).await.unwrap();

        drop(second);
        assert_eq!(auth.sign_in_url(), None);
    }

    type TakenOff = Arc<std::sync::Mutex<Option<&'static str>>>;

    /// A copied link that tells how it left the clipboard: "later" when dropped, "now" at the app's exit
    struct Copied(TakenOff);

    impl Drop for Copied {
        fn drop(&mut self) {
            self.0.lock().unwrap().get_or_insert("later");
        }
    }

    impl CopiedLink for Copied {
        fn take_off_now(self: Box<Self>) {
            *self.0.lock().unwrap() = Some("now");
        }
    }

    fn copied() -> (TakenOff, impl FnOnce(&str) -> Option<Box<dyn CopiedLink>>) {
        let taken_off = TakenOff::default();
        let copy = {
            let taken_off = taken_off.clone();
            move |_: &str| Some(Box::new(Copied(taken_off)) as Box<dyn CopiedLink>)
        };
        (taken_off, copy)
    }

    fn taken(off: &TakenOff) -> bool {
        off.lock().unwrap().is_some()
    }

    #[test]
    fn at_the_exit_the_copied_link_of_a_waiting_sign_in_leaves_the_clipboard_at_once() {
        let auth = Auth::new("test");
        let _waiting = auth.begin_pending("link".into(), silent());
        let (taken_off, copy) = copied();
        auth.copy_sign_in_link(copy);
        auth.take_off_copied_link();
        assert_eq!(*taken_off.lock().unwrap(), Some("now"));
        assert_eq!(auth.sign_in_url().as_deref(), Some("link"));
    }

    #[test]
    fn at_the_exit_without_a_copied_link_nothing_happens() {
        let auth = Auth::new("test");
        auth.take_off_copied_link();
        let _waiting = auth.begin_pending("link".into(), silent());
        auth.take_off_copied_link();
        assert_eq!(auth.sign_in_url().as_deref(), Some("link"));
    }

    #[test]
    fn the_copied_link_is_taken_off_the_clipboard_once_its_sign_in_ends() {
        let auth = Auth::new("test");
        let guard = auth.begin_pending("link".into(), silent());
        let (taken_off, copy) = copied();
        let mut asked = None;
        assert_eq!(
            auth.copy_sign_in_link(|url| {
                asked = Some(url.to_owned());
                copy(url)
            }),
            Some(true)
        );
        assert_eq!(asked.as_deref(), Some("link"));
        assert!(!taken(&taken_off));
        drop(guard);
        assert!(taken(&taken_off));
    }

    #[test]
    fn a_copy_that_failed_keeps_the_link_copied_before_on_the_clipboard() {
        let auth = Auth::new("test");
        let _waiting = auth.begin_pending("link".into(), silent());
        let (taken_off, copy) = copied();
        auth.copy_sign_in_link(copy);
        assert_eq!(auth.copy_sign_in_link(|_| None), Some(false));
        assert!(!taken(&taken_off));
        auth.take_off_copied_link();
        assert!(taken(&taken_off));
    }

    #[test]
    fn a_new_sign_in_takes_the_link_of_the_one_it_replaces_off_the_clipboard() {
        let auth = Auth::new("test");
        let _first = auth.begin_pending("first".into(), silent());
        let (taken_off, copy) = copied();
        auth.copy_sign_in_link(copy);
        let _second = auth.begin_pending("second".into(), silent());
        assert!(taken(&taken_off));
    }

    #[test]
    fn a_link_copied_while_its_sign_in_ended_is_taken_off_at_once() {
        let auth = Auth::new("test");
        let guard = auth.begin_pending("link".into(), silent());
        let (taken_off, copy) = copied();
        assert_eq!(
            auth.copy_sign_in_link(move |url| {
                drop(guard);
                copy(url)
            }),
            None
        );
        assert!(taken(&taken_off));
        assert_eq!(auth.sign_in_url(), None);
    }

    #[test]
    fn a_link_copied_while_a_new_sign_in_took_over_is_taken_off_at_once() {
        let auth = Auth::new("test");
        let _first = auth.begin_pending("first".into(), silent());
        let (taken_off, copy) = copied();
        let mut second = None;
        let result = auth.copy_sign_in_link(|url| {
            second = Some(auth.begin_pending("second".into(), silent()));
            copy(url)
        });
        assert_eq!(result, None);
        assert!(taken(&taken_off));
        assert_eq!(auth.sign_in_url().as_deref(), Some("second"));
    }

    #[test]
    fn copying_again_keeps_the_new_link_on_the_clipboard_until_the_sign_in_ends() {
        let auth = Auth::new("test");
        let guard = auth.begin_pending("link".into(), silent());
        let (first, copy) = copied();
        auth.copy_sign_in_link(copy);
        let (again, copy) = copied();
        auth.copy_sign_in_link(copy);
        assert!(!taken(&again));
        drop(guard);
        assert!(taken(&again));
        assert!(taken(&first));
    }

    #[test]
    fn without_a_waiting_sign_in_nothing_is_copied() {
        let auth = Auth::new("test");
        let mut asked = false;
        assert_eq!(
            auth.copy_sign_in_link(|_| {
                asked = true;
                None
            }),
            None
        );
        assert!(!asked);
    }

    #[test]
    fn a_copy_that_failed_says_so_and_the_sign_in_keeps_waiting() {
        let auth = Auth::new("test");
        let _guard = auth.begin_pending("link".into(), silent());
        assert_eq!(auth.copy_sign_in_link(|_| None), Some(false));
        assert_eq!(auth.sign_in_url().as_deref(), Some("link"));
    }

    fn recording() -> (Arc<std::sync::Mutex<Vec<SignInStep>>>, StepReporter) {
        let steps = Arc::new(std::sync::Mutex::new(Vec::new()));
        let report: StepReporter = {
            let steps = steps.clone();
            Arc::new(move |step| steps.lock().unwrap().push(step))
        };
        (steps, report)
    }

    /// Starts the sign-in with the opener given and, while it waits, notes its link to copy and cancels it
    async fn opened_then_cancelled(open: impl FnOnce(&str) -> Result<()>) -> (Result<String>, Option<String>, Vec<SignInStep>) {
        let auth = Auth::new("test");
        let (steps, report) = recording();
        let waiting = auth.open_and_wait("link".into(), open, std::future::pending(), report);
        let check = async {
            tokio::task::yield_now().await;
            let link = auth.sign_in_url();
            auth.cancel_sign_in();
            link
        };
        let (result, link) = tokio::join!(waiting, check);
        let steps = steps.lock().unwrap().clone();
        (result, link, steps)
    }

    #[tokio::test]
    async fn a_sign_in_page_that_did_not_open_still_waits_with_its_link_to_copy() {
        crate::test_log::capture();
        let (result, link, steps) = opened_then_cancelled(|_| Err(Error::other("no default browser".into()))).await;
        assert!(matches!(result, Err(Error::Cancelled)));
        assert_eq!(link.as_deref(), Some("link"));
        assert_eq!(steps, []);
        let logged = crate::test_log::logged_here("no default browser");
        assert_eq!(logged.len(), 1);
        assert!(logged[0].2.starts_with("open the sign-in page: "), "{}", logged[0].2);
    }

    #[tokio::test]
    async fn a_sign_in_page_that_opened_is_reported_and_waits() {
        let mut opened = None;
        let (result, link, steps) = opened_then_cancelled(|url| {
            opened = Some(url.to_owned());
            Ok(())
        })
        .await;
        assert!(matches!(result, Err(Error::Cancelled)));
        assert_eq!(link.as_deref(), Some("link"));
        assert_eq!(steps, [SignInStep::BrowserOpened]);
        assert_eq!(opened.as_deref(), Some("link"));
    }

    #[tokio::test]
    async fn the_code_ends_the_wait_and_the_link_to_copy_with_it() {
        let auth = Auth::new("test");
        let code = auth.open_and_wait("link".into(), |_| Ok(()), async { Ok("code".to_owned()) }, silent()).await;
        assert_eq!(code.unwrap(), "code");
        assert_eq!(auth.sign_in_url(), None);
    }

    #[tokio::test]
    async fn forgetting_a_token_ignores_email_case() {
        let auth = Auth::new("test");
        let token = AccessToken { value: "t".into(), expires_at: Instant::now() };
        auth.tokens.lock().await.insert("me@gmail.com".into(), token);
        auth.forget_access_token("Me@Gmail.com").await;
        assert!(auth.tokens.lock().await.is_empty());
    }

    #[test]
    fn pkce_challenge_matches_rfc_example() {
        // example from RFC 7636, appendix B
        let verifier = "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk";
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        assert_eq!(challenge, "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
    }
}
