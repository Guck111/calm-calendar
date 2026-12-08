//! The app's HTTP clients go through the proxy set in Windows settings, like the browser.
//! Its own process: the proxy is set in a copy of the current user's registry that only this process sees, one test at
//! a time.
#![cfg(windows)]

mod common;

use std::sync::{Arc, Mutex, Once};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use windows_registry::CURRENT_USER;
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegOverridePredefKey};

const INTERNET_SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";
/// A loopback address that is not on the list of local addresses that always go direct
const NOT_LOCAL: &str = "127.0.0.2";

static ONE_AT_A_TIME: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

/// The current user's registry of this process is a copy until dropped, also when the test fails halfway
struct RegistryCopy(String);

impl RegistryCopy {
    fn with_proxy(server: &str, bypass: Option<&str>) -> Self {
        Self::with(1, server, bypass)
    }

    /// Windows keeps the address of a proxy turned off
    fn with_proxy_off(server: &str) -> Self {
        Self::with(0, server, None)
    }

    fn with(enabled: u32, server: &str, bypass: Option<&str>) -> Self {
        let copy = Self(format!(r"Software\CalmCalendarTests-system-proxy-{}", std::process::id()));
        let user = CURRENT_USER.create(&copy.0).unwrap();
        let settings = user.create(INTERNET_SETTINGS).unwrap();
        settings.set_u32("ProxyEnable", enabled).unwrap();
        settings.set_string("ProxyServer", server).unwrap();
        if let Some(bypass) = bypass {
            settings.set_string("ProxyOverride", bypass).unwrap();
        }
        assert_eq!(unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, user.as_raw()) }, 0);
        copy
    }

    /// The person turns the proxy on or off in Windows settings while the app runs
    fn turn(&self, enabled: u32) {
        CURRENT_USER.create(INTERNET_SETTINGS).unwrap().set_u32("ProxyEnable", enabled).unwrap();
    }
}

impl Drop for RegistryCopy {
    fn drop(&mut self) {
        unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, std::ptr::null_mut()) };
        let _ = CURRENT_USER.remove_tree(&self.0);
    }
}

static LOGGED: Mutex<Vec<String>> = Mutex::new(Vec::new());

struct Capture;

impl log::Log for Capture {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, record: &log::Record) {
        if record.target().starts_with("calm_calendar_lib") {
            LOGGED.lock().unwrap().push(format!("{} {}", record.level(), record.args()));
        }
    }
    fn flush(&self) {}
}

/// The app's log of this process from here on
fn capture_log() {
    static INIT: Once = Once::new();
    INIT.call_once(|| log::set_logger(&Capture).unwrap());
    log::set_max_level(log::LevelFilter::Trace);
    LOGGED.lock().unwrap().clear();
}

fn logged() -> Vec<String> {
    LOGGED.lock().unwrap().clone()
}

/// The variables come first: set on the computer that runs the test, they would take the place of the registry
fn without_proxy_variables() {
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "REQUEST_METHOD"] {
        // SAFETY: the other tests of this process wait for ONE_AT_A_TIME and read no environment meanwhile
        unsafe { std::env::remove_var(name) };
    }
}

/// A server on `ip` that answers every request with `body`, the update check with a release newer than any version,
/// and keeps the first line of each request
struct Server {
    port: u16,
    asked: Arc<Mutex<Vec<String>>>,
}

impl Server {
    async fn on(ip: &str, body: &'static str) -> Self {
        let listener = TcpListener::bind((ip, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let kept = asked.clone();
        tokio::spawn(async move {
            loop {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut request = vec![0; 4096];
                let read = stream.read(&mut request).await.unwrap_or(0);
                let line = String::from_utf8_lossy(&request[..read]).lines().next().unwrap_or_default().to_owned();
                let answer = if line.contains("/latest.json") { latest() } else { body.to_owned() };
                kept.lock().unwrap().push(line);
                let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", answer.len());
                let _ = stream.write_all((head + &answer).as_bytes()).await;
            }
        });
        Self { port, asked }
    }

    fn address(&self) -> String {
        format!("127.0.0.1:{}", self.port)
    }

    fn asked(&self) -> Vec<String> {
        self.asked.lock().unwrap().clone()
    }
}

/// A site that keeps its connections open, as Google does: the next request of a client may take the same one
async fn keeping_connections_on(ip: &str, body: &'static str) -> u16 {
    let listener = TcpListener::bind((ip, 0)).await.unwrap();
    let port = listener.local_addr().unwrap().port();
    tokio::spawn(async move {
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            tokio::spawn(async move {
                let mut request = vec![0; 4096];
                while stream.read(&mut request).await.is_ok_and(|read| read > 0) {
                    let head = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\n\r\n", body.len());
                    if stream.write_all((head + body).as_bytes()).await.is_err() {
                        break;
                    }
                }
            });
        }
    });
    port
}

fn latest() -> String {
    let platform = format!("windows-{}", std::env::consts::ARCH);
    format!(r#"{{"version":"99.0.0","platforms":{{"{platform}":{{"url":"http://calm-calendar.invalid/download","signature":"none"}}}}}}"#)
}

async fn text(client: &reqwest::Client, url: String) -> String {
    client.get(url).send().await.unwrap().text().await.unwrap()
}

fn updater(app: &tauri::App<tauri::test::MockRuntime>, latest: &str) -> tauri_plugin_updater::Updater {
    calm_calendar_lib::updater_asking(app.handle(), latest.parse().unwrap())
}

#[tokio::test]
async fn every_request_of_the_app_goes_through_the_proxy_set_in_windows() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let _copy = RegistryCopy::with_proxy(&proxy.address(), None);
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    let mut expected = Vec::new();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://calm-calendar.invalid/{name}")).await, "proxied", "{name}");
        let _ = client.get(format!("https://{name}.calm-calendar.invalid/")).send().await;
        expected.push(format!("GET http://calm-calendar.invalid/{name} HTTP/1.1"));
        expected.push(format!("CONNECT {name}.calm-calendar.invalid:443 HTTP/1.1"));
    }
    let update = updater(&app, "http://calm-calendar.invalid/latest.json").check().await.unwrap().expect("the release of the proxy");
    // "proxied" is no signed installer: only the way the download went counts
    let _ = update.download(|_, _| {}, || {}).await;
    let _ = updater(&app, "https://updates.calm-calendar.invalid/latest.json").check().await;
    expected.extend([
        "GET http://calm-calendar.invalid/latest.json HTTP/1.1".to_owned(),
        "GET http://calm-calendar.invalid/download HTTP/1.1".to_owned(),
        "CONNECT updates.calm-calendar.invalid:443 HTTP/1.1".to_owned(),
    ]);
    assert_eq!(proxy.asked(), expected);
}

#[tokio::test]
async fn a_proxy_set_for_secure_connections_only_takes_only_those() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let site = Server::on(NOT_LOCAL, "direct").await;
    let _copy = RegistryCopy::with_proxy(&format!("https={}", proxy.address()), None);
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    let mut expected = Vec::new();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name}");
        let _ = client.get(format!("https://{name}.calm-calendar.invalid/")).send().await;
        expected.push(format!("CONNECT {name}.calm-calendar.invalid:443 HTTP/1.1"));
    }
    updater(&app, &format!("http://{NOT_LOCAL}:{}/latest.json", site.port)).check().await.unwrap();
    let _ = updater(&app, "https://updates.calm-calendar.invalid/latest.json").check().await;
    expected.push("CONNECT updates.calm-calendar.invalid:443 HTTP/1.1".to_owned());
    assert_eq!(proxy.asked(), expected);
}

/// reqwest is built without SOCKS: the app goes direct, as up to 0.19.1
#[tokio::test]
async fn a_socks_proxy_is_passed_by_and_every_request_goes_direct() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let site = Server::on(NOT_LOCAL, "direct").await;
    let _copy = RegistryCopy::with_proxy(&format!("socks={}", proxy.address()), None);
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name}");
    }
    updater(&app, &format!("http://{NOT_LOCAL}:{}/latest.json", site.port)).check().await.unwrap();
    assert_eq!(proxy.asked(), Vec::<String>::new());
}

#[tokio::test]
async fn a_proxy_turned_off_in_windows_is_passed_by() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let site = Server::on(NOT_LOCAL, "direct").await;
    let _copy = RegistryCopy::with_proxy_off(&proxy.address());
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name}");
    }
    updater(&app, &format!("http://{NOT_LOCAL}:{}/latest.json", site.port)).check().await.unwrap();
    assert_eq!(proxy.asked(), Vec::<String>::new());
}

#[tokio::test]
async fn a_server_on_this_computer_is_reached_direct() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let local = Server::on("127.0.0.1", "direct").await;
    let local_ipv6 = Server::on("::1", "direct").await;
    let _copy = RegistryCopy::with_proxy(&proxy.address(), None);
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    for (name, client) in &clients {
        for host in ["127.0.0.1", "localhost"] {
            assert_eq!(text(client, format!("http://{host}:{}/{name}", local.port)).await, "direct", "{name} {host}");
        }
        assert_eq!(text(client, format!("http://[::1]:{}/{name}", local_ipv6.port)).await, "direct", "{name} ::1");
        // the servers speak no TLS: only that no CONNECT reached the proxy counts
        for host in ["127.0.0.1", "localhost"] {
            let _ = client.get(format!("https://{host}:{}/{name}", local.port)).send().await;
        }
        let _ = client.get(format!("https://[::1]:{}/{name}", local_ipv6.port)).send().await;
    }
    updater(&app, &format!("http://localhost:{}/latest.json", local.port)).check().await.unwrap();
    assert_eq!(proxy.asked(), Vec::<String>::new());
}

#[tokio::test]
async fn the_addresses_windows_lists_to_skip_the_proxy_go_direct() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let site = Server::on(NOT_LOCAL, "direct").await;
    let _copy = RegistryCopy::with_proxy(&proxy.address(), Some("*.direct.invalid; 127.0.0.*;<local>"));
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    let mut expected = Vec::new();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name}");
        assert!(client.get(format!("http://{name}.direct.invalid/")).send().await.is_err(), "{name}");
        let _ = client.get(format!("https://{NOT_LOCAL}:{}/{name}", site.port)).send().await;
        assert!(client.get(format!("https://{name}.direct.invalid/")).send().await.is_err(), "{name}");
        assert_eq!(text(client, format!("http://calm-calendar.invalid/{name}")).await, "proxied", "{name}");
        expected.push(format!("GET http://calm-calendar.invalid/{name} HTTP/1.1"));
    }
    updater(&app, &format!("http://{NOT_LOCAL}:{}/latest.json", site.port)).check().await.unwrap();
    assert_eq!(proxy.asked(), expected);
}

#[tokio::test]
async fn a_proxy_turned_on_or_off_while_the_app_runs_takes_the_next_request() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let site = Server::on(NOT_LOCAL, "direct").await;
    let copy = RegistryCopy::with_proxy_off(&proxy.address());
    let clients = calm_calendar_lib::http_clients();
    let mut expected = Vec::new();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name} before");
        copy.turn(1);
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "proxied", "{name} on");
        expected.push(format!("GET http://{NOT_LOCAL}:{}/{name} HTTP/1.1", site.port));
        copy.turn(0);
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name} off");
    }
    assert_eq!(proxy.asked(), expected);
}

#[tokio::test]
async fn an_address_not_understood_goes_direct_and_the_log_says_where_it_was_set_once() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    capture_log();
    let site = Server::on(NOT_LOCAL, "direct").await;
    let _copy = RegistryCopy::with_proxy("proxy.corp:808O", None);
    let clients = calm_calendar_lib::http_clients();
    for (name, client) in &clients {
        assert_eq!(text(client, format!("http://{NOT_LOCAL}:{}/{name}", site.port)).await, "direct", "{name}");
    }
    // SAFETY: the other tests of this process wait for ONE_AT_A_TIME and read no environment meanwhile
    unsafe { std::env::set_var("HTTP_PROXY", "http://env.corp:31O8") };
    assert_eq!(text(&clients[0].1, format!("http://{NOT_LOCAL}:{}/variable", site.port)).await, "direct");
    without_proxy_variables();
    assert_eq!(
        logged(),
        [
            "WARN The proxy address in Windows settings is not understood: requests go direct",
            "WARN The proxy address in HTTP_PROXY is not understood: requests go direct",
        ]
    );
}

/// Subscriptions and statistics open a connection for each request, so it takes the setting of the moment, and an
/// open connection never carries the user name and password of a proxy to the site. Google keeps its open connection
/// until it closes, after 90 seconds without requests at most, as the docs say
#[tokio::test]
async fn a_proxy_turned_on_takes_the_next_request_also_when_the_site_keeps_its_connections() {
    let _alone = ONE_AT_A_TIME.lock().await;
    without_proxy_variables();
    let proxy = Server::on("127.0.0.1", "proxied").await;
    let port = keeping_connections_on(NOT_LOCAL, "direct").await;
    let copy = RegistryCopy::with_proxy_off(&proxy.address());
    let mut ways = Vec::new();
    for (name, client) in &calm_calendar_lib::http_clients() {
        let before = text(client, format!("http://{NOT_LOCAL}:{port}/{name}")).await;
        copy.turn(1);
        let after = text(client, format!("http://{NOT_LOCAL}:{port}/{name}")).await;
        copy.turn(0);
        ways.push(format!("{name}: {before} -> {after}"));
    }
    assert_eq!(ways, ["google: direct -> direct", "feeds: direct -> proxied", "statistics: direct -> proxied"]);
}
