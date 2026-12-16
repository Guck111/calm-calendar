use std::ptr::null_mut;
use tauri::AppHandle;
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    System::Threading::GetCurrentThreadId,
    UI::{
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{EnumThreadWindows, GetClassNameW, WM_CLOSE, WM_ENDSESSION},
    },
};
use windows_sys::core::BOOL;

const TAO_EVENT_TARGET: &str = "Tao Thread Event Target";

type End = Box<dyn Fn() + Send + Sync>;

/// Windows ends the session or an installer of an update closes the app (WM_ENDSESSION to tao's hidden window): tao
/// would quit from inside whatever the main thread is busy with, such as a WebView2 call, and abort on its own event
/// handler being taken. Restart Manager follows with WM_CLOSE, which would destroy that window and every event after,
/// the exit included
pub fn watch(app: &AppHandle) {
    let app = app.clone();
    let end: End = Box::new(move || crate::exit::end_session(&app));
    let watched = event_target_of(unsafe { GetCurrentThreadId() }).is_some_and(|hwnd| ends_through(hwnd, Box::leak(Box::new(end))));
    if !watched {
        log::error!("session end: tao's event target window is not subclassed");
    }
}

fn event_target_of(thread: u32) -> Option<HWND> {
    let mut found: HWND = null_mut();
    unsafe { EnumThreadWindows(thread, Some(stop_at_event_target), &mut found as *mut HWND as LPARAM) };
    (!found.is_null()).then_some(found)
}

unsafe extern "system" fn stop_at_event_target(hwnd: HWND, found: LPARAM) -> BOOL {
    let mut class = [0u16; 64];
    let length = unsafe { GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32) };
    if String::from_utf16_lossy(&class[..length as usize]) != TAO_EVENT_TARGET {
        return 1;
    }
    unsafe { *(found as *mut HWND) = hwnd };
    0
}

fn ends_through(hwnd: HWND, end: &'static End) -> bool {
    unsafe { SetWindowSubclass(hwnd, Some(ending_the_app), 0, end as *const End as usize) != 0 }
}

unsafe extern "system" fn ending_the_app(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, end: usize) -> LRESULT {
    let app_ends = message == WM_CLOSE || message == WM_ENDSESSION && wparam != 0;
    if app_ends {
        unsafe { (*(end as *const End))() };
        return 0;
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::ptr::null;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, ENDSESSION_CLOSEAPP, ENDSESSION_LOGOFF, GWLP_WNDPROC, RegisterClassW, SendMessageW,
        SetWindowLongPtrW, WM_DESTROY, WM_QUERYENDSESSION, WNDCLASSW, WS_OVERLAPPEDWINDOW,
    };

    type Message = (u32, WPARAM, LPARAM);

    thread_local!(static REACHED: RefCell<Vec<Message>> = const { RefCell::new(Vec::new()) });

    unsafe extern "system" fn record(_: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        REACHED.with_borrow_mut(|reached| reached.push((message, wparam, lparam)));
        7
    }

    fn wide(text: &str) -> Vec<u16> {
        text.encode_utf16().chain([0]).collect()
    }

    struct HiddenWindow(HWND);

    impl HiddenWindow {
        fn of_class(class: &str) -> Self {
            let class = wide(class);
            let hwnd = unsafe {
                CreateWindowExW(0, class.as_ptr(), null(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), GetModuleHandleW(null()), null())
            };
            assert!(!hwnd.is_null());
            Self(hwnd)
        }

        fn like_tao_s_event_target() -> Self {
            let class = wide(TAO_EVENT_TARGET);
            let registered = WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: unsafe { GetModuleHandleW(null()) },
                lpszClassName: class.as_ptr(),
                ..unsafe { std::mem::zeroed() }
            };
            unsafe { RegisterClassW(&registered) };
            Self::of_class(TAO_EVENT_TARGET)
        }
    }

    impl Drop for HiddenWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    struct Watched {
        window: HiddenWindow,
        ended: &'static AtomicUsize,
    }

    impl Watched {
        fn new() -> Self {
            let window = HiddenWindow::of_class("STATIC");
            unsafe { SetWindowLongPtrW(window.0, GWLP_WNDPROC, record as *const () as isize) };
            let ended: &'static AtomicUsize = Box::leak(Box::new(AtomicUsize::new(0)));
            let end: End = Box::new(move || {
                ended.fetch_add(1, Ordering::SeqCst);
            });
            assert!(ends_through(window.0, Box::leak(Box::new(end))));
            Self { window, ended }
        }

        fn send(&self, (message, wparam, lparam): Message) -> (LRESULT, Vec<Message>, usize) {
            REACHED.take();
            let result = unsafe { SendMessageW(self.window.0, message, wparam, lparam) };
            (result, REACHED.take(), self.ended.swap(0, Ordering::SeqCst))
        }
    }

    #[test]
    fn an_ending_session_or_a_request_to_close_ends_the_app_without_reaching_the_window() {
        let watched = Watched::new();
        for message in [
            (WM_ENDSESSION, 1, ENDSESSION_CLOSEAPP as LPARAM),
            (WM_ENDSESSION, 1, 0),
            (WM_ENDSESSION, 1, ENDSESSION_LOGOFF as LPARAM),
            (WM_CLOSE, 0, 0),
        ] {
            assert_eq!(watched.send(message), (0, vec![], 1), "{message:x?}");
        }
    }

    #[test]
    fn a_cancelled_session_end_and_other_messages_reach_the_window_and_leave_the_app_running() {
        let watched = Watched::new();
        for message in [
            (WM_ENDSESSION, 0, ENDSESSION_CLOSEAPP as LPARAM),
            (WM_QUERYENDSESSION, 0, ENDSESSION_CLOSEAPP as LPARAM),
            (WM_DESTROY, 0, 0),
        ] {
            assert_eq!(watched.send(message), (7, vec![message], 0), "{message:x?}");
        }
    }

    #[test]
    fn tao_s_event_target_is_found_among_the_windows_of_its_thread() {
        let _other = HiddenWindow::of_class("STATIC");
        let target = HiddenWindow::like_tao_s_event_target();
        assert_eq!(event_target_of(unsafe { GetCurrentThreadId() }), Some(target.0));
    }

    #[test]
    fn a_thread_without_tao_s_event_target_has_nothing_to_watch() {
        let _other = HiddenWindow::of_class("STATIC");
        let (created, ready) = std::sync::mpsc::channel();
        let (checked, done) = std::sync::mpsc::channel::<()>();
        let elsewhere = std::thread::spawn(move || {
            let _target = HiddenWindow::like_tao_s_event_target();
            created.send(()).unwrap();
            let _ = done.recv();
        });
        ready.recv().unwrap();
        assert_eq!(event_target_of(unsafe { GetCurrentThreadId() }), None);
        drop(checked);
        elsewhere.join().unwrap();
    }
}
