//! A file from this computer for an event: the person picks it in the system dialog, it is uploaded to their
//! Google Drive and the event gets a link to it. Needs the optional drive.file permission, which lets the app
//! see only the files it uploaded itself.
//!
//! The path never comes from the interface: the dialog is opened here, so a page cannot ask for an arbitrary file.

use crate::error::{Error, Result};
use crate::google::google_error;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

pub const UPLOAD_BASE: &str = "https://www.googleapis.com";
/// larger files are refused before anything is sent: an attachment is a document, not an archive
pub const MAX_BYTES: u64 = 100 * 1024 * 1024;
const FIELDS: &str = "id,name,mimeType,webViewLink";

/// The file as Drive saved it
#[derive(Debug, PartialEq, Serialize, Deserialize)]
pub struct Uploaded {
    pub id: String,
    pub name: String,
    #[serde(rename(deserialize = "mimeType"), default)]
    pub mime_type: String,
    /// the link people open; it is what the event's attachment points to
    #[serde(rename(deserialize = "webViewLink"))]
    pub web_view_link: String,
}

/// The system "Open file" dialog over the window. None — closed without a choice
pub async fn pick_file(app: &AppHandle, window: &WebviewWindow) -> Option<PathBuf> {
    let dialog = app.dialog().file().set_parent(window);
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .ok()
        .flatten()
        .and_then(|file| file.into_path().ok())
}

/// Size and extension for the log: the name of a file is personal
pub fn describe(path: &Path, bytes: u64) -> String {
    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("none").to_ascii_lowercase();
    format!("{bytes} bytes, .{ext}")
}

pub async fn upload(http: &reqwest::Client, token: &str, path: &Path) -> Result<Uploaded> {
    upload_to(http, UPLOAD_BASE, token, path, MAX_BYTES).await
}

/// Resumable upload in two requests: the first names the file and gets the address of the upload session,
/// the second sends the bytes there. Works for any size, unlike the multipart upload (5 MB)
async fn upload_to(http: &reqwest::Client, base: &str, token: &str, path: &Path, max_bytes: u64) -> Result<Uploaded> {
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() {
        return Err(Error::Other("Not a file".into()));
    }
    if meta.len() > max_bytes {
        return Err(Error::FileTooLarge);
    }
    let name = path
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .ok_or_else(|| Error::Other("The file has no name".into()))?;

    let session = http
        .post(format!("{base}/upload/drive/v3/files"))
        .query(&[("uploadType", "resumable"), ("fields", FIELDS)])
        .bearer_auth(token)
        .header("X-Upload-Content-Length", meta.len())
        .json(&serde_json::json!({ "name": name }))
        .send()
        .await?;
    if !session.status().is_success() {
        return Err(google_error(session).await);
    }
    let location = session
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())
        .map(str::to_owned)
        .ok_or_else(|| Error::Other("Google Drive did not return an upload address".into()))?;
    // the bytes go only where the first request went
    if !location.starts_with(&format!("{base}/")) {
        return Err(Error::Other("Google Drive returned a foreign upload address".into()));
    }

    let file = path.to_owned();
    let bytes = tauri::async_runtime::spawn_blocking(move || std::fs::read(file))
        .await
        .map_err(|e| Error::Other(e.to_string()))??;
    let saved = http.put(location).bearer_auth(token).body(bytes).send().await?;
    if !saved.status().is_success() {
        return Err(google_error(saved).await);
    }
    Ok(saved.json().await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use std::time::Duration;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    struct Seen {
        method: String,
        target: String,
        headers: HashMap<String, String>,
        body: Vec<u8>,
    }

    /// Reads one request whole, with its body
    async fn read_request(stream: &mut tokio::net::TcpStream) -> Seen {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        let head_end = loop {
            if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                break at + 4;
            }
            let n = stream.read(&mut chunk).await.unwrap();
            assert!(n > 0, "the request ended before its headers");
            buf.extend_from_slice(&chunk[..n]);
        };
        let head = String::from_utf8_lossy(&buf[..head_end]).into_owned();
        let mut lines = head.lines();
        let mut first = lines.next().unwrap().split_whitespace();
        let (method, target) = (first.next().unwrap().to_owned(), first.next().unwrap().to_owned());
        let headers: HashMap<String, String> = lines
            .filter_map(|l| l.split_once(':'))
            .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_owned()))
            .collect();
        let length: usize = headers.get("content-length").and_then(|v| v.parse().ok()).unwrap_or(0);
        while buf.len() < head_end + length {
            let n = stream.read(&mut chunk).await.unwrap();
            assert!(n > 0, "the request ended before its body");
            buf.extend_from_slice(&chunk[..n]);
        }
        Seen { method, target, headers, body: buf[head_end..head_end + length].to_vec() }
    }

    /// A stand-in for Google Drive: answers the requests in order with the given responses and returns what it saw
    fn serve(listener: TcpListener, responses: Vec<String>) -> tokio::task::JoinHandle<Vec<Seen>> {
        tokio::spawn(async move {
            let mut seen = Vec::new();
            for response in responses {
                let (mut stream, _) = listener.accept().await.unwrap();
                seen.push(read_request(&mut stream).await);
                stream.write_all(response.as_bytes()).await.unwrap();
                let _ = stream.shutdown().await;
            }
            seen
        })
    }

    fn response(status: &str, headers: &[(&str, String)], body: &str) -> String {
        let extra: String = headers.iter().map(|(k, v)| format!("{k}: {v}\r\n")).collect();
        format!(
            "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n{extra}\r\n{body}",
            body.len()
        )
    }

    fn temp_file(name: &str, bytes: &[u8]) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-drive-test-{}-{}", std::process::id(), rand::random::<u32>()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join(name);
        std::fs::write(&path, bytes).unwrap();
        path
    }

    async fn drive() -> (TcpListener, String) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port());
        (listener, base)
    }

    const SAVED: &str = r#"{"id":"1AbC","name":"отчёт.pdf","mimeType":"application/pdf","webViewLink":"https://drive.google.com/file/d/1AbC/view?usp=drivesdk"}"#;

    #[tokio::test]
    async fn names_the_file_then_sends_its_bytes_to_the_session() {
        let (listener, base) = drive().await;
        let path = temp_file("отчёт.pdf", b"%PDF-1.7 calm");
        let server = serve(
            listener,
            vec![
                response("200 OK", &[("Location", format!("{base}/upload/drive/v3/files?upload_id=xyz"))], ""),
                response("200 OK", &[], SAVED),
            ],
        );

        let uploaded = upload_to(&reqwest::Client::new(), &base, "tok", &path, MAX_BYTES).await.unwrap();
        let seen = server.await.unwrap();

        assert_eq!(seen[0].method, "POST");
        assert!(seen[0].target.starts_with("/upload/drive/v3/files?"), "{}", seen[0].target);
        assert!(seen[0].target.contains("uploadType=resumable"));
        assert!(seen[0].target.contains("fields=id%2Cname%2CmimeType%2CwebViewLink"));
        assert_eq!(seen[0].headers["authorization"], "Bearer tok");
        assert_eq!(seen[0].headers["x-upload-content-length"], "13");
        let named: serde_json::Value = serde_json::from_slice(&seen[0].body).unwrap();
        // a name outside ASCII arrives whole, and nothing but the name is sent
        assert_eq!(named, serde_json::json!({ "name": "отчёт.pdf" }));

        assert_eq!(seen[1].method, "PUT");
        assert_eq!(seen[1].target, "/upload/drive/v3/files?upload_id=xyz");
        assert_eq!(seen[1].headers["authorization"], "Bearer tok");
        assert_eq!(seen[1].headers["content-length"], "13");
        assert_eq!(seen[1].body, b"%PDF-1.7 calm");

        assert_eq!(
            uploaded,
            Uploaded {
                id: "1AbC".into(),
                name: "отчёт.pdf".into(),
                mime_type: "application/pdf".into(),
                web_view_link: "https://drive.google.com/file/d/1AbC/view?usp=drivesdk".into(),
            }
        );
    }

    #[tokio::test]
    async fn a_file_over_the_limit_is_refused_before_anything_is_sent() {
        let (listener, base) = drive().await;
        let path = temp_file("big.bin", &[0u8; 11]);
        let result = upload_to(&reqwest::Client::new(), &base, "tok", &path, 10).await;
        assert!(matches!(result, Err(Error::FileTooLarge)), "{result:?}");
        // nobody knocked on Drive's door
        let knocked = tokio::time::timeout(Duration::from_millis(100), listener.accept()).await;
        assert!(knocked.is_err());
        // exactly at the limit is fine to start
        let server = serve(listener, vec![response("500 Internal Server Error", &[], r#"{"error":{"message":"Backend Error"}}"#)]);
        let at_limit = upload_to(&reqwest::Client::new(), &base, "tok", &path, 11).await;
        assert!(matches!(at_limit, Err(Error::Google { status: 500, .. })), "{at_limit:?}");
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_refusal_for_the_missing_permission_asks_for_access_instead_of_failing() {
        let (listener, base) = drive().await;
        let path = temp_file("a.txt", b"hello");
        let body = r#"{"error":{"code":403,"message":"Insufficient Permission","errors":[{"reason":"insufficientPermissions"}]}}"#;
        let server = serve(listener, vec![response("403 Forbidden", &[], body)]);
        let result = upload_to(&reqwest::Client::new(), &base, "tok", &path, MAX_BYTES).await;
        assert!(matches!(result, Err(Error::NoAccess)), "{result:?}");
        assert_eq!(server.await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn the_bytes_never_go_to_a_foreign_address() {
        let (listener, base) = drive().await;
        let path = temp_file("a.txt", b"hello");
        let server = serve(listener, vec![response("200 OK", &[("Location", "http://evil.example/upload".into())], "")]);
        let result = upload_to(&reqwest::Client::new(), &base, "tok", &path, MAX_BYTES).await;
        assert!(matches!(result, Err(Error::Other(_))), "{result:?}");
        assert_eq!(server.await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn a_failed_save_of_the_bytes_is_reported_with_drives_reason() {
        let (listener, base) = drive().await;
        let path = temp_file("a.txt", b"hello");
        let server = serve(
            listener,
            vec![
                response("200 OK", &[("Location", format!("{base}/upload/session"))], ""),
                response("403 Forbidden", &[], r#"{"error":{"message":"The user's Drive storage quota has been exceeded.","errors":[{"reason":"storageQuotaExceeded"}]}}"#),
            ],
        );
        let result = upload_to(&reqwest::Client::new(), &base, "tok", &path, MAX_BYTES).await;
        match result {
            Err(Error::Google { status: 403, message, reason }) => {
                assert!(message.contains("quota"), "{message}");
                assert_eq!(reason.as_deref(), Some("storageQuotaExceeded"));
            }
            other => panic!("{other:?}"),
        }
        server.await.unwrap();
    }

    #[tokio::test]
    async fn a_folder_or_a_missing_file_is_not_uploaded() {
        let (_listener, base) = drive().await;
        let file = temp_file("a.txt", b"hello");
        let folder = file.parent().unwrap().to_owned();
        assert!(upload_to(&reqwest::Client::new(), &base, "tok", &folder, MAX_BYTES).await.is_err());
        assert!(upload_to(&reqwest::Client::new(), &base, "tok", &folder.join("gone.txt"), MAX_BYTES).await.is_err());
    }

    #[test]
    fn files_up_to_100_mib_are_taken() {
        assert_eq!(MAX_BYTES, 104_857_600);
    }

    #[test]
    fn the_log_gets_the_size_and_the_kind_never_the_name() {
        assert_eq!(describe(Path::new("C:\\Users\\me\\Salary 2026.PDF"), 2048), "2048 bytes, .pdf");
        assert_eq!(describe(Path::new("notes"), 5), "5 bytes, .none");
    }
}
