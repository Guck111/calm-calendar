//! Reminder sound: what plays with an event notification and with the prominent reminder window.
//! "Windows" leaves the sound to the notification itself. The built-in sounds and the user's own file are played
//! here, and the notification is then shown silent.

use crate::config::Settings;
use crate::error::{Error, Result};
use crate::replace::replace_file;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};
use std::time::Duration;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Sound {
    Off,
    #[default]
    Windows,
    Chime,
    Bell,
    Marimba,
    /// the user's own file, copied into the settings folder
    Custom,
}

impl Sound {
    /// The notification itself stays silent: either nothing sounds or the app plays its own sound
    pub fn silences_toast(self) -> bool {
        self != Sound::Windows
    }

    /// The sound named for the notification plugin's fallback, which is silent on Windows unless a sound is named
    pub fn fallback_toast_sound(self) -> Option<&'static str> {
        (!self.silences_toast()).then_some("Default")
    }

    /// Made by scripts/make-sounds.mjs
    fn built_in(self) -> Option<&'static [u8]> {
        match self {
            Sound::Chime => Some(include_bytes!("../sounds/chime.wav")),
            Sound::Bell => Some(include_bytes!("../sounds/bell.wav")),
            Sound::Marimba => Some(include_bytes!("../sounds/marimba.wav")),
            Sound::Off | Sound::Windows | Sound::Custom => None,
        }
    }
}

/// What a fired reminder plays
#[derive(Debug, PartialEq)]
enum Cue {
    Nothing,
    /// the Windows notification sound, played by the app: the reminder window has no sound of its own
    System,
    Own,
}

/// toasts — Windows notifications were shown, alert — the prominent reminder window was,
/// quiet — Windows keeps notifications silent now (Do not disturb, a presentation, a full-screen game).
/// An alert shown while Windows is quiet is one the user marked to remind anyway, so it keeps its sound
fn cue(sound: Sound, toasts: bool, alert: bool, quiet: bool) -> Cue {
    let toasts = toasts && !quiet;
    match sound {
        Sound::Off => Cue::Nothing,
        // a notification plays the Windows sound by itself
        Sound::Windows if alert && !toasts => Cue::System,
        Sound::Windows => Cue::Nothing,
        _ if toasts || alert => Cue::Own,
        _ => Cue::Nothing,
    }
}

/// profile — the focus assist profile Windows publishes: 0 off, 1 priority only, 2 alarms only;
/// focus — a focus session is on. None, or a profile Windows never used, is taken as off: the sound plays as before
fn do_not_disturb(profile: Option<u32>, focus: Option<bool>) -> bool {
    matches!(profile, Some(1 | 2)) || focus == Some(true)
}

/// The user's own file is at most this large
pub const MAX_BYTES: u64 = 5 * 1024 * 1024;
/// A long file is cut off: a reminder is not a song
const MAX_PLAY: Duration = Duration::from_secs(30);
const CUSTOM_STEM: &str = "reminder-sound";
/// what the "Open file" dialog offers
const EXTENSIONS: [&str; 2] = ["wav", "mp3"];

#[derive(Clone, Copy, Debug, PartialEq)]
enum Format {
    Wav,
    Mp3,
}

impl Format {
    fn of(name: &str) -> Option<Format> {
        let ext = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
        match ext.as_str() {
            "wav" => Some(Format::Wav),
            "mp3" => Some(Format::Mp3),
            _ => None,
        }
    }

    fn ext(self) -> &'static str {
        match self {
            Format::Wav => "wav",
            Format::Mp3 => "mp3",
        }
    }

    fn mime(self) -> &'static str {
        match self {
            Format::Wav => "audio/wav",
            Format::Mp3 => "audio/mpeg",
        }
    }

    /// The first bytes of the file say the same as its name: a renamed picture or document is refused
    fn matches(self, head: &[u8]) -> bool {
        match self {
            Format::Wav => head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WAVE",
            // an ID3 tag or the sync bits of the first MPEG frame
            Format::Mp3 => head.starts_with(b"ID3") || (head.len() >= 2 && head[0] == 0xFF && head[1] & 0xE0 == 0xE0),
        }
    }

    fn stored(self) -> String {
        format!("{CUSTOM_STEM}.{}", self.ext())
    }
}

/// Copies the chosen file into the settings folder, so the original can be moved or deleted.
/// Returns the file's own name, shown in the settings
pub fn store_custom(dir: &Path, picked: &Path) -> Result<String> {
    store_custom_within(dir, picked, MAX_BYTES)
}

fn store_custom_within(dir: &Path, picked: &Path, max_bytes: u64) -> Result<String> {
    let name = picked.file_name().and_then(|n| n.to_str()).ok_or(Error::UnsupportedFile)?;
    let format = Format::of(name).ok_or(Error::UnsupportedFile)?;
    if std::fs::metadata(picked)?.len() > max_bytes {
        return Err(Error::FileTooLarge);
    }
    let bytes = std::fs::read(picked)?;
    if !format.matches(&bytes) {
        return Err(Error::UnsupportedFile);
    }
    // written next to the file and renamed over it: a failed write leaves the sound chosen before whole
    let unfinished = dir.join(format!("{}.tmp", format.stored()));
    std::fs::write(&unfinished, bytes)?;
    replace_file(&unfinished, &dir.join(format.stored()))?;
    Ok(name.to_owned())
}

/// Once the settings name the user's file: an earlier file of the other type must not stay behind
pub fn keep_only_custom(dir: &Path, name: &str) {
    let Some(kept) = Format::of(name) else { return };
    for other in [Format::Wav, Format::Mp3] {
        if other != kept {
            let _ = std::fs::remove_file(dir.join(other.stored()));
        }
    }
}

/// Bytes and type of the app's own sound. None — nothing of its own to play: the sound is Off or Windows,
/// or the user's file is gone from the settings folder
fn load(sound: Sound, custom: Option<&str>, dir: &Path) -> Option<(Cow<'static, [u8]>, &'static str)> {
    if let Some(bytes) = sound.built_in() {
        return Some((Cow::Borrowed(bytes), Format::Wav.mime()));
    }
    if sound != Sound::Custom {
        return None;
    }
    let format = Format::of(custom?)?;
    let bytes = std::fs::read(dir.join(format.stored())).ok()?;
    Some((Cow::Owned(bytes), format.mime()))
}

#[cfg(windows)]
mod device {
    use windows::Foundation::TypedEventHandler;
    use windows::Media::Core::MediaSource;
    use windows::Media::Playback::{MediaPlayer, MediaPlayerFailedEventArgs};
    use windows::Storage::Streams::{DataWriter, InMemoryRandomAccessStream};
    use windows::Win32::Media::Audio::{PlaySoundW, SND_ALIAS, SND_ASYNC, SND_NODEFAULT};
    use windows::core::{HSTRING, Result, w};
    use std::sync::Mutex;

    /// Windows leaves a hidden window behind every media player, even a closed one: the app keeps a single player
    struct Shared {
        player: MediaPlayer,
        /// the number of the sound given to the player last
        current: u64,
    }

    static SHARED: Mutex<Option<Shared>> = Mutex::new(None);

    /// One sound given to the shared player: stopping it leaves alone a sound given after it
    pub struct Handle(u64);

    fn new_player() -> Result<MediaPlayer> {
        let player = MediaPlayer::new()?;
        // a short sound must not take over the media keys or show the "now playing" card of Windows
        player.CommandManager()?.SetIsEnabled(false)?;
        // a file that turns out not to be a sound fails after Play has returned: the reminder still gets a sound
        player.MediaFailed(&TypedEventHandler::<MediaPlayer, MediaPlayerFailedEventArgs>::new(|_, failure| {
            let reason = failure.as_ref().and_then(|f| f.ErrorMessage().ok()).unwrap_or_default();
            log::warn!("reminder sound could not be played: {}", reason.display());
            system();
            Ok(())
        }))?;
        Ok(player)
    }

    pub fn start(bytes: &[u8], mime: &str) -> Result<Handle> {
        let stream = InMemoryRandomAccessStream::new()?;
        let writer = DataWriter::CreateDataWriter(&stream)?;
        writer.WriteBytes(bytes)?;
        writer.StoreAsync()?.join()?;
        writer.DetachStream()?;
        stream.Seek(0)?;
        let source = MediaSource::CreateFromStream(&stream, &HSTRING::from(mime))?;
        let mut guard = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        let shared = match &mut *guard {
            Some(shared) => shared,
            empty => empty.insert(Shared { player: new_player()?, current: 0 }),
        };
        shared.current += 1;
        shared.player.SetSource(&source)?;
        shared.player.Play()?;
        Ok(Handle(shared.current))
    }

    pub fn stop(handle: Handle) {
        let shared = SHARED.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(shared) = shared.as_ref()
            && shared.current == handle.0
        {
            let _ = shared.player.Pause();
            let _ = shared.player.SetSource(None);
        }
    }

    /// Windows keeps notifications silent now: Do not disturb (focus assist) is on, or Windows says notifications
    /// are not shown (a presentation, a full-screen Direct3D app, quiet hours)
    pub fn quiet() -> bool {
        super::do_not_disturb(focus_assist_profile(), focus_session_active()) || notifications_held_back()
    }

    /// The focus assist profile Windows publishes (WNF_SHEL_QUIETHOURS_ACTIVE_PROFILE_CHANGED). Not in the Windows SDK,
    /// so ntdll is asked for the function at run time: None — Windows could not tell.
    /// SHQueryUserNotificationState does not see Do not disturb on Windows 11
    pub fn focus_assist_profile() -> Option<u32> {
        use windows_sys::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress};
        type QueryWnfStateData = unsafe extern "system" fn(
            name: *const u64,
            type_id: *const std::ffi::c_void,
            scope: *const std::ffi::c_void,
            stamp: *mut u32,
            buffer: *mut std::ffi::c_void,
            size: *mut u32,
        ) -> i32;
        const QUIET_HOURS_PROFILE: u64 = 0x0D83_063E_A3BF_1C75;
        let ntdll: Vec<u16> = "ntdll.dll\0".encode_utf16().collect();
        // SAFETY: ntdll is loaded in every process; the name is a null-terminated string that outlives the calls
        let proc = unsafe {
            let module = GetModuleHandleW(ntdll.as_ptr());
            if module.is_null() {
                return None;
            }
            GetProcAddress(module, c"NtQueryWnfStateData".as_ptr().cast())?
        };
        // SAFETY: the signature of NtQueryWnfStateData, as ntdll exports it since Windows 8
        let query: QueryWnfStateData = unsafe { std::mem::transmute(proc) };
        let (mut profile, mut size, mut stamp) = (0u32, 4u32, 0u32);
        // SAFETY: every pointer is to a local that outlives the call, the buffer holds size bytes
        let status = unsafe {
            query(&QUIET_HOURS_PROFILE, std::ptr::null(), std::ptr::null(), &mut stamp, (&mut profile as *mut u32).cast(), &mut size)
        };
        (status == 0 && size == 4).then_some(profile)
    }

    /// A focus session of Windows 11 (Clock app) is on. None — not supported here or Windows could not tell
    pub fn focus_session_active() -> Option<bool> {
        use windows::UI::Shell::FocusSessionManager;
        if !FocusSessionManager::IsSupported().ok()? {
            return None;
        }
        FocusSessionManager::GetDefault().and_then(|manager| manager.IsFocusActive()).ok()
    }

    fn notifications_held_back() -> bool {
        use windows::Win32::UI::Shell::{QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN, SHQueryUserNotificationState};
        // SAFETY: no arguments, the state is returned
        unsafe { SHQueryUserNotificationState() }
            .is_ok_and(|state| [QUNS_PRESENTATION_MODE, QUNS_QUIET_TIME, QUNS_RUNNING_D3D_FULL_SCREEN].contains(&state))
    }

    /// The sound Windows plays with a notification, as chosen in the Windows sound settings
    pub fn system() {
        // SAFETY: the alias is a static string, and no module handle is needed for an alias
        let _ = unsafe { PlaySoundW(w!("Notification.Default"), None, SND_ALIAS | SND_ASYNC | SND_NODEFAULT) };
    }

    pub fn stop_system() {
        // SAFETY: without a name PlaySoundW only stops the sound it is playing
        let _ = unsafe { PlaySoundW(None, None, SND_NODEFAULT) };
    }
}

#[cfg(not(windows))]
mod device {
    pub type Handle = ();

    pub fn start(_: &[u8], _: &str) -> std::result::Result<Handle, String> {
        Ok(())
    }

    pub fn stop(_: Handle) {}

    pub fn quiet() -> bool {
        false
    }

    pub fn system() {}

    pub fn stop_system() {}
}

/// A sound that is playing and can be cut off
pub trait Playing {
    fn stop(self);
}

impl Playing for device::Handle {
    fn stop(self) {
        device::stop(self);
    }
}

/// turn tells the plays apart: the 30-second limit of an earlier one must not cut a later one.
/// visit tells the openings of the settings apart: a sound tried out in one must not start after it.
/// trying — the last sound was tried out in the settings, not played by a reminder
struct Now<H> {
    turn: u64,
    visit: u64,
    trying: bool,
    sound: Option<H>,
}

/// The sound playing now
struct Turns<H: Playing>(Mutex<Now<H>>);

impl<H: Playing> Default for Turns<H> {
    fn default() -> Self {
        Turns(Mutex::new(Now { turn: 0, visit: 0, trying: false, sound: None }))
    }
}

impl<H: Playing> Now<H> {
    fn stop(&mut self) {
        if let Some(old) = self.sound.take() {
            old.stop();
        }
    }
}

impl<H: Playing> Turns<H> {
    /// Stops what is playing and keeps the next sound, if there is one. Returns the turn of the next sound
    fn replace(&self, next: Option<H>) -> Option<u64> {
        self.replace_with(None, || next)
    }

    /// Stops what is playing, then starts the next sound under the same lock: two sounds started at once
    /// can't stop each other's player. visit — the opening of the settings the sound is tried out in, no visit for
    /// a reminder. Once that opening is over, nothing is stopped or started and there is no turn to return
    fn replace_with(&self, visit: Option<u64>, start: impl FnOnce() -> Option<H>) -> Option<u64> {
        let mut now = self.lock();
        if visit.is_some_and(|visit| visit != now.visit) {
            return None;
        }
        now.stop();
        now.turn += 1;
        now.trying = visit.is_some();
        now.sound = start();
        Some(now.turn)
    }

    fn visit(&self) -> u64 {
        self.lock().visit
    }

    /// The settings were closed: the sound tried out in them stops or no longer starts, the sound of a reminder plays on.
    /// Returns whether the last sound was one tried out
    fn end_visit(&self) -> bool {
        let mut now = self.lock();
        now.visit += 1;
        if now.trying {
            now.stop();
        }
        now.trying
    }

    fn lock(&self) -> MutexGuard<'_, Now<H>> {
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// The time of the sound of this turn is up. Checked and stopped under one lock: a sound started meanwhile plays on
    fn stop_turn(&self, turn: u64) {
        let mut now = self.lock();
        if now.turn == turn {
            now.stop();
        }
    }
}

#[derive(Default)]
pub struct Player(Turns<device::Handle>);

impl Player {
    /// The reminder was answered: the sound stops
    pub fn stop(&self) {
        self.0.replace(None);
    }

    /// The settings as they are open now: taken when a sound is chosen, given to preview
    pub fn visit(&self) -> u64 {
        self.0.visit()
    }

    pub fn settings_closed(&self) {
        if self.0.end_visit() {
            device::stop_system();
        }
    }
}

/// visit — the sound is tried out in the settings, None — a reminder fired
fn play_own(app: &AppHandle, settings: &Settings, visit: Option<u64>) {
    let source = crate::config::config_dir(app).ok().and_then(|dir| load(settings.sound, settings.custom_sound.as_deref(), &dir));
    let turn = app.state::<Player>().0.replace_with(visit, || {
        // the user's file is gone: better the Windows sound than a silent reminder
        let Some((bytes, mime)) = &source else {
            device::system();
            return None;
        };
        device::start(bytes, mime)
            .inspect_err(|e| {
                crate::failed(app, crate::telemetry::Op::ReminderSound, "reminder sound", &crate::error::Error::other(e.to_string()));
                device::system();
            })
            .ok()
    });
    let Some(turn) = turn else { return };
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(MAX_PLAY).await;
        app.state::<Player>().0.stop_turn(turn);
    });
}

/// Windows keeps notifications quiet now: Do not disturb, a presentation, a full-screen game
pub fn windows_quiet() -> bool {
    device::quiet()
}

/// Reminders were shown just now: toasts — as Windows notifications, alert — in the prominent reminder window;
/// quiet — what windows_quiet said when they were routed, so the sound follows the same answer
pub fn reminder_fired(app: &AppHandle, settings: &Settings, toasts: bool, alert: bool, quiet: bool) {
    match cue(settings.sound, toasts, alert, quiet) {
        Cue::Nothing => {}
        Cue::System => {
            app.state::<Player>().0.replace_with(None, || {
                device::system();
                None
            });
        }
        Cue::Own => play_own(app, settings, None),
    }
}

/// A sound was chosen in the settings: play it once, so the choice is heard. The sound chosen before stops.
/// Of several choices in a row the last one is heard last. visit — the settings it was chosen in: once they are closed
/// nothing is heard
pub fn preview(app: &AppHandle, visit: u64) {
    static PREVIEWING: Mutex<()> = Mutex::new(());
    let _previewing = PREVIEWING.lock().unwrap_or_else(|e| e.into_inner());
    let settings = crate::config::load_settings(app);
    let turns = &app.state::<Player>().0;
    match settings.sound {
        Sound::Off => {
            turns.replace_with(Some(visit), || None);
        }
        Sound::Windows => {
            turns.replace_with(Some(visit), || {
                device::system();
                None
            });
        }
        _ => play_own(app, &settings, Some(visit)),
    }
}

/// The system "Open file" dialog for the user's own sound. None — closed without a choice
pub async fn pick_file(app: &AppHandle, window: &WebviewWindow) -> Option<PathBuf> {
    let dialog = app.dialog().file().add_filter("WAV, MP3", &EXTENSIONS).set_parent(window);
    tauri::async_runtime::spawn_blocking(move || dialog.blocking_pick_file())
        .await
        .ok()
        .flatten()
        .and_then(|file| file.into_path().ok())
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    pub(crate) const ALL: [Sound; 6] = [Sound::Off, Sound::Windows, Sound::Chime, Sound::Bell, Sound::Marimba, Sound::Custom];

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-sound-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn wav(len: usize) -> Vec<u8> {
        let mut bytes = b"RIFF\0\0\0\0WAVEfmt ".to_vec();
        bytes.resize(len.max(16), 0);
        bytes
    }

    #[test]
    fn sounds_are_saved_by_their_lowercase_names_and_windows_is_the_default() {
        let names: Vec<String> = ALL.iter().map(|s| serde_json::to_string(s).unwrap()).collect();
        assert_eq!(names, [r#""off""#, r#""windows""#, r#""chime""#, r#""bell""#, r#""marimba""#, r#""custom""#]);
        assert_eq!(serde_json::from_str::<Sound>(r#""bell""#).unwrap(), Sound::Bell);
        assert_eq!(Sound::default(), Sound::Windows);
    }

    #[test]
    fn only_the_windows_sound_is_left_to_the_notification() {
        let silent: Vec<bool> = ALL.iter().map(|s| s.silences_toast()).collect();
        assert_eq!(silent, [true, false, true, true, true, true]);
    }

    #[test]
    fn the_fallback_notification_names_the_windows_sound_only_when_it_is_chosen() {
        let named: Vec<Option<&str>> = ALL.iter().map(|s| s.fallback_toast_sound()).collect();
        assert_eq!(named, [None, Some("Default"), None, None, None, None]);
    }

    /// Whether Windows keeps notifications quiet now: `cargo test sound::tests::quiet_now -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn quiet_now() {
        println!("quiet: {}", device::quiet());
    }

    #[cfg(windows)]
    #[test]
    fn the_do_not_disturb_state_is_read_without_failing() {
        println!("profile: {:?}, focus session: {:?}", device::focus_assist_profile(), device::focus_session_active());
    }

    #[test]
    fn do_not_disturb_is_on_only_for_a_known_quiet_profile_or_a_focus_session() {
        assert!(!do_not_disturb(Some(0), None));
        assert!(do_not_disturb(Some(1), None));
        assert!(do_not_disturb(Some(2), None));
        assert!(!do_not_disturb(Some(3), None));
        assert!(!do_not_disturb(None, None));
        assert!(!do_not_disturb(None, Some(false)));
        assert!(do_not_disturb(None, Some(true)));
        assert!(do_not_disturb(Some(0), Some(true)));
    }

    #[test]
    fn notifications_play_nothing_while_windows_keeps_them_quiet() {
        for sound in ALL {
            assert_eq!(cue(sound, true, false, true), Cue::Nothing, "{sound:?}");
        }
    }

    #[test]
    fn the_alert_keeps_its_sound_while_windows_keeps_notifications_quiet() {
        for toasts in [false, true] {
            assert_eq!(cue(Sound::Windows, toasts, true, true), Cue::System);
            assert_eq!(cue(Sound::Off, toasts, true, true), Cue::Nothing);
            for sound in [Sound::Chime, Sound::Bell, Sound::Marimba, Sound::Custom] {
                assert_eq!(cue(sound, toasts, true, true), Cue::Own, "{sound:?}");
            }
        }
    }

    #[test]
    fn off_plays_nothing() {
        for (toasts, alert) in [(true, false), (false, true), (true, true)] {
            assert_eq!(cue(Sound::Off, toasts, alert, false), Cue::Nothing);
        }
    }

    #[test]
    fn the_windows_sound_is_played_by_the_app_only_for_the_reminder_window_alone() {
        assert_eq!(cue(Sound::Windows, true, false, false), Cue::Nothing);
        assert_eq!(cue(Sound::Windows, false, true, false), Cue::System);
        // the notification shown in the same moment already sounds
        assert_eq!(cue(Sound::Windows, true, true, false), Cue::Nothing);
        assert_eq!(cue(Sound::Windows, false, false, false), Cue::Nothing);
    }

    #[test]
    fn a_built_in_sound_or_the_users_file_plays_once_for_whatever_was_shown() {
        for sound in [Sound::Chime, Sound::Bell, Sound::Marimba, Sound::Custom] {
            assert_eq!(cue(sound, true, false, false), Cue::Own);
            assert_eq!(cue(sound, false, true, false), Cue::Own);
            assert_eq!(cue(sound, true, true, false), Cue::Own);
            assert_eq!(cue(sound, false, false, false), Cue::Nothing);
        }
    }

    /// (sample rate, channels, bits, seconds, loudest sample, last sample) of a 16-bit PCM file with a 44-byte header
    fn describe(bytes: &[u8]) -> (u32, u16, u16, f64, i16, i16) {
        assert_eq!(&bytes[..4], b"RIFF");
        assert_eq!(&bytes[8..16], b"WAVEfmt ");
        assert_eq!(u16::from_le_bytes([bytes[20], bytes[21]]), 1, "PCM");
        assert_eq!(&bytes[36..40], b"data");
        let rate = u32::from_le_bytes(bytes[24..28].try_into().unwrap());
        let channels = u16::from_le_bytes([bytes[22], bytes[23]]);
        let bits = u16::from_le_bytes([bytes[34], bytes[35]]);
        let data = &bytes[44..];
        assert_eq!(u32::from_le_bytes(bytes[40..44].try_into().unwrap()) as usize, data.len());
        let samples: Vec<i16> = data.as_chunks::<2>().0.iter().map(|s| i16::from_le_bytes(*s)).collect();
        let loudest = samples.iter().map(|s| s.saturating_abs()).max().unwrap();
        (rate, channels, bits, samples.len() as f64 / f64::from(rate), loudest, *samples.last().unwrap())
    }

    #[test]
    fn built_in_sounds_are_short_mono_wav_files_that_end_in_silence() {
        for (sound, seconds) in [(Sound::Chime, 1.6), (Sound::Bell, 2.4), (Sound::Marimba, 1.0)] {
            let (rate, channels, bits, length, loudest, last) = describe(sound.built_in().unwrap());
            assert_eq!((rate, channels, bits), (44_100, 1, 16), "{sound:?}");
            assert!((length - seconds).abs() < 0.001, "{sound:?} lasts {length}");
            // loud enough to hear, with room left before clipping
            assert!((22_000..=23_500).contains(&loudest), "{sound:?} peaks at {loudest}");
            assert_eq!(last, 0, "{sound:?} must not end with a click");
        }
        for sound in [Sound::Off, Sound::Windows, Sound::Custom] {
            assert!(sound.built_in().is_none());
        }
    }

    #[test]
    fn the_three_built_in_sounds_differ() {
        let [chime, bell, marimba] = [Sound::Chime, Sound::Bell, Sound::Marimba].map(|s| s.built_in().unwrap());
        assert!(chime != bell && bell != marimba && chime != marimba);
    }

    #[test]
    fn the_format_follows_the_extension_whatever_its_case() {
        assert_eq!(Format::of("Bell tower.WAV"), Some(Format::Wav));
        assert_eq!(Format::of("song.Mp3"), Some(Format::Mp3));
        assert_eq!(Format::of("song.ogg"), None);
        assert_eq!(Format::of("wav"), None);
        assert_eq!(Format::of("archive.wav.zip"), None);
        assert_eq!((Format::Wav.ext(), Format::Wav.mime(), Format::Wav.stored()), ("wav", "audio/wav", "reminder-sound.wav".to_owned()));
        assert_eq!((Format::Mp3.ext(), Format::Mp3.mime(), Format::Mp3.stored()), ("mp3", "audio/mpeg", "reminder-sound.mp3".to_owned()));
    }

    #[test]
    fn the_first_bytes_must_be_those_of_a_sound() {
        assert!(Format::Wav.matches(b"RIFF\x24\x08\0\0WAVEfmt "));
        assert!(Format::Wav.matches(b"RIFF\0\0\0\0WAVE"));
        assert!(!Format::Wav.matches(b"RIFF\0\0\0\0WAV"));
        assert!(!Format::Wav.matches(b"RIFF\0\0\0\0AVI LIST"));
        assert!(!Format::Wav.matches(b"RIFX\0\0\0\0WAVEfmt "));
        assert!(!Format::Wav.matches(b""));
        assert!(Format::Mp3.matches(b"ID3\x04\0"));
        assert!(Format::Mp3.matches(&[0xFF, 0xFB, 0x90]));
        assert!(Format::Mp3.matches(&[0xFF, 0xE0]));
        assert!(!Format::Mp3.matches(&[0xFF, 0xDF, 0x90]));
        assert!(!Format::Mp3.matches(&[0xFE, 0xFB, 0x90]));
        assert!(!Format::Mp3.matches(&[0xFF]));
        assert!(!Format::Mp3.matches(b"ID"));
        assert!(!Format::Mp3.matches(b"RIFF\0\0\0\0WAVE"));
        assert!(!Format::Mp3.matches(b""));
    }

    #[test]
    fn the_chosen_file_is_copied_under_a_fixed_name_and_its_own_name_is_returned() {
        let dir = temp_dir("store");
        let picked = dir.join("Bell tower.WAV");
        std::fs::write(&picked, wav(64)).unwrap();
        let settings = dir.join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        assert_eq!(store_custom(&settings, &picked).unwrap(), "Bell tower.WAV");
        assert_eq!(std::fs::read(settings.join("reminder-sound.wav")).unwrap(), wav(64));
        assert_eq!(names(&settings), ["reminder-sound.wav"]);
        // the original may go away
        std::fs::remove_file(&picked).unwrap();
        let (bytes, mime) = load(Sound::Custom, Some("Bell tower.WAV"), &settings).unwrap();
        assert_eq!((bytes.as_ref(), mime), (wav(64).as_slice(), "audio/wav"));
    }

    #[test]
    fn a_new_file_of_the_other_type_replaces_the_old_one() {
        let dir = temp_dir("replace");
        let first = dir.join("a.wav");
        let second = dir.join("b.mp3");
        std::fs::write(&first, wav(32)).unwrap();
        std::fs::write(&second, b"ID3\x04\0\0\0\0\0\0").unwrap();
        let settings = dir.join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        store_custom(&settings, &first).unwrap();
        keep_only_custom(&settings, "a.wav");
        assert_eq!(store_custom(&settings, &second).unwrap(), "b.mp3");
        // until the settings name the new file, the old one is what they point to
        assert_eq!(names(&settings), ["reminder-sound.mp3", "reminder-sound.wav"]);
        keep_only_custom(&settings, "b.mp3");
        assert_eq!(names(&settings), ["reminder-sound.mp3"]);
        let (bytes, mime) = load(Sound::Custom, Some("b.mp3"), &settings).unwrap();
        assert_eq!((bytes.as_ref(), mime), (&b"ID3\x04\0\0\0\0\0\0"[..], "audio/mpeg"));
        store_custom(&settings, &first).unwrap();
        keep_only_custom(&settings, "a.wav");
        assert_eq!(names(&settings), ["reminder-sound.wav"]);
    }

    #[test]
    fn a_copy_that_cannot_be_written_leaves_the_sound_chosen_before() {
        let dir = temp_dir("keep");
        let picked = dir.join("new.mp3");
        std::fs::write(&picked, b"ID3\x04\0\0\0\0\0\0").unwrap();
        let settings = dir.join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        std::fs::write(settings.join("reminder-sound.wav"), wav(48)).unwrap();
        // a folder stands where the unfinished copy would be written
        std::fs::create_dir_all(settings.join("reminder-sound.mp3.tmp")).unwrap();
        assert_eq!(store_custom(&settings, &picked).unwrap_err().kind(), "other");
        assert_eq!(std::fs::read(settings.join("reminder-sound.wav")).unwrap(), wav(48));
        assert!(!settings.join("reminder-sound.mp3").exists());
    }

    /// What was cut off, in order
    #[derive(Clone, Default)]
    struct Stopped(std::sync::Arc<Mutex<Vec<u32>>>);

    struct Fake(u32, Stopped);

    impl Playing for Fake {
        fn stop(self) {
            self.1.0.lock().unwrap().push(self.0);
        }
    }

    impl Stopped {
        fn sound(&self, id: u32) -> Option<Fake> {
            Some(Fake(id, self.clone()))
        }

        fn list(&self) -> Vec<u32> {
            self.0.lock().unwrap().clone()
        }
    }

    #[test]
    fn a_new_sound_cuts_off_the_one_playing_and_takes_the_next_turn() {
        let stopped = Stopped::default();
        let turns = Turns::default();
        assert_eq!(turns.replace(stopped.sound(1)), Some(1));
        assert!(stopped.list().is_empty());
        assert_eq!(turns.replace(stopped.sound(2)), Some(2));
        assert_eq!(stopped.list(), [1]);
        // stopping is a turn too: the limit of the sound stopped must not find a later one under its number
        assert_eq!(turns.replace(None), Some(3));
        assert_eq!(stopped.list(), [1, 2]);
        assert_eq!(turns.replace(None), Some(4));
        assert_eq!(stopped.list(), [1, 2]);
    }

    #[test]
    fn the_next_sound_starts_only_after_the_one_playing_is_stopped() {
        let stopped = Stopped::default();
        let turns = Turns::default();
        turns.replace(stopped.sound(1));
        let seen = stopped.clone();
        let turn = turns.replace_with(None, || {
            assert_eq!(seen.list(), [1], "the old sound must be stopped before the new one starts");
            seen.sound(2)
        });
        assert_eq!(turn, Some(2));
        turns.replace(None);
        assert_eq!(stopped.list(), [1, 2]);
    }

    #[test]
    fn the_time_limit_stops_only_the_sound_it_was_set_for() {
        let stopped = Stopped::default();
        let turns = Turns::default();
        let first = turns.replace(stopped.sound(1)).unwrap();
        let second = turns.replace(stopped.sound(2)).unwrap();
        turns.stop_turn(first);
        assert_eq!(stopped.list(), [1], "the limit of the first sound must not cut the second");
        turns.stop_turn(second);
        assert_eq!(stopped.list(), [1, 2]);
        turns.stop_turn(second);
        assert_eq!(stopped.list(), [1, 2]);
        // the number of the turn stays: a sound started after the limit is the next one
        assert_eq!(turns.replace(stopped.sound(3)), Some(3));
        turns.stop_turn(second);
        assert!(!stopped.list().contains(&3));
    }

    #[test]
    fn a_sound_tried_out_does_not_start_once_the_settings_are_closed() {
        let stopped = Stopped::default();
        let turns = Turns::default();
        let visit = turns.visit();
        assert_eq!(turns.replace_with(Some(visit), || stopped.sound(1)), Some(1));
        assert_eq!(turns.replace_with(Some(visit), || stopped.sound(2)), Some(2), "another choice in the same visit is heard");
        assert!(turns.end_visit());
        assert_eq!(stopped.list(), [1, 2], "closing stops the sound being tried out");

        turns.replace(stopped.sound(3));
        assert_eq!(turns.replace_with(Some(visit), || panic!("the settings are closed")), None);
        assert_eq!(stopped.list(), [1, 2], "a reminder plays on");
        assert_eq!(turns.replace_with(Some(turns.visit()), || stopped.sound(4)), Some(4), "the settings opened again");
        assert_eq!(stopped.list(), [1, 2, 3]);
    }

    #[test]
    fn closing_the_settings_leaves_the_sound_of_a_reminder_alone() {
        let stopped = Stopped::default();
        let turns = Turns::default();
        turns.replace_with(Some(turns.visit()), || stopped.sound(1));
        turns.replace(stopped.sound(2));
        assert!(!turns.end_visit());
        assert_eq!(stopped.list(), [1], "only the new sound stopped the one tried out");
        turns.replace(None);
        assert_eq!(stopped.list(), [1, 2]);
    }

    #[test]
    fn every_closing_of_the_settings_silences_the_sounds_chosen_before_it() {
        let player = Player::default();
        for _ in 0..2 {
            let visit = player.visit();
            assert!(player.0.replace_with(Some(visit), || None).is_some());
            player.settings_closed();
            assert_eq!(player.0.replace_with(Some(visit), || panic!("the settings are closed")), None);
        }
    }

    fn names(dir: &Path) -> Vec<String> {
        let mut names: Vec<String> =
            std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        names.sort();
        names
    }

    #[test]
    fn a_file_that_is_not_a_sound_or_is_too_large_is_refused_and_nothing_is_copied() {
        let dir = temp_dir("refuse");
        let settings = dir.join("settings");
        std::fs::create_dir_all(&settings).unwrap();
        let kind = |r: Result<String>| r.unwrap_err().kind();

        let picture = dir.join("photo.png");
        std::fs::write(&picture, wav(32)).unwrap();
        assert_eq!(kind(store_custom(&settings, &picture)), "unsupported_file");

        let renamed = dir.join("notes.wav");
        std::fs::write(&renamed, b"just some text, long enough").unwrap();
        assert_eq!(kind(store_custom(&settings, &renamed)), "unsupported_file");

        let large = dir.join("large.wav");
        std::fs::write(&large, wav(101)).unwrap();
        assert_eq!(kind(store_custom_within(&settings, &large, 100)), "file_too_large");
        let fits = dir.join("fits.wav");
        std::fs::write(&fits, wav(100)).unwrap();
        assert!(std::fs::read_dir(&settings).unwrap().next().is_none());
        assert_eq!(store_custom_within(&settings, &fits, 100).unwrap(), "fits.wav");

        assert_eq!(kind(store_custom(&settings, &dir.join("missing.wav"))), "other");
        assert_eq!(kind(store_custom(&settings, Path::new(".."))), "unsupported_file");
    }

    #[test]
    fn the_users_file_is_kept_when_windows_keeps_apps_on_another_drive() {
        let dir = temp_dir("another-drive");
        let picked = dir.join("mine.wav");
        std::fs::write(&picked, wav(32)).unwrap();
        let settings = crate::replace::tests::redirected_dir("sound");
        assert_eq!(crate::replace::tests::on_another_drive(|| store_custom(&settings, &picked)).unwrap(), "mine.wav");
        assert_eq!(load(Sound::Custom, Some("mine.wav"), &settings).unwrap().0.as_ref(), wav(32));
    }

    #[test]
    fn the_limit_for_the_users_file_is_five_megabytes() {
        assert_eq!(MAX_BYTES, 5_242_880);
        assert_eq!(MAX_PLAY, Duration::from_secs(30));
    }

    #[test]
    fn a_built_in_sound_is_loaded_from_the_app_itself() {
        let dir = temp_dir("built-in");
        for sound in [Sound::Chime, Sound::Bell, Sound::Marimba] {
            let (bytes, mime) = load(sound, Some("ignored.mp3"), &dir).unwrap();
            assert_eq!(mime, "audio/wav");
            assert_eq!(bytes.as_ref(), sound.built_in().unwrap());
        }
    }

    #[test]
    fn nothing_of_its_own_to_play_without_a_file_or_with_off_and_windows() {
        let dir = temp_dir("nothing");
        assert!(load(Sound::Custom, Some("gone.wav"), &dir).is_none());
        assert!(load(Sound::Custom, None, &dir).is_none());
        assert!(load(Sound::Custom, Some("song.ogg"), &dir).is_none());
        std::fs::write(dir.join("reminder-sound.wav"), wav(32)).unwrap();
        assert!(load(Sound::Custom, Some("mine.wav"), &dir).is_some());
        // a file left in the folder is not played when another sound is chosen
        assert!(load(Sound::Off, Some("mine.wav"), &dir).is_none());
        assert!(load(Sound::Windows, Some("mine.wav"), &dir).is_none());
        // the name says mp3, the folder has only a wav
        assert!(load(Sound::Custom, Some("mine.mp3"), &dir).is_none());
    }

    /// Plays every sound through the speakers: `cargo test sound::tests::plays -- --ignored`
    #[test]
    #[ignore]
    fn plays() {
        for sound in [Sound::Chime, Sound::Bell, Sound::Marimba] {
            let handle = device::start(sound.built_in().unwrap(), "audio/wav").unwrap();
            std::thread::sleep(Duration::from_millis(2600));
            device::stop(handle);
        }
        device::system();
        std::thread::sleep(Duration::from_secs(2));
    }

    /// The hidden windows Windows makes for each media player ("MediaPlayer SMTC window - {guid}") in this process
    #[cfg(windows)]
    fn media_player_windows() -> usize {
        use windows_sys::Win32::Foundation::HWND;
        use windows_sys::Win32::System::Threading::GetCurrentProcessId;
        use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowExW, GetWindowTextW, GetWindowThreadProcessId};
        let mut count = 0;
        let mut after: HWND = std::ptr::null_mut();
        loop {
            // SAFETY: null parent, class and title list every top-level window after the given one
            after = unsafe { FindWindowExW(std::ptr::null_mut(), after, std::ptr::null(), std::ptr::null()) };
            if after.is_null() {
                return count;
            }
            let mut pid = 0;
            // SAFETY: after is a window handle just returned by FindWindowExW, pid is a valid out pointer
            unsafe { GetWindowThreadProcessId(after, &mut pid) };
            // SAFETY: no arguments
            if pid != unsafe { GetCurrentProcessId() } {
                continue;
            }
            let mut title = [0u16; 128];
            // SAFETY: the buffer holds 128 characters, as passed
            let len = unsafe { GetWindowTextW(after, title.as_mut_ptr(), 128) };
            if String::from_utf16_lossy(&title[..len as usize]).starts_with("MediaPlayer SMTC window") {
                count += 1;
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn playing_again_and_again_leaves_at_most_one_hidden_player_window() {
        let bytes = Sound::Chime.built_in().unwrap();
        for _ in 0..5 {
            Playing::stop(device::start(bytes, "audio/wav").unwrap());
        }
        assert!(media_player_windows() <= 1, "{} hidden player windows", media_player_windows());
    }
}
