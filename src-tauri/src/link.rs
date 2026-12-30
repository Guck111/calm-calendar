//! The link of a notification: `calmcalendar:open?day=2026-12-31` opens the calendar on that day.
//!
//! A click in the notification center does not reach the running app: Windows needs something registered in advance, and
//! a link is the smallest such thing. Windows starts the app with the link as its argument, and that start hands it over
//! to the running app (single-instance), or opens the calendar itself.
//!
//! Any program and any web page can open the link too, so nothing in it is trusted: only a day in the exact form is
//! taken, and a start with a link has no other arguments, whatever came with it.

use crate::desktop::{MainWindow, show_main};
use tauri::{AppHandle, Runtime};
use tauri_plugin_log::TimezoneStrategy;

/// The installers register the first one, the package the second: with both on a computer, Windows would ask each time
/// which app opens a shared one
const INSTALLED: &str = "calmcalendar";
const PACKAGED: &str = "calmcalendar-store";
const SCHEMES: [&str; 2] = [INSTALLED, PACKAGED];
const OPEN_DAY: &str = ":open?day=";

/// What a start of the app was asked for
#[derive(Debug, PartialEq)]
pub struct Launch {
    pub args: Vec<String>,
    /// the day the link of a notification opens
    pub day: Option<String>,
}

pub fn read(args: impl IntoIterator<Item = String>) -> Launch {
    let mut args: Vec<String> = args.into_iter().collect();
    if !args.iter().skip(1).any(|arg| is_link(arg)) {
        return Launch { args, day: None };
    }
    let day = match &args[1..] {
        [link] => day_of(link),
        _ => None,
    };
    args.truncate(1);
    Launch { args, day }
}

/// This process. A link may hold what is no Unicode, which `std::env::args` would end the app for
pub fn launch() -> Launch {
    read(std::env::args_os().map(|arg| arg.to_string_lossy().into_owned()))
}

/// Windows takes the name of a link in any case, so one written another way is a link too, though not one of ours
fn is_link(arg: &str) -> bool {
    arg.split_once(':').is_some_and(|(scheme, _)| SCHEMES.iter().any(|ours| ours.eq_ignore_ascii_case(scheme)))
}

fn day_of(link: &str) -> Option<String> {
    let day = SCHEMES.iter().find_map(|scheme| link.strip_prefix(scheme)?.strip_prefix(OPEN_DAY))?;
    is_day(day).then(|| day.to_owned())
}

/// A date of this century as the interface writes it, "2026-12-31"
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

/// The link for a notification about this day, without one about today. None: Windows would not bring it to this run of
/// the app, and only a click on the pop-up can be heard, as `toast::show` does without a link
pub fn to<R: Runtime>(app: &AppHandle<R>, day: Option<&str>) -> Option<String> {
    let scheme = if crate::autostart::has_manifest(app) { PACKAGED } else { INSTALLED };
    if !windows_side::reaches_this_run(scheme) {
        return None;
    }
    let today = TimezoneStrategy::UseLocal.get_now().date();
    Some(link(scheme, day, today))
}

fn link(scheme: &str, day: Option<&str>, today: time::Date) -> String {
    match day.filter(|day| is_day(day)) {
        Some(day) => format!("{scheme}{OPEN_DAY}{day}"),
        None => format!("{scheme}{OPEN_DAY}{:04}-{:02}-{:02}", today.year(), u8::from(today.month()), today.day()),
    }
}

/// A start of the app was handed over to this run, or this run was started by a link
pub fn opened(app: &impl MainWindow, day: Option<String>) {
    if day.is_some() {
        crate::telemetry::record(app, crate::telemetry::Fact::NotificationOpened);
    }
    show_main(app, day);
}

/// The installed release makes itself the app that opens the link, instead of another copy too. The package has it in
/// its manifest; other builds leave the link alone
pub fn register<R: Runtime>(app: &AppHandle<R>) {
    let release = crate::updater::release_build(&app.config().identifier, cfg!(debug_assertions));
    if !release || crate::autostart::is_packaged(app) {
        return;
    }
    if let Err(e) = windows_side::register(INSTALLED) {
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

    fn is_ours(scheme: &str) -> bool {
        let registered = CURRENT_USER.open(format!(r"Software\Classes\{scheme}\shell\open\command")).and_then(|key| key.get_string(""));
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
        (scheme == super::PACKAGED || is_ours(scheme)) && !has_more_rights_than_the_taskbar()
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
mod tests {
    use super::*;
    use proptest::prelude::*;

    const EXE: &str = r"C:\Calm\calm-calendar.exe";

    fn started_with(args: &[&str]) -> Launch {
        read(std::iter::once(EXE).chain(args.iter().copied()).map(str::to_owned))
    }

    fn launch_of(args: &[&str], day: Option<&str>) -> Launch {
        Launch { args: args.iter().map(|arg| (*arg).to_owned()).collect(), day: day.map(str::to_owned) }
    }

    #[test]
    fn a_link_with_a_day_opens_that_day() {
        for link in ["calmcalendar:open?day=2026-12-31", "calmcalendar-store:open?day=2026-12-31"] {
            assert_eq!(started_with(&[link]), launch_of(&[EXE], Some("2026-12-31")), "{link}");
        }
        assert_eq!(started_with(&["calmcalendar:open?day=2028-02-29"]).day.as_deref(), Some("2028-02-29"));
    }

    #[test]
    fn a_link_with_anything_else_is_a_start_without_arguments() {
        let long = format!("calmcalendar:open?day=2026-12-31{}", "0".repeat(100_000));
        for link in [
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
            // no such day
            "calmcalendar:open?day=2026-02-29",
            "calmcalendar:open?day=2026-13-01",
            "calmcalendar:open?day=2026-00-10",
            "calmcalendar:open?day=2026-12-00",
            "calmcalendar:open?day=0000-00-00",
            "calmcalendar:open?day=1999-12-31",
            "calmcalendar:open?day=9999-12-31",
            // another form
            "calmcalendar:open?day=2026-1-1",
            "calmcalendar:open?day=20261231",
            "calmcalendar:open?day=31-12-2026",
            "calmcalendar:open?day=2026/12/31",
            "calmcalendar:open?day=20+6-12-31",
            "calmcalendar:open?day=2026-+1-31",
            // digits of other alphabets, in ten bytes too
            "calmcalendar:open?day=20٢٦-2-3",
            "calmcalendar:open?day=20٢٦-12-31",
            "calmcalendar:open?day=２０２６-12-31",
            // encoded
            "calmcalendar:open?day=2026%2D12%2D31",
            "calmcalendar:open%3Fday=2026-12-31",
            "CalmCalendar:open?day=2026-12-31",
            "calmcalendar:open?DAY=2026-12-31",
            long.as_str(),
        ] {
            assert_eq!(started_with(&[link]), launch_of(&[EXE], None), "{}", &link[..link.len().min(60)]);
        }
    }

    /// Windows puts the link between quotes, and a quote inside of it begins arguments of its own
    #[test]
    fn arguments_that_came_with_a_link_are_dropped_with_its_day() {
        let day = "calmcalendar:open?day=2026-12-31";
        for args in [
            [day, "--hidden"],
            ["--hidden", day],
            ["calmcalendar:", "--update-not-installed=9.9.9:1602"],
            ["CALMCALENDAR:x", "--in-tray"],
            [day, day],
            [day, ""],
        ] {
            assert_eq!(started_with(&args), launch_of(&[EXE], None), "{args:?}");
        }
    }

    #[test]
    fn a_start_without_a_link_keeps_its_arguments() {
        for args in [&[][..], &["--hidden"], &["--hidden", "--update-not-installed=0.20.0:1602"], &["calmcalendar"], &["https://calmcalendar.co.uk/"]] {
            assert_eq!(started_with(args), launch_of(&[&[EXE], args].concat(), None), "{args:?}");
        }
        assert_eq!(read([]), launch_of(&[], None));
        // the path of the app is not an argument, however it is named
        assert_eq!(read(["calmcalendar:x".to_owned(), "--hidden".to_owned()]).args.len(), 2);
    }

    proptest! {
        #[test]
        fn whatever_a_link_holds_only_a_day_of_the_calendar_comes_out(rest in ".{0,40}", more in proptest::collection::vec(".{0,20}", 0..3)) {
            let mut args = vec![format!("calmcalendar:{rest}")];
            args.extend(more);
            let launch = read(std::iter::once(EXE.to_owned()).chain(args));
            prop_assert_eq!(launch.args, [EXE]);
            if let Some(day) = launch.day {
                prop_assert_eq!(rest, format!("open?day={day}"));
                prop_assert!(is_in_calendar(&day).is_some());
            }
        }

        #[test]
        fn the_link_made_for_a_day_opens_that_day(year in 2000..=2099i32, day_of_year in 1..=365u16, packaged: bool) {
            let date = time::Date::from_ordinal_date(year, day_of_year).unwrap();
            let day = format!("{:04}-{:02}-{:02}", date.year(), u8::from(date.month()), date.day());
            let scheme = if packaged { PACKAGED } else { INSTALLED };
            let other = time::macros::date!(2026 - 01 - 02);
            prop_assert_eq!(started_with(&[&link(scheme, Some(&day), other)]).day, Some(day.clone()));
            prop_assert_eq!(started_with(&[&link(scheme, None, date)]).day, Some(day));
        }
    }

    #[test]
    fn a_day_the_interface_wrote_wrong_does_not_get_into_the_link() {
        let today = time::macros::date!(2026 - 01 - 02);
        assert_eq!(link(INSTALLED, Some("2026-12-31\" x=\""), today), "calmcalendar:open?day=2026-01-02");
    }

    #[test]
    fn the_package_and_the_uninstallers_name_the_same_links() {
        let manifest = include_str!("../msix/AppxManifest.xml");
        assert!(manifest.contains(&format!("<uap3:Protocol Name=\"{PACKAGED}\" Parameters=\"&quot;%1&quot;\" />")));
        assert!(include_str!("../nsis/hooks.nsh").contains(&format!(r#"HKCU "Software\Classes\{INSTALLED}""#)));
        assert!(include_str!("../wix/install-dir.wxs").contains(&format!(r#"Key="Software\Classes\{INSTALLED}""#)));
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
    fn the_registered_link_starts_this_copy_of_the_app_and_is_taken_from_another_one() {
        let test = TestLink(format!("calmcalendar-test-{}", std::process::id()));
        let classes = format!(r"Software\Classes\{}", test.0);
        assert!(!windows_side::reaches_this_run(&test.0));
        let command = windows_registry::CURRENT_USER.create(format!(r"{classes}\shell\open\command")).unwrap();
        command.set_string("", "\"C:\\Elsewhere\\calm-calendar.exe\" \"%1\"").unwrap();
        assert!(!windows_side::reaches_this_run(&test.0));

        windows_side::register(&test.0).unwrap();
        let exe = std::env::current_exe().unwrap();
        assert_eq!(command.get_string("").unwrap(), format!("\"{}\" \"%1\"", exe.display()));
        assert_eq!(windows_side::reaches_this_run(&test.0), !windows_side::has_more_rights_than_the_taskbar());
        assert_eq!(windows_side::reaches_this_run(PACKAGED), !windows_side::has_more_rights_than_the_taskbar());
        assert_eq!(windows_registry::CURRENT_USER.open(&classes).unwrap().get_string("URL Protocol").unwrap(), "");
    }
}
