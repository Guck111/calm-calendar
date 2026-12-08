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
    let written = unsafe { EmptyClipboard() } != 0 && private_entries(text).into_iter().all(|(format, data)| put(id(format), &data));
    unsafe { CloseClipboard() };
    written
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

    #[test]
    #[ignore = "replaces the text on the system clipboard"]
    fn windows_gets_the_link_with_the_marks_that_keep_it_out_of_clipboard_history_and_the_cloud() {
        let text = u32::from(CF_UNICODETEXT);
        let marks = KEEP_OUT_OF_HISTORY.map(|name| id(Format::Named(name)));
        let before = clipboard(&[text]).remove(0);

        assert!(copy_privately("https://accounts.google.com/?state=s"));
        let found = clipboard(&[text, marks[0], marks[1], marks[2]]);

        if let Some(before) = before {
            let units: Vec<u16> = before.as_chunks::<2>().0.iter().map(|&b| u16::from_le_bytes(b)).take_while(|&u| u != 0).collect();
            copy_privately(&String::from_utf16_lossy(&units));
        }
        assert_eq!(found[0].as_deref().map(|t| &t[..utf16("https://accounts.google.com/?state=s").len()]), Some(&utf16("https://accounts.google.com/?state=s")[..]));
        assert_eq!(found[1..].iter().map(|mark| mark.as_ref().map(|m| m[..4].to_vec())).collect::<Vec<_>>(), [Some(vec![0; 4]), Some(vec![0; 4]), Some(vec![0; 4])]);
    }
}
