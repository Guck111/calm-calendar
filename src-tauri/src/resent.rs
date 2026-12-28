//! A deletion sent to Google shortly before the page that sent it dies. The page may not have taken it off its log on the
//! disk yet, the answer may still be on its way, and the page that comes back sends the deletion again: it gets the
//! answer of the first request instead, so Google is asked, and the guests are written to, once. A request without an
//! answer tells nothing: it is sent again, as without a crash

use crate::error::Result;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::watch;

/// The page that comes back asks within seconds. Later Google itself answers that the event is gone
const KEPT_FOR: Duration = Duration::from_secs(2 * 60);

#[derive(Clone)]
pub struct Request {
    pub account: String,
    pub method: String,
    pub path: String,
    pub query: Vec<(String, String)>,
    pub body: Option<Value>,
}

impl Request {
    /// Of a deletion only the event matters: whom to write to is read from Google, which tells less of a deleted one
    fn is_same(&self, other: &Request) -> bool {
        let query = if self.deletes() { &other.query } else { &self.query };
        self.account == other.account && self.method == other.method && self.path == other.path && self.body == other.body && *query == other.query
    }

    fn deletes(&self) -> bool {
        self.method.eq_ignore_ascii_case("DELETE")
    }

    /// "This and following" ends a series by its rule
    fn cuts_series(&self) -> bool {
        let only_rule = |body: &Value| body.as_object().is_some_and(|fields| fields.len() == 1 && fields.contains_key("recurrence"));
        self.method.eq_ignore_ascii_case("PATCH") && self.body.as_ref().is_some_and(only_rule)
    }
}

fn is_kept(answered_at: Option<Instant>, now: Instant) -> bool {
    answered_at.is_none_or(|at| now.duration_since(at) < KEPT_FOR)
}

struct Sent {
    window: String,
    request: Request,
    page_gone: bool,
    answer: watch::Receiver<Option<Value>>,
    answered_at: Option<Instant>,
}

#[derive(Default)]
pub struct Unheard(Mutex<Vec<Arc<Mutex<Sent>>>>);

impl Unheard {
    pub async fn once(&self, window: &str, request: Request, send: impl Future<Output = Result<Value>>) -> Result<Value> {
        if !request.deletes() && !request.cuts_series() {
            return send.await;
        }
        if let Some(answer) = self.first_answer(&request).await {
            return Ok(answer);
        }
        let (tell, answer) = watch::channel(None);
        let sent = Arc::new(Mutex::new(Sent { window: window.to_owned(), request, page_gone: false, answer, answered_at: None }));
        self.0.lock().unwrap().push(sent.clone());
        let result = send.await;
        // a cut of a series answered already may be followed by another rule and then be made anew
        let kept = {
            let mut sent = sent.lock().unwrap();
            sent.answered_at = Some(Instant::now());
            sent.request.deletes() && result.is_ok()
        };
        if !kept {
            self.remove(&sent);
        }
        if let Ok(answer) = &result {
            tell.send_replace(Some(answer.clone()));
        }
        result
    }

    /// None: nothing like it was sent by a page now gone, or it did not go through
    async fn first_answer(&self, request: &Request) -> Option<Value> {
        let first = {
            let mut all = self.0.lock().unwrap();
            let now = Instant::now();
            all.retain(|sent| is_kept(sent.lock().unwrap().answered_at, now));
            let same = |sent: &Sent| sent.page_gone && sent.request.is_same(request);
            all.iter().find(|sent| same(&sent.lock().unwrap())).cloned()
        }?;
        let mut answer = first.lock().unwrap().answer.clone();
        answer.wait_for(Option::is_some).await.ok().and_then(|answer| answer.clone())
    }

    fn remove(&self, sent: &Arc<Mutex<Sent>>) {
        self.0.lock().unwrap().retain(|other| !Arc::ptr_eq(other, sent));
    }

    pub fn page_gone(&self, window: &str) {
        for sent in self.0.lock().unwrap().iter() {
            let mut sent = sent.lock().unwrap();
            sent.page_gone |= sent.window == window;
        }
    }

    /// Signed out of the account, or of all: an answer still to come is not kept either
    pub fn forget(&self, account: Option<&str>) {
        self.0.lock().unwrap().retain_mut(|sent| {
            let mut sent = sent.lock().unwrap();
            let stays = account.is_some_and(|account| !sent.request.account.eq_ignore_ascii_case(account));
            sent.page_gone &= stays;
            stays
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::Error;
    use serde_json::json;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn delete(path: &str) -> Request {
        Request { account: "me@gmail.com".into(), method: "DELETE".into(), path: path.into(), query: vec![], body: None }
    }

    fn cut(until: &str) -> Request {
        Request { method: "PATCH".into(), body: Some(json!({ "recurrence": [until] })), ..delete("/series") }
    }

    #[derive(Default)]
    struct Google {
        asked: AtomicUsize,
        unheard: Unheard,
    }

    impl Google {
        async fn answers(&self, window: &str, request: Request, after: u64, answer: Result<Value>) -> Result<Value> {
            self.unheard
                .once(window, request, async {
                    self.asked.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(after)).await;
                    answer
                })
                .await
        }

        fn asked(&self) -> usize {
            self.asked.load(Ordering::SeqCst)
        }

        fn kept(&self) -> usize {
            self.unheard.0.lock().unwrap().len()
        }
    }

    #[tokio::test]
    async fn a_deletion_sent_again_by_the_page_that_came_back_gets_the_first_answer_and_google_is_asked_once() {
        for request in [delete("/event"), cut("UNTIL=1")] {
            let google = Google::default();
            let (_, again) = tokio::join!(google.answers("main", request.clone(), 60, Ok(json!("first"))), async {
                tokio::time::sleep(Duration::from_millis(20)).await;
                google.unheard.page_gone("main");
                google.answers("main", request.clone(), 0, Ok(json!("second"))).await
            });
            assert_eq!((again.unwrap(), google.asked()), (json!("first"), 1));
        }
    }

    #[tokio::test]
    async fn a_deletion_google_answered_right_before_the_page_died_is_not_sent_again_by_the_pages_after_it() {
        let google = Google::default();
        google.answers("main", delete("/event"), 0, Ok(json!("first"))).await.unwrap();
        for _ in 0..2 {
            google.unheard.page_gone("main");
            assert_eq!(google.answers("main", delete("/event"), 0, Ok(json!("again"))).await.unwrap(), json!("first"));
        }
        assert_eq!(google.asked(), 1);
    }

    #[tokio::test]
    async fn a_rule_of_a_series_set_back_after_a_crash_reaches_google() {
        let google = Google::default();
        for rule in ["UNTIL=1", "UNTIL=2"] {
            google.answers("main", cut(rule), 0, Ok(json!("before"))).await.unwrap();
        }
        google.unheard.page_gone("main");
        assert_eq!(google.answers("main", cut("UNTIL=1"), 0, Ok(json!("after"))).await.unwrap(), json!("after"));
        assert_eq!(google.asked(), 3);
    }

    #[tokio::test]
    async fn a_living_page_that_deletes_the_same_event_twice_asks_google_twice() {
        let google = Google::default();
        for answer in ["first", "second"] {
            assert_eq!(google.answers("main", delete("/event"), 0, Ok(json!(answer))).await.unwrap(), json!(answer));
        }
    }

    #[tokio::test]
    async fn a_deletion_is_the_same_whomever_it_writes_to_and_a_cut_of_a_series_is_not() {
        let to_all = |request: Request| Request { query: vec![("sendUpdates".into(), "all".into())], ..request };
        for (request, answer) in [(delete("/event"), "first"), (cut("UNTIL=1"), "again")] {
            let google = Google::default();
            let (_, again) = tokio::join!(google.answers("main", request.clone(), 300, Ok(json!("first"))), async {
                tokio::task::yield_now().await;
                google.unheard.page_gone("main");
                google.answers("main", to_all(request.clone()), 0, Ok(json!("again"))).await
            });
            assert_eq!(again.unwrap(), json!(answer));
        }
    }

    #[test]
    fn an_answer_nobody_came_for_is_kept_two_minutes_and_a_request_on_its_way_until_it_ends() {
        let at = Instant::now();
        assert!(is_kept(None, at));
        assert!(is_kept(Some(at), at + Duration::from_secs(119)));
        assert!(!is_kept(Some(at), at + Duration::from_secs(120)));
    }

    #[tokio::test]
    async fn an_old_answer_is_not_given_to_a_new_deletion() {
        let google = Google::default();
        tokio::join!(google.answers("main", delete("/event"), 20, Ok(json!("first"))), async { tokio::task::yield_now().await; google.unheard.page_gone("main") }).0.unwrap();
        google.unheard.0.lock().unwrap()[0].lock().unwrap().answered_at = Instant::now().checked_sub(KEPT_FOR);
        assert_eq!(google.answers("main", delete("/event"), 0, Ok(json!("second"))).await.unwrap(), json!("second"));
    }

    #[tokio::test]
    async fn a_first_request_without_an_answer_is_sent_again() {
        let google = Google::default();
        let (_, again) = tokio::join!(google.answers("main", delete("/event"), 40, Err(Error::Timeout)), async {
            tokio::task::yield_now().await;
            google.unheard.page_gone("main");
            google.answers("main", delete("/event"), 0, Ok(json!("second"))).await
        });
        assert_eq!((again.unwrap(), google.asked(), google.kept()), (json!("second"), 2, 1));
    }

    #[tokio::test]
    async fn only_the_same_deletion_of_a_page_now_gone_is_answered_that_way() {
        let google = Google::default();
        let other_account = Request { account: "work@gmail.com".into(), ..delete("/event") };
        let edit = Request { method: "PATCH".into(), body: Some(json!({ "colorId": "3" })), ..delete("/event") };
        tokio::join!(google.answers("main", delete("/event"), 500, Ok(json!("first"))), google.answers("main", edit.clone(), 500, Ok(json!("first"))), async {
            tokio::task::yield_now().await;
            google.unheard.page_gone("widget");
            assert_eq!(google.answers("main", delete("/event"), 0, Ok(json!("page alive"))).await.unwrap(), json!("page alive"));
            google.unheard.page_gone("main");
            for request in [edit.clone(), delete("/other"), other_account, cut("UNTIL=1")] {
                assert_eq!(google.answers("main", request, 0, Ok(json!("own"))).await.unwrap(), json!("own"));
            }
        })
        .0
        .unwrap();
    }

    #[tokio::test]
    async fn a_sign_out_of_another_account_leaves_the_deletion_of_a_living_page_its_own() {
        let google = Google::default();
        tokio::join!(google.answers("main", delete("/event"), 500, Ok(json!("first"))), async {
            tokio::task::yield_now().await;
            google.unheard.forget(Some("work@gmail.com"));
            assert_eq!(google.answers("main", delete("/event"), 0, Ok(json!("own"))).await.unwrap(), json!("own"));
        })
        .0
        .unwrap();
    }

    #[tokio::test]
    async fn nothing_is_kept_of_an_account_signed_out_also_when_the_answer_comes_later() {
        for account in [Some("ME@gmail.com"), None] {
            let google = Google::default();
            tokio::join!(google.answers("main", delete("/event"), 20, Ok(json!("first"))), async {
                tokio::task::yield_now().await;
                google.unheard.page_gone("main");
                google.unheard.forget(Some("work@gmail.com"));
                assert_eq!(google.kept(), 1);
                google.unheard.forget(account);
            }).0.unwrap();
            assert_eq!(google.kept(), 0);
        }
    }
}
