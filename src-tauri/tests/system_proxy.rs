//! The app's HTTP clients go through the proxy set in Windows settings, like the browser.
//! Its own process: the proxy is set in a copy of the current user's registry that only this process sees.
#![cfg(windows)]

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

#[tokio::test]
async fn a_request_goes_through_the_proxy_set_in_windows() {
    let proxy = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let client = {
        let _copy = RegistryCopy::with_proxy(&proxy.local_addr().unwrap().to_string());
        reqwest::Client::new()
    };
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
