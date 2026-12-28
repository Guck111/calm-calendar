//! Windows closes the packaged app to update it: an update the app asked the Store for, and the Store's own forced
//! one. Without this the app stayed closed after the update, and the reminders with it, until opened by hand.
//! Registered, it opens again by itself as it was: with its main window when that window was on screen, in the tray
//! when it was not, and started at sign-in or by hand as the run it replaced. Not after a crash, a hang or a restart of Windows.

use tauri::{AppHandle, Manager};
use windows::Win32::System::Recovery::{RESTART_NO_CRASH, RESTART_NO_HANG, RESTART_NO_REBOOT, RegisterApplicationRestart};
use windows::core::{HSTRING, PCWSTR};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::WM_SHOWWINDOW;

use crate::windowing::args_after_package_update;

/// How this run started. Only in a packaged app: another one is not opened again
struct StartedAtSignIn(bool);

pub fn after_update(app: &AppHandle, at_sign_in: bool) {
    app.manage(StartedAtSignIn(at_sign_in));
    follow_main_window(app);
}

/// Registered as the main window is now, then again each time it is shown or hidden. Also for one made anew (pages.rs)
pub fn follow_main_window(app: &AppHandle) {
    let Some(at_sign_in) = app.try_state::<StartedAtSignIn>().map(|start| start.0) else { return };
    let Some(main) = app.get_webview_window(crate::desktop::MAIN) else {
        log::warn!("the app will not open again after an update of its package: no main window");
        return;
    };
    register_as_main_is(main.is_visible(), at_sign_in);
    match main.hwnd() {
        Ok(hwnd) if follow(hwnd.0 as _, at_sign_in) => {}
        Ok(_) => log::warn!("the app will open again after an update as it started, not as its main window is"),
        Err(e) => log::warn!("the app will open again after an update as it started, not as its main window is: {e}"),
    }
}

fn register_as_main_is(visible: tauri::Result<bool>, at_sign_in: bool) {
    register(!visible.unwrap_or(false), at_sign_in);
}

fn register(in_tray: bool, at_sign_in: bool) {
    let arguments = HSTRING::from(args_after_package_update(in_tray, at_sign_in));
    let after_update_only = RESTART_NO_CRASH | RESTART_NO_HANG | RESTART_NO_REBOOT;
    if let Err(e) = unsafe { RegisterApplicationRestart(PCWSTR(arguments.as_ptr()), after_update_only) } {
        log::warn!("the app will not open again after an update of its package: {e}");
    }
}

fn follow(main: HWND, at_sign_in: bool) -> bool {
    unsafe { SetWindowSubclass(main, Some(shown_or_hidden), 0, at_sign_in as usize) != 0 }
}

unsafe extern "system" fn shown_or_hidden(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, at_sign_in: usize) -> LRESULT {
    if message == WM_SHOWWINDOW {
        register(wparam == 0, at_sign_in != 0);
    }
    unsafe { DefSubclassProc(hwnd, message, wparam, lparam) }
}

#[cfg(test)]
mod tests {
    use super::{follow, register, register_as_main_is};
    use std::ptr::{null, null_mut};
    use std::sync::Mutex;
    use windows::Win32::System::Recovery::GetApplicationRestartSettings;
    use windows::Win32::System::Threading::GetCurrentProcess;
    use windows::core::PWSTR;
    use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, SW_HIDE, SW_SHOW, ShowWindow, WS_OVERLAPPEDWINDOW};

    /// One registration per process: the tests take turns
    static REGISTRATION: Mutex<()> = Mutex::new(());

    fn registered() -> (String, u32) {
        let (mut text, mut size, mut flags) = ([0u16; 64], 64u32, 0u32);
        unsafe { GetApplicationRestartSettings(GetCurrentProcess(), Some(PWSTR(text.as_mut_ptr())), &mut size, Some(&mut flags)) }.expect("a registration");
        let end = text.iter().position(|&c| c == 0).unwrap_or(text.len());
        (String::from_utf16_lossy(&text[..end]), flags)
    }

    #[test]
    fn the_app_opens_again_only_after_windows_closed_it_for_an_update_with_its_window_or_in_the_tray() {
        let _turn = REGISTRATION.lock().unwrap_or_else(|e| e.into_inner());
        register(false, false);
        assert_eq!(registered(), ("--shown".into(), 1 | 2 | 8));
        register(true, true);
        assert_eq!(registered(), ("--hidden --in-tray".into(), 1 | 2 | 8));
    }

    #[test]
    fn the_first_registration_is_as_the_main_window_is_now_and_as_the_app_started() {
        let _turn = REGISTRATION.lock().unwrap_or_else(|e| e.into_inner());
        register_as_main_is(Ok(true), true);
        assert_eq!(registered().0, "--hidden --shown");
        register_as_main_is(Ok(false), false);
        assert_eq!(registered().0, "--in-tray");
        register_as_main_is(Err(tauri::Error::WindowNotFound), false);
        assert_eq!(registered().0, "--in-tray");
        register_as_main_is(Ok(true), false);
        assert_eq!(registered().0, "--shown");
    }

    #[test]
    fn the_registration_follows_the_main_window_shown_and_hidden() {
        let _turn = REGISTRATION.lock().unwrap_or_else(|e| e.into_inner());
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        for (at_sign_in, shown, in_tray) in [(true, "--hidden --shown", "--hidden --in-tray"), (false, "--shown", "--in-tray")] {
            let main = unsafe { CreateWindowExW(0, class.as_ptr(), null(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), null_mut(), null()) };
            assert!(!main.is_null());
            assert!(follow(main, at_sign_in));
            register(true, !at_sign_in);
            unsafe { ShowWindow(main, SW_SHOW) };
            assert_eq!(registered().0, shown);
            unsafe { ShowWindow(main, SW_HIDE) };
            assert_eq!(registered().0, in_tray);
            unsafe { DestroyWindow(main) };
        }
    }
}
