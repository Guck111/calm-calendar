//! Autostart at Windows sign-in.
//!
//! Regular build (NSIS, MSI): the current user's Run registry key, the app starts with the --hidden flag.
//! Only the user's key, even when the app runs as administrator: the default of auto-launch writes the
//! machine's key then, and the app would start for everyone who signs in to the computer.
//! MSIX build: StartupTask from the manifest (src-tauri/msix/AppxManifest.xml).
//! The Run key doesn't suit it: the exe path inside the package changes with every update.
//! StartupTask passes no arguments, so a sign-in launch is detected by the activation kind.

use auto_launch::{AutoLaunch, AutoLaunchBuilder, WindowsEnableMode};
use tauri::{AppHandle, Manager, Runtime};

use crate::error::{Error, Result};
use crate::windowing::HIDDEN_ARG;

/// A way of starting the app at Windows sign-in
trait Way: Send + Sync + std::any::Any {
    fn is_on(&self) -> bool;
    /// Err: Windows refused
    fn turn(&self, on: bool) -> Result<()>;
}

struct StartupTask;

impl Way for StartupTask {
    fn is_on(&self) -> bool {
        packaged::is_enabled()
    }

    fn turn(&self, on: bool) -> Result<()> {
        packaged::set_enabled(on).map(drop)
    }
}

/// The Run key entry of the regular build
struct RunKey(AutoLaunch);

impl Way for RunKey {
    fn is_on(&self) -> bool {
        self.0.is_enabled().unwrap_or(false)
    }

    fn turn(&self, on: bool) -> Result<()> {
        if on { self.0.enable() } else { self.0.disable() }.map_err(|e| Error::other(e.to_string()))
    }
}

/// How this process starts at sign-in and whether it runs from a package: decided once at the start from Windows'
/// answer, the same for the switch, the tray and the updater
pub struct Autostart {
    way: Option<Box<dyn Way>>,
    package: PackageAnswer,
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
fn way_for(answer: PackageAnswer, run_key: impl FnOnce() -> Option<AutoLaunch>) -> Option<Box<dyn Way>> {
    if starts_by_task(answer) { Some(Box::new(StartupTask)) } else { run_key().map(|key| Box::new(RunKey(key)) as Box<dyn Way>) }
}

/// Err: what failed, counted by the caller once the statistics are set up
pub fn setup<R: Runtime>(app: &AppHandle<R>) -> Result<()> {
    let exe = std::env::current_exe().map(|p| p.display().to_string()).unwrap_or_default();
    let name = &app.package_info().name;
    let package = packaged::answer();
    let way = way_for(package, || launcher(name, &exe));
    let release = crate::updater::release_build(&app.config().identifier, cfg!(debug_assertions));
    let settled = match &way {
        Some(way) => {
            let run_key = (way.as_ref() as &dyn std::any::Any).is::<RunKey>();
            if repoints(release, run_key, || way.is_on(), run_key::registered(name).as_deref(), &exe) { way.turn(true) } else { Ok(()) }
        }
        None => Err(Error::other(format!("no launcher for {exe}"))),
    };
    app.manage(Autostart { way, package });
    settled
}

/// The released app with autostart on in the Run key takes over an entry that starts another copy. Other builds share
/// its name there and leave the entry alone until their own switch is used
fn repoints(release: bool, run_key: bool, on: impl FnOnce() -> bool, registered: Option<&str>, exe: &str) -> bool {
    release && run_key && on() && starts_another_copy(registered, exe)
}

/// The Run key entry of another copy of the app: the `.exe` install the `.msi` went next to, or the folder before a
/// move. The copy started last turned autostart on for itself
fn starts_another_copy(registered: Option<&str>, exe: &str) -> bool {
    registered.is_some_and(|command| !command.eq_ignore_ascii_case(&format!("\"{exe}\" {HIDDEN_ARG}")))
}

/// Whether autostart is on now
pub fn is_enabled<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Autostart>().and_then(|autostart| autostart.way.as_ref().map(|way| way.is_on())).unwrap_or(false)
}

/// Turns autostart on or off. Returns the state after the attempt:
/// the user can disable autostart in Task Manager, then it can't be turned on.
pub fn set_enabled(app: &AppHandle, enabled: bool) -> bool {
    switched(app, enabled, |e| failed(app, e))
}

fn switched<R: Runtime>(app: &AppHandle<R>, enabled: bool, refused: impl FnOnce(&Error)) -> bool {
    let Some(autostart) = app.try_state::<Autostart>() else { return false };
    let Some(way) = autostart.way.as_deref() else { return false };
    if let Err(e) = way.turn(enabled) {
        refused(&e);
    }
    way.is_on()
}

/// Windows refused to change autostart. Turned off by the person in Task Manager is not a failure
pub(crate) fn failed(app: &AppHandle, e: &Error) {
    crate::failed(app, crate::telemetry::Op::Autostart, "autostart", e);
}

/// The process runs from an MSIX package: the Store's, or one registered by hand. When Windows gave no clear answer,
/// or before it was asked, it counts as packaged: an unpackaged app asks GitHub for updates, which a Store app must
/// never do
pub fn is_packaged<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Autostart>().is_none_or(|autostart| packaged_for_updates(autostart.package))
}

/// Windows said that the process runs from a package, so what its manifest registers is there
pub fn has_manifest<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<Autostart>().is_some_and(|autostart| starts_by_task(autostart.package))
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

#[cfg(windows)]
mod run_key {
    /// The command the Run key of the current user starts at sign-in under `name`
    pub fn registered(name: &str) -> Option<String> {
        windows_registry::CURRENT_USER.open(r"Software\Microsoft\Windows\CurrentVersion\Run").and_then(|key| key.get_string(name)).ok()
    }
}

#[cfg(not(windows))]
mod run_key {
    pub fn registered(_name: &str) -> Option<String> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};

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
    fn a_test_process_is_not_packaged() {
        assert_eq!(packaged::answer(), Some(false));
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

    fn way(answer: PackageAnswer, run_key: bool) -> Option<&'static str> {
        let entry = || launcher("Calm Calendar", r"C:\Apps\calm-calendar.exe").filter(|_| run_key);
        way_for(answer, entry).map(|way| {
            let way: &dyn std::any::Any = way.as_ref();
            if way.is::<StartupTask>() { "startup task" } else if way.is::<RunKey>() { "run key" } else { "other" }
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

    #[test]
    fn a_run_key_entry_that_starts_another_copy_of_the_app_is_pointed_at_this_one() {
        let exe = r"C:\Program Files\Calm Calendar\calm-calendar.exe";
        assert!(starts_another_copy(Some(r#""C:\Users\me\AppData\Local\Calm Calendar\calm-calendar.exe" --hidden"#), exe));
        assert!(starts_another_copy(Some(r#""C:\Program Files\Calm Calendar\calm-calendar.exe""#), exe));
        assert!(!starts_another_copy(Some(r#""C:\Program Files\Calm Calendar\calm-calendar.exe" --hidden"#), exe));
        assert!(!starts_another_copy(Some(r#""c:\program files\calm calendar\CALM-CALENDAR.EXE" --hidden"#), exe));
        assert!(!starts_another_copy(None, exe));
    }

    #[test]
    fn only_an_installed_release_with_autostart_on_takes_the_run_key_entry_of_another_copy() {
        let exe = r"C:\Program Files\Calm Calendar\calm-calendar.exe";
        let other = Some(r#""C:\Users\me\AppData\Local\Calm Calendar\calm-calendar.exe" --hidden"#);
        assert!(repoints(true, true, || true, other, exe));
        assert!(!repoints(false, true, || true, other, exe), "a development, test or acceptance build");
        assert!(!repoints(true, false, || true, other, exe), "the Store package starts by its StartupTask");
        assert!(!repoints(true, true, || false, other, exe), "turned off, also in Task Manager");
        assert!(!repoints(true, true, || true, Some(&format!("\"{exe}\" {HIDDEN_ARG}")), exe));
    }

    #[test]
    fn the_start_keeps_the_way_it_chose() {
        let app = tauri::test::mock_app();
        assert!(setup(app.handle()).is_ok());
        assert!(app.handle().try_state::<Autostart>().is_some_and(|autostart| autostart.way.is_some()));
    }

    /// Read from the source: running a build that would take the entry over would rewrite the entry of this computer
    #[test]
    fn the_start_takes_the_run_key_entry_over_only_in_the_released_app() {
        let source = include_str!("autostart.rs").replace("\r\n", "\n");
        let setup = &source[source.find("pub fn setup<R: Runtime>(").unwrap()..];
        let setup = &setup[..setup.find("\n}\n").unwrap()];
        assert!(setup.contains("let release = crate::updater::release_build(&app.config().identifier, cfg!(debug_assertions));"));
        assert!(setup.contains("if repoints(release, run_key, "));
    }

    /// A Run key entry written for a test, removed with what auto-launch writes next to it for Task Manager
    #[cfg(windows)]
    struct TestEntry(String, AutoLaunch);

    #[cfg(windows)]
    impl Drop for TestEntry {
        fn drop(&mut self) {
            let _ = self.1.disable();
            let _ = windows_registry::CURRENT_USER
                .options()
                .write()
                .open(r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run")
                .and_then(|key| key.remove_value(&self.0));
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_entry_this_copy_writes_is_the_one_it_takes_for_its_own() {
        let name = format!("Calm Calendar autostart test {}", std::process::id());
        let exe_nowhere = r"C:\Program Files\Calm Calendar autostart test\calm-calendar.exe";
        let entry = TestEntry(name.clone(), launcher(&name, exe_nowhere).unwrap());
        entry.1.enable().unwrap();
        let written = run_key::registered(&name);
        assert!(written.is_some());
        assert!(!starts_another_copy(written.as_deref(), exe_nowhere));
        assert!(starts_another_copy(written.as_deref(), r"C:\Users\me\AppData\Local\Calm Calendar\calm-calendar.exe"));
    }

    /// Autostart that records what it was asked; refuses: Windows says no to every change
    struct Fake {
        on: AtomicBool,
        refuses: bool,
    }

    impl Way for Fake {
        fn is_on(&self) -> bool {
            self.on.load(Ordering::SeqCst)
        }

        fn turn(&self, on: bool) -> Result<()> {
            if self.refuses {
                return Err(Error::other("refused".into()));
            }
            self.on.store(on, Ordering::SeqCst);
            Ok(())
        }
    }

    fn app_with(way: Option<Fake>, package: PackageAnswer) -> tauri::App<tauri::test::MockRuntime> {
        let app = tauri::test::mock_app();
        app.manage(Autostart { way: way.map(|way| Box::new(way) as Box<dyn Way>), package });
        app
    }

    fn fake(on: bool, refuses: bool) -> Fake {
        Fake { on: AtomicBool::new(on), refuses }
    }

    #[test]
    fn the_switch_reads_and_changes_autostart_the_way_chosen_at_the_start() {
        let app = app_with(Some(fake(false, false)), Some(false));
        assert!(!is_enabled(app.handle()));
        assert!(switched(app.handle(), true, |e| panic!("{e}")));
        assert!(is_enabled(app.handle()));
        assert!(!switched(app.handle(), false, |e| panic!("{e}")));
        assert!(!is_enabled(app.handle()));
    }

    #[test]
    fn a_change_windows_refuses_is_reported_and_the_switch_shows_what_is_still_on() {
        let app = app_with(Some(fake(true, true)), Some(true));
        let mut refused = None;
        assert!(switched(app.handle(), false, |e| refused = Some(e.to_string())));
        assert_eq!(refused.as_deref(), Some("refused"));
    }

    #[test]
    fn without_a_way_to_start_at_sign_in_autostart_is_off_and_stays_off() {
        let app = app_with(None, Some(false));
        assert!(!is_enabled(app.handle()));
        assert!(!switched(app.handle(), true, |e| panic!("{e}")));
        assert!(!is_enabled(tauri::test::mock_app().handle()));
    }

    #[test]
    fn the_updater_takes_the_answer_about_a_package_autostart_was_chosen_by() {
        assert!(is_packaged(app_with(None, Some(true)).handle()));
        assert!(!is_packaged(app_with(None, Some(false)).handle()));
        assert!(is_packaged(app_with(None, None).handle()));
        assert!(is_packaged(tauri::test::mock_app().handle()));
    }

    #[test]
    fn the_manifest_counts_only_when_windows_said_there_is_a_package() {
        assert!(has_manifest(app_with(None, Some(true)).handle()));
        for app in [app_with(None, Some(false)), app_with(None, None), tauri::test::mock_app()] {
            assert!(!has_manifest(app.handle()));
        }
    }
}
