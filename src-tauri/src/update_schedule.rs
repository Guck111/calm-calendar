//! When the app asks for updates (`updater.rs`): a minute after the start, then GitHub once a day and Microsoft Store
//! every four hours. `updater.json` keeps the checks over a restart: a version found is offered only from a fresh
//! answer, so a start after such a check asks again at once instead of waiting for the next one.

use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const FIRST_CHECK_AFTER_START: i64 = 60;
const MINUTE: i64 = 60;
const HOUR: i64 = 60 * MINUTE;
const DAY: i64 = 24 * HOUR;
/// Microsoft lets an app look for updates once in 30 minutes and ten times in 24 hours, and answers with the last known
/// status after that. Two of the ten are left for the Update button, which asks the Store too
const STORE_PAUSE: i64 = 30 * MINUTE;
const STORE_CHECKS_A_DAY: usize = 8;
/// Windows does not count the time asleep in a wait: the clock is looked at again this often
const LOOK_AT_CLOCK: Duration = Duration::from_secs(600);
const STATE_FILE: &str = "updater.json";
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// Whom this build asks for updates
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Source {
    GitHub,
    Store,
}

impl Source {
    fn every(self) -> i64 {
        match self {
            Source::GitHub => DAY,
            Source::Store => 4 * HOUR,
        }
    }

    /// Eight failures in a row fill the Store's day, so a day without a network never uses up its checks
    fn retry_after(self) -> i64 {
        match self {
            Source::GitHub => HOUR,
            Source::Store => 3 * HOUR,
        }
    }
}

/// `updater.json`. Versions up to 0.20.8 wrote and read only `at`
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(default)]
struct Saved {
    /// the last check that went through
    at: Option<i64>,
    /// the version of the app whose last answer named a newer one
    found_by: Option<String>,
    /// every check of the last 24 hours, failed ones too
    asked: Vec<i64>,
}

pub struct Schedule {
    source: Source,
    started: i64,
    saved: Saved,
    /// the check this run waits a day or four hours after; none while the first one is due a minute after the start
    last_check: Option<i64>,
    last_failure: Option<i64>,
    at_once: bool,
}

impl Schedule {
    /// After an update that did not install, the person waits for the card: the first check goes at once, and one
    /// that fails is tried again soon, not a day after the last check
    pub fn at_start(dir: Option<&Path>, source: Source, started: i64, not_installed: bool) -> Self {
        let saved: Saved = dir.and_then(|dir| crate::config::read_json(dir, STATE_FILE)).unwrap_or_default();
        let found_before = saved.found_by.as_deref() == Some(VERSION);
        let last_check = saved.at.filter(|_| !found_before && !not_installed);
        Self { source, started, saved, last_check, last_failure: None, at_once: not_installed }
    }

    /// Returns when the next check is due, or sooner when `check_now` asks for one
    pub async fn due(&self, check_now: &tokio::sync::Notify, clock: impl Fn() -> i64) {
        self.due_looking_every(LOOK_AT_CLOCK, check_now, clock).await;
    }

    async fn due_looking_every(&self, look: Duration, check_now: &tokio::sync::Notify, clock: impl Fn() -> i64) {
        loop {
            let wait = Duration::from_secs(self.wait(clock()));
            if wait.is_zero() || tokio::time::timeout(wait.min(look), check_now.notified()).await.is_ok() {
                return;
            }
        }
    }

    /// A time later than now was written before the clock was moved back and holds nothing up
    pub fn wait(&self, now: i64) -> u64 {
        let after = |time: Option<i64>, pause: i64| time.filter(|time| *time <= now).map_or(now, |time| time + pause);
        let usual = after(Some(self.started), FIRST_CHECK_AFTER_START)
            .max(after(self.last_check, self.source.every()))
            .max(after(self.last_failure, self.source.retry_after()));
        let due = if self.at_once { now } else { usual };
        (due.max(self.allowed(now)) - now).unsigned_abs()
    }

    /// The first moment the Store looks for updates again instead of repeating its last answer
    fn allowed(&self, now: i64) -> i64 {
        if self.source == Source::GitHub {
            return now;
        }
        let asked = asked_lately(&self.saved.asked, now);
        let rested = asked.last().map_or(now, |last| last + STORE_PAUSE);
        let within_the_day = asked.len().checked_sub(STORE_CHECKS_A_DAY).map_or(now, |first| asked[first] + DAY);
        rested.max(within_the_day)
    }

    /// Kept before the answer: a check cut short by the end of the app counts for the Store too
    pub fn asking(&mut self, dir: Option<&Path>, now: i64) {
        self.saved.asked = asked_lately(&self.saved.asked, now);
        self.saved.asked.push(now);
        self.save(dir);
    }

    /// `went_through` false: GitHub or the Store could not be reached. `found`: whether the answer named a newer
    /// version, none without an answer
    pub fn answered(&mut self, dir: Option<&Path>, went_through: bool, found: Option<bool>, now: i64) {
        self.at_once = false;
        if !went_through {
            self.last_failure = Some(now);
            return;
        }
        self.last_check = Some(now);
        self.saved.at = Some(now);
        if let Some(found) = found {
            self.saved.found_by = found.then(|| VERSION.to_owned());
        }
        self.save(dir);
    }

    fn save(&self, dir: Option<&Path>) {
        if let Some(dir) = dir
            && let Err(e) = crate::config::write_json(dir, STATE_FILE, &self.saved)
        {
            log::warn!("the time of the update check was not saved: {e}");
        }
    }
}

/// In order of time, which a clock moved back may have changed
fn asked_lately(asked: &[i64], now: i64) -> Vec<i64> {
    let mut lately: Vec<i64> = asked.iter().copied().filter(|at| (0..DAY).contains(&(now - at))).collect();
    lately.sort_unstable();
    lately
}

#[cfg(test)]
mod tests {
    use super::*;

    const START: i64 = 1_800_000_000;
    const FOUND: Option<bool> = Some(true);
    const NOTHING: Option<bool> = Some(false);

    struct Dir(std::path::PathBuf);

    impl Dir {
        fn new(name: &str) -> Self {
            let dir = std::env::temp_dir().join(format!("calm-calendar-schedule-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&dir);
            std::fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn holding(name: &str, state: &str) -> Self {
            let dir = Self::new(name);
            std::fs::write(dir.0.join(STATE_FILE), state).unwrap();
            dir
        }

        fn start(&self, source: Source, at: i64) -> Schedule {
            Schedule::at_start(Some(&self.0), source, at, false)
        }
    }

    impl Drop for Dir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn check(schedule: &mut Schedule, dir: &Dir, at: i64, found: Option<bool>) {
        schedule.asking(Some(&dir.0), at);
        schedule.answered(Some(&dir.0), found.is_some(), found, at);
    }

    #[test]
    fn the_first_check_waits_a_minute_after_the_start() {
        for source in [Source::GitHub, Source::Store] {
            let schedule = Schedule::at_start(None, source, START, false);
            assert_eq!(schedule.wait(START), 60);
            assert_eq!(schedule.wait(START + 20), 40);
            assert_eq!(schedule.wait(START + 90), 0);
        }
    }

    #[test]
    fn github_is_asked_once_a_day_and_the_store_every_four_hours_while_the_app_stays_open_and_after_a_restart() {
        for (source, hours) in [(Source::GitHub, 24), (Source::Store, 4)] {
            let dir = Dir::new(&format!("every-{hours}"));
            let mut schedule = dir.start(source, START);
            check(&mut schedule, &dir, START + 60, NOTHING);
            assert_eq!(schedule.wait(START + 60), hours * 3600);
            check(&mut schedule, &dir, START + 60 + 100 * 3600, NOTHING);
            assert_eq!(schedule.wait(START + 60 + 101 * 3600), (hours - 1) * 3600);
            let restarted = dir.start(source, START + 60 + 102 * 3600);
            assert_eq!(restarted.wait(START + 60 + 102 * 3600), (hours - 2) * 3600);
        }
    }

    #[test]
    fn a_check_long_ago_still_waits_the_minute_after_the_start() {
        let dir = Dir::holding("long-ago", &format!(r#"{{ "at": {} }}"#, START - 3 * 86400));
        assert_eq!(dir.start(Source::GitHub, START).wait(START), 60);
        assert_eq!(dir.start(Source::Store, START).wait(START), 60);
    }

    #[test]
    fn a_start_after_a_check_that_found_a_newer_version_asks_again_a_minute_later() {
        for source in [Source::GitHub, Source::Store] {
            let dir = Dir::new(&format!("found-{source:?}"));
            check(&mut dir.start(source, START), &dir, START + 60, FOUND);
            let next = START + 3600;
            let mut restarted = dir.start(source, next);
            assert_eq!(restarted.wait(next), 60);
            check(&mut restarted, &dir, next + 60, FOUND);
            assert_eq!(restarted.wait(next + 60), source.every().unsigned_abs());
            assert_eq!(dir.start(source, next + 3600).wait(next + 3600), 60);
        }
    }

    #[test]
    fn a_check_that_finds_nothing_takes_the_mark_away() {
        let dir = Dir::new("taken-away");
        let mut schedule = dir.start(Source::Store, START);
        check(&mut schedule, &dir, START, FOUND);
        check(&mut schedule, &dir, START + 4 * 3600, NOTHING);
        assert_eq!(dir.start(Source::Store, START + 5 * 3600).wait(START + 5 * 3600), 3 * 3600);
    }

    #[test]
    fn a_version_found_by_the_app_before_its_update_is_forgotten() {
        let dir = Dir::holding("updated", &format!(r#"{{ "at": {}, "found_by": "0.0.1", "asked": [] }}"#, START - 3600));
        assert_eq!(dir.start(Source::Store, START).wait(START), 3 * 3600);
        assert_eq!(dir.start(Source::GitHub, START).wait(START), 23 * 3600);
    }

    #[test]
    fn the_file_of_an_earlier_version_reads_as_nothing_found() {
        let dir = Dir::holding("earlier", &format!(r#"{{ "at": {} }}"#, START - 3600));
        assert_eq!(dir.start(Source::Store, START).wait(START), 3 * 3600);
    }

    #[test]
    fn an_earlier_version_still_reads_the_time_of_the_last_check() {
        #[derive(Deserialize)]
        struct Checked {
            at: i64,
        }
        let dir = Dir::new("downgrade");
        check(&mut dir.start(Source::GitHub, START), &dir, START + 60, FOUND);
        assert_eq!(crate::config::read_json::<Checked>(&dir.0, "updater.json").unwrap().at, START + 60);
    }

    #[test]
    fn a_broken_or_missing_file_means_no_check_was_made() {
        assert_eq!(Dir::holding("broken", "not json").start(Source::Store, START).wait(START), 60);
        assert_eq!(Dir::new("missing").start(Source::Store, START).wait(START), 60);
    }

    #[test]
    fn a_failed_check_is_tried_again_in_an_hour_by_github_and_in_three_by_the_store() {
        for (source, hours) in [(Source::GitHub, 1), (Source::Store, 3)] {
            let dir = Dir::new(&format!("failed-{hours}"));
            let mut schedule = dir.start(source, START);
            check(&mut schedule, &dir, START + 60, None);
            assert_eq!(schedule.wait(START + 60), hours * 3600);
            assert_eq!(schedule.wait(START + 60 + 5 * 3600), 0);
        }
    }

    #[test]
    fn a_failed_check_keeps_what_the_last_answer_found_for_the_next_start() {
        let dir = Dir::new("failed-after-found");
        let mut schedule = dir.start(Source::Store, START);
        check(&mut schedule, &dir, START, FOUND);
        check(&mut schedule, &dir, START + 4 * 3600, None);
        assert_eq!(dir.start(Source::Store, START + 5 * 3600).wait(START + 5 * 3600), 60);
    }

    #[test]
    fn an_answer_github_could_not_give_waits_a_day_and_keeps_what_was_found() {
        let dir = Dir::new("unusable");
        let mut schedule = dir.start(Source::GitHub, START);
        check(&mut schedule, &dir, START, FOUND);
        schedule.answered(Some(&dir.0), true, None, START + 86400);
        assert_eq!(schedule.wait(START + 86400), 86400);
        assert_eq!(dir.start(Source::GitHub, START + 90000).wait(START + 90000), 60);
    }

    /// The app opened and closed again and again for two days, with a version found or a Store that fails each time
    #[test]
    fn many_restarts_never_ask_the_store_more_often_than_microsoft_allows() {
        for (name, answer) in [("found", FOUND), ("failing", None)] {
            let dir = Dir::new(&format!("restarts-{name}"));
            let mut asked = Vec::new();
            for start in (START..START + 2 * 86400).step_by(300) {
                let mut schedule = dir.start(Source::Store, start);
                if schedule.wait(start + 299) == 0 {
                    check(&mut schedule, &dir, start + 299, answer);
                    asked.push(start + 299);
                }
            }
            assert!(asked.windows(2).all(|two| two[1] - two[0] >= 30 * 60), "{name}: {asked:?}");
            assert!(asked.windows(9).all(|nine| nine[8] - nine[0] >= 86400), "{name}: {asked:?}");
            assert_eq!(asked.len(), 16, "{name}: {asked:?}");
        }
    }

    #[test]
    fn after_eight_checks_the_store_is_asked_a_day_after_the_first_of_them() {
        let dir = Dir::new("eight");
        for i in 0..8 {
            check(&mut dir.start(Source::Store, START), &dir, START + i * 1800, FOUND);
        }
        let ninth = START + 8 * 1800;
        assert_eq!(dir.start(Source::Store, ninth).wait(ninth), 20 * 3600);
    }

    #[test]
    fn restarts_do_not_hold_github_back() {
        let dir = Dir::new("github-restarts");
        for start in (START..START + 3600).step_by(300) {
            let mut schedule = dir.start(Source::GitHub, start);
            assert_eq!(schedule.wait(start), 60);
            check(&mut schedule, &dir, start + 60, FOUND);
        }
    }

    #[test]
    fn a_check_cut_short_by_the_end_of_the_app_counts_for_the_store() {
        let dir = Dir::new("cut-short");
        dir.start(Source::Store, START).asking(Some(&dir.0), START + 60);
        assert_eq!(dir.start(Source::Store, START + 120).wait(START + 120), 29 * 60);
    }

    #[test]
    fn a_day_without_a_network_leaves_the_store_its_next_check() {
        let dir = Dir::new("offline");
        let mut schedule = dir.start(Source::Store, START);
        for i in 0..16 {
            let now = START + 60 + i * 3 * 3600;
            assert_eq!(schedule.wait(now), 0, "check {i}");
            check(&mut schedule, &dir, now, None);
        }
    }

    #[test]
    fn a_clock_moved_back_does_not_hold_the_checks_up() {
        let state = format!(r#"{{ "at": {0}, "asked": [{0}] }}"#, START + 10 * 86400);
        let dir = Dir::holding("clock", &state);
        let mut schedule = dir.start(Source::Store, START);
        assert_eq!(schedule.wait(START), 60);
        check(&mut schedule, &dir, START + 60, None);
        assert_eq!(schedule.wait(START - 86400), 0);
    }

    #[test]
    fn the_checks_before_and_after_a_clock_moved_back_are_counted_in_order_of_time() {
        let state = format!(r#"{{ "asked": [{}, {}] }}"#, START - 60, START - 600);
        assert_eq!(Dir::holding("order", &state).start(Source::Store, START).wait(START), 29 * 60);
    }

    #[test]
    fn after_an_update_that_did_not_install_the_check_goes_at_once_then_as_usual() {
        let dir = Dir::holding("not-installed", &format!(r#"{{ "at": {} }}"#, START - 3600));
        let start = || Schedule::at_start(Some(&dir.0), Source::GitHub, START, true);
        let mut schedule = start();
        assert_eq!(schedule.wait(START), 0);
        schedule.answered(None, true, NOTHING, START);
        assert_eq!(schedule.wait(START), 86400);
        let mut failed = start();
        failed.answered(None, false, None, START);
        assert_eq!(failed.wait(START), 3600);
    }

    #[tokio::test]
    async fn a_computer_that_slept_through_the_wait_asks_soon_after_it_wakes() {
        let schedule = Schedule::at_start(None, Source::Store, START, false);
        let looks = std::cell::Cell::new(0);
        let clock = || {
            looks.set(looks.get() + 1);
            if looks.get() < 3 { START } else { START + 8 * 3600 }
        };
        let nobody = tokio::sync::Notify::new();
        let due = schedule.due_looking_every(Duration::from_millis(1), &nobody, clock);
        tokio::time::timeout(Duration::from_secs(30), due).await.expect("due by the clock");
        assert_eq!(looks.get(), 3);
    }

    #[tokio::test]
    async fn a_check_asked_for_now_does_not_wait_for_its_time() {
        let schedule = Schedule::at_start(None, Source::GitHub, START, false);
        let check_now = tokio::sync::Notify::new();
        let waits = tokio::time::timeout(Duration::from_millis(50), schedule.due(&check_now, || START)).await;
        assert!(waits.is_err(), "nobody asked yet");
        check_now.notify_one();
        tokio::time::timeout(Duration::from_secs(30), schedule.due(&check_now, || START)).await.expect("asked for");
    }
}
