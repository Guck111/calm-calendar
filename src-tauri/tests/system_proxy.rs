//! The app's HTTP clients go through the proxy set in Windows settings, like the browser.
//! Its own process: the proxy is set in a copy of the current user's registry that only this process sees.
#![cfg(windows)]

mod common;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use windows_registry::CURRENT_USER;
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegOverridePredefKey};

const INTERNET_SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

/// The current user's registry of this process is a copy until dropped, also when the test fails halfway
struct RegistryCopy(String);

impl RegistryCopy {
    fn with_proxy(proxy: &str) -> Self {
        let copy = Self(format!(r"Software\CalmCalendarTests-system-proxy-{}", std::process::id()));
        let user = CURRENT_USER.create(&copy.0).unwrap();
        let settings = user.create(INTERNET_SETTINGS).unwrap();
        settings.set_u32("ProxyEnable", 1).unwrap();
        settings.set_string("ProxyServer", proxy).unwrap();
        assert_eq!(unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, user.as_raw()) }, 0);
        copy
    }
}

impl Drop for RegistryCopy {
    fn drop(&mut self) {
        unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, std::ptr::null_mut()) };
        let _ = CURRENT_USER.remove_tree(&self.0);
    }
}

/// The variables come first for reqwest: set on the computer that runs the test, they would take its place
fn without_proxy_variables() {
    for name in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "REQUEST_METHOD"] {
        // SAFETY: the only test of this process, before it starts any other thread that reads the environment
        unsafe {
            std::env::remove_var(name);
            std::env::remove_var(name.to_lowercase());
        }
    }
}

#[tokio::test]
async fn every_request_of_the_app_goes_through_the_proxy_set_in_windows() {
    without_proxy_variables();
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    // the updater builds its client for each check: the setting has to be there until it asked
    let copy = RegistryCopy::with_proxy(&proxy.local_addr().unwrap().to_string());
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    let updater = calm_calendar_lib::updater_asking(app.handle(), "http://calm-calendar.invalid/updates".parse().unwrap());
    let count = clients.len() + 1;
    let served = tokio::spawn(async move {
        let mut asked = Vec::new();
        for _ in 0..count {
            let (mut stream, _) = proxy.accept().await.unwrap();
            let mut request = vec![0; 4096];
            let read = stream.read(&mut request).await.unwrap();
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").await.unwrap();
            asked.push(String::from_utf8_lossy(&request[..read]).lines().next().unwrap_or_default().to_owned());
        }
        asked
    });
    for (name, client) in &clients {
        let answer = client.get(format!("http://calm-calendar.invalid/{name}")).send().await.unwrap().text().await.unwrap();
        assert_eq!(answer, "ok", "{name}");
    }
    // "ok" is no latest.json: only the way the request went counts
    let _ = updater.check().await;
    drop(copy);
    let names = clients.iter().map(|(name, _)| *name).chain(["updates"]);
    assert_eq!(
        tokio::time::timeout(std::time::Duration::from_secs(10), served).await.expect("every request reached the proxy").unwrap(),
        names.map(|name| format!("GET http://calm-calendar.invalid/{name} HTTP/1.1")).collect::<Vec<_>>()
    );
}
