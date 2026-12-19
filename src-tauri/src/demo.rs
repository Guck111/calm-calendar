use std::sync::Mutex;
use tauri::State;

#[derive(Default)]
pub(crate) struct Session(Mutex<(u64, Option<String>, u64)>);

impl Session {
    pub(crate) fn sign_in_result(&self, result: crate::Result<String>) -> crate::Result<String> {
        result.inspect(|_| self.clear(None))
    }

    fn clear(&self, generation: Option<u64>) {
        let mut current = self.0.lock().unwrap();
        if generation.is_none_or(|expected| expected == current.2) {
            *current = (current.0 + 1, None, current.2 + 1);
        }
    }
}

#[tauri::command]
pub(crate) fn demo_generation(session: State<'_, Session>) -> u64 {
    session.0.lock().unwrap().2
}

#[tauri::command]
pub(crate) fn demo_read(session: State<'_, Session>) -> (u64, Option<String>, u64) {
    session.0.lock().unwrap().clone()
}

#[tauri::command]
pub(crate) fn demo_write(session: State<'_, Session>, revision: u64, data: String) -> bool {
    let mut current = session.0.lock().unwrap();
    if current.0 != revision {
        return false;
    }
    current.0 += 1;
    current.1 = Some(data);
    true
}

#[tauri::command]
pub(crate) fn demo_clear(session: State<'_, Session>, generation: u64) {
    session.clear(Some(generation));
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri::Manager;

    fn app() -> tauri::App<tauri::test::MockRuntime> {
        tauri::test::mock_builder().manage(Session::default())
            .build(tauri::test::mock_context(tauri::test::noop_assets())).unwrap()
    }

    #[test]
    fn only_a_successful_sign_in_invalidates_the_preview_before_any_window_refresh() {
        use crate::error::Error;
        let app = app();
        let state = || app.state::<Session>();
        assert!(demo_write(state(), 0, "private".into()));
        for error in [Error::Cancelled, Error::Timeout] {
            assert!(state().sign_in_result(Err(error)).is_err());
            assert_eq!(demo_read(state()), (1, Some("private".into()), 0));
        }
        assert_eq!(state().sign_in_result(Ok("work@example.com".into())).unwrap(), "work@example.com");
        assert!(!demo_write(state(), 1, "late".into()));
        assert_eq!(demo_read(state()), (2, None, 1));
    }

    #[test]
    fn closing_an_old_window_cannot_erase_the_next_preview() {
        let app = app();
        let state = || app.state::<Session>();
        let first = demo_generation(state());
        assert_eq!(first, 0);
        assert!(demo_write(state(), 0, "private".into()));
        demo_clear(state(), first);
        assert_eq!(demo_read(state()), (2, None, 1));
        assert_eq!(demo_generation(state()), 1);
        assert!(demo_write(state(), 2, "next".into()));
        demo_clear(state(), first);
        assert_eq!(demo_read(state()), (3, Some("next".into()), 1));
        demo_clear(state(), 1);
        assert_eq!(demo_read(state()), (4, None, 2));
        assert_eq!(demo_generation(state()), 2);
    }
}
