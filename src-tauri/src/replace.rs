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
    use std::cell::{Cell, RefCell};
    use std::io::Error;
    use std::path::PathBuf;
    use std::rc::Rc;

    const ACCESS_DENIED: i32 = 5;
    const NOT_SAME_DEVICE: i32 = 17;

    /// What Windows answers to a rename in place of doing it
    type Refusal = Box<dyn FnMut(&Path, &Path) -> Option<i32>>;

    thread_local!(static REFUSAL: RefCell<Option<Refusal>> = const { RefCell::new(None) });

    pub(super) fn rename(from: &Path, to: impl AsRef<Path>) -> Result<()> {
        match REFUSAL.with_borrow_mut(|refusal| refusal.as_mut().and_then(|code| code(from, to.as_ref()))) {
            Some(code) => Err(Error::from_raw_os_error(code)),
            None => std::fs::rename(from, to),
        }
    }

    fn while_refused<T>(refusal: impl FnMut(&Path, &Path) -> Option<i32> + 'static, work: impl FnOnce() -> T) -> T {
        REFUSAL.set(Some(Box::new(refusal)));
        let done = work();
        REFUSAL.set(None);
        done
    }

    /// Refuses the first renames with these codes, one each, and does the ones after them
    pub(crate) fn refused<T>(codes: &'static [i32], work: impl FnOnce() -> T) -> T {
        let mut codes = codes.iter().copied();
        while_refused(move |_, _| codes.next(), work)
    }

    fn lies_there(file: &Path) -> bool {
        file.parent().is_some_and(|dir| dir.canonicalize().is_ok_and(|real| real.as_os_str() == dir.as_os_str()))
    }

    /// A rename is refused by any path but the real one, which starts with \\?\. Work that never asks for a refused
    /// rename went past `replace_file`
    pub(crate) fn on_another_drive<T>(work: impl FnOnce() -> T) -> T {
        let asked = Rc::new(Cell::new(false));
        let refused = asked.clone();
        let done = while_refused(
            move |from, to| {
                let real = lies_there(from) && lies_there(to);
                refused.set(refused.get() || !real);
                (!real).then_some(NOT_SAME_DEVICE)
            },
            work,
        );
        assert!(asked.get(), "no rename was refused");
        done
    }

    fn files(name: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("calm-calendar-replace-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let (finished, saved) = (dir.join("saved.json.tmp"), dir.join("saved.json"));
        std::fs::write(&finished, "new").unwrap();
        std::fs::write(&saved, "old").unwrap();
        (finished, saved)
    }

    fn text(file: &Path) -> String {
        std::fs::read_to_string(file).unwrap()
    }

    #[test]
    fn a_file_is_saved_when_windows_keeps_apps_on_another_drive() {
        let (finished, saved) = files("another-drive");
        on_another_drive(|| replace_file(&finished, &saved)).unwrap();
        assert_eq!(text(&saved), "new");
        assert!(!finished.exists());

        std::fs::remove_file(&saved).unwrap();
        std::fs::write(&finished, "the first one").unwrap();
        on_another_drive(|| replace_file(&finished, &saved)).unwrap();
        assert_eq!(text(&saved), "the first one");
        assert!(!finished.exists());
    }

    /// One more try than expected would save the file
    #[test]
    fn a_refused_file_leaves_the_old_one_whole_and_says_why() {
        let (finished, saved) = files("refused");
        let cases: [(&'static [i32], i32); 6] = [
            (&[ACCESS_DENIED], ACCESS_DENIED),
            (&[2], 2),
            (&[32], 32),
            (&[112], 112),
            (&[NOT_SAME_DEVICE, ACCESS_DENIED], ACCESS_DENIED),
            (&[NOT_SAME_DEVICE, NOT_SAME_DEVICE], NOT_SAME_DEVICE),
        ];
        for (codes, told) in cases {
            let error = refused(codes, || replace_file(&finished, &saved)).unwrap_err();
            assert_eq!(error.raw_os_error(), Some(told), "{codes:?}");
            assert_eq!(text(&saved), "old", "{codes:?}");
        }
    }

    #[test]
    fn a_finished_file_that_is_gone_keeps_the_reason_of_the_refusal() {
        let (finished, saved) = files("gone");
        std::fs::remove_file(&finished).unwrap();
        let error = refused(&[NOT_SAME_DEVICE], || replace_file(&finished, &saved)).unwrap_err();
        assert_eq!(error.raw_os_error(), Some(NOT_SAME_DEVICE));
        assert_eq!(text(&saved), "old");
    }
}
