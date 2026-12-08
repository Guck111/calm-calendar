use std::ptr::{copy_nonoverlapping, null_mut};
use std::thread::sleep;
use std::time::Duration;
use windows_sys::Win32::Foundation::GlobalFree;
use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, GetClipboardData, GetClipboardSequenceNumber, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalSize, GlobalUnlock};
use windows_sys::Win32::System::Ole::CF_UNICODETEXT;

const KEEP_OUT_OF_HISTORY: [&str; 3] = ["ExcludeClipboardContentFromMonitorProcessing", "CanIncludeInClipboardHistory", "CanUploadToCloudClipboard"];

#[derive(Debug, PartialEq)]
enum Format {
    Text,
    Named(&'static str),
}

fn private_entries(text: &str) -> Vec<(Format, Vec<u8>)> {
    let text = wide(text).into_iter().flat_map(u16::to_le_bytes).collect();
    let no = 0u32.to_le_bytes().to_vec();
    std::iter::once((Format::Text, text)).chain(KEEP_OUT_OF_HISTORY.map(|name| (Format::Named(name), no.clone()))).collect()
}

const TRIES: usize = 10;

/// The link and the number Windows gave the clipboard right after it was copied. Dropped, it takes the link off
/// again, unless something else was copied since
pub struct Copied(Option<(u32, String)>);

impl Drop for Copied {
    fn drop(&mut self) {
        if let Some((sequence, link)) = self.0.take() {
            // another app may hold the clipboard: its wait holds up no one
            std::thread::spawn(move || take_off(sequence, &link));
        }
    }
}

impl crate::oauth::CopiedLink for Copied {
    fn take_off_now(mut self: Box<Self>) {
        if let Some((sequence, link)) = self.0.take() {
            take_off(sequence, &link);
        }
    }
}

pub fn copy_link(text: &str) -> Option<Copied> {
    copy_privately(text).then(|| Copied(Some((sequence(), text.to_owned()))))
}

fn sequence() -> u32 {
    unsafe { GetClipboardSequenceNumber() }
}

/// Empties the clipboard if nothing changed it since `copied` and it still holds the link: another app may have
/// copied right after the link, before its number was read
fn take_off(copied: u32, link: &str) -> bool {
    if sequence() != copied || !open() {
        return false;
    }
    let taken = sequence() == copied && holds(link) && empty();
    unsafe { CloseClipboard() };
    taken
}

fn holds(text: &str) -> bool {
    let expected = wide(text);
    unsafe {
        let memory = GetClipboardData(u32::from(CF_UNICODETEXT));
        let source = GlobalLock(memory).cast::<u16>();
        if source.is_null() {
            return false;
        }
        let same = GlobalSize(memory) / 2 >= expected.len() && std::slice::from_raw_parts(source, expected.len()) == expected;
        GlobalUnlock(memory);
        same
    }
}

fn copy_privately(text: &str) -> bool {
    if !open() {
        return false;
    }
    let written = fill(private_entries(text), empty, |format, data| put(id(format), data));
    unsafe { CloseClipboard() };
    written
}

/// All of the entries or none: the link without its marks would go into clipboard history and the cloud
fn fill(entries: Vec<(Format, Vec<u8>)>, mut empty: impl FnMut() -> bool, mut put: impl FnMut(Format, &[u8]) -> bool) -> bool {
    let written = empty() && entries.into_iter().all(|(format, data)| put(format, &data));
    if !written {
        empty();
    }
    written
}

fn empty() -> bool {
    unsafe { EmptyClipboard() != 0 }
}

fn open() -> bool {
    retried(|| unsafe { OpenClipboard(null_mut()) } != 0, || sleep(Duration::from_millis(20)))
}

/// A pause between the tries, none after the last one
fn retried(mut attempt: impl FnMut() -> bool, mut pause: impl FnMut()) -> bool {
    (0..TRIES).any(|n| {
        if n > 0 {
            pause();
        }
        attempt()
    })
}

fn id(format: Format) -> u32 {
    match format {
        Format::Text => u32::from(CF_UNICODETEXT),
        Format::Named(name) => unsafe { RegisterClipboardFormatW(wide(name).as_ptr()) },
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn put(format: u32, data: &[u8]) -> bool {
    unsafe {
        let memory = GlobalAlloc(GMEM_MOVEABLE, data.len());
        let target = GlobalLock(memory);
        if target.is_null() {
            GlobalFree(memory);
            return false;
        }
        copy_nonoverlapping(data.as_ptr(), target.cast::<u8>(), data.len());
        GlobalUnlock(memory);
        let placed = !SetClipboardData(format, memory).is_null();
        if !placed {
            GlobalFree(memory);
        }
        placed
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use windows_sys::Win32::System::DataExchange::IsClipboardFormatAvailable;

    fn utf16(text: &str) -> Vec<u8> {
        text.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
    }

    #[test]
    fn the_sign_in_link_goes_on_the_clipboard_as_text_marked_to_stay_out_of_clipboard_history_and_the_cloud() {
        assert_eq!(
            private_entries("https://accounts.google.com/?state=é"),
            vec![
                (Format::Text, utf16("https://accounts.google.com/?state=é")),
                (Format::Named("ExcludeClipboardContentFromMonitorProcessing"), vec![0; 4]),
                (Format::Named("CanIncludeInClipboardHistory"), vec![0; 4]),
                (Format::Named("CanUploadToCloudClipboard"), vec![0; 4]),
            ]
        );
    }

    fn read(format: u32) -> Option<Vec<u8>> {
        unsafe {
            if IsClipboardFormatAvailable(format) == 0 {
                return None;
            }
            let memory = GetClipboardData(format);
            let source = GlobalLock(memory);
            let data = std::slice::from_raw_parts(source.cast::<u8>(), GlobalSize(memory)).to_vec();
            GlobalUnlock(memory);
            Some(data)
        }
    }

    fn clipboard(formats: &[u32]) -> Vec<Option<Vec<u8>>> {
        assert!(open());
        let found = formats.iter().map(|&format| read(format)).collect();
        unsafe { CloseClipboard() };
        found
    }

    /// Keeps the clipboard open for a window of its own, as another app would, for the time given
    fn held_by_another_app(time: Duration) -> std::thread::JoinHandle<()> {
        use windows_sys::Win32::UI::WindowsAndMessaging::{CreateWindowExW, DestroyWindow, HWND_MESSAGE};
        let (opened, open_now) = std::sync::mpsc::channel();
        let holder = std::thread::spawn(move || unsafe {
            let class = wide("STATIC");
            let window = CreateWindowExW(0, class.as_ptr(), null_mut(), 0, 0, 0, 0, 0, HWND_MESSAGE, null_mut(), null_mut(), null_mut());
            assert!(!window.is_null());
            assert!(OpenClipboard(window) != 0);
            opened.send(()).unwrap();
            sleep(time);
            CloseClipboard();
            DestroyWindow(window);
        });
        open_now.recv().unwrap();
        holder
    }

    /// Fills a clipboard kept in memory: what was emptied and put, in order, and whether it worked
    fn filled(empties: bool, fails_on: Option<Format>) -> (bool, Vec<String>) {
        let steps = std::cell::RefCell::new(Vec::new());
        let written = fill(
            private_entries("https://accounts.google.com/?state=s"),
            || {
                steps.borrow_mut().push("empty".to_owned());
                empties
            },
            |format, _| {
                let fails = fails_on.as_ref() == Some(&format);
                steps.borrow_mut().push(format!("{format:?}"));
                !fails
            },
        );
        (written, steps.into_inner())
    }

    #[test]
    fn the_link_goes_on_an_emptied_clipboard_with_all_its_marks() {
        assert_eq!(
            filled(true, None),
            (
                true,
                vec![
                    "empty".to_owned(),
                    "Text".to_owned(),
                    "Named(\"ExcludeClipboardContentFromMonitorProcessing\")".to_owned(),
                    "Named(\"CanIncludeInClipboardHistory\")".to_owned(),
                    "Named(\"CanUploadToCloudClipboard\")".to_owned(),
                ]
            )
        );
    }

    #[test]
    fn a_mark_that_does_not_go_on_stops_the_copy_and_takes_the_link_off_again() {
        assert_eq!(
            filled(true, Some(Format::Named("CanIncludeInClipboardHistory"))),
            (
                false,
                vec![
                    "empty".to_owned(),
                    "Text".to_owned(),
                    "Named(\"ExcludeClipboardContentFromMonitorProcessing\")".to_owned(),
                    "Named(\"CanIncludeInClipboardHistory\")".to_owned(),
                    "empty".to_owned(),
                ]
            )
        );
    }

    #[test]
    fn a_clipboard_that_cannot_be_emptied_gets_nothing() {
        assert_eq!(filled(false, None), (false, vec!["empty".to_owned(), "empty".to_owned()]));
    }

    /// How many tries and pauses it takes when the try given by `works_at` works (counting from 1)
    fn tries(works_at: Option<usize>) -> (bool, Vec<&'static str>) {
        let steps = std::cell::RefCell::new(Vec::new());
        let mut tried = 0;
        let opened = retried(
            || {
                tried += 1;
                steps.borrow_mut().push("try");
                Some(tried) == works_at
            },
            || steps.borrow_mut().push("pause"),
        );
        (opened, steps.into_inner())
    }

    #[test]
    fn a_clipboard_free_at_once_is_opened_without_a_pause() {
        assert_eq!(tries(Some(1)), (true, vec!["try"]));
    }

    #[test]
    fn a_busy_clipboard_is_tried_again_after_a_pause() {
        assert_eq!(tries(Some(3)), (true, vec!["try", "pause", "try", "pause", "try"]));
    }

    #[test]
    fn a_clipboard_busy_for_every_try_is_given_up_on_without_a_pause_after_the_last() {
        let (opened, steps) = tries(None);
        assert!(!opened);
        assert_eq!(steps.iter().filter(|&&step| step == "try").count(), TRIES);
        assert_eq!(steps.iter().filter(|&&step| step == "pause").count(), TRIES - 1);
        assert_eq!(steps.last(), Some(&"try"));
    }

    #[test]
    #[ignore = "opens the system clipboard"]
    fn a_clipboard_another_app_keeps_open_is_given_up_on_after_a_few_tries() {
        let holder = held_by_another_app(Duration::from_millis(600));
        assert!(!open());
        holder.join().unwrap();
    }

    #[test]
    #[ignore = "opens the system clipboard"]
    fn a_clipboard_another_app_lets_go_of_soon_is_waited_for() {
        let holder = held_by_another_app(Duration::from_millis(60));
        assert!(open());
        unsafe { CloseClipboard() };
        holder.join().unwrap();
    }

    /// Runs the test and puts back the text that was on the clipboard before it
    fn keeping_the_text_on_the_clipboard<T>(test: impl FnOnce() -> T) -> T {
        let before = clipboard(&[u32::from(CF_UNICODETEXT)]).remove(0);
        let result = test();
        if let Some(before) = before {
            let units: Vec<u16> = before.as_chunks::<2>().0.iter().map(|&b| u16::from_le_bytes(b)).take_while(|&u| u != 0).collect();
            copy_privately(&String::from_utf16_lossy(&units));
        }
        result
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn a_link_whose_marks_failed_to_go_on_the_clipboard_is_taken_off_it() {
        let (written, found) = keeping_the_text_on_the_clipboard(|| {
            assert!(open());
            let written = fill(private_entries("https://accounts.google.com/?state=s"), empty, |format, data| {
                format == Format::Text && put(id(format), data)
            });
            unsafe { CloseClipboard() };
            (written, clipboard(&[u32::from(CF_UNICODETEXT)]))
        });
        assert!(!written);
        assert_eq!(found, [None]);
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn the_link_of_a_sign_in_that_ended_is_taken_off_the_clipboard() {
        let (taken, found) = keeping_the_text_on_the_clipboard(|| {
            assert!(copy_privately("https://accounts.google.com/?state=s"));
            (take_off(sequence(), "https://accounts.google.com/?state=s"), clipboard(&[u32::from(CF_UNICODETEXT)]))
        });
        assert!(taken);
        assert_eq!(found, [None]);
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn what_another_app_copied_before_the_number_of_the_link_was_read_stays_on_the_clipboard() {
        let (taken, found) = keeping_the_text_on_the_clipboard(|| {
            assert!(copy_privately("https://accounts.google.com/?state=s"));
            assert!(copy_privately("copied right after"));
            (take_off(sequence(), "https://accounts.google.com/?state=s"), clipboard(&[u32::from(CF_UNICODETEXT)]))
        });
        assert!(!taken);
        assert_eq!(found, [Some(utf16("copied right after"))]);
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn at_the_exit_the_link_leaves_the_clipboard_before_the_call_returns() {
        use crate::oauth::CopiedLink;
        let found = keeping_the_text_on_the_clipboard(|| {
            let copied = copy_link("https://accounts.google.com/?state=s").unwrap();
            Box::new(copied).take_off_now();
            clipboard(&[u32::from(CF_UNICODETEXT)])
        });
        assert_eq!(found, [None]);
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn what_was_copied_after_the_link_stays_on_the_clipboard() {
        let (taken, found) = keeping_the_text_on_the_clipboard(|| {
            assert!(copy_privately("https://accounts.google.com/?state=s"));
            let copied = sequence();
            assert!(copy_privately("copied since"));
            (take_off(copied, "https://accounts.google.com/?state=s"), clipboard(&[u32::from(CF_UNICODETEXT)]))
        });
        assert!(!taken);
        assert_eq!(found, [Some(utf16("copied since"))]);
    }

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn windows_gets_the_link_with_the_marks_that_keep_it_out_of_clipboard_history_and_the_cloud() {
        let text = u32::from(CF_UNICODETEXT);
        let marks = KEEP_OUT_OF_HISTORY.map(|name| id(Format::Named(name)));
        let found = keeping_the_text_on_the_clipboard(|| {
            assert!(copy_privately("https://accounts.google.com/?state=s"));
            clipboard(&[text, marks[0], marks[1], marks[2]])
        });
        assert_eq!(found[0].as_deref().map(|t| &t[..utf16("https://accounts.google.com/?state=s").len()]), Some(&utf16("https://accounts.google.com/?state=s")[..]));
        assert_eq!(found[1..].iter().map(|mark| mark.as_ref().map(|m| m[..4].to_vec())).collect::<Vec<_>>(), [Some(vec![0; 4]), Some(vec![0; 4]), Some(vec![0; 4])]);
    }
}
