//! The app's HTTP clients trust the roots in Windows' store, like the browser: a company's HTTPS inspection or an
//! antivirus puts its own root there. The test adds a throwaway root to the computer's store, which takes administrator
//! rights: CI runs it, a plain `cargo test` skips it. The root's private key was destroyed once its one server
//! certificate was signed (tests/fixtures/test-root*.der)
#![cfg(windows)]

mod common;

use std::io::{Read, Write};
use std::process::Command;
use std::sync::Arc;

use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};

const ROOT_SERIAL: &str = "43616c6d526f6f74";
const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), r"\tests\fixtures\test-root.der");
/// A release older than any version: a check that reads it finds nothing newer
const LATEST: &str = r#"{"version":"0.0.1","platforms":{}}"#;

fn certutil(args: &[&str]) -> bool {
    Command::new("certutil").args(args).output().is_ok_and(|done| done.status.success())
}

/// In the computer's store until dropped, also when the test fails halfway
struct TrustedRoot;

impl TrustedRoot {
    fn add() -> Self {
        assert!(certutil(&["-addstore", "Root", ROOT]), "the test root was not added: it takes administrator rights");
        Self
    }
}

impl Drop for TrustedRoot {
    fn drop(&mut self) {
        if !certutil(&["-delstore", "Root", ROOT_SERIAL]) {
            eprintln!("the test root {ROOT_SERIAL} was not removed from the store");
        }
    }
}

/// Answers each connection with LATEST over TLS, with the certificate the test root signed
fn served_with_the_test_root_certificate() -> u16 {
    let certificate = CertificateDer::from(include_bytes!("fixtures/test-root-server.der").to_vec());
    let key = PrivatePkcs8KeyDer::from(include_bytes!("fixtures/test-root-server.key.der").to_vec());
    let config = rustls::ServerConfig::builder_with_provider(Arc::new(rustls::crypto::aws_lc_rs::default_provider()))
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![certificate], key.into())
        .unwrap();
    let config = Arc::new(config);
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for socket in listener.incoming().flatten() {
            let mut stream = rustls::StreamOwned::new(rustls::ServerConnection::new(config.clone()).unwrap(), socket);
            if stream.read(&mut [0; 4096]).is_ok() {
                let answer = format!("HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{LATEST}", LATEST.len());
                let _ = stream.write_all(answer.as_bytes());
                stream.conn.send_close_notify();
                let _ = stream.flush();
            }
        }
    });
    port
}

#[tokio::test]
#[ignore = "adds a root to the computer's store: needs administrator rights, run by CI"]
async fn every_request_of_the_app_trusts_a_root_added_to_windows() {
    let url = format!("https://localhost:{}/latest.json", served_with_the_test_root_certificate());
    let clients = calm_calendar_lib::http_clients();
    let app = common::app_with_updater();
    let updater = calm_calendar_lib::updater_asking(app.handle(), url.parse().unwrap());
    for (reaches, client) in &clients {
        assert!(client.get(&url).send().await.is_err(), "{reaches}: trusted the root before it was in the store");
    }
    assert!(updater.check().await.is_err(), "updates: trusted the root before it was in the store");
    let _root = TrustedRoot::add();
    for (reaches, client) in &clients {
        let answer = client.get(&url).send().await.unwrap_or_else(|e| panic!("{reaches}: {e:?}"));
        assert_eq!(answer.text().await.unwrap(), LATEST, "{reaches}");
    }
    assert!(updater.check().await.unwrap_or_else(|e| panic!("updates: {e:?}")).is_none());
}
