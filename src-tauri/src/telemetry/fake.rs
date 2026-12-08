use super::*;
use std::path::Path;
use std::sync::Arc;

/// The app as the statistics see it, without a window: its own folder, language, widget and switch
#[derive(Clone)]
pub(crate) struct FakeApp(Arc<Fake>);

struct Fake {
    telemetry: Telemetry,
    worker: Mutex<mpsc::Receiver<Message>>,
    widget_shown: AtomicBool,
    autostart_on: AtomicBool,
    shown_days: Mutex<Vec<Option<String>>>,
    switch_saved: Mutex<Option<bool>>,
    switch_refused: AtomicBool,
}

impl Drop for Fake {
    fn drop(&mut self) {
        if let Some(dir) = &self.telemetry.dir {
            let _ = std::fs::remove_dir_all(dir);
        }
    }
}

impl Host for FakeApp {
    fn telemetry(&self) -> Option<&Telemetry> {
        Some(&self.0.telemetry)
    }

    fn lang(&self) -> &'static str {
        "uk"
    }

    fn widget_shown(&self) -> bool {
        self.0.widget_shown.load(Ordering::Relaxed)
    }

    fn autostart_on(&self) -> bool {
        self.0.autostart_on.load(Ordering::Relaxed)
    }

    fn save_switch(&self, on: bool) -> Result<()> {
        if self.0.switch_refused.load(Ordering::Relaxed) {
            return Err(Error::Timeout);
        }
        *self.0.switch_saved.lock().unwrap() = Some(on);
        Ok(())
    }
}

impl crate::desktop::MainWindow for FakeApp {
    fn reveal_main(&self, date: Option<String>) {
        self.0.shown_days.lock().unwrap().push(date);
    }
}

impl FakeApp {
    /// A released build with statistics on and the notice answered; name keeps its folder apart from other tests
    pub(crate) fn new(name: &str) -> Self {
        Self::built(name, true, false)
    }

    /// A development build: it never sends
    pub(crate) fn development(name: &str) -> Self {
        Self::built(name, false, false)
    }

    pub(crate) fn started_at_sign_in(name: &str) -> Self {
        Self::built(name, true, true)
    }

    fn built(name: &str, sends: bool, at_sign_in: bool) -> Self {
        let dir = std::env::temp_dir().join(format!("calm-calendar-telemetry-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (mailbox, worker) = mpsc::channel(MAILBOX);
        Self(Arc::new(Fake {
            telemetry: Telemetry::new(
                Start {
                    state: State::new().unwrap(),
                    dir: Some(dir),
                    sends,
                    at_sign_in,
                    switch_on: true,
                    lang: "en",
                    http: None,
                    version: "1.2.3".to_owned(),
                    os: "10.0.26100".to_owned(),
                    pkg: "store",
                },
                mailbox,
            ),
            worker: Mutex::new(worker),
            widget_shown: AtomicBool::new(false),
            autostart_on: AtomicBool::new(false),
            shown_days: Mutex::new(Vec::new()),
            switch_saved: Mutex::new(None),
            switch_refused: AtomicBool::new(false),
        }))
    }

    pub(crate) fn stats(&self) -> &Telemetry {
        &self.0.telemetry
    }

    pub(crate) fn dir(&self) -> &Path {
        self.0.telemetry.dir.as_deref().unwrap()
    }

    /// The worker takes what was posted so far
    pub(crate) fn work(&self) {
        while let Ok(message) = self.0.worker.lock().unwrap().try_recv() {
            handle(self, message);
        }
    }

    pub(crate) fn posted(&self) -> bool {
        !self.0.worker.lock().unwrap().is_empty()
    }

    pub(crate) fn close_worker(&self) {
        self.0.worker.lock().unwrap().close();
    }

    /// The names in the queue, oldest first
    pub(crate) fn queued(&self) -> Vec<String> {
        names(self.0.telemetry.state.lock().unwrap().batch())
    }

    /// The props of the events in the queue, oldest first
    pub(crate) fn queued_props(&self) -> Vec<std::collections::BTreeMap<String, String>> {
        self.0.telemetry.state.lock().unwrap().batch().iter().map(|event| event.props.clone()).collect()
    }

    /// The names in the queue that is written to the file
    pub(crate) fn saved(&self) -> Vec<String> {
        load(self.dir()).map(|(state, _)| names(state.batch())).unwrap_or_default()
    }

    /// Whether a send was asked for: the wait of the send loop ends at once. Takes the permit
    pub(crate) fn asked_to_send(&self) -> bool {
        let runtime = tokio::runtime::Builder::new_current_thread().enable_time().build().unwrap();
        let send_now = &self.0.telemetry.send_now;
        runtime.block_on(async {
            tokio::time::timeout(Duration::from_millis(50), wait_or_woken(Duration::from_secs(3600), send_now)).await.is_ok()
        })
    }

    /// Its owner was never told what the statistics send, in memory as after a start
    pub(crate) fn not_told(&self) {
        self.0.telemetry.terms_seen.store(NEVER_TOLD, Ordering::Relaxed);
        self.0.telemetry.state.lock().unwrap().not_told();
    }

    pub(crate) fn show_widget(&self) {
        self.0.widget_shown.store(true, Ordering::Relaxed);
    }

    pub(crate) fn turn_autostart_on(&self) {
        self.0.autostart_on.store(true, Ordering::Relaxed);
    }

    pub(crate) fn shown_days(&self) -> Vec<Option<String>> {
        self.0.shown_days.lock().unwrap().clone()
    }

    pub(crate) fn switch_saved(&self) -> Option<bool> {
        *self.0.switch_saved.lock().unwrap()
    }

    pub(crate) fn refuse_switch(&self, refused: bool) {
        self.0.switch_refused.store(refused, Ordering::Relaxed);
    }
}

fn names(events: &[Event]) -> Vec<String> {
    events.iter().map(|event| event.name.clone()).collect()
}
