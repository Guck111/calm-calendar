//! The app's HTTP clients go through the proxy set in Windows settings, like the browser.
//! Its own process: the proxy is set in a copy of the current user's registry that only this process sees.
#![cfg(windows)]

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use windows_registry::CURRENT_USER;
use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegOverridePredefKey};

const INTERNET_SETTINGS: &str = r"Software\Microsoft\Windows\CurrentVersion\Internet Settings";

/// A client built while Windows names `proxy` in the proxy settings
fn client_with_windows_proxy(proxy: &str) -> reqwest::Client {
    let copy = format!(r"Software\CalmCalendarTests-system-proxy-{}", std::process::id());
    let user = CURRENT_USER.create(&copy).unwrap();
    let settings = user.create(INTERNET_SETTINGS).unwrap();
    settings.set_u32("ProxyEnable", 1).unwrap();
    settings.set_string("ProxyServer", proxy).unwrap();
    assert_eq!(unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, user.as_raw()) }, 0);
    let client = reqwest::Client::new();
    assert_eq!(unsafe { RegOverridePredefKey(HKEY_CURRENT_USER, std::ptr::null_mut()) }, 0);
    CURRENT_USER.remove_tree(&copy).unwrap();
    client
}

#[tokio::test]
async fn a_request_goes_through_the_proxy_set_in_windows() {
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = client_with_windows_proxy(&proxy.local_addr().unwrap().to_string());
    let served = tokio::spawn(async move {
        let (mut stream, _) = proxy.accept().await.unwrap();
        let mut request = vec![0; 4096];
        let read = stream.read(&mut request).await.unwrap();
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok").await.unwrap();
        String::from_utf8_lossy(&request[..read]).lines().next().unwrap_or_default().to_owned()
    });
    let answer = client.get("http://calm-calendar.invalid/ping").send().await.unwrap().text().await.unwrap();
    assert_eq!(answer, "ok");
    assert_eq!(served.await.unwrap(), "GET http://calm-calendar.invalid/ping HTTP/1.1");
}
