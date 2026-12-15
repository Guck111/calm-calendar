//! The app's log in tests. `log` takes one logger for the whole run, so every test that reads the log shares this one
use log::Level;
use std::sync::{Mutex, Once};
use std::thread::ThreadId;

type Record = (Level, String, String, ThreadId, String);

static RECORDS: Mutex<Vec<Record>> = Mutex::new(Vec::new());

struct Capture;

impl log::Log for Capture {
    fn enabled(&self, _: &log::Metadata) -> bool {
        true
    }
    fn log(&self, r: &log::Record) {
        RECORDS.lock().unwrap().push((r.level(), r.target().to_owned(), r.args().to_string(), std::thread::current().id(), crate::logging::release_summary(r)));
    }
    fn flush(&self) {}
}

pub fn release_lines(marker: &str) -> Vec<String> {
    let here = std::thread::current().id();
    RECORDS.lock().unwrap().iter().filter(|r| r.3 == here && r.2.contains(marker)).map(|r| r.4.clone()).collect()
}

pub fn capture() {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        log::set_logger(&Capture).unwrap();
        log::set_max_level(log::LevelFilter::Trace);
    });
}

fn kept(keep: impl Fn(&Record) -> bool) -> Vec<(Level, String, String)> {
    RECORDS.lock().unwrap().iter().filter(|r| keep(r)).map(|(level, target, text, _, _)| (*level, target.clone(), text.clone())).collect()
}

/// Records whose text contains the marker: tests run in parallel and share the logger
pub fn logged(marker: &str) -> Vec<(Level, String, String)> {
    kept(|r| r.2.contains(marker))
}

/// Records with the marker that the calling thread wrote: for a text other tests may write at the same time
pub fn logged_here(marker: &str) -> Vec<(Level, String, String)> {
    let here = std::thread::current().id();
    kept(|r| r.3 == here && r.2.contains(marker))
}
