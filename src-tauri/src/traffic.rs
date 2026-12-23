//! Keeps the app within Google's limits, for all windows together: a few requests at once, and after Google refused an
//! account for too many of them, a pause in the reads that fill the screen. What a person does goes on

use crate::error::{Error, Place, Result};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, Semaphore};

const SCREEN_READS_AT_ONCE: usize = 8;
const ACTIONS_AT_ONCE: usize = 4;

const FIRST_PAUSE: Duration = Duration::from_secs(60);
const LONGEST_PAUSE: Duration = Duration::from_secs(8 * 60);
/// up to this part of the pause is added at random, so that many computers do not come back together
const RANDOM_PART: f64 = 0.25;
/// refused again this soon after a pause, the next one is longer
const STILL_BUSY: Duration = Duration::from_secs(10 * 60);

const LIMIT_REASONS: [&str; 3] = ["rateLimitExceeded", "userRateLimitExceeded", "RATE_LIMIT_EXCEEDED"];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Purpose {
    /// a list the windows show, read again by itself later
    Screen,
    /// a step of what a person does: a change, or the event it is about
    Action,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Pause {
    until: Instant,
    length: Duration,
}

pub struct Traffic {
    screen: Semaphore,
    actions: Semaphore,
    /// by account. Kept after a sign-out: Google counts the requests of the person, a new sign-in changes nothing there
    pauses: Mutex<HashMap<String, Pause>>,
    network: Mutex<Network>,
    /// a screen read has ended
    ended: Notify,
}

/// What the screen reads tell of the network
#[derive(Default)]
struct Network {
    /// reads on their way
    out: usize,
    /// how many could not reach Google
    failures: u64,
    /// why the last one could not, until a later one reaches it
    lost: Option<(String, Place)>,
}

/// A screen read on its way, until it has ended or was given up
struct OnItsWay<'a>(&'a Traffic);

impl Drop for OnItsWay<'_> {
    fn drop(&mut self) {
        held(&self.0.network).out -= 1;
        self.0.ended.notify_waiters();
    }
}

impl Default for Traffic {
    fn default() -> Self {
        Self {
            screen: Semaphore::new(SCREEN_READS_AT_ONCE),
            actions: Semaphore::new(ACTIONS_AT_ONCE),
            pauses: Mutex::default(),
            network: Mutex::default(),
            ended: Notify::new(),
        }
    }
}

fn over_limit(error: &Error) -> bool {
    match error {
        Error::Google { status: 429, .. } => true,
        Error::Google { status: 403, reason: Some(reason), .. } => LIMIT_REASONS.contains(&reason.as_str()),
        _ => false,
    }
}

/// random: from 0 to 1. Refusals of requests sent before the pause began do not make it longer
fn next_pause(last: Option<Pause>, now: Instant, random: f64) -> Pause {
    let length = match last {
        Some(pause) if now < pause.until => return pause,
        Some(pause) if now < pause.until + STILL_BUSY => (pause.length * 2).min(LONGEST_PAUSE),
        _ => FIRST_PAUSE,
    };
    Pause { until: now + length.mul_f64(1.0 + random * RANDOM_PART), length }
}

fn held<T>(lock: &Mutex<T>) -> MutexGuard<'_, T> {
    lock.lock().unwrap_or_else(PoisonError::into_inner)
}

impl Traffic {
    /// limited: the account whose limit the request counts in, None for the APIs the pause is not about
    pub async fn send<T>(&self, purpose: Purpose, limited: Option<&str>, request: impl Future<Output = Result<T>>) -> Result<T> {
        let answer = match purpose {
            Purpose::Screen => self.read_for_screen(limited, request).await,
            Purpose::Action => {
                let _slot = self.actions.acquire().await;
                request.await
            }
        };
        if let (Err(error), Some(account)) = (&answer, limited)
            && over_limit(error)
        {
            self.pause(account);
        }
        answer
    }

    async fn read_for_screen<T>(&self, limited: Option<&str>, request: impl Future<Output = Result<T>>) -> Result<T> {
        let failures_before = held(&self.network).failures;
        let _slot = self.screen.acquire().await;
        let _on_its_way = self.set_out(limited, failures_before).await?;
        let answer = request.await;
        let mut network = held(&self.network);
        if let Err(Error::Network { text, at }) = &answer {
            network.failures += 1;
            network.lost = Some((text.clone(), *at));
        } else {
            network.lost = None;
        }
        drop(network);
        answer
    }

    /// Without network each request may take half a minute to fail, so the ones in the queue do not try in turn. But one
    /// lost connection is no lost network: after it they wait for what the reads on their way bring
    async fn set_out(&self, limited: Option<&str>, failures_before: u64) -> Result<OnItsWay<'_>> {
        loop {
            let ended = self.ended.notified();
            tokio::pin!(ended);
            ended.as_mut().enable();
            if let Some(left) = limited.and_then(|account| self.pause_left(account)) {
                return Err(Error::Paused { left });
            }
            {
                let mut network = held(&self.network);
                match &network.lost {
                    Some((text, at)) if network.failures != failures_before => {
                        if network.out == 0 {
                            return Err(Error::Network { text: text.clone(), at: *at });
                        }
                    }
                    _ => {
                        network.out += 1;
                        return Ok(OnItsWay(self));
                    }
                }
            }
            ended.await;
        }
    }

    /// a refusal for too many requests tells how long the pause it began lasts
    pub fn with_pause(&self, account: &str, error: Error) -> Error {
        match self.pause_left(account) {
            Some(left) if over_limit(&error) => Error::Paused { left },
            _ => error,
        }
    }

    fn pause_left(&self, account: &str) -> Option<Duration> {
        let until = held(&self.pauses).get(&account.to_lowercase())?.until;
        until.checked_duration_since(Instant::now()).filter(|left| !left.is_zero())
    }

    fn pause(&self, account: &str) {
        let mut pauses = held(&self.pauses);
        let last = pauses.get(&account.to_lowercase()).copied();
        let next = next_pause(last, Instant::now(), rand::random());
        if last != Some(next) {
            log::info!("Google refused {} for too many requests: its calendars are read again in {} s", crate::logging::mask(account), next.until.duration_since(Instant::now()).as_secs());
            pauses.insert(account.to_lowercase(), next);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ME: Option<&str> = Some("me@gmail.com");

    fn refused(status: u16, reason: Option<&str>) -> Error {
        Error::Google { status, message: String::new(), reason: reason.map(str::to_owned) }
    }

    fn too_many() -> Error {
        refused(403, Some("rateLimitExceeded"))
    }

    async fn ask(traffic: &Traffic, purpose: Purpose, limited: Option<&str>, answer: Result<()>) -> Result<()> {
        traffic.send(purpose, limited, std::future::ready(answer)).await
    }

    fn paused(result: &Result<()>) -> bool {
        matches!(result, Err(Error::Paused { .. }))
    }

    #[test]
    fn google_says_too_many_requests_in_four_ways() {
        for error in [refused(429, None), too_many(), refused(403, Some("userRateLimitExceeded")), refused(403, Some("RATE_LIMIT_EXCEEDED"))] {
            assert!(over_limit(&error), "{error:?}");
        }
        for error in [refused(403, None), refused(403, Some("forbidden")), refused(404, Some("rateLimitExceeded")), Error::Timeout] {
            assert!(!over_limit(&error), "{error:?}");
        }
    }

    #[test]
    fn a_pause_grows_while_google_goes_on_refusing_and_starts_over_after_a_calm_time() {
        let start = Instant::now();
        let mut pause = next_pause(None, start, 0.0);
        assert_eq!(pause, Pause { until: start + Duration::from_secs(60), length: Duration::from_secs(60) });
        for seconds in [120, 240, 480, 480] {
            let again = pause.until;
            pause = next_pause(Some(pause), again, 0.0);
            assert_eq!(pause, Pause { until: again + Duration::from_secs(seconds), length: Duration::from_secs(seconds) });
        }
        assert_eq!(next_pause(Some(pause), pause.until + STILL_BUSY, 0.0).length, FIRST_PAUSE);
    }

    #[test]
    fn refusals_during_a_pause_leave_it_as_it_is() {
        let start = Instant::now();
        let pause = next_pause(None, start, 0.0);
        assert_eq!(next_pause(Some(pause), start + Duration::from_secs(59), 1.0), pause);
    }

    #[test]
    fn a_random_part_makes_the_pause_up_to_a_quarter_longer_but_not_the_next_ones() {
        let start = Instant::now();
        let pause = next_pause(None, start, 1.0);
        assert_eq!(pause.until - start, Duration::from_secs(75));
        assert_eq!(next_pause(Some(pause), pause.until, 0.0).length, Duration::from_secs(120));
    }

    #[tokio::test]
    async fn a_refusal_pauses_the_reads_of_that_account_alone_and_changes_go_on() {
        let traffic = Traffic::default();
        assert!(matches!(ask(&traffic, Purpose::Screen, ME, Err(too_many())).await, Err(Error::Google { status: 403, .. })));
        let held = ask(&traffic, Purpose::Screen, Some("Me@Gmail.com"), Ok(())).await;
        assert!(matches!(held, Err(Error::Paused { left }) if left > Duration::from_secs(55) && left <= Duration::from_secs(75)), "{held:?}");
        assert!(ask(&traffic, Purpose::Action, ME, Ok(())).await.is_ok());
        assert!(ask(&traffic, Purpose::Screen, Some("work@gmail.com"), Ok(())).await.is_ok());
        assert!(ask(&traffic, Purpose::Screen, None, Ok(())).await.is_ok());
    }

    #[tokio::test]
    async fn a_refused_change_pauses_the_reads_too_and_other_failures_pause_nothing() {
        let traffic = Traffic::default();
        for error in [refused(500, None), refused(403, None)] {
            assert!(ask(&traffic, Purpose::Screen, ME, Err(error)).await.is_err());
            assert!(ask(&traffic, Purpose::Screen, ME, Ok(())).await.is_ok());
        }
        assert!(ask(&traffic, Purpose::Screen, None, Err(too_many())).await.is_err());
        assert!(ask(&traffic, Purpose::Screen, ME, Ok(())).await.is_ok());
        assert!(ask(&traffic, Purpose::Action, ME, Err(too_many())).await.is_err());
        assert!(paused(&ask(&traffic, Purpose::Screen, ME, Ok(())).await));
    }

    #[tokio::test]
    async fn reads_go_again_once_the_pause_is_over() {
        let traffic = Traffic::default();
        let over = Pause { until: Instant::now(), length: FIRST_PAUSE };
        held(&traffic.pauses).insert("me@gmail.com".into(), over);
        assert!(ask(&traffic, Purpose::Screen, ME, Ok(())).await.is_ok());
        assert!(ask(&traffic, Purpose::Screen, ME, Err(too_many())).await.is_err());
        assert_eq!(held(&traffic.pauses)["me@gmail.com"].length, FIRST_PAUSE * 2);
    }

    #[tokio::test]
    async fn a_refusal_for_too_many_requests_tells_the_pause_it_began_and_other_failures_stay() {
        let traffic = Traffic::default();
        assert!(matches!(traffic.with_pause("me@gmail.com", too_many()), Error::Google { status: 403, .. }));
        assert!(ask(&traffic, Purpose::Screen, ME, Err(too_many())).await.is_err());
        assert!(matches!(traffic.with_pause("Me@Gmail.com", too_many()), Error::Paused { left } if left > Duration::from_secs(55)));
        assert!(matches!(traffic.with_pause("me@gmail.com", refused(500, None)), Error::Google { status: 500, .. }));
        assert!(matches!(traffic.with_pause("work@gmail.com", too_many()), Error::Google { status: 403, .. }));
    }

    /// what the request with this number gets
    type Answer = fn(usize) -> Result<()>;

    /// starts this many requests that wait for the gate, and tells how many went out
    async fn started(traffic: &Arc<Traffic>, purpose: Purpose, count: usize, gate: &Arc<Notify>, answer: Answer) -> (Arc<AtomicUsize>, Vec<tokio::task::JoinHandle<Result<()>>>) {
        let out = Arc::new(AtomicUsize::new(0));
        let sent = (0..count)
            .map(|number| {
                let (traffic, gate, out) = (traffic.clone(), gate.clone(), out.clone());
                tokio::spawn(async move {
                    let request = async {
                        out.fetch_add(1, Ordering::SeqCst);
                        gate.notified().await;
                        answer(number)
                    };
                    traffic.send(purpose, ME, request).await
                })
            })
            .collect();
        for _ in 0..count * 4 {
            tokio::task::yield_now().await;
        }
        (out, sent)
    }

    #[tokio::test]
    async fn a_few_requests_go_at_once_and_changes_do_not_wait_behind_the_reads() {
        let traffic = Arc::new(Traffic::default());
        let gate = Arc::new(Notify::new());
        let (reads, reading) = started(&traffic, Purpose::Screen, 20, &gate, |_| Ok(())).await;
        let (changes, changing) = started(&traffic, Purpose::Action, 10, &gate, |_| Ok(())).await;
        assert_eq!((reads.load(Ordering::SeqCst), changes.load(Ordering::SeqCst)), (SCREEN_READS_AT_ONCE, ACTIONS_AT_ONCE));
        for sent in reading.into_iter().chain(changing) {
            while !sent.is_finished() {
                gate.notify_waiters();
                tokio::task::yield_now().await;
            }
            sent.await.unwrap().unwrap();
        }
        assert_eq!((reads.load(Ordering::SeqCst), changes.load(Ordering::SeqCst)), (20, 10));
    }

    #[tokio::test]
    async fn reads_still_in_the_queue_when_google_refuses_or_the_network_is_lost_are_not_sent() {
        let answers: [(Answer, &str); 2] = [(|_| Err(too_many()), "paused"), (|_| Err(Error::network("dns error".into())), "network")];
        for (answer, kind) in answers {
            let traffic = Arc::new(Traffic::default());
            let gate = Arc::new(Notify::new());
            let (out, sent) = started(&traffic, Purpose::Screen, SCREEN_READS_AT_ONCE + 5, &gate, answer).await;
            gate.notify_waiters();
            let mut kinds = vec![];
            for read in sent {
                kinds.push(read.await.unwrap().unwrap_err().kind());
            }
            assert_eq!(out.load(Ordering::SeqCst), SCREEN_READS_AT_ONCE);
            assert_eq!(kinds[SCREEN_READS_AT_ONCE..], [kind; 5]);
            assert!(ask(&traffic, Purpose::Screen, None, Ok(())).await.is_ok());
        }
    }

    async fn turns() {
        for _ in 0..100 {
            tokio::task::yield_now().await;
        }
    }

    #[tokio::test]
    async fn a_read_lost_among_others_that_reach_google_does_not_take_the_queue_with_it() {
        let traffic = Arc::new(Traffic::default());
        let gate = Arc::new(Notify::new());
        let one_lost = |number| if number == 0 { Err(Error::network("reset".into())) } else { Ok(()) };
        let (out, sent) = started(&traffic, Purpose::Screen, SCREEN_READS_AT_ONCE + 5, &gate, one_lost).await;
        gate.notify_one();
        turns().await;
        // whether the network is there, the reads still on their way will tell
        assert_eq!(out.load(Ordering::SeqCst), SCREEN_READS_AT_ONCE);
        assert_eq!(sent.iter().filter(|read| read.is_finished()).count(), 1);
        gate.notify_one();
        turns().await;
        assert_eq!(out.load(Ordering::SeqCst), SCREEN_READS_AT_ONCE + 2);
        let mut kinds = vec![];
        for read in sent {
            while !read.is_finished() {
                gate.notify_waiters();
                tokio::task::yield_now().await;
            }
            kinds.push(read.await.unwrap().map_err(|e| e.kind()));
        }
        assert_eq!(kinds[0], Err("network"));
        assert_eq!(kinds[1..], [Ok(()); SCREEN_READS_AT_ONCE + 4]);
    }

    #[tokio::test]
    async fn a_refusal_of_google_tells_that_the_network_is_there_and_a_pause_begun_meanwhile_is_kept() {
        for (error, kind, queued) in [(503, "google", "google"), (429, "google", "paused")] {
            let traffic = Arc::new(Traffic::default());
            let gate = Arc::new(Notify::new());
            let answer: Answer = if error == 503 {
                |number| Err(if number == 0 { Error::network("reset".into()) } else { refused(503, None) })
            } else {
                |number| Err(if number == 0 { Error::network("reset".into()) } else { refused(429, None) })
            };
            let (_, sent) = started(&traffic, Purpose::Screen, SCREEN_READS_AT_ONCE + 1, &gate, answer).await;
            gate.notify_one();
            turns().await;
            let mut kinds = vec![];
            for read in sent {
                while !read.is_finished() {
                    gate.notify_waiters();
                    tokio::task::yield_now().await;
                }
                kinds.push(read.await.unwrap().unwrap_err().kind());
            }
            assert_eq!(kinds[1], kind);
            assert_eq!(kinds[SCREEN_READS_AT_ONCE], queued);
        }
    }

    #[tokio::test]
    async fn a_read_given_up_on_its_way_does_not_keep_the_queue_waiting() {
        let traffic = Arc::new(Traffic::default());
        let gate = Arc::new(Notify::new());
        let (_, mut sent) = started(&traffic, Purpose::Screen, SCREEN_READS_AT_ONCE + 1, &gate, |_| Err(Error::network("reset".into()))).await;
        gate.notify_one();
        turns().await;
        let queued = sent.pop().unwrap();
        assert!(!queued.is_finished());
        sent.iter().for_each(tokio::task::JoinHandle::abort);
        assert_eq!(queued.await.unwrap().unwrap_err().kind(), "network");
    }

    #[tokio::test]
    async fn a_read_held_back_without_network_tells_the_reason_of_the_one_that_failed() {
        let traffic = Arc::new(Traffic::default());
        let gate = Arc::new(Notify::new());
        let (_, mut sent) = started(&traffic, Purpose::Screen, SCREEN_READS_AT_ONCE + 1, &gate, |_| Err(Error::network("dns error".into()))).await;
        gate.notify_waiters();
        let held_back = sent.pop().unwrap().await.unwrap().unwrap_err();
        let failed = sent.pop().unwrap().await.unwrap().unwrap_err();
        assert_eq!(held_back.to_string(), "Network: dns error");
        assert_eq!(held_back.place(), failed.place());
    }
}
