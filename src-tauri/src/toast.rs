//! Windows notification of a reminder. The Tauri notification plugin can't do buttons that open a link
//! or turn the notification sound off, so we build the notification ourselves. A "Join" button with
//! activationType="protocol" opens the link via Windows: it works from the Notification Center too,
//! and when the app is already closed. A click on the notification itself opens a link of our own the same way (link.rs).

use std::collections::VecDeque;
use std::sync::Mutex;
use windows::core::{HSTRING, Interface, Ref};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

const OPEN: &str = "open";

const KEPT: usize = 32;
static SHOWN: Mutex<VecDeque<ToastNotification>> = Mutex::new(VecDeque::new());

/// A borrowed AppUserModelID for running from target\debug and target\release: an uninstalled build has none of its own.
/// The notification plugin does the same.
const POWERSHELL_APP_ID: &str = r"{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\WindowsPowerShell\v1.0\powershell.exe";

fn escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

/// A button of the notification: its label and the link it opens
pub type Action<'a> = (&'a str, &'a str);

/// Notification XML: title, text, a button that opens the link. silent — Windows plays no sound with it:
/// the sound is off in the settings or the app plays its own. link — what a click on the notification itself opens;
/// without it the running app hears the click, but only one on the pop-up
pub fn xml(title: &str, body: &str, action: Option<Action>, silent: bool, link: Option<&str>) -> String {
    let click = match link {
        Some(link) => format!("activationType=\"protocol\" launch=\"{}\"", escape(link)),
        None => format!("launch=\"{OPEN}\""),
    };
    let actions = action
        .map(|(button, url)| {
            format!(
                "<actions><action content=\"{}\" activationType=\"protocol\" arguments=\"{}\"/></actions>",
                escape(button),
                escape(url)
            )
        })
        .unwrap_or_default();
    let audio = if silent { "<audio silent=\"true\"/>" } else { "" };
    format!(
        "<toast {click}><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{actions}{audio}</toast>",
        escape(title),
        escape(body)
    )
}

fn opened(arguments: &str) -> bool {
    arguments == OPEN
}

/// A click on the notification: on_open only when the notification itself was clicked, not a button
fn on_activated(arguments: windows::core::Result<String>, on_open: &impl Fn()) -> windows::core::Result<()> {
    if opened(&arguments?) {
        on_open();
    }
    Ok(())
}

fn arguments(args: Ref<windows::core::IInspectable>) -> windows::core::Result<String> {
    Ok(args.ok()?.cast::<ToastActivatedEventArgs>()?.Arguments()?.to_string_lossy())
}

fn keep<T>(kept: &Mutex<VecDeque<T>>, toast: T) {
    if let Ok(mut shown) = kept.lock() {
        shown.push_back(toast);
        if shown.len() > KEPT {
            shown.pop_front();
        }
    }
}

/// The same AppUserModelID as the notification plugin: in the installed app — identifier
fn app_id(identifier: &str) -> String {
    let exe_dir = tauri::utils::platform::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.display().to_string()));
    app_id_for(identifier, exe_dir.as_deref())
}

fn app_id_for(identifier: &str, exe_dir: Option<&str>) -> String {
    let dev = exe_dir.is_some_and(|dir| dir.ends_with(r"\target\debug") || dir.ends_with(r"\target\release"));
    if dev { POWERSHELL_APP_ID.to_owned() } else { identifier.to_owned() }
}

pub fn show(
    identifier: &str,
    title: &str,
    body: &str,
    action: Option<Action>,
    silent: bool,
    link: Option<String>,
    on_open: impl Fn() + Send + Sync + 'static,
) -> windows::core::Result<()> {
    show_as(&app_id(identifier), title, body, action, silent, link, on_open)
}

fn show_as(
    app_id: &str,
    title: &str,
    body: &str,
    action: Option<Action>,
    silent: bool,
    link: Option<String>,
    on_open: impl Fn() + Send + Sync + 'static,
) -> windows::core::Result<()> {
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml(title, body, action, silent, link.as_deref())))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    toast.Activated(&TypedEventHandler::new(move |_, args| on_activated(arguments(args), &on_open)))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)?;
    keep(&SHOWN, toast);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_text_and_link() {
        let x = xml("Q&A <team>", "In 5 min", Some(("Join", "https://zoom.us/j/1?pwd=a&b=\"c\"")), false, None);
        assert!(x.contains("<text>Q&amp;A &lt;team&gt;</text>"));
        assert!(x.contains("arguments=\"https://zoom.us/j/1?pwd=a&amp;b=&quot;c&quot;\""));
        assert!(x.contains("activationType=\"protocol\""));
    }

    #[test]
    fn a_notification_without_a_link_has_no_button_and_a_silent_one_tells_windows_so() {
        let plain = xml("Dentist", "In 10 min", None, false, None);
        assert_eq!(
            plain,
            "<toast launch=\"open\"><visual><binding template=\"ToastGeneric\"><text>Dentist</text><text>In 10 min</text></binding></visual></toast>"
        );
        let silent = xml("Dentist", "In 10 min", None, true, None);
        assert!(silent.ends_with("</visual><audio silent=\"true\"/></toast>"));
        let both = xml("Call", "Now", Some(("Join <now>", "https://meet.google.com/a")), true, None);
        assert!(both.ends_with(
            "</visual><actions><action content=\"Join &lt;now&gt;\" activationType=\"protocol\" arguments=\"https://meet.google.com/a\"/></actions><audio silent=\"true\"/></toast>"
        ));
        assert!(!xml("Call", "Now", Some(("Join", "https://meet.google.com/a")), false, None).contains("<audio"));
    }

    #[test]
    fn a_click_on_a_notification_with_a_link_opens_the_link_and_join_stays_its_own() {
        let x = xml("Call", "Now", Some(("Join", "https://meet.google.com/a")), false, Some("calmcalendar:open?day=2026-12-31"));
        assert!(x.starts_with("<toast activationType=\"protocol\" launch=\"calmcalendar:open?day=2026-12-31\"><visual>"), "{x}");
        assert!(x.contains("activationType=\"protocol\" arguments=\"https://meet.google.com/a\"/>"));
    }

    #[test]
    fn only_a_click_on_the_notification_itself_opens_the_app() {
        assert!(opened(OPEN));
        assert!(!opened("https://meet.google.com/abc"));
        assert!(!opened(""));
    }

    #[test]
    fn a_click_on_the_notification_itself_calls_its_handler_and_one_on_join_or_without_arguments_does_not() {
        let clicks = std::cell::Cell::new(0);
        let count = || clicks.set(clicks.get() + 1);
        assert!(on_activated(Ok(OPEN.to_owned()), &count).is_ok());
        assert_eq!(clicks.get(), 1);
        assert!(on_activated(Ok("https://meet.google.com/abc".to_owned()), &count).is_ok());
        assert!(on_activated(arguments(Ref::<windows::core::IInspectable>::default()), &count).is_err());
        assert_eq!(clicks.get(), 1);
    }

    #[test]
    fn a_click_without_toast_arguments_is_not_read_as_any_argument() {
        assert!(arguments(Ref::<windows::core::IInspectable>::default()).is_err());
        let not_a_click: windows::core::IInspectable = XmlDocument::new().unwrap().cast().unwrap();
        assert!(arguments(Ref::<windows::core::IInspectable>::from(&not_a_click)).is_err());
    }

    #[test]
    fn keeps_the_last_notifications_shown_and_lets_older_ones_go() {
        let shown = Mutex::new(VecDeque::new());
        for toast in 1..=KEPT + 2 {
            keep(&shown, toast);
        }
        let kept: Vec<usize> = shown.into_inner().unwrap().into();
        assert_eq!(kept, (3..=KEPT + 2).collect::<Vec<_>>());
    }

    #[test]
    fn a_notification_shown_is_kept_so_that_its_click_is_heard() {
        let app_id = HSTRING::from("calm-calendar-tests");
        let before = SHOWN.lock().unwrap().len();
        let shown = show_as(&app_id.to_string_lossy(), "Calm Calendar: test", "Never shown", None, true, None, || {});
        let _ = ToastNotificationManager::History().and_then(|history| history.ClearWithId(&app_id));
        assert_eq!(SHOWN.lock().unwrap().len() > before, shown.is_ok(), "{shown:?}");
    }

    #[test]
    fn escapes_every_xml_special_character() {
        assert_eq!(escape(r#"&<>"'"#), "&amp;&lt;&gt;&quot;&apos;");
    }

    #[test]
    fn uninstalled_build_borrows_the_powershell_app_id() {
        let id = "com.arseni.calmcalendar";
        assert_eq!(app_id_for(id, Some(r"C:\repo\src-tauri\target\debug")), POWERSHELL_APP_ID);
        assert_eq!(app_id_for(id, Some(r"C:\repo\src-tauri\target\release")), POWERSHELL_APP_ID);
        assert_eq!(app_id_for(id, Some(r"C:\Program Files\WindowsApps\Calm")), id);
        assert_eq!(app_id_for(id, None), id);
    }

    /// Shows a real notification: `cargo test toast::tests::shows -- --ignored`
    #[test]
    #[ignore]
    fn shows() {
        show(
            "com.arseni.calmcalendar",
            "Calm Calendar: test",
            "Starting now · Join opens calmcalendar.co.uk",
            Some(("Join", "https://calmcalendar.co.uk/")),
            false,
            None,
            || {},
        )
        .unwrap();
    }

    #[test]
    #[ignore]
    fn hears_a_click() {
        let (clicked, heard) = std::sync::mpsc::channel();
        show_as(POWERSHELL_APP_ID, "Calm Calendar: click me", "Not on Join", Some(("Join", "https://calmcalendar.co.uk/")), true, None, move || {
            let _ = clicked.send(());
        })
        .unwrap();
        heard.recv_timeout(std::time::Duration::from_secs(60)).expect("a click on the notification");
    }
}
