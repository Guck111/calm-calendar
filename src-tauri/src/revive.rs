//! What to do when WebView2 loses the page of a window: only the decision, without the windows (pages.rs carries it out).
//! The kinds of failure and what Microsoft asks for each:
//! https://learn.microsoft.com/en-us/microsoft-edge/webview2/concepts/process-related-events

use std::collections::HashMap;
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
    rebuilding: bool,
    fell_meanwhile: bool,
    main_asked: bool,
    hung: HashMap<String, Instant>,
}

impl Revival {
    /// A page made now belongs to this engine
    pub fn engine_number(&self) -> u64 {
        self.engine_number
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
            Failure::Engine if self.rebuilding => {
                self.fell_meanwhile = true;
                Step::Nothing
            }
            Failure::Engine => {
                self.engine_number += 1;
                if quitting {
                    self.engine.given_up = true;
                    Step::Nothing
                } else {
                    self.engine_again(now)
                }
            }
        }
    }

    fn engine_again(&mut self, now: Instant) -> Step {
        self.rebuilding = self.engine.one_more(now);
        if self.rebuilding { Step::Rebuild } else { Step::GiveUp }
    }

    /// The windows are made anew, or could not be. Fell again: the engine of the new windows is gone already
    pub fn rebuilt(&mut self, worked: bool, now: Instant) -> Step {
        self.rebuilding = false;
        if worked {
            self.pages.clear();
        }
        if std::mem::take(&mut self.fell_meanwhile) || !worked {
            self.engine_number += 1;
            return self.engine_again(now);
        }
        Step::Nothing
    }

    /// The person opened the window, or agreed to try again: what was given up starts afresh
    pub fn opened(&mut self, window: &str, now: Instant) -> Step {
        let was_rebuilding = self.rebuilding;
        self.rebuilding |= self.engine.afresh(now);
        self.main_asked |= self.rebuilding && window == crate::desktop::MAIN;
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

    /// The main window was asked for while it was being made anew
    pub fn take_main_asked(&mut self) -> bool {
        std::mem::take(&mut self.main_asked)
    }

    pub fn is_rebuilding(&self) -> bool {
        self.rebuilding
    }

    /// No page is there, nor on its way
    pub fn is_down(&self, window: &str) -> bool {
        self.engine.given_up || self.pages.get(window).is_some_and(|page| page.given_up)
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
    use crate::desktop::{MAIN, WIDGET};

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
        assert!(revival.is_rebuilding());
        assert_eq!(revival.failed(WIDGET, engine, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.failed(WIDGET, engine, Failure::Page, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, now), Step::Nothing);
        assert!(!revival.is_rebuilding());
        assert_eq!(revival.failed(WIDGET, engine, Failure::Engine, false, now), Step::Nothing);
    }

    #[test]
    fn an_engine_that_falls_again_while_the_windows_are_made_is_answered_after_them() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert_eq!(fall(&mut revival, MAIN, Failure::Engine, now), Step::Rebuild);
        let second = revival.engine_number();
        assert_eq!(revival.failed(MAIN, second, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, now), Step::Rebuild);
        assert!(revival.is_rebuilding());
        // told late by another window of the second engine
        assert_eq!(revival.failed(WIDGET, second, Failure::Engine, false, now), Step::Nothing);
        assert_eq!(revival.rebuilt(true, now), Step::Nothing);
    }

    #[test]
    fn windows_that_cannot_be_made_are_tried_three_times_and_again_when_one_is_opened() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        assert_eq!(fall(&mut revival, MAIN, Failure::Engine, now), Step::Rebuild);
        let steps: Vec<_> = (0..3).map(|_| revival.rebuilt(false, now)).collect();
        assert_eq!(steps, [Step::Rebuild, Step::Rebuild, Step::GiveUp]);
        assert!(revival.is_down(MAIN) && revival.is_down(WIDGET));
        assert_eq!(revival.opened(WIDGET, now), Step::Rebuild);
        assert!(!revival.is_down(MAIN));
        assert_eq!(revival.opened(WIDGET, now), Step::Nothing);
    }

    #[test]
    fn the_new_engine_starts_with_no_page_given_up() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        for _ in 0..4 {
            fall(&mut revival, MAIN, Failure::Page, now);
        }
        assert_eq!(fall(&mut revival, WIDGET, Failure::Engine, now), Step::Rebuild);
        assert!(revival.is_down(MAIN));
        revival.rebuilt(true, now);
        assert!(!revival.is_down(MAIN));
    }

    #[test]
    fn the_main_window_asked_for_while_it_is_made_anew_is_remembered_once() {
        let (mut revival, now) = (Revival::default(), Instant::now());
        revival.opened(MAIN, now);
        assert!(!revival.take_main_asked());
        fall(&mut revival, MAIN, Failure::Engine, now);
        assert_eq!(revival.opened(WIDGET, now), Step::Nothing);
        assert!(!revival.take_main_asked());
        assert_eq!(revival.opened(MAIN, now), Step::Nothing);
        assert_eq!(revival.opened(WIDGET, now), Step::Nothing);
        assert!(revival.take_main_asked());
        assert!(!revival.take_main_asked());
    }

    #[test]
    fn a_quit_brings_nothing_back_until_the_app_is_opened_again() {
        for (failure, step) in [(Failure::Page, Step::Reload), (Failure::Engine, Step::Rebuild)] {
            let (mut revival, now) = (Revival::default(), Instant::now());
            assert_eq!(revival.failed(MAIN, 0, failure, true, now), Step::Nothing);
            assert!(revival.is_down(MAIN));
            assert_eq!(revival.opened(MAIN, now), step);
            assert_eq!(revival.take_main_asked(), step == Step::Rebuild);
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
