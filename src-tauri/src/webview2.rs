use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::Path;
use std::process::Command;
use windows::ApplicationModel::Package;
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::WindowsAndMessaging::{IDRETRY, MB_ICONERROR, MB_RETRYCANCEL, MB_RTLREADING, MessageBoxW};

pub fn ready() -> bool {
    prepare(
        || tauri::webview_version().is_ok_and(|version| !version.is_empty() && version != "0.0.0.0"),
        install,
        retry,
    )
}

fn prepare(mut available: impl FnMut() -> bool, install: impl FnMut(), mut retry: impl FnMut() -> bool) -> bool {
    let name = if cfg!(test) {
        windows_sys::w!("Local\\com.arseni.calmcalendar.webview2.test")
    } else {
        windows_sys::w!("Local\\com.arseni.calmcalendar.webview2")
    };
    while !available() {
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name) };
        if !handle.is_null() {
            let already_running = unsafe { GetLastError() } == ERROR_ALREADY_EXISTS;
            let _guard = unsafe { OwnedHandle::from_raw_handle(handle) };
            return !already_running && ensure(available, install, retry);
        }
        if !retry() {
            return false;
        }
    }
    true
}

fn ensure(mut available: impl FnMut() -> bool, mut install: impl FnMut(), mut retry: impl FnMut() -> bool) -> bool {
    while !available() {
        install();
        if available() {
            return true;
        }
        if !retry() {
            return false;
        }
    }
    true
}

fn bootstrapper(package: &Path) -> Option<Command> {
    if !package.is_absolute() {
        return None;
    }
    let mut setup = Command::new(package.join("MicrosoftEdgeWebView2Setup.exe"));
    setup.current_dir(package).arg("/install");
    Some(setup)
}

fn install() {
    let path = Package::Current().and_then(|package| package.InstalledLocation()).and_then(|folder| folder.Path());
    if let Ok(path) = path
        && let Some(mut setup) = bootstrapper(Path::new(&path.to_os_string()))
    {
        let _ = setup.status();
    }
}

fn retry() -> bool {
    let lang = crate::i18n::system_lang();
    let message: Vec<u16> = crate::i18n::webview2_failed(lang).encode_utf16().chain([0]).collect();
    let rtl = if lang.dir() == "rtl" { MB_RTLREADING } else { 0 };
    unsafe {
        MessageBoxW(
            std::ptr::null_mut(),
            message.as_ptr(),
            windows_sys::w!("Calm Calendar"),
            MB_ICONERROR | MB_RETRYCANCEL | rtl,
        ) == IDRETRY
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_second_launch_cannot_start_setup_or_show_a_dialog_and_cancel_releases_the_lock() {
        let (started, wait) = std::sync::mpsc::channel();
        let (resume, paused) = std::sync::mpsc::channel();
        let first = std::thread::spawn(move || {
            prepare(
                || false,
                || {
                    started.send(()).unwrap();
                    paused.recv().unwrap();
                },
                || false,
            )
        });
        wait.recv().unwrap();
        let mut calls = 0;
        assert!(!prepare(|| false, || calls += 1, || panic!()));
        resume.send(()).unwrap();
        assert!(!first.join().unwrap());
        assert_eq!(calls, 0);

        assert!(!prepare(|| false, || calls += 1, || false));
        assert_eq!(calls, 1);
        let mut probes = [false, true].into_iter();
        assert!(prepare(|| probes.next().unwrap(), || panic!(), || panic!()));
    }

    #[test]
    fn only_the_bootstrapper_inside_the_package_can_be_launched() {
        assert!(bootstrapper(Path::new("relative")).is_none());
        let package = Path::new(r"C:\Program Files\WindowsApps\Calm Calendar");
        let command = bootstrapper(package).unwrap();
        assert_eq!(command.get_program(), package.join("MicrosoftEdgeWebView2Setup.exe"));
        assert_eq!(command.get_current_dir(), Some(package));
        assert_eq!(command.get_args().collect::<Vec<_>>(), ["/install"]);
    }

    #[test]
    fn an_available_runtime_needs_no_setup_or_dialog() {
        assert!(ensure(|| true, || panic!(), || panic!()));
    }

    #[test]
    fn setup_continues_straight_to_the_calendar_when_the_runtime_appears() {
        let mut probes = [false, true].into_iter();
        let mut installs = 0;
        assert!(ensure(|| probes.next().unwrap(), || installs += 1, || panic!()));
        assert_eq!(installs, 1);
    }

    #[test]
    fn cancel_stops_startup_if_the_runtime_is_still_missing() {
        let mut installs = 0;
        let mut prompts = 0;
        assert!(!ensure(|| false, || installs += 1, || { prompts += 1; false }));
        assert_eq!((installs, prompts), (1, 1));
    }

    #[test]
    fn retry_checks_again_before_running_setup_a_second_time() {
        for (appeared, expected_installs) in [(true, 1), (false, 2)] {
            let mut probes = [false, false, appeared, true].into_iter();
            let mut installs = 0;
            let mut prompts = 0;
            assert!(ensure(|| probes.next().unwrap(), || installs += 1, || { prompts += 1; true }));
            assert_eq!((installs, prompts), (expected_installs, 1));
        }
    }
}
