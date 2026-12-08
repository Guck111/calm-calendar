//! Autostart at Windows sign-in.
//!
//! Regular build (NSIS, MSI): the current user's Run registry key, the app starts with the --hidden flag.
//! Only the user's key, even when the app runs as administrator: the default of auto-launch writes the
//! machine's key then, and the app would start for everyone who signs in to the computer.
//! MSIX build: StartupTask from the manifest (src-tauri/msix/AppxManifest.xml).
//! The Run key doesn't suit it: the exe path inside the package changes with every update.
//! StartupTask passes no arguments, so a sign-in launch is detected by the activation kind.

use auto_launch::{AutoLaunch, AutoLaunchBuilder, WindowsEnableMode};
use tauri::{AppHandle, Manager};

use crate::windowing::HIDDEN_ARG;

/// How this process turns autostart on, decided once at the start from Windows' answer about a package
enum Autostart {
    StartupTask,
    /// The Run key entry of the regular build
    RunKey(AutoLaunch),
}

fn launcher(name: &str, exe: &str) -> Option<AutoLaunch> {
    AutoLaunchBuilder::new()
        .set_app_name(name)
        .set_app_path(exe)
        .set_args(&[HIDDEN_ARG])
        .set_windows_enable_mode(WindowsEnableMode::CurrentUser)
        .build()
        .ok()
}

/// The StartupTask only when Windows said there is a package: the Run key works for any build, while the StartupTask
/// of a build without a package can never be turned on
fn autostart_for(answer: PackageAnswer, run_key: impl FnOnce() -> Option<AutoLaunch>) -> Option<Autostart> {
    if starts_by_task(answer) { Some(Autostart::StartupTask) } else { run_key().map(Autostart::RunKey) }
}

pub fn setup(app: &AppHandle) {
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
    match autostart_for(packaged::answer(), || launcher(&app.package_info().name, &exe)) {
        Some(autostart) => {
            app.manage(autostart);
        }
        None => failed(app, &crate::error::Error::other(format!("no launcher for {exe}"))),
    }
}

/// Whether autostart is on now
pub fn is_enabled(app: &AppHandle) -> bool {
    match app.try_state::<Autostart>().as_deref() {
        Some(Autostart::StartupTask) => packaged::is_enabled(),
        Some(Autostart::RunKey(launcher)) => launcher.is_enabled().unwrap_or(false),
        None => false,
    }
}

/// Turns autostart on or off. Returns the state after the attempt:
/// the user can disable autostart in Task Manager, then it can't be turned on.
pub fn set_enabled(app: &AppHandle, enabled: bool) -> bool {
    match app.try_state::<Autostart>().as_deref() {
        Some(Autostart::StartupTask) => packaged::set_enabled(enabled).unwrap_or_else(|e| {
            failed(app, &e);
            false
        }),
        Some(Autostart::RunKey(launcher)) => {
            if let Err(e) = if enabled { launcher.enable() } else { launcher.disable() } {
                failed(app, &crate::error::Error::other(e.to_string()));
            }
            launcher.is_enabled().unwrap_or(false)
        }
        None => false,
    }
}

/// Windows refused to change autostart. Turned off by the person in Task Manager is not a failure
fn failed(app: &AppHandle, e: &crate::error::Error) {
    crate::failed(app, crate::telemetry::Op::Autostart, "autostart", e);
}

/// The process runs from an MSIX package: the Store's, or one registered by hand. When Windows gives no clear answer,
/// it counts as packaged: an unpackaged app asks GitHub for updates, which a Store app must never do
pub fn is_packaged() -> bool {
    packaged::is_packaged()
}

/// Windows' answer to "does this process run from a package"; None: it gave no clear one
type PackageAnswer = Option<bool>;

fn starts_by_task(answer: PackageAnswer) -> bool {
    answer == Some(true)
}

fn packaged_for_updates(answer: PackageAnswer) -> bool {
    answer != Some(false)
}

/// The packaged app was started by Windows at user sign-in
pub fn launched_at_startup() -> bool {
    packaged::launched_at_startup()
}

#[cfg(windows)]
mod packaged {
    use windows::ApplicationModel::Activation::ActivationKind;
    use windows::ApplicationModel::{AppInstance, Package, StartupTask, StartupTaskState};
    use windows::Win32::Foundation::APPMODEL_ERROR_NO_PACKAGE;
    use windows::core::{HSTRING, Result};

    use super::PackageAnswer;

    /// TaskId from AppxManifest.xml
    const TASK_ID: &str = "CalmCalendarStartup";

    /// WinRT calls wait for an async response. Do it in a separate thread (MTA),
    /// not in the window's main thread (STA), where blocking waits are undesirable.
    fn off_ui_thread<T: Send + 'static>(f: impl FnOnce() -> T + Send + 'static) -> Option<T> {
        std::thread::spawn(f).join().ok()
    }

    fn task() -> Result<StartupTask> {
        StartupTask::GetAsync(&HSTRING::from(TASK_ID))?.join()
    }

    fn is_on(state: StartupTaskState) -> bool {
        state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy
    }

    /// Only Windows' own "no package" says there is none; any other failure of the question is no answer
    pub fn packaged(current: Result<()>) -> PackageAnswer {
        match current {
            Ok(()) => Some(true),
            Err(e) if e.code() == APPMODEL_ERROR_NO_PACKAGE.to_hresult() => Some(false),
            Err(_) => None,
        }
    }

    pub fn answer() -> PackageAnswer {
        off_ui_thread(|| packaged(Package::Current().map(drop))).flatten()
    }

    pub fn is_packaged() -> bool {
        super::packaged_for_updates(answer())
    }

    pub fn is_enabled() -> bool {
        off_ui_thread(|| task().and_then(|t| t.State()).map(is_on).unwrap_or(false)).unwrap_or(false)
    }

    pub fn set_enabled(enabled: bool) -> crate::error::Result<bool> {
        let changed = off_ui_thread(move || {
            let task = task()?;
            if enabled {
                task.RequestEnableAsync()?.join().map(is_on)
            } else {
                task.Disable()?;
                task.State().map(is_on)
            }
        });
        match changed {
            Some(state) => state.map_err(|e| crate::error::Error::other(e.to_string())),
            None => Err(crate::error::Error::other("the autostart thread ended".into())),
        }
    }

    pub fn launched_at_startup() -> bool {
        off_ui_thread(|| {
            AppInstance::GetActivatedEventArgs()
                .and_then(|args| args.Kind())
                .is_ok_and(|kind| kind == ActivationKind::StartupTask)
        })
        .unwrap_or(false)
    }
}

#[cfg(not(windows))]
mod packaged {
    pub fn answer() -> super::PackageAnswer {
        Some(false)
    }
    pub fn is_packaged() -> bool {
        false
    }
    pub fn is_enabled() -> bool {
        false
    }
    pub fn set_enabled(_enabled: bool) -> crate::error::Result<bool> {
        Ok(false)
    }
    pub fn launched_at_startup() -> bool {
        false
    }
}

#[cfg(test)]
mod tests {
    use super::{Autostart, autostart_for, launcher, packaged_for_updates, starts_by_task};

    #[cfg(windows)]
    #[test]
    fn only_windows_saying_there_is_no_package_counts_as_unpackaged() {
        use windows::Win32::Foundation::{APPMODEL_ERROR_NO_PACKAGE, E_ACCESSDENIED};
        use windows::core::Error;
        assert_eq!(super::packaged::packaged(Ok(())), Some(true));
        assert_eq!(super::packaged::packaged(Err(Error::from(APPMODEL_ERROR_NO_PACKAGE.to_hresult()))), Some(false));
        assert_eq!(super::packaged::packaged(Err(Error::from(E_ACCESSDENIED))), None);
    }

    #[test]
    fn without_a_clear_answer_the_app_asks_no_updates_and_starts_through_the_run_key() {
        assert!(packaged_for_updates(None));
        assert!(!starts_by_task(None));
    }

    #[test]
    fn a_clear_answer_decides_both_the_same_way() {
        assert!(packaged_for_updates(Some(true)));
        assert!(starts_by_task(Some(true)));
        assert!(!packaged_for_updates(Some(false)));
        assert!(!starts_by_task(Some(false)));
    }

    fn way(answer: super::PackageAnswer, run_key: bool) -> Option<&'static str> {
        let entry = || launcher("Calm Calendar", r"C:\Apps\calm-calendar.exe").filter(|_| run_key);
        autostart_for(answer, entry).map(|autostart| match autostart {
            Autostart::StartupTask => "startup task",
            Autostart::RunKey(_) => "run key",
        })
    }

    #[test]
    fn autostart_goes_through_the_startup_task_only_when_windows_said_there_is_a_package() {
        assert_eq!(way(Some(true), true), Some("startup task"));
        assert_eq!(way(Some(true), false), Some("startup task"));
        assert_eq!(way(Some(false), true), Some("run key"));
        assert_eq!(way(None, true), Some("run key"));
        assert_eq!(way(None, false), None);
    }

    #[test]
    fn the_launch_entry_starts_the_app_hidden() {
        let l = launcher("Calm Calendar", r"C:\Apps\calm-calendar.exe").expect("a launcher");
        assert_eq!(l.get_app_name(), "Calm Calendar");
        assert_eq!(l.get_app_path(), r"C:\Apps\calm-calendar.exe");
        assert_eq!(l.get_args(), ["--hidden"]);
    }
}
