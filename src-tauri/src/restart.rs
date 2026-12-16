//! Windows closes the packaged app to update it: an update the app asked the Store for, and the Store's own forced
//! one. Without this the app stayed closed after the update, and the reminders with it, until opened by hand.
//! Registered, it opens again by itself without arguments, with its main window, as after an update of the installer
//! build. Not after a crash, a hang or a restart of Windows.

use windows::Win32::System::Recovery::{REGISTER_APPLICATION_RESTART_FLAGS, RESTART_NO_CRASH, RESTART_NO_HANG, RESTART_NO_REBOOT, RegisterApplicationRestart};
use windows::core::PCWSTR;

const AFTER_UPDATE_ONLY: REGISTER_APPLICATION_RESTART_FLAGS =
    REGISTER_APPLICATION_RESTART_FLAGS(RESTART_NO_CRASH.0 | RESTART_NO_HANG.0 | RESTART_NO_REBOOT.0);

pub fn after_update() {
    if let Err(e) = unsafe { RegisterApplicationRestart(PCWSTR::null(), AFTER_UPDATE_ONLY) } {
        log::warn!("the app will not open again after an update of its package: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::after_update;
    use windows::Win32::System::Recovery::{GetApplicationRestartSettings, RESTART_NO_PATCH};
    use windows::Win32::System::Threading::GetCurrentProcess;

    fn registered_flags() -> u32 {
        let (mut size, mut flags) = (0u32, 0u32);
        unsafe { GetApplicationRestartSettings(GetCurrentProcess(), None, &mut size, Some(&mut flags)) }.expect("a registration");
        flags
    }

    #[test]
    fn the_app_opens_again_only_after_windows_closed_it_for_an_update() {
        after_update();
        let flags = registered_flags();
        assert_eq!(flags & RESTART_NO_PATCH.0, 0);
        assert_eq!(flags, 1 | 2 | 8);
    }
}
