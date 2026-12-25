//! What the pages keep and a crash must not take: WebView2 writes their own storage to the disk about once a minute.
//! One file with a value of each key, written whole before the page gets its answer (src/shared/api/kept.ts).

use crate::config;
use crate::error::{Error, Result};
use crate::telemetry::Op;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::ErrorKind;
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use tauri::AppHandle;

const FILE: &str = "page-state.json";
const DAMAGED_FILE: &str = "page-state.damaged.json";
/// Every window can call the commands: only these keys, none longer than its limit in bytes
const KEYS: [(&str, usize); 1] = [("calm.pendingDeletes", 2 * 1024 * 1024)];

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Kept {
    /// grows with every write of the key: writes that come in another order leave the latest one
    n: u64,
    value: String,
    /// what an older version of the app had left in the storage of the pages when this value took its place
    #[serde(default, skip_serializing_if = "Option::is_none")]
    instead_of: Option<String>,
}

type Values = BTreeMap<String, Kept>;

fn one_at_a_time() -> MutexGuard<'static, ()> {
    static FILE_IN_USE: Mutex<()> = Mutex::new(());
    FILE_IN_USE.lock().unwrap_or_else(|e| e.into_inner())
}

fn values(dir: &Path) -> Result<Values> {
    let _in_use = one_at_a_time();
    read(dir)
}

/// A file that was not read is an error: writing would lose the other values in it. A damaged one has none to lose
fn read(dir: &Path) -> Result<Values> {
    let text = match std::fs::read(dir.join(FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Values::new()),
        Err(e) => return Err(e.into()),
    };
    Ok(serde_json::from_slice(&text).unwrap_or_else(|e| {
        // the text of the error may quote the file, and the file has titles of events
        log::error!("{FILE} is damaged ({:?}, line {}, column {}), put aside", e.classify(), e.line(), e.column());
        if let Err(e) = std::fs::rename(dir.join(FILE), dir.join(DAMAGED_FILE)) {
            log::error!("{FILE} was not put aside: {e}");
        }
        Values::new()
    }))
}

fn keep(dir: &Path, key: String, kept: Kept) -> Result<()> {
    let (_, limit) = KEYS.iter().find(|(known, _)| *known == key).ok_or_else(|| Error::other("not a value the app keeps".into()))?;
    if kept.value.len().max(kept.instead_of.as_ref().map_or(0, String::len)) > *limit {
        return Err(Error::other(format!("{key} is too long to keep")));
    }
    let _in_use = one_at_a_time();
    let mut values = read(dir)?;
    if values.get(&key).is_some_and(|there| there.n >= kept.n) {
        return Ok(());
    }
    values.insert(key, kept);
    config::write_json(dir, FILE, &values)
}

/// Off the main thread, which would freeze the windows for the time of the disk
async fn with_the_disk<T: Send + 'static>(app: AppHandle, what: &'static str, work: impl FnOnce(&Path) -> Result<T> + Send + 'static) -> Result<T> {
    let host = app.clone();
    let done = tauri::async_runtime::spawn_blocking(move || work(&config::config_dir(&host)?)).await;
    crate::checked(&app, Op::SettingsSave, what, done.unwrap_or_else(|e| Err(Error::other(e.to_string()))))
}

#[tauri::command]
pub(crate) async fn kept_values(app: AppHandle) -> Result<Values> {
    with_the_disk(app, "read what the pages keep", values).await
}

#[tauri::command]
pub(crate) async fn keep_value(app: AppHandle, key: String, kept: Kept) -> Result<()> {
    with_the_disk(app, "keep a value of the pages", |dir| keep(dir, key, kept)).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_log::{capture, logged};
    use std::path::PathBuf;

    const KEY: &str = "calm.pendingDeletes";

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-kept-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn value(n: u64, value: &str) -> Kept {
        Kept { n, value: value.into(), instead_of: None }
    }

    fn on_disk(dir: &Path) -> Option<Kept> {
        values(dir).unwrap().remove(KEY)
    }

    #[test]
    fn a_value_is_on_the_disk_when_the_page_gets_its_answer() {
        let dir = folder("written");
        assert_eq!(values(&dir).unwrap(), Values::new());
        let first = Kept { instead_of: Some("[]".into()), ..value(1, "[1]") };
        keep(&dir, KEY.into(), first.clone()).unwrap();
        assert_eq!(on_disk(&dir), Some(first));
        keep(&dir, KEY.into(), value(2, "[]")).unwrap();
        assert_eq!(on_disk(&dir), Some(value(2, "[]")));
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().file_name()).collect();
        assert_eq!(files, [FILE]);
    }

    #[test]
    fn the_page_and_the_file_name_the_parts_of_a_value_the_same() {
        let from_page = serde_json::json!({ "n": 3, "value": "[1]", "insteadOf": "[]" });
        let kept: Kept = serde_json::from_value(from_page.clone()).unwrap();
        assert_eq!(serde_json::to_value(kept).unwrap(), from_page);
        let page = include_str!("../../src/shared/api/kept.ts");
        for command in ["kept_values", "keep_value"] {
            assert!(page.contains(&format!("(\"{command}\"")), "{command}");
        }
    }

    #[test]
    fn an_older_write_that_comes_later_changes_nothing() {
        let dir = folder("order");
        for n in [2, 1, 2] {
            keep(&dir, KEY.into(), value(n, &format!("[{n}]"))).unwrap();
        }
        assert_eq!(on_disk(&dir), Some(value(2, "[2]")));
    }

    #[test]
    fn of_writes_that_come_at_once_the_latest_stays() {
        let dir = folder("at-once");
        std::thread::scope(|s| {
            for n in 1..=20 {
                let dir = &dir;
                s.spawn(move || keep(dir, KEY.into(), value(n, &format!("[{n}]"))).unwrap());
            }
        });
        assert_eq!(on_disk(&dir), Some(value(20, "[20]")));
    }

    #[test]
    fn a_damaged_or_cut_file_is_put_aside_with_a_line_in_the_log_that_quotes_nothing() {
        capture();
        let whole = r#"{"calm.pendingDeletes":{"n":4,"value":"[\"Dentist\"]"}}"#;
        for (name, text) in [("cut", &whole[..40]), ("empty", ""), ("zeros", "\0\0\0\0"), ("other", r#"{"calm.pendingDeletes":"Dentist"}"#)] {
            let dir = folder(name);
            std::fs::write(dir.join(FILE), text).unwrap();
            let before = logged("page-state.json is damaged").len();
            assert_eq!(values(&dir).unwrap(), Values::new(), "{name}");
            assert!(logged("page-state.json is damaged").len() > before, "{name}");
            assert_eq!(std::fs::read_to_string(dir.join(DAMAGED_FILE)).unwrap(), text);
            assert!(!dir.join(FILE).exists());
            keep(&dir, KEY.into(), value(1, "[1]")).unwrap();
            assert_eq!(on_disk(&dir), Some(value(1, "[1]")));
        }
        assert!(logged("page-state.json").iter().all(|(_, _, line)| !line.contains("Dentist")));
    }

    #[test]
    fn a_file_that_cannot_be_read_is_an_error_and_is_not_written_over() {
        let dir = folder("blocked");
        std::fs::create_dir_all(dir.join(FILE)).unwrap();
        assert!(values(&dir).is_err());
        assert!(keep(&dir, KEY.into(), value(1, "[1]")).is_err());
        assert!(dir.join(FILE).is_dir());
    }

    #[test]
    fn a_write_that_fails_is_told_and_leaves_the_value_from_before() {
        let dir = folder("failed");
        keep(&dir, KEY.into(), value(1, "[1]")).unwrap();
        std::fs::create_dir_all(dir.join(format!("{FILE}.tmp"))).unwrap();
        assert!(keep(&dir, KEY.into(), value(2, "[2]")).is_err());
        assert_eq!(on_disk(&dir), Some(value(1, "[1]")));
    }

    #[test]
    fn only_a_listed_key_within_its_limit_is_taken() {
        let dir = folder("limits");
        let limit = KEYS[0].1;
        assert!(keep(&dir, "calm.theme".into(), value(1, "[]")).is_err());
        assert!(keep(&dir, KEY.into(), value(1, &"x".repeat(limit + 1))).is_err());
        assert!(keep(&dir, KEY.into(), Kept { instead_of: Some("x".repeat(limit + 1)), ..value(1, "[]") }).is_err());
        assert!(!dir.join(FILE).exists());
        keep(&dir, KEY.into(), value(1, &"x".repeat(limit))).unwrap();
        assert_eq!(on_disk(&dir).unwrap().value.len(), limit);
    }

    #[test]
    fn a_value_of_a_newer_version_stays_in_the_file() {
        let dir = folder("newer");
        std::fs::write(dir.join(FILE), r#"{"calm.later":{"n":7,"value":"x"}}"#).unwrap();
        keep(&dir, KEY.into(), value(1, "[]")).unwrap();
        assert_eq!(values(&dir).unwrap().get("calm.later"), Some(&value(7, "x")));
    }
}
