//! A finished file takes the place of the saved one in the same folder: a crash leaves either the old file or the new
//! one, never a part. When Windows keeps apps on another drive, the settings folder of the package leads there, and a
//! rename by its usual path is refused as one between two drives (os error 17): the file is then renamed by its real path
#[cfg(not(test))]
use std::fs::rename;
use std::io::{ErrorKind, Result};
use std::path::Path;
#[cfg(test)]
use tests::rename;

pub(crate) fn replace_file(finished: &Path, saved: &Path) -> Result<()> {
    let refused = match rename(finished, saved) {
        Err(e) if e.kind() == ErrorKind::CrossesDevices => e,
        done => return done,
    };
    match (finished.canonicalize(), saved.file_name()) {
        (Ok(really), Some(name)) => rename(&really, really.with_file_name(name)),
        _ => Err(refused),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::cell::Cell;
    use std::io::Error;
    use std::path::PathBuf;

    const NOT_SAME_DEVICE: i32 = 17;
    const ACCESS_DENIED: i32 = 5;

    #[derive(Clone, Copy)]
    enum Windows {
        AsUsual,
        /// refuses what a packaged app on another drive is refused: a rename by any path but the real one
        OnAnotherDrive,
        Refuses(i32),
    }

    thread_local!(static WINDOWS: Cell<Windows> = const { Cell::new(Windows::AsUsual) });

    fn really_lies_there(path: &Path) -> bool {
        path.parent().is_some_and(|dir| dir.canonicalize().is_ok_and(|real| real.as_os_str() == dir.as_os_str()))
    }

    pub(super) fn rename(from: &Path, to: impl AsRef<Path>) -> Result<()> {
        let to = to.as_ref();
        match WINDOWS.get() {
            Windows::Refuses(code) => Err(Error::from_raw_os_error(code)),
            Windows::OnAnotherDrive if !(really_lies_there(from) && really_lies_there(to)) => Err(Error::from_raw_os_error(NOT_SAME_DEVICE)),
            _ => std::fs::rename(from, to),
        }
    }

    fn while_windows<T>(does: Windows, work: impl FnOnce() -> T) -> T {
        WINDOWS.set(does);
        let done = work();
        WINDOWS.set(Windows::AsUsual);
        done
    }

    pub(crate) fn on_another_drive<T>(work: impl FnOnce() -> T) -> T {
        while_windows(Windows::OnAnotherDrive, work)
    }

    /// Its real path starts with \\?\, so to Windows::OnAnotherDrive this one is not real, as the package sees its folder
    pub(crate) fn redirected_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("calm-calendar-replace-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn files(name: &str) -> (PathBuf, PathBuf) {
        let dir = redirected_dir(name);
        let (saved, finished) = (dir.join("saved.json"), dir.join("saved.json.tmp"));
        std::fs::write(&saved, "old").unwrap();
        std::fs::write(&finished, "new").unwrap();
        (saved, finished)
    }

    fn text(file: &Path) -> String {
        std::fs::read_to_string(file).unwrap()
    }

    #[test]
    fn a_file_is_saved_when_windows_keeps_apps_on_another_drive() {
        let (saved, finished) = files("another-drive");
        on_another_drive(|| replace_file(&finished, &saved)).unwrap();
        assert_eq!(text(&saved), "new");
        assert!(!finished.exists());

        std::fs::remove_file(&saved).unwrap();
        std::fs::write(&finished, "the first one").unwrap();
        on_another_drive(|| replace_file(&finished, &saved)).unwrap();
        assert_eq!(text(&saved), "the first one");
        assert!(!finished.exists());
    }

    #[test]
    fn a_refused_file_leaves_the_old_one_whole_and_says_why() {
        for code in [ACCESS_DENIED, NOT_SAME_DEVICE] {
            let (saved, finished) = files(&format!("refused-{code}"));
            let refused = while_windows(Windows::Refuses(code), || replace_file(&finished, &saved)).unwrap_err();
            assert_eq!(refused.raw_os_error(), Some(code));
            assert_eq!(text(&saved), "old");
        }
    }

    #[test]
    fn a_finished_file_that_is_gone_keeps_the_reason_of_the_refusal() {
        let (saved, finished) = files("gone");
        std::fs::remove_file(&finished).unwrap();
        let refused = on_another_drive(|| replace_file(&finished, &saved)).unwrap_err();
        assert_eq!(refused.raw_os_error(), Some(NOT_SAME_DEVICE));
        assert_eq!(text(&saved), "old");
    }
}
