use std::os::windows::io::{FromRawHandle, OwnedHandle};
use std::path::{Path, PathBuf};
use std::process::Command;
use windows_sys::Win32::Foundation::{ERROR_ALREADY_EXISTS, GetLastError};
use windows_sys::Win32::System::Threading::CreateMutexW;
use windows_sys::Win32::UI::WindowsAndMessaging::{IDRETRY, MB_ICONERROR, MB_RETRYCANCEL, MB_RTLREADING};

pub fn ready(
    mut version: impl FnMut() -> Option<String>,
    package: impl Fn() -> Option<PathBuf>,
    mut launch: impl FnMut(Command),
    mut show: impl FnMut(&[u16], u32) -> i32,
) -> bool {
    let lock = if cfg!(test) { r"Local\com.arseni.calmcalendar.webview2.startup.test" } else { r"Local\com.arseni.calmcalendar.webview2" };
    prepare(
        lock,
        || version().as_deref().is_some_and(usable),
        || {
            if let Some(setup) = package().as_deref().and_then(bootstrapper) {
                launch(setup);
            }
        },
        || retry(crate::i18n::system_lang(), &mut show),
    )
}

fn usable(version: &str) -> bool {
    !version.is_empty() && version != "0.0.0.0"
}

fn prepare(lock: &str, mut available: impl FnMut() -> bool, install: impl FnMut(), mut retry: impl FnMut() -> bool) -> bool {
    while !available() {
        let name: Vec<u16> = lock.encode_utf16().chain([0]).collect();
        let handle = unsafe { CreateMutexW(std::ptr::null(), 0, name.as_ptr()) };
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

fn retry(lang: crate::i18n::Lang, show: impl FnOnce(&[u16], u32) -> i32) -> bool {
    let message: Vec<u16> = crate::i18n::webview2_failed(lang).encode_utf16().chain([0]).collect();
    let rtl = if lang.dir() == "rtl" { MB_RTLREADING } else { 0 };
    show(&message, MB_ICONERROR | MB_RETRYCANCEL | rtl) == IDRETRY
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::i18n::Lang;
    use windows_sys::Win32::UI::WindowsAndMessaging::IDCANCEL;

    #[test]
    fn startup_probes_the_runtime_runs_packaged_setup_if_missing_and_honors_cancel() {
        let version = Some("142.0.3595.94".to_owned());
        assert!(ready(|| version.clone(), || panic!(), |_| panic!(), |_, _| panic!()));
        for installed in [true, false] {
            let package = Path::new(r"C:\Program Files\WindowsApps\Calm Calendar");
            let mut versions = [None, None, if installed { version.clone() } else { None }].into_iter();
            let mut installs = 0;
            let mut dialogs = 0;
            let started = ready(
                || versions.next().unwrap(),
                || Some(package.to_owned()),
                |command| {
                    assert_eq!(command.get_program(), package.join("MicrosoftEdgeWebView2Setup.exe"));
                    installs += 1;
                },
                |_, _| {
                    dialogs += 1;
                    IDCANCEL
                },
            );
            assert_eq!(started, installed);
            assert_eq!(installs, 1);
            assert_eq!(dialogs, usize::from(!installed));
        }
    }

    #[test]
    fn only_a_real_version_counts_as_installed() {
        assert!(usable("142.0.3595.94"));
        assert!(!usable(""));
        assert!(!usable("0.0.0.0"));
    }

    #[test]
    fn the_native_error_offers_retry_and_cancel_in_the_language_of_windows() {
        for (lang, flags) in [(Lang::En, MB_ICONERROR | MB_RETRYCANCEL), (Lang::Ar, MB_ICONERROR | MB_RETRYCANCEL | MB_RTLREADING)] {
            for (choice, expected) in [(IDRETRY, true), (IDCANCEL, false), (0, false)] {
                let retrying = retry(lang, |message, style| {
                    assert_eq!(style, flags);
                    assert_eq!(message.last(), Some(&0));
                    assert_eq!(String::from_utf16(&message[..message.len() - 1]).unwrap(), crate::i18n::webview2_failed(lang));
                    choice
                });
                assert_eq!(retrying, expected);
            }
        }
    }

    #[test]
    fn if_windows_cannot_create_the_lock_retry_checks_again_and_cancel_stops() {
        for choice in [true, false] {
            let mut probes = [false, true].into_iter();
            let mut prompts = 0;
            let ready = prepare(r"Local\invalid\name", || probes.next().unwrap(), || panic!(), || { prompts += 1; choice });
            assert_eq!(ready, choice);
            assert_eq!(prompts, 1);
        }
    }

    #[test]
    fn a_second_launch_cannot_start_setup_or_show_a_dialog_and_cancel_releases_the_lock() {
        const LOCK: &str = r"Local\com.arseni.calmcalendar.webview2.test";
        let (started, wait) = std::sync::mpsc::channel();
        let (resume, paused) = std::sync::mpsc::channel();
        let first = std::thread::spawn(move || {
            let mut probes = [false; 3].into_iter();
            prepare(
                LOCK,
                || probes.next().unwrap(),
                || {
                    started.send(()).unwrap();
                    paused.recv().unwrap();
                },
                || false,
            )
        });
        wait.recv().unwrap();
        let mut calls = 0;
        assert!(!prepare(LOCK, || false, || calls += 1, || panic!()));
        resume.send(()).unwrap();
        assert!(!first.join().unwrap());
        assert_eq!(calls, 0);

        let mut probes = [false; 3].into_iter();
        assert!(!prepare(LOCK, || probes.next().unwrap(), || calls += 1, || false));
        assert_eq!(calls, 1);
        let mut probes = [false, true].into_iter();
        assert!(prepare(LOCK, || probes.next().unwrap(), || panic!(), || panic!()));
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
        let mut probes = [false; 2].into_iter();
        let mut installs = 0;
        let mut prompts = 0;
        assert!(!ensure(|| probes.next().unwrap(), || installs += 1, || { prompts += 1; false }));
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
