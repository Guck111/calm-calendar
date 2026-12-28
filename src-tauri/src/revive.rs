//! What to do when WebView2 loses the page of a window: only the decision, without the windows (pages.rs carries it out).
//! The kinds of failure and what Microsoft asks for each:
//! https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-related-events

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

/// A page or the engine that falls more often than this stays down until the person opens a window
const TRIES: usize = 3;
const TRIES_SPAN: Duration = Duration::from_secs(10 * 60);
/// WebView2 repeats that a page does not answer every few seconds
const HUNG_LOGGED_EVERY: Duration = Duration::from_secs(10 * 60);

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Failure {
    /// the process that draws the page of the window ended
    Page,
    /// the browser process ended, and every page of the app with it
    Engine,
    /// the page does not answer the mouse and the keyboard. It may come back, after sleep or on a busy computer, and a
    /// reload would take what is typed in it
    Hung,
    /// a process WebView2 starts again by itself: graphics, sound
    Helper,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Step {
    Nothing,
    Reload,
    /// the windows made anew: a page without its engine cannot be reloaded
    Rebuild,
    /// the same after a pause: WebView2 may refuse for a moment
    RebuildLater,
    /// fell too often: the person is told
    GiveUp,
}

#[derive(Default)]
struct Tries {
    at: Vec<Instant>,
    given_up: bool,
}

impl Tries {
    fn one_more(&mut self, now: Instant) -> bool {
        self.at.retain(|at| now.duration_since(*at) < TRIES_SPAN);
        self.given_up = self.at.len() >= TRIES;
        if !self.given_up {
            self.at.push(now);
        }
        !self.given_up
    }

    fn afresh(&mut self, now: Instant) -> bool {
        let was_given_up = std::mem::take(&mut self.given_up);
        if was_given_up {
            self.at = vec![now];
        }
        was_given_up
    }
}

#[derive(Default)]
pub struct Revival {
    pages: HashMap<String, Tries>,
    engine: Tries,
    /// every page tells of the fall of its engine: a page of an earlier engine tells nothing new
    engine_number: u64,
    /// the windows made with this engine
    made: HashSet<String>,
    rebuilding: bool,
    fell_meanwhile: bool,
    /// between two tries: the windows made so far are the person's to use and to close
    pausing: bool,
    /// windows asked for while they were made anew
    asked: Vec<String>,
    /// windows made anew already that the person opened during this try, the last one at the end
    opened_meanwhile: Vec<String>,
    hung: HashMap<String, Instant>,
}

impl Revival {
    pub fn engine_number(&self) -> u64 {
        self.engine_number
    }

    /// The window has a new page, of the engine whose number this is: what happened to the one before does not count
    pub fn made(&mut self, window: &str) -> u64 {
        self.pages.remove(window);
        self.made.insert(window.to_owned());
        self.engine_number
    }

    /// The page could not be told to reload. If its engine fell, WebView2 tells that too; if not, the window is tried
    /// again when it is opened, and the other windows stay as they are
    pub fn reload_refused(&mut self, window: &str, engine_number: u64) {
        if engine_number == self.engine_number {
            self.pages.entry(window.to_owned()).or_default().given_up = true;
        }
    }

    /// quitting: nothing is brought back, unless the quit is called off and the window opened
    pub fn failed(&mut self, window: &str, engine_number: u64, failure: Failure, quitting: bool, now: Instant) -> Step {
        if engine_number != self.engine_number {
            return Step::Nothing;
        }
        match failure {
            Failure::Hung | Failure::Helper => Step::Nothing,
            Failure::Page => {
                let page = self.pages.entry(window.to_owned()).or_default();
                if quitting {
                    page.given_up = true;
                    Step::Nothing
                } else if page.one_more(now) {
                    Step::Reload
                } else {
                    Step::GiveUp
                }
            }
            // the next try is on its way
            Failure::Engine if self.pausing => {
                self.next_engine();
                Step::Nothing
            }
            Failure::Engine if self.rebuilding => {
                self.fell_meanwhile = true;
                Step::Nothing
            }
            Failure::Engine => {
                self.next_engine();
                if quitting {
                    self.engine.given_up = true;
                    Step::Nothing
                } else {
                    self.engine_again(now)
                }
            }
        }
    }

    fn next_engine(&mut self) {
        self.engine_number += 1;
        self.made.clear();
    }

    fn engine_again(&mut self, now: Instant) -> Step {
        self.rebuilding = self.engine.one_more(now);
        if self.rebuilding { Step::Rebuild } else { Step::GiveUp }
    }

    /// The windows are made anew, or some could not be: then those are tried again. Fell again: the engine of the new
    /// windows is gone already, and all of them are of the past
    pub fn rebuilt(&mut self, worked: bool, quitting: bool, now: Instant) -> Step {
        self.rebuilding = false;
        let fell = std::mem::take(&mut self.fell_meanwhile);
        if fell {
            self.next_engine();
        }
        if worked && !fell {
            return Step::Nothing;
        }
        if quitting {
            self.engine.given_up = true;
            return Step::Nothing;
        }
        self.pausing = self.engine_again(now) == Step::Rebuild;
        if self.pausing { Step::RebuildLater } else { Step::GiveUp }
    }

    /// The person opened the window, or agreed to try again: what was given up starts afresh
    pub fn opened(&mut self, window: &str, now: Instant) -> Step {
        let was_rebuilding = self.rebuilding;
        self.rebuilding |= self.engine.afresh(now);
        if self.rebuilding {
            // one made meanwhile is on the screen already
            let list = if self.made.contains(window) { &mut self.opened_meanwhile } else { &mut self.asked };
            list.retain(|w| w != window);
            list.push(window.to_owned());
        }
        if was_rebuilding {
            Step::Nothing
        } else if self.rebuilding {
            Step::Rebuild
        } else if self.pages.get_mut(window).is_some_and(|page| page.afresh(now)) {
            Step::Reload
        } else {
            Step::Nothing
        }
    }

    pub fn take_asked(&mut self) -> Vec<String> {
        std::mem::take(&mut self.asked)
    }

    pub fn opened_meanwhile(&self) -> Vec<String> {
        self.opened_meanwhile.clone()
    }

    pub fn begin_try(&mut self) {
        self.pausing = false;
        self.opened_meanwhile.clear();
    }

    /// The window is on its way back: its end is no closing by the person. One made already is theirs in the pause
    pub fn is_rebuilding(&self, window: &str) -> bool {
        self.rebuilding && !(self.pausing && self.made.contains(window))
    }

    /// No page is there, nor on its way
    pub fn is_down(&self, window: &str) -> bool {
        self.engine.given_up && !self.made.contains(window) || self.pages.get(window).is_some_and(|page| page.given_up)
    }

    pub fn is_logged(&mut self, window: &str, failure: Failure, now: Instant) -> bool {
        if failure != Failure::Hung {
            return true;
        }
        let logged = self.hung.get(window).is_some_and(|at| now.duration_since(*at) < HUNG_LOGGED_EVERY);
        if !logged {
            self.hung.insert(window.to_owned(), now);
        }
        !logged
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::{ALERT, MAIN, WIDGET};
    use crate::quick::QUICK;

    fn minutes(n: u64) -> Duration {
        Duration::from_secs(n * 60)
    }

    fn fall(revival: &mut Revival, window: &str, failure: Failure, now: Instant) -> Step {
        revival.failed(window, revival.engine_number(), failure, false, now)
    }

    #[test]
    fn a_page_that_fell_is_reloaded_and_the_one_that_keeps_falling_is_given_up_after_three_times() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        let steps: Vec<_> = (0..5).map(|n| fall(&mut revival, MAIN, Failure::Page, now + Duration::from_secs(2 * n))).collect();
        assert_eq!(steps, [Step::Reload, Step::Reload, Step::Reload, Step::GiveUp, Step::GiveUp]);
        assert!(revival.is_down(MAIN));
    }

    #[test]
    fn falls_far_apart_do_not_add_up() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for n in 0..12 {
            assert_eq!(fall(&mut revival, MAIN, Failure::Page, now + minutes(4 * n)), Step::Reload, "{n}");
        }
    }

    #[test]
    fn three_falls_within_ten_minutes_use_up_the_tries_and_the_first_is_forgotten_after_them() {
        for (fourth, step) in [(9, Step::GiveUp), (10, Step::Reload)] {
            let (mut revival, now) = (Revival::default(), Instant::now());
            for at in [0, 3, 6] {
                assert_eq!(fall(&mut revival, MAIN, Failure::Page, now + minutes(at)), Step::Reload);
            }
            assert_eq!(fall(&mut revival, MAIN, Failure::Page, now + minutes(fourth)), step);
        }
    }

    #[test]
    fn windows_drawn_by_one_process_are_reloaded_each_and_counted_apart() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for _ in 0..4 {
            fall(&mut revival, MAIN, Failure::Page, now);
        }
        assert_eq!(fall(&mut revival, WIDGET, Failure::Page, now), Step::Reload);
        assert!(!revival.is_down(WIDGET));
    }

    #[test]
    fn a_window_given_up_starts_afresh_when_the_person_opens_it() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for _ in 0..4 {
            fall(&mut revival, MAIN, Failure::Page, now);
        }
        assert_eq!(revival.opened(WIDGET, now), Step::Nothing);
        assert_eq!(revival.opened(MAIN, now), Step::Reload);
        assert!(!revival.is_down(MAIN));
        assert_eq!(revival.opened(MAIN, now), Step::Nothing);
        let steps: Vec<_> = (0..3).map(|_| fall(&mut revival, MAIN, Failure::Page, now)).collect();
        assert_eq!(steps, [Step::Reload, Step::Reload, Step::GiveUp]);
    }

    #[test]
    fn opening_a_window_that_works_reloads_nothing() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert_eq!(revival.opened(MAIN, now), Step::Nothing);
        fall(&mut revival, MAIN, Failure::Page, now);
        assert_eq!(revival.opened(MAIN, now), Step::Nothing);
    }

    #[test]
    fn the_fall_of_the_engine_told_by_every_window_makes_the_windows_anew_once() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        let engine = revival.engine_number();
        assert_eq!(revival.failed(MAIN, engine, Failure::Engine, false, now), Step::Rebuild);
        assert!(revival.is_rebuilding(MAIN));
        assert_eq!(revival.failed(WIDGET, engine, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.failed(WIDGET, engine, Failure::Page, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, false, now), Step::Nothing);
        assert!(!revival.is_rebuilding(MAIN));
        assert_eq!(revival.failed(WIDGET, engine, Failure::Engine, false, now), Step::Nothing);
    }

    #[test]
    fn an_engine_that_falls_again_while_the_windows_are_made_is_answered_after_them() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert_eq!(fall(&mut revival, MAIN, Failure::Engine, now), Step::Rebuild);
        let second = revival.engine_number();
        assert_eq!(revival.failed(MAIN, second, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, false, now), Step::RebuildLater);
        revival.begin_try();
        // told late by another window of the second engine
        assert_eq!(revival.failed(WIDGET, second, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, false, now), Step::Nothing);
    }

    #[test]
    fn windows_that_cannot_be_made_are_tried_three_times_and_again_when_one_is_opened() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert_eq!(fall(&mut revival, MAIN, Failure::Engine, now), Step::Rebuild);
        let steps: Vec<_> = (0..3).map(|_| revival.rebuilt(false, false, now)).collect();
        assert_eq!(steps, [Step::RebuildLater, Step::RebuildLater, Step::GiveUp]);
        assert!(revival.is_down(MAIN) && revival.is_down(WIDGET));
        assert_eq!(revival.opened(WIDGET, now), Step::Rebuild);
        assert!(!revival.is_down(MAIN));
        assert_eq!(revival.opened(WIDGET, now), Step::Nothing);
    }

    #[test]
    fn a_window_with_a_new_page_starts_with_no_falls_and_the_falls_of_the_new_page_count() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for _ in 0..4 {
            fall(&mut revival, MAIN, Failure::Page, now);
        }
        assert_eq!(fall(&mut revival, WIDGET, Failure::Engine, now), Step::Rebuild);
        assert!(revival.is_down(MAIN));
        assert_eq!(revival.made(MAIN), 1);
        assert!(!revival.is_down(MAIN));
        fall(&mut revival, MAIN, Failure::Page, now);
        revival.rebuilt(true, false, now);
        let steps: Vec<_> = (0..3).map(|_| fall(&mut revival, MAIN, Failure::Page, now)).collect();
        assert_eq!(steps, [Step::Reload, Step::Reload, Step::GiveUp]);
    }

    #[test]
    fn windows_that_were_made_stay_while_the_missing_ones_are_tried_again() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        fall(&mut revival, MAIN, Failure::Engine, now);
        let engine = revival.engine_number();
        revival.made(MAIN);
        assert_eq!(revival.rebuilt(false, false, now), Step::RebuildLater);
        assert_eq!(revival.engine_number(), engine);
        revival.rebuilt(false, false, now);
        assert_eq!(revival.rebuilt(false, false, now), Step::GiveUp);
        assert!(revival.is_down(WIDGET) && !revival.is_down(MAIN));
        revival.failed(MAIN, engine, Failure::Engine, false, now);
        assert!(revival.is_down(MAIN));
    }

    #[test]
    fn a_page_that_cannot_be_reloaded_waits_until_its_window_is_opened_and_the_others_stay() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        revival.reload_refused(WIDGET, 0);
        assert!(revival.is_down(WIDGET) && !revival.is_down(MAIN));
        assert_eq!(revival.opened(WIDGET, now), Step::Reload);
        fall(&mut revival, MAIN, Failure::Engine, now);
        revival.reload_refused(WIDGET, 0);
        assert!(!revival.is_down(WIDGET));
    }

    #[test]
    fn the_windows_asked_for_while_they_are_made_anew_are_remembered_once() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        revival.opened(MAIN, now);
        assert_eq!(revival.take_asked(), [""; 0]);
        fall(&mut revival, MAIN, Failure::Engine, now);
        for window in [WIDGET, MAIN, WIDGET] {
            assert_eq!(revival.opened(window, now), Step::Nothing);
        }
        revival.made(QUICK);
        assert_eq!(revival.opened(QUICK, now), Step::Nothing);
        assert_eq!(revival.take_asked(), [MAIN, WIDGET]);
        assert_eq!(revival.take_asked(), [""; 0]);
    }

    #[test]
    fn the_windows_opened_after_they_were_made_anew_are_known_during_that_try() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        revival.made(MAIN);
        revival.opened(MAIN, now);
        assert_eq!(revival.opened_meanwhile(), [""; 0]);
        fall(&mut revival, MAIN, Failure::Engine, now);
        revival.begin_try();
        revival.opened(WIDGET, now);
        for window in [MAIN, QUICK] {
            revival.made(window);
        }
        for window in [MAIN, QUICK, MAIN] {
            revival.opened(window, now);
        }
        assert_eq!(revival.opened_meanwhile(), [QUICK, MAIN]);
        revival.rebuilt(false, false, now);
        revival.begin_try();
        assert_eq!(revival.opened_meanwhile(), [""; 0]);
    }

    #[test]
    fn in_the_pause_a_window_made_already_is_the_persons_to_close_and_an_old_one_that_ends_late_is_not() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        revival.made(ALERT);
        assert!(!revival.is_rebuilding(ALERT));
        fall(&mut revival, MAIN, Failure::Engine, now);
        revival.begin_try();
        revival.rebuilt(false, false, now);
        assert!(revival.is_rebuilding(ALERT));
        revival.made(ALERT);
        assert!(!revival.is_rebuilding(ALERT) && revival.is_rebuilding(MAIN));
        revival.begin_try();
        assert!(revival.is_rebuilding(ALERT));
    }

    #[test]
    fn an_engine_that_falls_in_the_pause_takes_no_try_and_a_window_opened_after_it_is_of_the_next_engine() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        fall(&mut revival, MAIN, Failure::Engine, now);
        revival.begin_try();
        let second = revival.made(MAIN);
        assert_eq!(revival.rebuilt(false, false, now), Step::RebuildLater);
        assert_eq!(revival.failed(MAIN, second, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.made(QUICK), second + 1);
        revival.begin_try();
        assert_eq!(revival.engine_number(), second + 1);
        assert_eq!(revival.rebuilt(true, false, now), Step::Nothing);
    }

    #[test]
    fn a_quit_ends_the_tries_to_make_the_windows() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        fall(&mut revival, MAIN, Failure::Engine, now);
        assert_eq!(revival.rebuilt(false, true, now), Step::Nothing);
        assert_eq!(revival.opened(MAIN, now), Step::Rebuild);
        assert_eq!(revival.rebuilt(true, true, now), Step::Nothing);
        assert!(!revival.is_down(MAIN));
    }

    #[test]
    fn a_quit_brings_nothing_back_until_the_app_is_opened_again() {
        for (failure, step) in [(Failure::Page, Step::Reload), (Failure::Engine, Step::Rebuild)] {
            let (mut revival, now) = (Revival::default(), Instant::now());
            assert_eq!(revival.failed(MAIN, 0, failure, true, now), Step::Nothing);
            assert!(revival.is_down(MAIN));
            assert_eq!(revival.opened(MAIN, now), step);
            assert_eq!(revival.take_asked().is_empty(), step == Step::Reload);
        }
    }

    #[test]
    fn a_page_that_does_not_answer_and_a_helper_process_change_nothing() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for failure in [Failure::Hung, Failure::Helper] {
            for _ in 0..10 {
                assert_eq!(fall(&mut revival, MAIN, failure, now), Step::Nothing);
            }
        }
        assert!(!revival.is_down(MAIN));
        assert_eq!(fall(&mut revival, MAIN, Failure::Page, now), Step::Reload);
    }

    #[test]
    fn a_page_that_does_not_answer_is_logged_once_in_ten_minutes_for_each_window_and_every_fall_is() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert!(revival.is_logged(MAIN, Failure::Hung, now));
        assert!(!revival.is_logged(MAIN, Failure::Hung, now + minutes(9)));
        assert!(revival.is_logged(WIDGET, Failure::Hung, now + minutes(9)));
        assert!(revival.is_logged(MAIN, Failure::Hung, now + minutes(10)));
        assert!(revival.is_logged(MAIN, Failure::Page, now) && revival.is_logged(MAIN, Failure::Page, now));
    }
}
