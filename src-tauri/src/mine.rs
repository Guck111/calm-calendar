//! What has not reached Google yet, in a file of its own: `mine.db`, SQLite. "Saved" is told only once it is on the disk.
//! What a record says only the page knows: here it is a text under an id

use crate::error::{Error, Result};
use crate::logging;
use rusqlite::{Connection, ErrorCode, OpenFlags, TransactionBehavior, config::DbConfig};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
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
pub struct Mine {
    base: Mutex<Option<Connection>>,
    /// the last write was refused, and the log has it: the page tries again each minute
    is_refused: AtomicBool,
}

impl Mine {
    /// Only the main window decides what waits for Google
    pub fn of_window(&self, label: &str) -> Result<&Self> {
        if label == crate::desktop::MAIN { Ok(self) } else { Err(Error::other("mine.db is for the main window".into())) }
    }

    pub fn open(&self, dir: &Path) {
        let file = dir.join("mine.db");
        // left by a run that ended in the middle: it has the records too
        let _ = erase(&copy_of(&file));
        let opened = match opened(&file) {
            Err(refusal) if refusal.is_damage() => made_anew(&file, &refusal),
            opened => opened,
        };
        match opened {
            Ok(base) => *self.base.lock().unwrap() = Some(base),
            Err(refusal) => logging::base_file(&format!("not opened: {refusal}")),
        }
    }

    pub fn close(&self) {
        self.base.lock().unwrap().take();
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
            let result = saved(base, put, remove).map_err(Refusal::from);
            let was_refused = self.is_refused.swap(result.is_err(), Ordering::Relaxed);
            result.map_err(|refusal| {
                if !was_refused {
                    logging::base_file(&format!("not saved: {refusal}"));
                }
                Error::not_saved(format!("mine.db: {refusal}"))
            })
        })
    }

    fn with<T>(&self, what: impl FnOnce(&mut Connection) -> Result<T>) -> Result<T> {
        self.base.lock().unwrap().as_mut().map_or_else(|| Err(Error::unavailable("mine.db is not open".into())), what)
    }
}

/// Before the windows open: their pages ask at once
pub fn setup<R: Runtime>(app: &AppHandle<R>) {
    match crate::config::existing_dir(app.path().app_local_data_dir()) {
        Ok(dir) => app.state::<Mine>().open(&dir),
        Err(_) => logging::base_file("not opened: no folder"),
    }
}

fn records(base: &Connection) -> rusqlite::Result<Records> {
    base.prepare("SELECT id, body FROM mine ORDER BY n")?.query_map([], |row| Ok((text(row, 0)?, text(row, 1)?)))?.collect()
}

/// One bad byte spoils its own record and not the reading of the others
fn text(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<String> {
    Ok(String::from_utf8_lossy(row.get_ref(column)?.as_bytes()?).into_owned())
}

fn saved(base: &mut Connection, put: &[(String, String)], remove: &[String]) -> rusqlite::Result<()> {
    let change = base.transaction_with_behavior(TransactionBehavior::Immediate)?;
    for id in remove {
        change.execute("DELETE FROM mine WHERE id = ?1", [id])?;
    }
    for (id, body) in put {
        change.execute("INSERT INTO mine (id, body) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET body = excluded.body", [id, body])?;
    }
    change.commit()?;
    into_the_file(base);
    Ok(())
}

/// Of a log with one bad byte SQLite drops the rest without a word, so no record stays in it alone. Those that do not get
/// into the file now are safe in the log, and go with the next ones
fn into_the_file(base: &Connection) {
    let is_busy = base.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |row| row.get::<_, bool>(0));
    match is_busy {
        Ok(false) => {}
        Ok(true) => logging::base_file("still in the log: busy"),
        Err(e) => logging::base_file(&format!("still in the log: {}", Refusal::from(e))),
    }
}

/// Why the file is not open, in codes: the text of SQLite has the whole path, with the name of the person
#[derive(Debug)]
enum Refusal {
    Sqlite(rusqlite::Error),
    Damaged,
    /// another program has a part of the file
    Held,
    Newer(i64),
    /// SQLite takes a mode it cannot give, or does not know, without a word
    Mode(String),
    File(std::io::Error),
}

type Opened = std::result::Result<Connection, Refusal>;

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
            Self::Held => write!(f, "held"),
            Self::Newer(version) => write!(f, "version {version}"),
            Self::Mode(mode) => write!(f, "mode {mode}"),
            Self::File(e) => write!(f, "file {}", e.raw_os_error().unwrap_or_default()),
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

fn opened(file: &Path) -> Opened {
    let base = Connection::open_with_flags(file, OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_CREATE | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
    base.busy_timeout(WAITS_FOR_OTHERS)?;
    // closing it must not write into it, until it is known to be ours and whole
    base.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    base.execute_batch("PRAGMA locking_mode=EXCLUSIVE")?;
    let version = base.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    if version > VERSION {
        return Err(Refusal::Newer(version));
    }
    if base.query_row("PRAGMA quick_check(1)", [], |row| row.get::<_, String>(0))? != "ok" {
        return Err(Refusal::Damaged);
    }
    base.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, false)?;
    // FULL (2): with NORMAL a power cut takes the last records
    base.execute_batch("PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;")?;
    let mode = base.query_row("PRAGMA journal_mode=WAL", [], |row| row.get::<_, String>(0))?;
    let written_through = base.query_row("PRAGMA synchronous", [], |row| row.get::<_, i64>(0))?;
    if (mode.as_str(), written_through) != ("wal", 2) {
        return Err(Refusal::Mode(format!("{mode} {written_through}")));
    }
    if version == 0 {
        base.execute_batch(
            "BEGIN IMMEDIATE;
             CREATE TABLE mine (n INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, body TEXT NOT NULL);
             PRAGMA user_version=1;
             COMMIT;",
        )?;
    }
    into_the_file(&base);
    Ok(base)
}

/// SQLite takes a part of the file another program holds for damage as well. So the file is damaged only if a copy of it is,
/// which nobody holds; and if it cannot be copied, nothing is known of it
fn made_anew(file: &Path, refusal: &Refusal) -> Opened {
    let copy = copy_of(file);
    erase(&copy)?;
    each_of_it(|end| std::fs::copy(beside(file, end), beside(&copy, end)).map(drop))?;
    let is_damaged = opened(&copy).is_err_and(|refusal| refusal.is_damage());
    erase(&copy)?;
    if !is_damaged {
        return Err(Refusal::Held);
    }
    erase(file)?;
    let base = opened(file)?;
    logging::base_file(&format!("damaged, made anew: {refusal}"));
    Ok(base)
}

fn copy_of(file: &Path) -> PathBuf {
    file.with_file_name("mine.check")
}

fn erase(file: &Path) -> std::result::Result<(), Refusal> {
    each_of_it(|end| std::fs::remove_file(beside(file, end)))
}

/// The file and what SQLite keeps beside it. The file goes first: SQLite takes no log without it
fn each_of_it(what: impl Fn(&str) -> std::io::Result<()>) -> std::result::Result<(), Refusal> {
    for end in ["", "-wal", "-shm"] {
        match what(end) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(Refusal::File(e)),
            _ => {}
        }
    }
    Ok(())
}

fn beside(file: &Path, end: &str) -> PathBuf {
    let mut name = file.as_os_str().to_owned();
    name.push(end);
    name.into()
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

    /// as an antivirus or a backup does for a moment
    #[cfg(windows)]
    fn held(file: &Path, page: usize, pages: usize) -> std::fs::File {
        use std::os::windows::io::AsRawHandle;
        use windows_sys::Win32::Storage::FileSystem::LockFile;
        let other = std::fs::File::open(file).unwrap();
        assert_ne!(unsafe { LockFile(other.as_raw_handle(), (page * 4096) as u32, 0, (pages * 4096) as u32, 0) }, 0);
        other
    }

    #[cfg(windows)]
    #[test]
    fn a_healthy_file_a_part_of_which_another_program_holds_is_not_taken_for_a_damaged_one() {
        let folder = Folder::new("held");
        let mine = folder.open();
        // pages of every kind: of the table, of its index, of a long text and free ones
        let long = "y".repeat(9000);
        mine.write(&[record("gone", &long), record("short", "s"), record("long", &long)], &[]).unwrap();
        mine.write(&[], &["gone".into()]).unwrap();
        mine.close();
        let before = folder.bytes()[0].clone().unwrap();
        let mut damage = 0;
        for page in 0..before.len() / 4096 {
            let other = held(&folder.file(), page, 1);
            let refusal = opened(&folder.file()).err();
            let in_the_way = refusal.filter(Refusal::is_damage).map(|refusal| (made_anew(&folder.file(), &refusal), refusal));
            drop(other);
            if let Some((while_held, refusal)) = in_the_way {
                damage += 1;
                assert!(matches!(while_held, Err(Refusal::File(_))), "page {page}");
                // let go since: the copy tells that the file is whole
                assert!(matches!(made_anew(&folder.file(), &refusal), Err(Refusal::Held)), "page {page}");
            }
            assert_eq!(folder.bytes()[0].as_ref(), Some(&before), "page {page}");
        }
        assert!(damage > 1, "{damage}");
        assert_eq!(folder.open().read().unwrap().len(), 2);
        assert!(!folder.0.join("mine.check").exists());
    }

    #[cfg(windows)]
    #[test]
    fn a_file_that_does_not_open_stays_as_it_is_with_the_records_in_its_log() {
        let folder = Folder::filled("held-log", 60);
        {
            let base = rusqlite::Connection::open(folder.file()).unwrap();
            base.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true).unwrap();
            base.execute_batch("INSERT INTO mine (id, body) VALUES ('late', 'l')").unwrap();
        }
        let before = folder.bytes();
        let other = held(&folder.file(), 4, 1);
        assert_eq!(kinds(&folder.open()), ("unavailable", "unavailable"));
        drop(other);
        assert_eq!(folder.bytes()[..2], before[..2]);
        assert_eq!(folder.open().read().unwrap().len(), 61);
    }

    #[cfg(windows)]
    #[test]
    fn what_does_not_get_into_the_file_at_once_is_saved_all_the_same_and_goes_with_the_next_one() {
        let folder = Folder::filled("later", 1);
        let mine = folder.open();
        let other = held(&folder.file(), 0, 1000);
        mine.write(&[record("a", "1")], &[]).unwrap();
        assert!(std::fs::metadata(folder.0.join("mine.db-wal")).unwrap().len() > 0);
        drop(other);
        mine.write(&[record("b", "2")], &[]).unwrap();
        assert_eq!(std::fs::metadata(folder.0.join("mine.db-wal")).unwrap().len(), 0);
        assert_eq!(mine.read().unwrap()[1..], [record("a", "1"), record("b", "2")]);
    }

    #[test]
    fn a_copy_left_by_a_run_that_ended_while_it_looked_for_damage_goes_with_the_next_start() {
        let folder = Folder::filled("left", 1);
        for end in ["", "-wal"] {
            std::fs::copy(folder.file(), beside(&copy_of(&folder.file()), end)).unwrap();
        }
        assert_eq!(folder.open().read().unwrap().len(), 1);
        assert!(!["", "-wal"].iter().any(|end| beside(&copy_of(&folder.file()), end).exists()));
    }

    #[test]
    fn a_bad_byte_in_one_record_leaves_the_others() {
        let folder = Folder::new("byte");
        let mine = folder.open();
        let records: Records = (0..5).map(|n| record(&format!("id{n}"), &format!("body-{n}"))).collect();
        mine.write(&records, &[]).unwrap();
        mine.close();
        let mut bytes = std::fs::read(folder.file()).unwrap();
        let place = bytes.windows(6).position(|at| at == b"body-3").unwrap();
        bytes[place + 5] = 0xFF;
        std::fs::write(folder.file(), bytes).unwrap();
        let mut expected = records;
        expected[3].1 = "body-\u{FFFD}".into();
        assert_eq!(folder.open().read().unwrap(), expected);
    }

    proptest::proptest! {
        #![proptest_config(proptest::prelude::ProptestConfig { cases: 24, failure_persistence: None, ..Default::default() })]

        #[test]
        fn whatever_is_put_in_and_taken_out_it_holds_what_a_plain_list_would(
            steps in proptest::collection::vec((proptest::collection::vec((0..8u8, 0..3000usize), 0..4), proptest::collection::vec(0..8u8, 0..3), proptest::bool::ANY), 1..12)
        ) {
            let folder = Folder::new("list");
            let mut mine = folder.open();
            let mut list = Records::new();
            for (put, remove, starts_anew) in steps {
                let put: Records = put.into_iter().map(|(id, length)| (format!("i{id}"), "й".repeat(length))).collect();
                let remove: Vec<String> = remove.into_iter().map(|id| format!("i{id}")).collect();
                mine.write(&put, &remove).unwrap();
                list.retain(|(id, _)| !remove.contains(id));
                for (id, body) in put {
                    match list.iter_mut().find(|(known, _)| *known == id) {
                        Some(known) => known.1 = body,
                        None => list.push((id, body)),
                    }
                }
                if starts_anew {
                    mine.close();
                    mine = folder.open();
                }
                proptest::prop_assert_eq!(&mine.read().unwrap(), &list);
            }
        }
    }

    #[test]
    fn what_is_saved_is_in_the_file_itself_from_the_first_record_on() {
        let folder = Folder::new("itself");
        let copy = Folder::new("itself-copy");
        let mine = folder.open();
        let in_the_file_alone = || {
            std::fs::copy(folder.file(), copy.file()).unwrap();
            let copied = copy.open();
            let records = copied.read().unwrap();
            copied.close();
            records
        };
        assert_eq!(in_the_file_alone(), []);
        mine.write(&[record("a", "1"), record("b", "2")], &[]).unwrap();
        assert_eq!(in_the_file_alone(), [record("a", "1"), record("b", "2")]);
        mine.write(&[], &["a".into()]).unwrap();
        assert_eq!(in_the_file_alone(), [record("b", "2")]);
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
            let base = mine.base.lock().unwrap();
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

    /// the page tries again each minute
    #[test]
    fn a_full_disk_gets_one_line_in_the_log_until_something_is_saved() {
        use crate::test_log::{capture, release_lines};
        capture();
        let folder = Folder::new("full-log");
        let mine = folder.open();
        let limit = |pages: i64| mine.base.lock().unwrap().as_ref().unwrap().query_row(&format!("PRAGMA max_page_count={pages}"), [], |row| row.get::<_, i64>(0)).unwrap();
        let big = [record("big", &"x".repeat(100_000))];
        let lines = || release_lines("not saved").len();
        let before = lines();
        limit(1);
        for _ in 0..3 {
            assert!(mine.write(&big, &[]).is_err());
        }
        assert_eq!(lines() - before, 1);
        limit(1_000_000);
        mine.write(&big, &[]).unwrap();
        limit(1);
        assert!(mine.write(&[record("more", &"x".repeat(100_000))], &[]).is_err());
        assert_eq!(lines() - before, 2);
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
        let base = mine.base.lock().unwrap();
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
