//! Google OAuth client settings and the list of Google accounts.
//!
//! The client is taken in this order:
//! 1. build-time environment variables CALM_GOOGLE_CLIENT_ID / CALM_GOOGLE_CLIENT_SECRET
//!    (only for release and acceptance profiles);
//! 2. google-client.json file in the app settings folder (for a personal build).
//!
//! A "Desktop app" client secret is not considered secret per Google's documentation;
//! the code exchange is protected by PKCE.

use crate::error::{Error, Result};
use crate::oauth::Feature;
use crate::sound::Sound;
use crate::tray_mark::Palette;
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};

const CLIENT_FILE: &str = "google-client.json";
const LEGACY_ACCOUNT_FILE: &str = "account.json";
const ACCOUNTS_FILE: &str = "accounts.json";
const WIDGET_FILE: &str = "widget.json";
const SETTINGS_FILE: &str = "settings.json";

#[derive(Clone, Serialize, Deserialize)]
pub struct ClientConfig {
    pub client_id: String,
    pub client_secret: String,
}

#[derive(Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum ClientSource {
    Build,
    File,
    None,
}

/// Sign-in before the multi-account version: one email in account.json
#[derive(Default, Deserialize)]
struct LegacyAccount {
    email: Option<String>,
}

/// Google account; the email is also the token key in the password store
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Account {
    pub email: String,
    /// optional Google permissions given at the last sign-in; accounts saved by earlier versions have none
    #[serde(default)]
    pub features: Vec<Feature>,
}

/// Add an account or keep it in place if it already exists (email, case-insensitive).
/// The permissions are those of this sign-in: a new sign-in may give more or fewer
pub fn with_account(mut list: Vec<Account>, email: &str, features: Vec<Feature>) -> Vec<Account> {
    match list.iter_mut().find(|a| a.email.eq_ignore_ascii_case(email)) {
        Some(known) => known.features = features,
        None => list.push(Account { email: email.to_owned(), features }),
    }
    list
}

/// Where the app keeps its settings
pub(crate) trait ConfigHome {
    fn config_home(&self) -> tauri::Result<PathBuf>;
}

impl ConfigHome for AppHandle {
    fn config_home(&self) -> tauri::Result<PathBuf> {
        self.path().app_config_dir()
    }
}

/// A failure here and in write_json tells the line that asked for the file, so the statistics tell the files apart
#[track_caller]
pub(crate) fn config_dir(app: &impl ConfigHome) -> Result<PathBuf> {
    existing_dir(app.config_home())
}

#[track_caller]
fn existing_dir(dir: tauri::Result<PathBuf>) -> Result<PathBuf> {
    let dir = match dir {
        Ok(dir) => dir,
        Err(e) => return Err(Error::other(e.to_string())),
    };
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub(crate) fn read_json<T: DeserializeOwned>(dir: &Path, file: &str) -> Option<T> {
    serde_json::from_str(&std::fs::read_to_string(dir.join(file)).ok()?).ok()
}

/// Written next to the file and renamed over it: a crash or a power cut in the middle leaves the old file whole
#[track_caller]
pub(crate) fn write_json<T: Serialize + ?Sized>(dir: &Path, file: &str, value: &T) -> Result<()> {
    let unfinished = dir.join(format!("{file}.tmp"));
    std::fs::write(&unfinished, serde_json::to_string_pretty(value)?)?;
    std::fs::rename(&unfinished, dir.join(file))?;
    Ok(())
}

fn build_client<R: Runtime>(app: &AppHandle<R>) -> Option<ClientConfig> {
    client_of_build(app, option_env!("CALM_GOOGLE_CLIENT_ID"), option_env!("CALM_GOOGLE_CLIENT_SECRET"))
}

fn client_of_build<R: Runtime>(app: &AppHandle<R>, id: Option<&str>, secret: Option<&str>) -> Option<ClientConfig> {
    client_for_profile(&app.config().identifier, id, secret)
}

pub(crate) fn is_development_profile(identifier: &str) -> bool {
    identifier.ends_with(".dev") || identifier.ends_with(".e2e")
}

fn client_for_profile(identifier: &str, id: Option<&str>, secret: Option<&str>) -> Option<ClientConfig> {
    if is_development_profile(identifier) {
        return None;
    }
    client_from_build(id, secret)
}

fn client_from_build(id: Option<&str>, secret: Option<&str>) -> Option<ClientConfig> {
    match (id, secret) {
        (Some(id), Some(secret)) if !id.is_empty() => Some(ClientConfig {
            client_id: id.to_owned(),
            client_secret: secret.to_owned(),
        }),
        _ => None,
    }
}

/// Accepts both the flat format { client_id, client_secret },
/// and the file downloaded from Google Cloud: { "installed": { ... } }.
fn parse_client(text: &str) -> Option<ClientConfig> {
    #[derive(Deserialize)]
    struct Downloaded {
        installed: ClientConfig,
    }
    serde_json::from_str::<ClientConfig>(text)
        .ok()
        .or_else(|| serde_json::from_str::<Downloaded>(text).ok().map(|d| d.installed))
        .filter(|c| !c.client_id.trim().is_empty())
}

fn file_client(app: &AppHandle) -> Option<ClientConfig> {
    read_client(&config_dir(app).ok()?)
}

fn read_client(dir: &Path) -> Option<ClientConfig> {
    parse_client(&std::fs::read_to_string(dir.join(CLIENT_FILE)).ok()?)
}

pub fn client_source(app: &AppHandle) -> ClientSource {
    if build_client(app).is_some() {
        ClientSource::Build
    } else if file_client(app).is_some() {
        ClientSource::File
    } else {
        ClientSource::None
    }
}

pub fn client(app: &AppHandle) -> Result<ClientConfig> {
    build_client(app)
        .or_else(|| file_client(app))
        .ok_or(Error::NotConfigured)
}

/// Saves the client. Input is either JSON from Google Cloud or an id/secret pair.
pub fn save_client(app: &AppHandle, client_id: &str, client_secret: &str) -> Result<()> {
    let client = client_from_input(client_id, client_secret)?;
    write_json(&config_dir(app)?, CLIENT_FILE, &client)
}

fn client_from_input(client_id: &str, client_secret: &str) -> Result<ClientConfig> {
    let id = client_id.trim();
    let parsed = if id.starts_with('{') {
        parse_client(id).ok_or_else(|| Error::other("Could not read the client JSON".into()))?
    } else {
        ClientConfig {
            client_id: id.to_owned(),
            client_secret: client_secret.trim().to_owned(),
        }
    };
    if !parsed.client_id.ends_with(".apps.googleusercontent.com") {
        return Err(Error::other(
            "The client ID must end with .apps.googleusercontent.com".into(),
        ));
    }
    Ok(parsed)
}

/// Accounts in sign-in order, none without a file. A file that was not read says nothing about the accounts
pub(crate) fn read_accounts(dir: &Path) -> Result<Vec<Account>> {
    match std::fs::read(dir.join(ACCOUNTS_FILE)) {
        Ok(text) => serde_json::from_slice(&text).map_err(|e| Error::unavailable(e.to_string())),
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(vec![]),
        Err(e) => Err(Error::unavailable(e.to_string())),
    }
}

/// There is no list to lose: no file yet (an old version), or a damaged one that no next read would help
pub(crate) fn accounts_start_anew(dir: &Path) -> bool {
    match std::fs::read(dir.join(ACCOUNTS_FILE)) {
        Ok(text) => serde_json::from_slice::<Vec<Account>>(&text).is_err(),
        Err(e) => e.kind() == ErrorKind::NotFound,
    }
}

#[track_caller]
pub(crate) fn write_accounts(dir: &Path, accounts: &[Account]) -> Result<()> {
    match write_json(dir, ACCOUNTS_FILE, accounts) {
        Ok(()) => Ok(()),
        Err(e) => Err(Error::not_saved(e.to_string())),
    }
}

/// email from the old version's account.json. The file is not deleted: version 0.4 needs it if it is run again
pub(crate) fn read_legacy_email(dir: &Path) -> Option<String> {
    read_json::<LegacyAccount>(dir, LEGACY_ACCOUNT_FILE)?.email
}

/// The app has never run on this computer. A file that cannot be read was still written by an earlier run
pub fn is_first_run(app: &AppHandle) -> bool {
    config_dir(app).is_ok_and(|dir| never_ran(&dir))
}

fn never_ran(dir: &Path) -> bool {
    [ACCOUNTS_FILE, LEGACY_ACCOUNT_FILE].iter().all(|file| matches!(dir.join(file).try_exists(), Ok(false)))
}

/// Where the widget sits among the other windows: a normal window, above all of them,
/// or on the desktop behind all of them, waiting there
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WidgetPosition {
    #[default]
    Normal,
    OnTop,
    OnDesktop,
}

/// Widget window settings: whether it's shown and where it sits
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WidgetSettings {
    pub visible: bool,
    pub position: WidgetPosition,
}

impl WidgetSettings {
    /// What the UI changes; whatever isn't passed stays as it was
    pub fn changed(self, visible: Option<bool>, position: Option<WidgetPosition>) -> Self {
        Self { visible: visible.unwrap_or(self.visible), position: position.unwrap_or(self.position) }
    }
}

impl Default for WidgetSettings {
    fn default() -> Self {
        Self { visible: true, position: WidgetPosition::Normal }
    }
}

/// Saved with the old on_top next to the position, so an older version still reads the file;
/// read from either: files from before the position have only on_top
impl Serialize for WidgetSettings {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut saved = serializer.serialize_struct("WidgetSettings", 3)?;
        saved.serialize_field("visible", &self.visible)?;
        saved.serialize_field("position", &self.position)?;
        saved.serialize_field("on_top", &(self.position == WidgetPosition::OnTop))?;
        saved.end()
    }
}

impl<'de> Deserialize<'de> for WidgetSettings {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> std::result::Result<Self, D::Error> {
        #[derive(Deserialize)]
        struct Stored {
            visible: bool,
            position: Option<WidgetPosition>,
            on_top: Option<bool>,
        }
        let stored = Stored::deserialize(deserializer)?;
        let position = stored.position.unwrap_or(if stored.on_top == Some(true) {
            WidgetPosition::OnTop
        } else {
            WidgetPosition::Normal
        });
        Ok(Self { visible: stored.visible, position })
    }
}

pub fn load_widget(app: &AppHandle) -> WidgetSettings {
    config_dir(app).ok().and_then(|d| read_json(&d, WIDGET_FILE)).unwrap_or_default()
}

pub fn save_widget(app: &AppHandle, settings: WidgetSettings) -> Result<()> {
    write_json(&config_dir(app)?, WIDGET_FILE, &settings)
}

/// Prominent reminder: a window on top of all windows a minute before the event starts
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AlertMode {
    #[default]
    Off,
    /// only events with a video meeting
    Calls,
    /// all timed events
    All,
}

/// Shared appearance settings
#[derive(Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub glass: bool,
    /// Older installations shared the calendar switch until the first change.
    pub widget_glass: Option<bool>,
    pub notifications: bool,
    /// don't show the event title and location in the notification (it may be visible on the lock screen)
    pub private_notifications: bool,
    /// UI language ("ru", "en", "es"…); none — the Windows language
    pub language: Option<String>,
    pub alerts: AlertMode,
    /// system-wide Windows hotkey for quick add ("ctrl+alt+space"); None — off
    pub quick_hotkey: Option<String>,
    /// anonymous usage statistics (telemetry/); on until the person turns it off
    pub usage_stats: bool,
    /// what plays with a notification and with the prominent reminder window (sound.rs)
    pub sound: Sound,
    /// name of the user's own sound file, as it was when chosen; its copy lies in the settings folder
    pub custom_sound: Option<String>,
    /// palette of the tray icon; the main window sends it, and it is kept so the icon is right from the start
    pub tray_palette: Palette,
    /// the style draws the main window on its own background, without glass; the main window sends it.
    /// A file without it is from a version before Calm, whose styles all take the glass
    #[serde(default)]
    pub solid_main: bool,
}

/// Hotkeys to choose from in settings; the list is the same as in src/shared/lib/hotkeys.ts
pub const QUICK_HOTKEYS: [&str; 3] = ["ctrl+alt+space", "ctrl+shift+space", "alt+shift+space"];

pub fn valid_hotkey(hotkey: &str) -> bool {
    QUICK_HOTKEYS.contains(&hotkey)
}

/// In which order to try hotkeys at startup: the chosen one first, then the rest of the list.
/// The default hotkey may be taken by another program — then take the first free one
pub fn hotkey_candidates(chosen: &str) -> Vec<&'static str> {
    let first = QUICK_HOTKEYS.iter().copied().filter(|h| *h == chosen);
    first.chain(QUICK_HOTKEYS.iter().copied().filter(|h| *h != chosen)).collect()
}

/// The first hotkey from hotkey_candidates that registers; None — all are taken
pub fn pick_hotkey(chosen: &str, mut register: impl FnMut(&'static str) -> Result<()>) -> Option<&'static str> {
    hotkey_candidates(chosen).into_iter().find(|hotkey| match register(hotkey) {
        Ok(()) => true,
        Err(e) => {
            log::warn!("quick add shortcut: {e}");
            false
        }
    })
}

impl Settings {
    pub fn widget_glass(&self) -> bool {
        self.widget_glass.unwrap_or(self.glass)
    }

    pub fn set_glass(&mut self, enabled: bool, widget: bool) {
        if widget {
            self.widget_glass = Some(enabled);
        } else {
            self.widget_glass.get_or_insert(self.glass);
            self.glass = enabled;
        }
    }

    pub fn main_glass(&self) -> bool {
        self.glass && !self.solid_main
    }

    /// The same settings with the "Send anonymous usage statistics" switch set
    pub fn with_usage_stats(self, usage_stats: bool) -> Self {
        Self { usage_stats, ..self }
    }
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            glass: true,
            widget_glass: None,
            notifications: true,
            private_notifications: false,
            language: None,
            alerts: AlertMode::Off,
            quick_hotkey: Some(QUICK_HOTKEYS[0].to_owned()),
            usage_stats: true,
            sound: Sound::Windows,
            custom_sound: None,
            tray_palette: Palette::Yellow,
            solid_main: true,
        }
    }
}

pub fn load_settings(app: &AppHandle) -> Settings {
    config_dir(app).map(|dir| read_settings(&dir)).unwrap_or_else(|_| unreadable_settings())
}

/// The "Send anonymous usage statistics" switch
pub fn usage_stats_on(app: &AppHandle) -> bool {
    load_settings(app).usage_stats
}

/// A settings file that exists but cannot be read gives the defaults with statistics off: a choice to send
/// nothing must not turn into sending, also when another setting is saved over the damaged file
fn unreadable_settings() -> Settings {
    Settings::default().with_usage_stats(false)
}

fn read_settings(dir: &Path) -> Settings {
    match std::fs::read_to_string(dir.join(SETTINGS_FILE)) {
        Ok(text) => serde_json::from_str(&text).unwrap_or_else(|_| unreadable_settings()),
        // no settings file yet: nothing was chosen, the defaults hold
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Settings::default(),
        Err(_) => unreadable_settings(),
    }
}

/// Reads the settings, changes them and writes them back under one lock: two settings changed at once are both kept.
/// A change that returns an error saves nothing. Returns the settings as saved
pub fn update_settings(app: &AppHandle, change: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
    update_settings_in(&config_dir(app)?, change)
}

fn update_settings_in(dir: &Path, change: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
    static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _writing = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let mut settings = read_settings(dir);
    change(&mut settings)?;
    write_json(dir, SETTINGS_FILE, &settings)?;
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_both_client_formats() {
        let flat = r#"{"client_id":"x.apps.googleusercontent.com","client_secret":"s"}"#;
        let downloaded = r#"{"installed":{"client_id":"x.apps.googleusercontent.com","client_secret":"s","auth_uri":"u"}}"#;
        assert_eq!(parse_client(flat).unwrap().client_secret, "s");
        assert_eq!(parse_client(downloaded).unwrap().client_id, "x.apps.googleusercontent.com");
        assert!(parse_client(r#"{"client_id":" ","client_secret":""}"#).is_none());
    }

    #[test]
    fn old_settings_files_get_alerts_off() {
        let s: Settings = serde_json::from_str(r#"{"glass":false,"notifications":true}"#).unwrap();
        assert_eq!(s.alerts, AlertMode::Off);
        let s: Settings = serde_json::from_str(r#"{"alerts":"calls"}"#).unwrap();
        assert_eq!(s.alerts, AlertMode::Calls);
    }

    #[test]
    fn old_settings_files_keep_the_windows_sound_and_a_chosen_one_is_read_back() {
        let s: Settings = serde_json::from_str(r#"{"glass":false,"notifications":true}"#).unwrap();
        assert_eq!(s.sound, Sound::Windows);
        assert_eq!(s.custom_sound, None);
        let s: Settings = serde_json::from_str(r#"{"sound":"custom","custom_sound":"Bell tower.mp3"}"#).unwrap();
        assert_eq!(s.sound, Sound::Custom);
        assert_eq!(s.custom_sound.as_deref(), Some("Bell tower.mp3"));
        let saved = serde_json::to_string(&Settings { sound: Sound::Chime, ..s }).unwrap();
        assert!(saved.contains(r#""sound":"chime""#) && saved.contains(r#""custom_sound":"Bell tower.mp3""#));
        let first_run = Settings::default();
        assert_eq!((first_run.sound, first_run.custom_sound), (Sound::Windows, None));
    }

    #[test]
    fn the_tray_icon_is_yellow_until_a_palette_is_sent_and_keeps_it() {
        let s: Settings = serde_json::from_str(r#"{"glass":true}"#).unwrap();
        assert_eq!(s.tray_palette, Palette::Yellow);
        assert_eq!(Settings::default().tray_palette, Palette::Yellow);
        let saved = serde_json::to_string(&Settings { tray_palette: Palette::Violet, ..s }).unwrap();
        let s: Settings = serde_json::from_str(&saved).unwrap();
        assert_eq!(s.tray_palette, Palette::Violet);
    }

    #[test]
    fn old_glass_preferences_split_on_first_change_and_survive_restart() {
        for old in [true, false] {
            for widget in [true, false] {
                let mut s: Settings = serde_json::from_value(serde_json::json!({ "glass": old })).unwrap();
                assert_eq!(s.widget_glass(), old);
                s.set_glass(!old, widget);
                let saved: Settings = serde_json::from_value(serde_json::to_value(s).unwrap()).unwrap();
                assert_eq!(saved.glass, if widget { old } else { !old });
                assert_eq!(saved.widget_glass(), if widget { !old } else { old });
            }
        }
    }

    impl crate::GlassStore for AppHandle<tauri::test::MockRuntime> {
        fn save_glass(&self, change: impl FnOnce(&mut Settings) -> Result<()>) -> Result<Settings> {
            update_settings_in(&self.state::<PathBuf>(), change)
        }
    }

    #[test]
    fn the_glass_command_broadcasts_and_saves_independent_window_choices() {
        use tauri::Listener;

        let dir = temp_dir("glass");
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"glass":true}"#).unwrap();
        let app = tauri::test::mock_app();
        app.manage(dir.clone());
        let (send, events) = std::sync::mpsc::channel();
        app.listen("glass-changed", move |event| {
            send.send(serde_json::from_str::<serde_json::Value>(event.payload()).unwrap()).unwrap();
        });

        crate::set_glass(app.handle().clone(), false, true).unwrap();
        assert_eq!(events.try_recv().unwrap(), serde_json::json!({ "glass": true, "widget_glass": false }));
        crate::set_glass(app.handle().clone(), false, false).unwrap();
        let saved = read_settings(&dir);
        assert_eq!((saved.glass, saved.widget_glass), (false, Some(false)));
        assert_eq!(events.try_recv().unwrap(), serde_json::json!({ "glass": false, "widget_glass": false }));
        crate::set_glass(app.handle().clone(), true, true).unwrap();
        assert_eq!(events.try_recv().unwrap(), serde_json::json!({ "glass": false, "widget_glass": true }));
    }

    #[test]
    fn the_main_window_has_glass_only_when_it_is_on_and_the_style_is_not_solid() {
        let glass = |glass, solid_main| Settings { glass, solid_main, ..Settings::default() }.main_glass();
        assert!(glass(true, false));
        assert!(!glass(true, true));
        assert!(!glass(false, false));
        assert!(!glass(false, true));
    }

    #[test]
    fn a_new_install_starts_solid_as_calm_and_an_update_keeps_the_glass_until_a_style_is_sent() {
        assert!(Settings::default().solid_main);
        let s: Settings = serde_json::from_str(r#"{"glass":true}"#).unwrap();
        assert!(!s.solid_main);
        let saved = serde_json::to_string(&Settings { solid_main: true, ..s }).unwrap();
        assert!(serde_json::from_str::<Settings>(&saved).unwrap().solid_main);
    }

    #[test]
    fn quick_hotkey_is_on_by_default_and_can_be_off() {
        let s: Settings = serde_json::from_str(r#"{"glass":true}"#).unwrap();
        assert_eq!(s.quick_hotkey.as_deref(), Some("ctrl+alt+space"));
        let s: Settings = serde_json::from_str(r#"{"quick_hotkey":null}"#).unwrap();
        assert_eq!(s.quick_hotkey, None);
        assert!(valid_hotkey("ctrl+shift+space"));
        assert!(!valid_hotkey("ctrl+alt+delete"));
    }

    #[test]
    fn usage_statistics_are_on_until_turned_off() {
        let s: Settings = serde_json::from_str(r#"{"glass":true}"#).unwrap();
        assert!(s.usage_stats);
        let s: Settings = serde_json::from_str(r#"{"usage_stats":false}"#).unwrap();
        assert!(!s.usage_stats);
        assert!(serde_json::to_string(&s).unwrap().contains(r#""usage_stats":false"#));
    }

    #[test]
    fn the_statistics_switch_changes_and_the_other_settings_stay() {
        let mine = Settings { glass: false, alerts: AlertMode::Calls, ..Settings::default() };
        let off = mine.with_usage_stats(false);
        assert!(!off.usage_stats);
        assert!(!off.glass);
        assert_eq!(off.alerts, AlertMode::Calls);
        let on = off.with_usage_stats(true);
        assert!(on.usage_stats);
        assert!(!on.glass);
        assert_eq!(on.alerts, AlertMode::Calls);
    }

    #[test]
    fn a_damaged_settings_file_never_turns_statistics_on() {
        let dir = temp_dir("stats-switch");
        let stats = |dir: &Path| read_settings(dir).usage_stats;
        // nothing chosen yet
        assert!(stats(&dir));
        write_json(&dir, SETTINGS_FILE, &Settings::default()).unwrap();
        assert!(stats(&dir));
        write_json(&dir, SETTINGS_FILE, &Settings::default().with_usage_stats(false)).unwrap();
        assert!(!stats(&dir));
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"glass":false}"#).unwrap();
        assert!(stats(&dir));
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"usage_stats":fal"#).unwrap();
        assert!(!stats(&dir));
        std::fs::write(dir.join(SETTINGS_FILE), "").unwrap();
        assert!(!stats(&dir));
        // the file cannot be read at all: a folder stands in its place
        let blocked = temp_dir("stats-switch-blocked");
        std::fs::create_dir_all(blocked.join(SETTINGS_FILE)).unwrap();
        assert!(!stats(&blocked));
    }

    #[test]
    fn saving_another_setting_over_a_damaged_file_keeps_statistics_off() {
        let dir = temp_dir("stats-damaged-save");
        std::fs::write(dir.join(SETTINGS_FILE), r#"{"usage_stats":fal"#).unwrap();
        // what set_glass and the other commands do: read everything, change one field, save
        let read = read_settings(&dir);
        assert!(read.glass && read.notifications, "the other settings fall back to their defaults");
        write_json(&dir, SETTINGS_FILE, &Settings { glass: false, ..read }).unwrap();
        let saved = read_settings(&dir);
        assert!(!saved.glass);
        assert!(!saved.usage_stats);
    }

    #[test]
    fn two_settings_changed_at_once_are_both_kept() {
        let dir = temp_dir("concurrent");
        let change = |field: &'static str| {
            let dir = dir.clone();
            std::thread::spawn(move || {
                for i in 0..200 {
                    update_settings_in(&dir, |s| {
                        let value = Some(format!("{field}{i}"));
                        if field == "lang" { s.language = value } else { s.quick_hotkey = value }
                        Ok(())
                    })
                    .unwrap();
                }
            })
        };
        let (a, b) = (change("lang"), change("key"));
        a.join().unwrap();
        b.join().unwrap();
        let saved = read_settings(&dir);
        assert_eq!((saved.language.as_deref(), saved.quick_hotkey.as_deref()), (Some("lang199"), Some("key199")));
    }

    #[test]
    fn a_refused_change_saves_nothing() {
        let dir = temp_dir("refused-change");
        let refused = update_settings_in(&dir, |s| {
            s.glass = false;
            Err(Error::UnsupportedFile)
        });
        assert!(matches!(refused, Err(Error::UnsupportedFile)));
        assert!(!dir.join(SETTINGS_FILE).exists());
    }

    #[test]
    fn a_file_is_replaced_whole_and_no_unfinished_copy_stays() {
        let dir = temp_dir("atomic");
        write_json(&dir, SETTINGS_FILE, &Settings::default()).unwrap();
        write_json(&dir, SETTINGS_FILE, &Settings { alerts: AlertMode::All, ..Settings::default() }).unwrap();
        assert_eq!(read_settings(&dir).alerts, AlertMode::All);
        let names: Vec<String> = std::fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(names, [SETTINGS_FILE]);
        // a leftover of an interrupted write does not get in the way of the next one
        std::fs::write(dir.join(format!("{SETTINGS_FILE}.tmp")), "{half").unwrap();
        write_json(&dir, SETTINGS_FILE, &Settings { alerts: AlertMode::Calls, ..Settings::default() }).unwrap();
        assert_eq!(read_settings(&dir).alerts, AlertMode::Calls);
        assert!(!dir.join(format!("{SETTINGS_FILE}.tmp")).exists());
    }

    #[test]
    fn hotkey_candidates_start_with_the_chosen_one() {
        assert_eq!(hotkey_candidates("ctrl+shift+space"), ["ctrl+shift+space", "ctrl+alt+space", "alt+shift+space"]);
        assert_eq!(hotkey_candidates("ctrl+alt+space"), QUICK_HOTKEYS);
        // an unknown hotkey from an old file — just the list in order
        assert_eq!(hotkey_candidates("f13"), QUICK_HOTKEYS);
    }

    #[test]
    fn accounts_are_unique_by_email() {
        let list = with_account(vec![], "me@gmail.com", vec![]);
        let list = with_account(list, "Work@Company.com", vec![]);
        let list = with_account(list, "ME@gmail.com", vec![]);
        assert_eq!(
            list.iter().map(|a| a.email.as_str()).collect::<Vec<_>>(),
            ["me@gmail.com", "Work@Company.com"]
        );
    }

    #[test]
    fn a_new_sign_in_replaces_the_permissions_of_the_account() {
        let list = with_account(vec![], "me@gmail.com", vec![Feature::Tasks]);
        let list = with_account(list, "work@company.com", vec![Feature::Drive]);
        let list = with_account(list, "ME@gmail.com", vec![Feature::Drive, Feature::Freebusy]);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0].features, [Feature::Drive, Feature::Freebusy]);
        assert_eq!(list[1].features, [Feature::Drive]);
        let list = with_account(list, "me@gmail.com", vec![]);
        assert_eq!(list[0].features, []);
    }

    #[test]
    fn accounts_saved_before_optional_permissions_have_none() {
        let list: Vec<Account> = serde_json::from_str(r#"[{"email":"me@gmail.com"}]"#).unwrap();
        assert_eq!(list, [Account { email: "me@gmail.com".into(), features: vec![] }]);
        let saved = serde_json::to_string(&with_account(list, "me@gmail.com", vec![Feature::Tasks])).unwrap();
        assert_eq!(saved, r#"[{"email":"me@gmail.com","features":["tasks"]}]"#);
    }

    #[test]
    fn reads_legacy_account_file() {
        let a: LegacyAccount = serde_json::from_str(r#"{"email":"me@gmail.com"}"#).unwrap();
        assert_eq!(a.email.as_deref(), Some("me@gmail.com"));
    }

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-config-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn saved_files_are_read_back() {
        let dir = temp_dir("round-trip");
        let accounts = vec![Account { email: "me@gmail.com".into(), features: vec![Feature::Tasks] }];
        write_json(&dir, ACCOUNTS_FILE, &accounts).unwrap();
        assert_eq!(read_json::<Vec<Account>>(&dir, ACCOUNTS_FILE), Some(accounts));
        let settings = Settings { alerts: AlertMode::All, ..Settings::default() };
        write_json(&dir, SETTINGS_FILE, &settings).unwrap();
        assert_eq!(read_json::<Settings>(&dir, SETTINGS_FILE).unwrap().alerts, AlertMode::All);
    }

    #[test]
    fn only_a_computer_without_any_accounts_file_has_never_run_the_app() {
        let dir = temp_dir("first-run");
        assert!(never_ran(&dir));
        for (file, text) in [(ACCOUNTS_FILE, "[]"), (ACCOUNTS_FILE, "{not json"), (LEGACY_ACCOUNT_FILE, "{}"), (LEGACY_ACCOUNT_FILE, "")] {
            std::fs::write(dir.join(file), text).unwrap();
            assert!(!never_ran(&dir), "{file}: {text}");
            std::fs::remove_file(dir.join(file)).unwrap();
        }
        assert!(never_ran(&dir));
    }

    #[test]
    fn missing_or_broken_file_reads_as_nothing() {
        let dir = temp_dir("broken");
        assert!(read_json::<Vec<Account>>(&dir, ACCOUNTS_FILE).is_none());
        std::fs::write(dir.join(ACCOUNTS_FILE), "{not json").unwrap();
        assert!(read_json::<Vec<Account>>(&dir, ACCOUNTS_FILE).is_none());
        assert!(write_json(&dir.join("missing"), ACCOUNTS_FILE, &[0]).is_err());
    }

    #[test]
    fn accounts_that_were_not_read_are_not_taken_for_none() {
        let dir = temp_dir("unread-accounts");
        assert_eq!(read_accounts(&dir).unwrap(), []);
        let accounts = vec![Account { email: "me@gmail.com".into(), features: vec![Feature::Tasks] }];
        write_json(&dir, ACCOUNTS_FILE, &accounts).unwrap();
        assert_eq!(read_accounts(&dir).unwrap(), accounts);
        std::fs::write(dir.join(ACCOUNTS_FILE), "{not json").unwrap();
        assert!(matches!(read_accounts(&dir), Err(Error::Unavailable { .. })));
        std::fs::remove_file(dir.join(ACCOUNTS_FILE)).unwrap();
        std::fs::create_dir(dir.join(ACCOUNTS_FILE)).unwrap();
        assert!(matches!(read_accounts(&dir), Err(Error::Unavailable { .. })));
    }

    #[cfg(windows)]
    #[test]
    fn accounts_locked_by_another_program_are_neither_none_nor_started_anew() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = temp_dir("locked-accounts");
        write_json(&dir, ACCOUNTS_FILE, &[0; 0]).unwrap();
        let lock = std::fs::OpenOptions::new().read(true).share_mode(0).open(dir.join(ACCOUNTS_FILE)).unwrap();
        assert!(read_accounts(&dir).is_err());
        assert!(!accounts_start_anew(&dir));
        drop(lock);
        assert!(read_accounts(&dir).is_ok());
    }

    #[test]
    fn the_list_of_accounts_starts_anew_only_without_a_file_or_with_a_damaged_one() {
        let dir = temp_dir("accounts-anew");
        assert!(accounts_start_anew(&dir));
        for (text, anew) in [("[]", false), (r#"[{"email":"me@gmail.com"}]"#, false), ("", true), ("{not json", true)] {
            std::fs::write(dir.join(ACCOUNTS_FILE), text).unwrap();
            assert_eq!(accounts_start_anew(&dir), anew, "{text}");
        }
    }

    #[test]
    fn each_file_written_or_folder_made_tells_its_own_place() {
        let dir = temp_dir("places");
        let line = |error: &Error| error.place().unwrap().line();
        let settings = write_json(&dir.join("missing"), SETTINGS_FILE, &[0]).unwrap_err();
        let accounts = write_json(&dir.join("missing"), ACCOUNTS_FILE, &[0]).unwrap_err();
        assert_ne!(line(&settings), line(&accounts));
        std::fs::write(dir.join("file"), "").unwrap();
        let unknown = existing_dir(Err(tauri::Error::UnknownPath)).unwrap_err();
        let unknown_again = existing_dir(Err(tauri::Error::UnknownPath)).unwrap_err();
        assert_ne!(line(&unknown), line(&unknown_again));
        let not_made = existing_dir(Ok(dir.join("file").join("inside"))).unwrap_err();
        let not_made_again = existing_dir(Ok(dir.join("file").join("inside"))).unwrap_err();
        assert_ne!(line(&not_made), line(&not_made_again));
    }

    struct NoHome;

    impl ConfigHome for NoHome {
        fn config_home(&self) -> tauri::Result<PathBuf> {
            Err(tauri::Error::UnknownPath)
        }
    }

    #[test]
    fn each_ask_for_the_settings_folder_tells_its_own_place() {
        let line = |error: Error| error.place().unwrap().line();
        let first = config_dir(&NoHome).unwrap_err();
        let second = config_dir(&NoHome).unwrap_err();
        assert_ne!(line(first), line(second));
    }

    #[test]
    fn reads_the_old_versions_email_and_client_files() {
        let dir = temp_dir("legacy");
        assert_eq!(read_legacy_email(&dir), None);
        assert!(read_client(&dir).is_none());
        std::fs::write(dir.join(LEGACY_ACCOUNT_FILE), r#"{"email":"me@gmail.com"}"#).unwrap();
        std::fs::write(dir.join(CLIENT_FILE), r#"{"installed":{"client_id":"x.apps.googleusercontent.com","client_secret":"s"}}"#).unwrap();
        assert_eq!(read_legacy_email(&dir).as_deref(), Some("me@gmail.com"));
        assert_eq!(read_client(&dir).unwrap().client_id, "x.apps.googleusercontent.com");
    }

    #[test]
    fn client_typed_by_hand_is_trimmed_and_checked() {
        let c = client_from_input(" x.apps.googleusercontent.com ", " s ").unwrap();
        assert_eq!((c.client_id.as_str(), c.client_secret.as_str()), ("x.apps.googleusercontent.com", "s"));
        assert!(client_from_input("x.example.com", "s").is_err());
    }

    #[test]
    fn client_json_can_be_pasted_into_the_id_field() {
        let pasted = r#" {"installed":{"client_id":"x.apps.googleusercontent.com","client_secret":"s"}}"#;
        assert_eq!(client_from_input(pasted, "").unwrap().client_secret, "s");
        assert!(client_from_input("{broken", "").is_err());
        assert!(client_from_input(r#"{"client_id":"x.example.com","client_secret":"s"}"#, "").is_err());
    }

    #[test]
    fn development_and_e2e_use_their_own_client_even_with_a_build_client() {
        for config in [include_str!("../tauri.dev.conf.json"), include_str!("../tauri.e2e.conf.json")] {
            let config: serde_json::Value = serde_json::from_str(config).unwrap();
            assert!(client_for_profile(config["identifier"].as_str().unwrap(), Some("client"), Some("secret")).is_none());
        }
        for identifier in ["com.arseni.calmcalendar", "com.arseni.calmcalendar.check", "com.arseni.calmcalendar.rc", "org.example.calendar"] {
            assert!(client_for_profile(identifier, Some("client"), Some("secret")).is_some());
        }
    }

    #[test]
    fn the_app_profile_decides_whether_the_build_client_is_used() {
        let app_with = |identifier: &str| {
            let mut context = tauri::test::mock_context(tauri::test::noop_assets());
            context.config_mut().identifier = identifier.into();
            tauri::test::mock_builder().build(context).unwrap()
        };
        let built = option_env!("CALM_GOOGLE_CLIENT_ID").filter(|id| !id.is_empty()).map(str::to_owned);
        assert!(build_client(app_with("com.arseni.calmcalendar.dev").handle()).is_none());
        assert_eq!(build_client(app_with("com.arseni.calmcalendar").handle()).map(|c| c.client_id), built);
        let (id, secret) = (Some("x.apps.googleusercontent.com"), Some("secret"));
        assert!(client_of_build(app_with("com.arseni.calmcalendar.dev").handle(), id, secret).is_none());
        assert_eq!(client_of_build(app_with("com.arseni.calmcalendar").handle(), id, secret).unwrap().client_id, "x.apps.googleusercontent.com");
    }

    #[test]
    fn build_client_needs_a_non_empty_id() {
        let c = client_from_build(Some("x.apps.googleusercontent.com"), Some("s")).unwrap();
        assert_eq!((c.client_id.as_str(), c.client_secret.as_str()), ("x.apps.googleusercontent.com", "s"));
        assert!(client_from_build(Some(""), Some("s")).is_none());
        assert!(client_from_build(Some("x"), None).is_none());
        assert!(client_from_build(None, None).is_none());
    }

    #[test]
    fn widget_change_keeps_what_was_not_passed() {
        let w = WidgetSettings { visible: true, position: WidgetPosition::Normal };
        let hidden = w.changed(Some(false), None);
        assert!(!hidden.visible && hidden.position == WidgetPosition::Normal);
        let on_desktop = w.changed(None, Some(WidgetPosition::OnDesktop));
        assert!(on_desktop.visible && on_desktop.position == WidgetPosition::OnDesktop);
    }

    #[test]
    fn widget_position_is_read_from_old_and_new_files() {
        let old: WidgetSettings = serde_json::from_str(r#"{"visible":true,"on_top":true}"#).unwrap();
        assert_eq!(old.position, WidgetPosition::OnTop);
        let old: WidgetSettings = serde_json::from_str(r#"{"visible":false,"on_top":false}"#).unwrap();
        assert_eq!(old, WidgetSettings { visible: false, position: WidgetPosition::Normal });
        let saved = serde_json::to_string(&WidgetSettings { visible: true, position: WidgetPosition::OnDesktop }).unwrap();
        assert_eq!(saved, r#"{"visible":true,"position":"on_desktop","on_top":false}"#);
        assert_eq!(serde_json::from_str::<WidgetSettings>(&saved).unwrap().position, WidgetPosition::OnDesktop);
    }

    #[test]
    fn taken_hotkey_falls_back_to_the_next_free_one() {
        let mut tried = Vec::new();
        let picked = pick_hotkey("ctrl+shift+space", |h| {
            tried.push(h);
            if h == "ctrl+shift+space" { Err(Error::other("taken".into())) } else { Ok(()) }
        });
        assert_eq!(picked, Some("ctrl+alt+space"));
        assert_eq!(tried, ["ctrl+shift+space", "ctrl+alt+space"]);
        assert_eq!(pick_hotkey("ctrl+alt+space", |_| Ok(())), Some("ctrl+alt+space"));
        assert_eq!(pick_hotkey("ctrl+alt+space", |_| Err(Error::other("taken".into()))), None);
    }

    #[test]
    fn first_run_defaults() {
        let w = WidgetSettings::default();
        assert!(w.visible && w.position == WidgetPosition::Normal);
        let s: Settings = serde_json::from_str("{}").unwrap();
        assert!(s.glass && s.notifications && !s.private_notifications);
        assert_eq!(s.language, None);
        assert_eq!(s.alerts, AlertMode::Off);
    }
}
