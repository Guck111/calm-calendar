//! Windows notification of a reminder. The Tauri notification plugin can't do buttons that open a link
//! or turn the notification sound off, so we build the notification ourselves. A "Join" button with
//! activationType="protocol" opens the link via Windows: it works from the Notification Center too,
//! and when the app is already closed. A click on the notification itself is heard while the app runs: it opens the
//! main window.

use std::collections::VecDeque;
use std::sync::Mutex;
use windows::core::{HSTRING, Interface, Ref};
use windows::Data::Xml::Dom::XmlDocument;
use windows::Foundation::TypedEventHandler;
use windows::UI::Notifications::{ToastActivatedEventArgs, ToastNotification, ToastNotificationManager};

/// What a click on the notification itself hands back: its launch argument
const OPEN: &str = "open";

/// The notifications shown last, kept so that a click on one still waiting in the Notification Center is heard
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
/// the sound is off in the settings or the app plays its own
pub fn xml(title: &str, body: &str, action: Option<Action>, silent: bool) -> String {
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
        "<toast launch=\"{OPEN}\"><visual><binding template=\"ToastGeneric\"><text>{}</text><text>{}</text></binding></visual>{actions}{audio}</toast>",
        escape(title),
        escape(body)
    )
}

/// The click was on the notification itself, not on its button
fn opened(arguments: &str) -> bool {
    arguments == OPEN
}

fn arguments(args: Ref<windows::core::IInspectable>) -> windows::core::Result<String> {
    Ok(args.ok()?.cast::<ToastActivatedEventArgs>()?.Arguments()?.to_string())
}

fn keep(toast: ToastNotification) {
    if let Ok(mut shown) = SHOWN.lock() {
        shown.push_back(toast);
        while shown.len() > KEPT {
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

/// on_open: called when the notification itself is clicked while the app runs
pub fn show(
    identifier: &str,
    title: &str,
    body: &str,
    action: Option<Action>,
    silent: bool,
    on_open: impl Fn() + Send + 'static,
) -> windows::core::Result<()> {
    show_as(&app_id(identifier), title, body, action, silent, on_open)
}

fn show_as(
    app_id: &str,
    title: &str,
    body: &str,
    action: Option<Action>,
    silent: bool,
    on_open: impl Fn() + Send + 'static,
) -> windows::core::Result<()> {
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml(title, body, action, silent)))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    toast.Activated(&TypedEventHandler::new(move |_, args| {
        if opened(&arguments(args)?) {
            on_open();
        }
        Ok(())
    }))?;
    ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(app_id))?.Show(&toast)?;
    keep(toast);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_text_and_link() {
        let x = xml("Q&A <team>", "In 5 min", Some(("Join", "https://zoom.us/j/1?pwd=a&b=\"c\"")), false);
        assert!(x.contains("<text>Q&amp;A &lt;team&gt;</text>"));
        assert!(x.contains("arguments=\"https://zoom.us/j/1?pwd=a&amp;b=&quot;c&quot;\""));
        assert!(x.contains("activationType=\"protocol\""));
    }

    #[test]
    fn a_notification_without_a_link_has_no_button_and_a_silent_one_tells_windows_so() {
        let plain = xml("Dentist", "In 10 min", None, false);
        assert_eq!(
            plain,
            "<toast launch=\"open\"><visual><binding template=\"ToastGeneric\"><text>Dentist</text><text>In 10 min</text></binding></visual></toast>"
        );
        let silent = xml("Dentist", "In 10 min", None, true);
        assert!(silent.ends_with("</visual><audio silent=\"true\"/></toast>"));
        let both = xml("Call", "Now", Some(("Join <now>", "https://meet.google.com/a")), true);
        assert!(both.ends_with(
            "</visual><actions><action content=\"Join &lt;now&gt;\" activationType=\"protocol\" arguments=\"https://meet.google.com/a\"/></actions><audio silent=\"true\"/></toast>"
        ));
        assert!(!xml("Call", "Now", Some(("Join", "https://meet.google.com/a")), false).contains("<audio"));
    }

    #[test]
    fn only_a_click_on_the_notification_itself_opens_the_app() {
        assert!(opened(OPEN));
        // the Join button opens its link through Windows and never says so; should it, it is not a click on the body
        assert!(!opened("https://meet.google.com/abc"));
        assert!(!opened(""));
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
            || {},
        )
        .unwrap();
    }

    /// Shows a real notification and waits a minute for a click on it: `cargo test toast::tests::hears_a_click -- --ignored`
    #[test]
    #[ignore]
    fn hears_a_click() {
        let (clicked, heard) = std::sync::mpsc::channel();
        // a test runs from target\debug\deps, which Windows knows under no app id of its own
        show_as(POWERSHELL_APP_ID, "Calm Calendar: click me", "Not on Join", Some(("Join", "https://calmcalendar.co.uk/")), true, move || {
            let _ = clicked.send(());
        })
        .unwrap();
        heard.recv_timeout(std::time::Duration::from_secs(60)).expect("a click on the notification");
    }
}
