//! The link of a reminder's notification: `calmcalendar:open?day=2026-12-31` opens the calendar on that day.
//!
//! A click in the notification center does not reach the running app: Windows needs something registered in advance, and
//! a link is the smallest such thing. Windows starts the app with the link as its argument, and that start hands it over
//! to the running app (single-instance), or opens the calendar itself.
//!
//! Any program and any web page can open the link too, so nothing in it is trusted: a day in the exact form, alone, opens
//! the calendar, and a start with any other link ends at once. With the right one the app runs as if it had no arguments.

use crate::desktop::{MainWindow, show_main};
use tauri::utils::{config::BundleType, platform::bundle_type};
use tauri::{AppHandle, Env, Runtime};

/// Each way of installing the app has a link of its own: with several on a computer, none takes or removes the link of
/// another, and Windows does not ask which one to open. The uninstallers and the manifest name them too
const EXE: &str = "calmcalendar";
const MSI: &str = "calmcalendar-msi";
const PACKAGE: &str = "calmcalendar-store";
const SCHEMES: [&str; 3] = [EXE, MSI, PACKAGE];
const OPEN_DAY: &str = ":open?day=";

/// A link that is not one of ours, or came with something else
#[derive(Debug, PartialEq)]
pub struct Refused;

/// The day the arguments of a start ask for, None without a link
pub fn asked(args: &[String]) -> Result<Option<String>, Refused> {
    match args {
        [_, rest @ ..] if rest.iter().any(|arg| is_link(arg)) => match rest {
            [link] => day_of(link).map(Some).ok_or(Refused),
            _ => Err(Refused),
        },
        _ => Ok(None),
    }
}

/// What this process was started for. A link may hold what is no Unicode, which `std::env::args` would end the app for
pub fn launch() -> Result<Option<String>, Refused> {
    asked(&std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()).collect::<Vec<_>>())
}

/// What Tauri and its plugins take for the arguments of this process, the updater for the start of the next version too:
/// a day already opened is not opened again
pub fn without_link(mut env: Env, day: Option<&str>) -> Env {
    if day.is_some() {
        env.args_os.truncate(1);
    }
    env
}

/// Windows takes the name of a link in any case, so one written another way is a link too, though not one of ours
fn is_link(arg: &str) -> bool {
    arg.split_once(':').is_some_and(|(scheme, _)| SCHEMES.iter().any(|ours| ours.eq_ignore_ascii_case(scheme)))
}

fn day_of(link: &str) -> Option<String> {
    let day = SCHEMES.iter().find_map(|scheme| link.strip_prefix(scheme)?.strip_prefix(OPEN_DAY))?;
    is_day(day).then(|| day.to_owned())
}

/// A date as the interface writes it, "2026-12-31", of this century: a reminder comes at most weeks before its event
fn is_day(text: &str) -> bool {
    let bytes = text.as_bytes();
    let shaped = bytes.len() == 10
        && bytes.starts_with(b"20")
        && bytes.iter().enumerate().all(|(at, byte)| if at == 4 || at == 7 { *byte == b'-' } else { byte.is_ascii_digit() });
    shaped && is_in_calendar(text).is_some()
}

fn is_in_calendar(text: &str) -> Option<time::Date> {
    let month = time::Month::try_from(text[5..7].parse::<u8>().ok()?).ok()?;
    time::Date::from_calendar_date(text[..4].parse().ok()?, month, text[8..].parse().ok()?).ok()
}

/// The link of this copy of the app; a build that is not installed has none
fn scheme_of(bundle: Option<BundleType>, packaged: bool) -> Option<&'static str> {
    match bundle {
        _ if packaged => Some(PACKAGE),
        Some(BundleType::Nsis) => Some(EXE),
        Some(BundleType::Msi) => Some(MSI),
        _ => None,
    }
}

fn own_scheme<R: Runtime>(app: &AppHandle<R>) -> Option<&'static str> {
    scheme_of(bundle_type(), crate::autostart::has_manifest(app))
}

/// The link for a notification about this day. None: Windows would not bring it to this run of the app, and only a click
/// on the pop-up can be heard (`toast::show`)
pub fn to<R: Runtime>(app: &AppHandle<R>, day: Option<&str>) -> Option<String> {
    let scheme = own_scheme(app).filter(|scheme| windows_side::reaches_this_run(scheme))?;
    link(scheme, day?)
}

fn link(scheme: &str, day: &str) -> Option<String> {
    is_day(day).then(|| format!("{scheme}{OPEN_DAY}{day}"))
}

/// A later start handed its arguments over to this run. With a wrong link nothing happens, `before` neither, and false
pub fn handed_over(app: &impl MainWindow, args: &[String], before: impl FnOnce()) -> bool {
    let Ok(day) = asked(args) else { return false };
    before();
    opened(app, day);
    true
}

/// A day is there only when a notification was clicked, or another program opened the same link
pub fn opened(app: &impl MainWindow, day: Option<String>) {
    if day.is_some() {
        crate::telemetry::record(app, crate::telemetry::Fact::NotificationOpened);
    }
    show_main(app, day);
}

/// The installed app registers its link at each start; the package has it in its manifest
pub fn register<R: Runtime>(app: &AppHandle<R>) {
    let Some(scheme) = own_scheme(app).filter(|scheme| *scheme != PACKAGE) else { return };
    if let Err(e) = windows_side::register(scheme) {
        log::warn!("the link of the notifications was not registered: {e}");
    }
}

#[cfg(windows)]
mod windows_side {
    use windows_registry::CURRENT_USER;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION_TYPE, TOKEN_QUERY, TokenElevationType, TokenElevationTypeFull};
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    fn own_command() -> std::io::Result<String> {
        Ok(format!("\"{}\" \"%1\"", std::env::current_exe()?.display()))
    }

    /// Windows takes the key for a link only with the mark "URL Protocol"
    fn is_ours(scheme: &str) -> bool {
        let registered = CURRENT_USER.open(format!(r"Software\Classes\{scheme}")).and_then(|key| {
            key.get_string("URL Protocol")?;
            key.open(r"shell\open\command")?.get_string("")
        });
        own_command().is_ok_and(|own| registered.is_ok_and(|registered| registered.eq_ignore_ascii_case(&own)))
    }

    /// As Microsoft's "Registering an Application to a URI Scheme" asks
    pub fn register(scheme: &str) -> crate::error::Result<()> {
        if is_ours(scheme) {
            return Ok(());
        }
        let own = own_command()?;
        let write = || -> windows_registry::Result<()> {
            let key = CURRENT_USER.create(format!(r"Software\Classes\{scheme}"))?;
            key.set_string("", "URL:Calm Calendar")?;
            key.set_string("URL Protocol", "")?;
            key.create(r"shell\open\command")?.set_string("", &own)
        };
        write().map_err(|e| crate::error::Error::other(e.to_string()))
    }

    /// Windows starts the app of a link with the rights of the taskbar, and does not let it write to one that a person
    /// started as administrator
    pub fn has_more_rights_than_the_taskbar() -> bool {
        let mut token: HANDLE = std::ptr::null_mut();
        let mut kind: TOKEN_ELEVATION_TYPE = 0;
        let mut size = 0;
        unsafe {
            if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
                return false;
            }
            GetTokenInformation(token, TokenElevationType, (&raw mut kind).cast(), size_of_val(&kind) as u32, &mut size);
            CloseHandle(token);
        }
        kind == TokenElevationTypeFull
    }

    pub fn reaches_this_run(scheme: &str) -> bool {
        (scheme == super::PACKAGE || is_ours(scheme)) && !has_more_rights_than_the_taskbar()
    }
}

#[cfg(not(windows))]
mod windows_side {
    pub fn register(_scheme: &str) -> crate::error::Result<()> {
        Ok(())
    }

    pub fn reaches_this_run(_scheme: &str) -> bool {
        false
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use proptest::prelude::*;

    const APP: &str = r"C:\Calm\calm-calendar.exe";
    const DAY: &str = "calmcalendar:open?day=2026-12-31";

    pub(crate) fn started_with(args: &[&str]) -> Vec<String> {
        std::iter::once(APP).chain(args.iter().copied()).map(str::to_owned).collect()
    }

    /// The arguments of starts that must do nothing
    pub(crate) fn refused() -> Vec<Vec<String>> {
        let long = format!("{DAY}{}", "0".repeat(100_000));
        let links = [
            "calmcalendar:",
            "calmcalendar:open",
            "calmcalendar:open?day=",
            // another action
            "calmcalendar:delete?day=2026-12-31",
            "calmcalendar://open?day=2026-12-31",
            "calmcalendar:open/?day=2026-12-31",
            // more than a day
            "calmcalendar:open?day=2026-12-31&event=1",
            "calmcalendar:open?event=1&day=2026-12-31",
            "calmcalendar:open?day=2026-12-31#x",
            "calmcalendar:open?day=2026-12-31 ",
            "calmcalendar:open?day=2026-12-31\0",
            "calmcalendar:open?day=2026-12-31T10:00",
            // no such day, or none a reminder has
            "calmcalendar:open?day=2026-02-29",
            "calmcalendar:open?day=2026-13-01",
            "calmcalendar:open?day=2026-00-10",
            "calmcalendar:open?day=2026-12-00",
            "calmcalendar:open?day=0000-00-00",
            "calmcalendar:open?day=1999-12-31",
            "calmcalendar:open?day=2100-01-01",
            // another form
            "calmcalendar:open?day=2026-1-1",
            "calmcalendar:open?day=20261231",
            "calmcalendar:open?day=31-12-2026",
            "calmcalendar:open?day=2026/12/31",
            "calmcalendar:open?day=20+6-12-31",
            "calmcalendar:open?day=2026-+1-31",
            // digits of other alphabets, in ten bytes too
            "calmcalendar:open?day=20٢٦-2-3",
            "calmcalendar:open?day=２０２６-12-31",
            // encoded, or in another case
            "calmcalendar:open?day=2026%2D12%2D31",
            "calmcalendar:open%3Fday=2026-12-31",
            "CalmCalendar:open?day=2026-12-31",
            "calmcalendar:open?DAY=2026-12-31",
            "calmcalendar-msi:x",
            "calmcalendar-store:x",
            long.as_str(),
        ];
        // Windows puts the link between quotes, and a quote inside of it begins arguments of its own
        let with_more = [
            [DAY, "--hidden"],
            ["--hidden", DAY],
            ["calmcalendar:", "--update-not-installed=9.9.9:1602"],
            ["CALMCALENDAR:x", "--in-tray"],
            [DAY, DAY],
            [DAY, ""],
        ];
        links.iter().map(|link| started_with(&[link])).chain(with_more.iter().map(|args| started_with(args))).collect()
    }

    #[test]
    fn a_link_with_a_day_opens_that_day() {
        for scheme in SCHEMES {
            assert_eq!(asked(&started_with(&[&format!("{scheme}:open?day=2026-12-31")])), Ok(Some("2026-12-31".into())), "{scheme}");
        }
        assert_eq!(asked(&started_with(&["calmcalendar:open?day=2028-02-29"])), Ok(Some("2028-02-29".into())));
    }

    #[test]
    fn a_link_with_anything_else_or_more_arguments_is_refused() {
        for args in refused() {
            assert_eq!(asked(&args), Err(Refused), "{:.200}", format!("{args:?}"));
        }
    }

    #[test]
    fn a_start_without_a_link_is_an_ordinary_one() {
        for args in [&[][..], &["--hidden"], &["--hidden", "--update-not-installed=0.20.0:1602"], &["calmcalendar"], &["https://calmcalendar.co.uk/"]] {
            assert_eq!(asked(&started_with(args)), Ok(None), "{args:?}");
        }
        assert_eq!(asked(&[]), Ok(None));
        // the path of the app is not an argument, however it is named
        assert_eq!(asked(&["calmcalendar:x".to_owned(), "--hidden".to_owned()]), Ok(None));
    }

    #[test]
    fn the_updater_and_other_plugins_do_not_see_the_link() {
        let env = |args: &[&str]| {
            let mut env = Env::default();
            env.args_os = started_with(args).into_iter().map(Into::into).collect();
            env
        };
        assert_eq!(without_link(env(&[DAY]), Some("2026-12-31")).args_os, [APP]);
        assert_eq!(without_link(env(&["--hidden"]), None).args_os, [APP, "--hidden"]);
    }

    /// As `run` does it. Tauri puts the arguments of the process there later, and the first ones have to stay
    #[test]
    fn tauri_keeps_the_arguments_it_was_given_without_the_link() {
        let mut env = Env::default();
        env.args_os = started_with(&[DAY]).into_iter().map(Into::into).collect();
        let app = tauri::test::mock_builder()
            .manage(without_link(env, Some("2026-12-31")))
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .unwrap();
        assert_eq!(tauri::Manager::env(&app).args_os, [APP]);
    }

    prop_compose! {
        fn dates()(year in 2000..=2099i32, ordinal in 1..=366u16) -> String {
            let date = time::Date::from_ordinal_date(year, ordinal).or_else(|_| time::Date::from_ordinal_date(year, 365)).unwrap();
            date.to_string()
        }
    }

    proptest! {
        #[test]
        fn whatever_a_link_holds_only_a_day_alone_is_taken(rest in ".{0,40}") {
            prop_assert_eq!(asked(&started_with(&[&format!("calmcalendar:{rest}")])), Err(Refused));
        }

        #[test]
        fn the_link_made_for_a_day_opens_that_day_and_nothing_put_into_it_does(
            day in dates(), scheme in proptest::sample::select(&SCHEMES[..]), added in "[ -~]", at in any::<proptest::sample::Index>()
        ) {
            let link = link(scheme, &day).unwrap();
            prop_assert_eq!(asked(&started_with(&[&link])), Ok(Some(day)));
            // after the name of the link: another name is no link of ours
            let at = scheme.len() + 1 + at.index(link.len() - scheme.len());
            prop_assert_eq!(asked(&started_with(&[&format!("{}{added}{}", &link[..at], &link[at..])])), Err(Refused));
        }
    }

    #[test]
    fn a_day_written_wrong_gets_no_link() {
        assert_eq!(link(EXE, "2026-12-31\" x=\""), None);
    }

    #[test]
    fn each_way_of_installing_the_app_has_a_link_of_its_own_and_a_build_that_is_not_installed_has_none() {
        assert_eq!(scheme_of(Some(BundleType::Nsis), false), Some("calmcalendar"));
        assert_eq!(scheme_of(Some(BundleType::Msi), false), Some("calmcalendar-msi"));
        assert_eq!(scheme_of(None, true), Some("calmcalendar-store"));
        assert_eq!(scheme_of(None, false), None);
    }

    #[test]
    fn the_uninstallers_and_the_package_name_the_link_of_their_own_copy() {
        assert!(include_str!("../nsis/hooks.nsh").contains(&format!(r#"DeleteRegKey HKCU "Software\Classes\{EXE}""#)));
        assert!(include_str!("../wix/install-dir.wxs").contains(&format!(r#"Key="Software\Classes\{MSI}""#)));
        let manifest = include_str!("../msix/AppxManifest.xml");
        assert!(manifest.contains(&format!("<uap3:Protocol Name=\"{PACKAGE}\" Parameters=\"&quot;%1&quot;\" />")));
    }

    /// A link registered for a test, removed at its end
    #[cfg(windows)]
    struct TestLink(String);

    #[cfg(windows)]
    impl Drop for TestLink {
        fn drop(&mut self) {
            let _ = windows_registry::CURRENT_USER.remove_tree(format!(r"Software\Classes\{}", self.0));
        }
    }

    #[cfg(windows)]
    #[test]
    fn the_app_registers_its_link_and_mends_a_broken_entry() {
        let test = TestLink(format!("calmcalendar-test-{}", std::process::id()));
        let reached = || windows_side::reaches_this_run(&test.0);
        let reachable = !windows_side::has_more_rights_than_the_taskbar();
        assert!(!reached());
        windows_side::register(&test.0).unwrap();
        assert_eq!(reached(), reachable);

        let key = windows_registry::CURRENT_USER.create(format!(r"Software\Classes\{}", test.0)).unwrap();
        let command = key.create(r"shell\open\command").unwrap();
        assert_eq!(command.get_string("").unwrap(), format!("\"{}\" \"%1\"", std::env::current_exe().unwrap().display()));
        key.remove_value("URL Protocol").unwrap();
        assert!(!reached());
        windows_side::register(&test.0).unwrap();
        assert_eq!(key.get_string("URL Protocol").unwrap(), "");

        command.set_string("", "\"C:\\Gone\\calm-calendar.exe\" \"%1\"").unwrap();
        assert!(!reached());
        windows_side::register(&test.0).unwrap();
        assert_eq!(reached(), reachable);
        assert_eq!(windows_side::reaches_this_run(PACKAGE), reachable);
    }
}
