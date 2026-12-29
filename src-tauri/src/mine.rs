//! What has not reached Google yet, in a file of its own: `mine.db`, SQLite. "Saved" is told only once it is on the disk.
//! What a record says only the page knows: here it is a text under an id

use crate::error::{Error, Result};
use crate::logging;
use rusqlite::{Connection, ErrorCode, OpenFlags, TransactionBehavior, config::DbConfig};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Manager, Runtime};

type Records = Vec<(String, String)>;

const VERSION: i64 = 1;
const MAX_ID: usize = 200;
const MAX_BODY: usize = 256 * 1024;
const MAX_RECORDS: usize = 1000;
/// for a program that looks into the file for a moment, such as an antivirus
const WAITS_FOR_OTHERS: Duration = Duration::from_secs(2);

/// Without the file until the next start, if it does not open
#[derive(Default)]
pub struct Mine(Mutex<Option<Connection>>);

impl Mine {
    /// Only the main window decides what waits for Google
    pub fn of_window(&self, label: &str) -> Result<&Self> {
        if label == crate::desktop::MAIN { Ok(self) } else { Err(Error::other("mine.db is for the main window".into())) }
    }

    pub fn open(&self, dir: &Path) {
        let file = dir.join("mine.db");
        let opened = opened(&file).or_else(|refusal| {
            if !refusal.is_damage() {
                return Err(refusal);
            }
            logging::base_file(&format!("damaged, made anew: {refusal}"));
            erase(&file)?;
            opened(&file)
        });
        match opened {
            Ok(base) => *self.0.lock().unwrap() = Some(base),
            Err(refusal) => logging::base_file(&format!("not opened: {refusal}")),
        }
    }

    /// The log of the last records goes into the file
    pub fn close(&self) {
        self.0.lock().unwrap().take();
    }

    /// In the order the records were first saved
    pub fn read(&self) -> Result<Records> {
        self.with(|base| records(base).map_err(|e| Error::unavailable(format!("mine.db: {}", Refusal::from(e)))))
    }

    /// All of it or nothing. A known id gets the new text and keeps its place; one in both is taken out first
    pub fn write(&self, put: &[(String, String)], remove: &[String]) -> Result<()> {
        let mut ids = put.iter().map(|(id, _)| id).chain(remove);
        if put.len() + remove.len() > MAX_RECORDS
            || ids.any(|id| id.is_empty() || id.len() > MAX_ID)
            || put.iter().any(|(_, body)| body.len() > MAX_BODY)
        {
            return Err(Error::other("mine.db: a record or their number is over the limit".into()));
        }
        self.with(|base| {
            saved(base, put, remove).map_err(|e| {
                let refusal = Refusal::from(e);
                logging::base_file(&format!("not saved: {refusal}"));
                Error::not_saved(format!("mine.db: {refusal}"))
            })
        })
    }

    fn with<T>(&self, what: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        self.0.lock().unwrap().as_mut().map_or_else(|| Err(Error::unavailable("mine.db is not open".into())), what)
    }
}

/// Before the windows open: their pages ask at once
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    let dir = app.path().app_local_data_dir().and_then(|dir| Ok(std::fs::create_dir_all(&dir).map(|()| dir)?));
    match dir {
        Ok(dir) => app.state::<Mine>().open(&dir),
        Err(_) => logging::base_file("not opened: no folder"),
    }
}

fn records(base: &Connection) -> rusqlite::Result<Records> {
    base.prepare("SELECT id, body FROM mine ORDER BY n")?.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect()
}

fn saved(base: &mut Connection, put: &[(String, String)], remove: &[String]) -> rusqlite::Result<()> {
    let change = base.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for id in remove {
        change.execute("DELETE FROM mine WHERE id = ?1", [id])?;
    }
    for (id, body) in put {
        change.execute("INSERT INTO mine (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = excluded.body", [id, body])?;
    }
    change.commit()
}

/// Why the file is not open, in codes: the text of SQLite has the whole path, with the name of the person
#[derive(Debug)]
enum Refusal {
    Sqlite(rusqlite::Error),
    Damaged,
    Newer(i64),
    ReadOnly,
    NotErased(std::io::Error),
}

impl From<rusqlite::Error> for Refusal {
    fn from(e: rusqlite::Error) -> Self {
        Self::Sqlite(e)
    }
}

impl std::fmt::Display for Refusal {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Sqlite(e) => write!(f, "SQLite {}", e.sqlite_error().map_or(0, |e| e.extended_code.get())),
            Self::Damaged => write!(f, "check failed"),
            Self::Newer(version) => write!(f, "version {version}"),
            Self::ReadOnly => write!(f, "read only"),
            Self::NotErased(e) => write!(f, "not erased, {}", e.raw_os_error().unwrap_or_default()),
        }
    }
}

impl Refusal {
    /// Only these say that nothing in the file can be saved. Any other failure may pass by the next start
    fn is_damage(&self) -> bool {
        match self {
            Self::Damaged => true,
            Self::Sqlite(e) => matches!(e.sqlite_error_code(), Some(ErrorCode::NotADatabase | ErrorCode::DatabaseCorrupt)),
            _ => false,
        }
    }
}

fn opened(file: &Path) -> std::result::Result<Connection, Refusal> {
    let base = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    base.busy_timeout(WAITS_FOR_OTHERS)?;
    // until it is known to be ours, closing the file must not write into it
    base.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    base.execute_batch("PRAGMA locking_mode=EXCLUSIVE")?;
    let version = base.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version > VERSION {
        return Err(Refusal::Newer(version));
    }
    // SQLite opens a file it may not write into for reading, without a word
    if base.is_readonly("main")? {
        return Err(Refusal::ReadOnly);
    }
    if base.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))? != "ok" {
        return Err(Refusal::Damaged);
    }
    // FULL: with NORMAL a power cut takes the last records
    base.execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;")?;
    if version == 0 {
        base.execute_batch(
            "BEGIN IMMEDIATE;
             CREATE TABLE mine (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
             PRAGMA user_version=1;
             COMMIT;",
        )?;
    }
    base.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, false)?;
    Ok(base)
}

/// The file itself goes last: cut short, the next start finds it damaged again
fn erase(file: &Path) -> std::result::Result<(), Refusal> {
    for of_it in ["-wal", "-shm", ""] {
        let mut name = file.as_os_str().to_owned();
        name.push(of_it);
        match std::fs::remove_file(PathBuf::from(name)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Refusal::NotErased(e)),
            _ => {}
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::process::{Command, Stdio};

    const FILES: [&str; 3] = ["mine.db", "mine.db-wal", "mine.db-shm"];

    /// A folder of the test, empty at its start and gone at its end
    struct Folder(PathBuf);

    impl Folder {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("calm-calendar-mine-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn open(&self) -> Mine {
            let mine = Mine::default();
            mine.open(&self.0);
            mine
        }

        fn file(&self) -> PathBuf {
            self.0.join("mine.db")
        }

        fn bytes(&self) -> Vec<Option<Vec<u8>>> {
            FILES.iter().map(|name| std::fs::read(self.0.join(name)).ok()).collect()
        }

        /// a file with `count` records, closed
        fn filled(name: &str, count: usize) -> Self {
            let folder = Self::new(name);
            let mine = folder.open();
            let records: Records = (0..count).map(|n| (format!("id{n}"), "x".repeat(500))).collect();
            mine.write(&records, &[]).unwrap();
            mine.close();
            folder
        }
    }

    impl Drop for Folder {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn record(id: &str, body: &str) -> (String, String) {
        (id.into(), body.into())
    }

    fn kinds(mine: &Mine) -> (&'static str, &'static str) {
        let kind = |e: Option<Error>| e.map_or("ok", |e| e.kind());
        (kind(mine.read().err()), kind(mine.write(&[record("new", "n")], &[]).err()))
    }

    #[test]
    fn what_is_saved_is_there_after_a_new_start_in_the_order_it_was_made() {
        let folder = Folder::new("order");
        let mine = folder.open();
        assert_eq!(mine.read().unwrap(), []);
        mine.write(&[record("b", "1"), record("a", "2"), record("c", "3")], &[]).unwrap();
        mine.write(&[record("d", "4"), record("b", "changed")], &["a".into()]).unwrap();
        let expected = [record("b", "changed"), record("c", "3"), record("d", "4")];
        assert_eq!(mine.read().unwrap(), expected);
        mine.close();
        assert_eq!(folder.open().read().unwrap(), expected);
    }

    #[test]
    fn an_id_taken_out_and_put_in_at_once_is_there_as_the_last_one() {
        let folder = Folder::new("again");
        let mine = folder.open();
        mine.write(&[record("a", "1"), record("b", "2")], &[]).unwrap();
        mine.write(&[record("a", "new")], &["a".into(), "not there".into()]).unwrap();
        assert_eq!(mine.read().unwrap(), [record("b", "2"), record("a", "new")]);
    }

    #[test]
    fn an_empty_file_is_a_new_one() {
        let folder = Folder::new("empty");
        std::fs::write(folder.file(), []).unwrap();
        assert_eq!(kinds(&folder.open()), ("ok", "ok"));
    }

    #[test]
    fn closed_it_is_one_whole_file_and_answers_no_more() {
        let folder = Folder::filled("closed", 3);
        assert_eq!(folder.bytes().iter().map(Option::is_some).collect::<Vec<_>>(), [true, false, false]);
        let mine = folder.open();
        mine.close();
        assert_eq!(kinds(&mine), ("unavailable", "unavailable"));
    }

    /// each damage as it may be left by a disk or another program
    fn damaged(folder: &Folder, damage: impl FnOnce(&mut Vec<u8>)) {
        let mut bytes = std::fs::read(folder.file()).unwrap();
        damage(&mut bytes);
        std::fs::write(folder.file(), bytes).unwrap();
        for of_it in &FILES[1..] {
            std::fs::write(folder.0.join(of_it), b"left over").unwrap();
        }
        let mine = folder.open();
        assert_eq!(mine.read().unwrap(), []);
        mine.write(&[record("after", "it works")], &[]).unwrap();
        mine.close();
        assert_eq!(folder.open().read().unwrap(), [record("after", "it works")]);
    }

    #[test]
    fn garbage_at_the_start_gives_way_to_a_new_file() {
        damaged(&Folder::filled("garbage", 60), |bytes| bytes[..100].fill(b'?'));
    }

    #[test]
    fn a_file_cut_in_half_gives_way_to_a_new_one() {
        damaged(&Folder::filled("half", 60), |bytes| bytes.truncate(bytes.len() / 2));
    }

    #[test]
    fn a_broken_page_in_the_middle_gives_way_to_a_new_file() {
        damaged(&Folder::filled("page", 60), |bytes| {
            let middle = bytes.len() / 4096 / 2 * 4096;
            bytes[middle..middle + 4096].fill(0xA5);
        });
    }

    #[test]
    fn the_file_of_a_newer_version_stays_as_it_is_also_with_records_still_in_its_log() {
        let folder = Folder::filled("newer", 3);
        {
            let newer = rusqlite::Connection::open(folder.file()).unwrap();
            newer.set_db_config(rusqlite::config::DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
            newer.execute_batch("PRAGMA user_version=2; INSERT INTO mine (id, body) VALUES ('newer', 'n')").unwrap();
        }
        let before = folder.bytes();
        assert!(before[1].as_ref().is_some_and(|log| !log.is_empty()));
        let mine = folder.open();
        assert_eq!(kinds(&mine), ("unavailable", "unavailable"));
        mine.close();
        assert_eq!(folder.bytes()[..2], before[..2]);
    }

    #[test]
    fn a_file_that_may_only_be_read_stays_as_it_is() {
        let folder = Folder::filled("read-only", 3);
        let set = |readonly| {
            let mut rights = std::fs::metadata(folder.file()).unwrap().permissions();
            rights.set_readonly(readonly);
            std::fs::set_permissions(folder.file(), rights).unwrap();
        };
        let before = folder.bytes();
        set(true);
        let refused = kinds(&folder.open());
        set(false);
        assert_eq!(refused, ("unavailable", "unavailable"));
        assert_eq!(folder.bytes()[0], before[0]);
        assert_eq!(folder.open().read().unwrap().len(), 3);
    }

    #[test]
    fn a_folder_in_its_place_is_left_alone() {
        let folder = Folder::new("folder");
        std::fs::create_dir(folder.file()).unwrap();
        assert_eq!(kinds(&folder.open()), ("unavailable", "unavailable"));
        assert!(folder.file().is_dir());
    }

    #[test]
    fn the_second_to_open_it_gets_nothing_and_the_first_goes_on() {
        let folder = Folder::new("two");
        let first = folder.open();
        first.write(&[record("a", "1")], &[]).unwrap();
        let second = folder.open();
        assert_eq!(kinds(&second), ("unavailable", "unavailable"));
        first.write(&[record("b", "2")], &[]).unwrap();
        first.close();
        // no new try before the next start
        assert_eq!(kinds(&second), ("unavailable", "unavailable"));
        assert_eq!(folder.open().read().unwrap(), [record("a", "1"), record("b", "2")]);
    }

    #[test]
    fn no_room_is_told_what_was_saved_stays_and_with_room_again_it_saves() {
        let folder = Folder::new("full");
        let mine = folder.open();
        mine.write(&[record("a", "1")], &[]).unwrap();
        let room = |pages: i64| {
            let base = mine.0.lock().unwrap();
            base.as_ref().unwrap().query_row(&format!("PRAGMA max_page_count={pages}"), [], |row| row.get::<_, i64>(0)).unwrap();
        };
        room(1);
        let big = record("big", &"x".repeat(100_000));
        let refused = mine.write(&[record("a", "changed"), big.clone()], &[]).unwrap_err();
        assert_eq!((refused.kind(), refused.to_string()), ("not_saved", "mine.db: SQLite 13".into()));
        assert_eq!(mine.read().unwrap(), [record("a", "1")]);
        room(1_000_000);
        mine.write(std::slice::from_ref(&big), &[]).unwrap();
        mine.close();
        assert_eq!(folder.open().read().unwrap(), [record("a", "1"), big]);
    }

    #[test]
    fn of_records_one_of_which_is_too_long_none_is_saved() {
        let folder = Folder::new("limits");
        let mine = folder.open();
        mine.write(&[record("old", "o")], &[]).unwrap();
        let ok = record("a", "1");
        let refused = |put: &[(String, String)], remove: &[String]| mine.write(put, remove).unwrap_err().kind();
        assert_eq!(refused(&[ok.clone(), record("b", &"x".repeat(MAX_BODY + 1)), record("c", "3")], &["old".into()]), "other");
        assert_eq!(refused(&[ok.clone(), record(&"i".repeat(MAX_ID + 1), "2")], &[]), "other");
        assert_eq!(refused(&[ok.clone(), record("", "2")], &[]), "other");
        assert_eq!(refused(&vec![ok.clone(); MAX_RECORDS], &["old".into()]), "other");
        assert_eq!(mine.read().unwrap(), [record("old", "o")]);
        let longest = record(&"i".repeat(MAX_ID), &"x".repeat(MAX_BODY));
        mine.write(std::slice::from_ref(&longest), &[]).unwrap();
        mine.write(&vec![ok.clone(); MAX_RECORDS], &[]).unwrap();
        assert_eq!(mine.read().unwrap(), [record("old", "o"), longest, ok]);
    }

    #[test]
    fn a_window_other_than_the_main_one_is_refused() {
        let folder = Folder::new("window");
        let mine = folder.open();
        assert_eq!(kinds(mine.of_window("main").unwrap()), ("ok", "ok"));
        for other in ["widget", "agenda", "quick", "settings", "alert", ""] {
            assert_eq!(mine.of_window(other).err().map(|e| e.kind()), Some("other"), "{other}");
        }
    }

    #[test]
    fn the_log_tells_what_became_of_the_file_in_codes() {
        use crate::test_log::{capture, release_lines};
        capture();
        let folder = Folder::filled("log", 1);
        std::fs::write(folder.file(), "?".repeat(8192)).unwrap();
        folder.open();
        assert_eq!(release_lines("made anew"), ["WARN mine.db damaged, made anew: SQLite 26"]);
        rusqlite::Connection::open(folder.file()).unwrap().execute_batch("PRAGMA user_version=7").unwrap();
        folder.open();
        assert_eq!(release_lines("version 7"), ["WARN mine.db not opened: version 7"]);
    }

    #[test]
    fn a_failure_names_no_path() {
        let folder = Folder::new("path");
        std::fs::create_dir(folder.file()).unwrap();
        let mine = folder.open();
        for error in [mine.read().unwrap_err(), mine.write(&[], &[]).unwrap_err()] {
            assert_eq!(error.to_string(), "mine.db is not open");
        }
        assert_eq!(opened(&folder.file()).unwrap_err().to_string(), "SQLite 526");
    }

    #[test]
    fn it_is_written_through_to_the_disk_and_locked_for_others() {
        let folder = Folder::new("mode");
        let mine = folder.open();
        let base = mine.0.lock().unwrap();
        let of = |name: &str| base.as_ref().unwrap().query_row(&format!("PRAGMA {name}"), [], |row| Ok(format!("{:?}", row.get_ref(0)?))).unwrap();
        // with NORMAL a power cut takes the last records (synchronous: 2 is FULL)
        assert_eq!(["synchronous", "secure_delete", "user_version"].map(of), ["Integer(2)", "Integer(1)", "Integer(1)"]);
        assert!(of("journal_mode").contains("[119, 97, 108]") && of("locking_mode").contains("[101, 120, 99"));
    }

    const FOLDER: &str = "CALM_MINE_FOLDER";
    const RUN: &str = "CALM_MINE_RUN";

    /// the process the next test kills
    #[test]
    #[ignore = "run by a_process_killed_right_after_saved_loses_nothing"]
    fn saves_and_waits_to_be_killed() {
        let (Some(dir), Ok(run)) = (std::env::var_os(FOLDER), std::env::var(RUN)) else { return };
        let mine = Mine::default();
        mine.open(Path::new(&dir));
        mine.write(&[record("last", &run), record(&format!("id{run}"), &run)], &[]).unwrap();
        println!("\nsaved");
        std::thread::sleep(std::time::Duration::from_secs(60));
    }

    #[test]
    fn a_process_killed_right_after_saved_loses_nothing() {
        let folder = Folder::new("killed");
        let mut expected = vec![record("last", "")];
        for run in 0..20 {
            let mut child = Command::new(std::env::current_exe().unwrap())
                .args(["--ignored", "--exact", "mine::tests::saves_and_waits_to_be_killed", "--nocapture"])
                .env(FOLDER, &folder.0)
                .env(RUN, run.to_string())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let saved = BufReader::new(child.stdout.take().unwrap()).lines().any(|line| line.unwrap() == "saved");
            child.kill().unwrap();
            child.wait().unwrap();
            assert!(saved);
            expected[0].1 = run.to_string();
            expected.push(record(&format!("id{run}"), &run.to_string()));
            // the next process, not this one, finds what is in the log: every other time
            if run % 2 == 0 {
                let mine = folder.open();
                assert_eq!(mine.read().unwrap(), expected);
                mine.close();
            }
        }
        assert_eq!(folder.open().read().unwrap(), expected);
    }
}
