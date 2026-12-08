use std::ptr::{copy_nonoverlapping, null_mut};
use std::thread::sleep;
use std::time::Duration;
use windows_sys::Win32::Foundation::GlobalFree;
use windows_sys::Win32::System::DataExchange::{CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData};
use windows_sys::Win32::System::Memory::{GMEM_MOVEABLE, GlobalAlloc, GlobalLock, GlobalUnlock};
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

pub fn copy_privately(text: &str) -> bool {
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
    (0..10).any(|_| unsafe { OpenClipboard(null_mut()) } != 0 || {
        sleep(Duration::from_millis(20));
        false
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
    use windows_sys::Win32::System::DataExchange::{GetClipboardData, IsClipboardFormatAvailable};
    use windows_sys::Win32::System::Memory::GlobalSize;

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
