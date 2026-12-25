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
use std::time::Duration;
use tauri::AppHandle;

const FILE: &str = "page-state.json";
const DAMAGED_FILE: &str = "page-state.damaged.json";
const READS_AGAIN: u32 = 5;
const READ_PAUSE: Duration = Duration::from_millis(100);
/// Every window can call the commands: only the log of waiting deletions and these keys are taken, none longer than its
/// limit in bytes. The same list as `SETTINGS` in src/shared/api/kept.ts
const DELETES: &str = "calm.pendingDeletes";
const DELETES_LIMIT: usize = 2_000_000;
const SETTINGS: [&str; 24] = [
    "calm.lang", "calm.theme", "calm.appearance", "calm.weekStart", "calm.timeFormat", "calm.weekNumbers", "calm.secondZone",
    "calm.view", "calm.sidebar", "calm.sidebarMode", "calm.holidays", "calm.feeds", "calm.calendarVisibility", "calm.taskListVisibility",
    "calm.freeSlots", "calm.uiSound", "calm.widgetCompact", "calm.widgetPlace", "calm.calmHint", "calm.koreanHint", "calm.welcome",
    "calm.rating", "calm.updateLater", "calm.updateLaterDay",
];
/// Hundreds of subscriptions or hidden calendars fit
const SETTING_LIMIT: usize = 250_000;

fn limit_of(key: &str) -> Option<usize> {
    if key == DELETES { Some(DELETES_LIMIT) } else { SETTINGS.contains(&key).then_some(SETTING_LIMIT) }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub(crate) struct Kept {
    /// grows with every write of the key: writes that come in another order leave the latest one
    n: u64,
    value: String,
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

/// Another program, such as an antivirus, may hold the file for a moment
fn read_patiently(file: &Path) -> std::io::Result<Vec<u8>> {
    let mut text = std::fs::read(file);
    for _ in 0..READS_AGAIN {
        if text.as_ref().err().is_none_or(|e| e.kind() == ErrorKind::NotFound) {
            break;
        }
        std::thread::sleep(READ_PAUSE);
        text = std::fs::read(file);
    }
    text
}

/// A file that was not read is an error: writing would lose the other values in it. A damaged one has none to lose
fn read(dir: &Path) -> Result<Values> {
    let text = match read_patiently(&dir.join(FILE)) {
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

/// The number in the file when that is another write, no earlier than this one: the file stays as it is
fn keep(dir: &Path, key: String, kept: Kept) -> Result<Option<u64>> {
    let limit = limit_of(&key).ok_or_else(|| Error::other("not a value the app keeps".into()))?;
    if kept.value.len() > limit {
        return Err(Error::other(format!("{key} is too long to keep")));
    }
    let _in_use = one_at_a_time();
    let mut values = read(dir)?;
    if let Some(there) = values.get(&key).filter(|there| there.n >= kept.n) {
        return Ok((*there != kept).then_some(there.n));
    }
    values.insert(key, kept);
    config::write_json(dir, FILE, &values).map(|()| None)
}

/// Off the main thread, which would freeze the windows for the time of the disk
async fn with_the_disk<T: Send + 'static>(app: AppHandle, work: impl FnOnce(&Path) -> Result<T> + Send + 'static) -> Result<T> {
    let done = tauri::async_runtime::spawn_blocking(move || work(&config::config_dir(&app)?)).await;
    done.unwrap_or_else(|e| Err(Error::other(e.to_string())))
}

/// The damaged file may have events of the account that signs out
pub(crate) fn forget_damaged(dir: &Path) {
    if let Err(e) = std::fs::remove_file(dir.join(DAMAGED_FILE))
        && e.kind() != ErrorKind::NotFound
    {
        log::warn!("{DAMAGED_FILE} was not deleted: {e}");
    }
}

#[tauri::command]
pub(crate) async fn kept_values(app: AppHandle) -> Result<Values> {
    with_the_disk(app, values).await.inspect_err(|e| log::error!("what the pages keep was not read: {e}"))
}

#[tauri::command]
pub(crate) async fn keep_value(app: AppHandle, key: String, kept: Kept) -> Result<Option<u64>> {
    let kept = with_the_disk(app.clone(), |dir| keep(dir, key, kept)).await;
    crate::checked(&app, Op::SettingsSave, "keep a value of the pages", kept)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_log::{capture, logged};
    use std::path::PathBuf;

    const KEY: &str = DELETES;

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-kept-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn value(n: u64, value: &str) -> Kept {
        Kept { n, value: value.into() }
    }

    fn on_disk(dir: &Path) -> Option<Kept> {
        values(dir).unwrap().remove(KEY)
    }

    #[test]
    fn a_value_is_on_the_disk_when_the_page_gets_its_answer() {
        let dir = folder("written");
        assert_eq!(values(&dir).unwrap(), Values::new());
        keep(&dir, KEY.into(), value(1, "[1]")).unwrap();
        assert_eq!(on_disk(&dir), Some(value(1, "[1]")));
        keep(&dir, KEY.into(), value(2, "[]")).unwrap();
        assert_eq!(on_disk(&dir), Some(value(2, "[]")));
        let files: Vec<_> = std::fs::read_dir(&dir).unwrap().map(|f| f.unwrap().file_name()).collect();
        assert_eq!(files, [FILE]);
    }

    #[test]
    fn the_page_and_the_file_name_the_parts_of_a_value_the_same() {
        let from_page = serde_json::json!({ "n": 3, "value": "[1]" });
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
        for (n, there) in [(2, None), (1, Some(2)), (2, None)] {
            assert_eq!(keep(&dir, KEY.into(), value(n, &format!("[{n}]"))).unwrap(), there);
        }
        assert_eq!(on_disk(&dir), Some(value(2, "[2]")));
    }

    #[test]
    fn another_value_with_the_number_of_the_one_in_the_file_is_told_of_it() {
        let dir = folder("same-number");
        assert_eq!(keep(&dir, KEY.into(), value(2, "[1]")).unwrap(), None);
        assert_eq!(keep(&dir, KEY.into(), value(2, "[2]")).unwrap(), Some(2));
        assert_eq!(on_disk(&dir), Some(value(2, "[1]")));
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

    // without the lock of the file: waiting for the other tests would give it back before the first read
    #[test]
    fn a_file_another_program_holds_for_a_moment_is_read_after_it() {
        let file = folder("held").join(FILE);
        std::fs::create_dir_all(&file).unwrap();
        std::thread::scope(|s| {
            s.spawn(|| {
                std::thread::sleep(READ_PAUSE + READ_PAUSE / 2);
                std::fs::remove_dir(&file).unwrap();
                std::fs::write(&file, "text").unwrap();
            });
            assert_eq!(read_patiently(&file).unwrap(), b"text");
        });
    }

    #[test]
    fn a_file_that_is_not_there_is_not_waited_for() {
        let started = std::time::Instant::now();
        assert_eq!(read_patiently(&folder("missing").join(FILE)).unwrap_err().kind(), ErrorKind::NotFound);
        assert!(started.elapsed() < READ_PAUSE * READS_AGAIN);
    }

    #[test]
    fn a_sign_out_deletes_the_damaged_file_and_leaves_what_waits() {
        let dir = folder("sign-out");
        std::fs::write(dir.join(FILE), "{").unwrap();
        keep(&dir, KEY.into(), value(1, "[1]")).unwrap();
        assert!(dir.join(DAMAGED_FILE).exists());
        capture();
        let told = || logged("page-state.damaged.json was not deleted").len();
        let before = told();
        forget_damaged(&dir);
        forget_damaged(&dir);
        assert!(!dir.join(DAMAGED_FILE).exists());
        assert_eq!(told(), before);
        assert_eq!(on_disk(&dir), Some(value(1, "[1]")));
        std::fs::create_dir(dir.join(DAMAGED_FILE)).unwrap();
        forget_damaged(&dir);
        assert_eq!(told(), before + 1);
        let lib = include_str!("lib.rs");
        let sign_out = &lib[lib.find("async fn sign_out(").unwrap()..lib.find("async fn google_request(").unwrap()];
        assert!(sign_out.contains("kept::forget_damaged("));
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
        assert!(keep(&dir, "calm.cache.v1".into(), value(1, "[]")).is_err());
        for (key, limit) in [(DELETES, DELETES_LIMIT), ("calm.feeds", SETTING_LIMIT)] {
            assert!(keep(&dir, key.into(), value(1, &"x".repeat(limit + 1))).is_err());
            assert!(!values(&dir).unwrap().contains_key(key));
            keep(&dir, key.into(), value(1, &"x".repeat(limit))).unwrap();
            assert_eq!(values(&dir).unwrap()[key].value.len(), limit);
        }
    }

    #[test]
    fn the_settings_the_pages_keep_are_the_ones_taken_here() {
        let page = include_str!("../../src/shared/api/kept.ts");
        let list = page.split_once("const SETTINGS = [").unwrap().1.split_once("];").unwrap().0;
        let of_page: Vec<_> = list.split(',').map(|key| key.trim().trim_matches('"')).filter(|key| !key.is_empty()).collect();
        assert_eq!(of_page, SETTINGS);
    }

    #[test]
    fn a_value_of_a_newer_version_stays_in_the_file() {
        let dir = folder("newer");
        std::fs::write(dir.join(FILE), r#"{"calm.later":{"n":7,"value":"x"}}"#).unwrap();
        keep(&dir, KEY.into(), value(1, "[]")).unwrap();
        assert_eq!(values(&dir).unwrap().get("calm.later"), Some(&value(7, "x")));
    }
}
