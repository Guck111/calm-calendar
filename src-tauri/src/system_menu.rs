use tauri::plugin::{Builder, TauriPlugin};
use tauri::Runtime;
#[cfg(windows)]
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{
        Shell::{DefSubclassProc, SetWindowSubclass},
        WindowsAndMessaging::{SC_KEYMENU, WM_SYSCOMMAND},
    },
};

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    Builder::new("system-menu")
        .on_window_ready(|_window| {
            #[cfg(windows)]
            match _window.hwnd() {
                Ok(hwnd) if ignore_lone_menu_keys(hwnd.0 as _) => {}
                Ok(_) => log::error!("system menu of {}: not subclassed", _window.label()),
                Err(e) => log::error!("system menu of {}: {e}", _window.label()),
            }
        })
        .build()
}

#[cfg(windows)]
fn ignore_lone_menu_keys(hwnd: HWND) -> bool {
    unsafe { SetWindowSubclass(hwnd, Some(without_lone_menu_keys), 0, 0) != 0 }
}

#[cfg(windows)]
unsafe extern "system" fn without_lone_menu_keys(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, _: usize) -> LRESULT {
    if opened_by_a_lone_menu_key(message, wparam, lparam) {
        return 0;
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(windows)]
fn opened_by_a_lone_menu_key(message: u32, wparam: WPARAM, lparam: LPARAM) -> bool {
    const COMMAND_BITS: WPARAM = 0xFFF0;
    let key_with_alt = lparam;
    message == WM_SYSCOMMAND && wparam & COMMAND_BITS == SC_KEYMENU as WPARAM && key_with_alt == 0
}

#[cfg(windows)]
#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::RefCell;
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GWLP_WNDPROC, SC_CLOSE, SC_MOUSEMENU, SendMessageW, SetWindowLongPtrW, WM_SYSKEYDOWN,
        WM_SYSKEYUP, WS_OVERLAPPEDWINDOW,
    };

    type Message = (u32, WPARAM, LPARAM);

    thread_local!(static REACHED: RefCell<Vec<Message>> = const { RefCell::new(Vec::new()) });

    unsafe extern "system" fn record(_: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        REACHED.with_borrow_mut(|reached| reached.push((message, wparam, lparam)));
        7
    }

    struct HiddenWindow(HWND);

    impl HiddenWindow {
        fn new() -> Self {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let hwnd = unsafe {
                CreateWindowExW(0, class.as_ptr(), null(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), null_mut(), null())
            };
            assert!(!hwnd.is_null());
            unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, record as *const () as isize) };
            assert!(ignore_lone_menu_keys(hwnd));
            Self(hwnd)
        }

        fn send(&self, (message, wparam, lparam): Message) -> (LRESULT, Vec<Message>) {
            REACHED.take();
            (unsafe { SendMessageW(self.0, message, wparam, lparam) }, REACHED.take())
        }
    }

    impl Drop for HiddenWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    #[test]
    fn f10_or_alt_alone_does_not_open_the_system_menu() {
        let window = HiddenWindow::new();
        for command in [SC_KEYMENU, SC_KEYMENU | 0x3] {
            assert_eq!(window.send((WM_SYSCOMMAND, command as WPARAM, 0)), (0, vec![]), "{command:#x}");
        }
    }

    #[test]
    fn alt_space_the_window_commands_and_the_keys_themselves_reach_the_window() {
        let window = HiddenWindow::new();
        for message in [
            (WM_SYSCOMMAND, SC_KEYMENU as WPARAM, ' ' as LPARAM),
            (WM_SYSCOMMAND, SC_MOUSEMENU as WPARAM, 0),
            (WM_SYSCOMMAND, SC_CLOSE as WPARAM, 0),
            (WM_SYSKEYDOWN, SC_KEYMENU as WPARAM, 0),
            (WM_SYSKEYUP, SC_KEYMENU as WPARAM, 0),
        ] {
            assert_eq!(window.send(message), (7, vec![message]), "{message:x?}");
        }
    }
}
