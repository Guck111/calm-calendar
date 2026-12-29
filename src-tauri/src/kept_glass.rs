//! The Acrylic of Windows 11 turns into a solid color under a window drawn as inactive. The main window is drawn as
//! active also without the focus, so its glass stays; the price is a title bar that always looks active. Microsoft
//! does not promise that the Acrylic follows WM_NCACTIVATE: a Windows where it does not takes the glass away without
//! the focus, as if this file were not here.

use std::ptr::null_mut;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{DWMSBT_TRANSIENTWINDOW, DWMWA_SYSTEMBACKDROP_TYPE, DwmGetWindowAttribute};
use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{DefWindowProcW, GetForegroundWindow, SPI_GETHIGHCONTRAST, SystemParametersInfoW, WM_NCACTIVATE, WM_SETTINGCHANGE};

/// Where the messages registered by name begin. The window library draws the title bar anew for a chosen theme in one
/// of its own, past this file
const REGISTERED: u32 = 0xC000;
const NO_REPAINT: LPARAM = -1;

/// Call after each change of the glass, on the thread of the window
pub fn follow(hwnd: HWND) {
    follow_with(hwnd, contrast_theme);
}

fn follow_with(hwnd: HWND, contrast: fn() -> bool) {
    let kept = has_acrylic(hwnd);
    let changed = unsafe {
        if kept { SetWindowSubclass(hwnd, Some(kept_active), 0, contrast as usize) } else { RemoveWindowSubclass(hwnd, Some(kept_active), 0) }
    };
    if changed != 0 {
        draw(hwnd, kept && !contrast() || has_focus(hwnd));
    } else if kept {
        log::warn!("glass: Windows refused to keep it without the focus");
    }
}

/// Windows 10 has no such attribute, and its older blur stays without the focus by itself
fn has_acrylic(hwnd: HWND) -> bool {
    let mut backdrop = 0;
    let read = unsafe { DwmGetWindowAttribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE as u32, (&raw mut backdrop).cast(), size_of_val(&backdrop) as u32) };
    read == 0 && backdrop == DWMSBT_TRANSIENTWINDOW
}

fn has_focus(hwnd: HWND) -> bool {
    unsafe { GetForegroundWindow() == hwnd }
}

fn draw(hwnd: HWND, active: bool) {
    unsafe { DefWindowProcW(hwnd, WM_NCACTIVATE, active as WPARAM, 0) };
}

/// A contrast theme has no glass, and there the color of the title bar tells which window has the focus
fn contrast_theme() -> bool {
    let mut contrast = HIGHCONTRASTW { cbSize: size_of::<HIGHCONTRASTW>() as u32, dwFlags: 0, lpszDefaultScheme: null_mut() };
    let read = unsafe { SystemParametersInfoW(SPI_GETHIGHCONTRAST, contrast.cbSize, (&raw mut contrast).cast(), 0) };
    read != 0 && contrast.dwFlags & HCF_HIGHCONTRASTON != 0
}

unsafe extern "system" fn kept_active(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, contrast: usize) -> LRESULT {
    let contrast = unsafe { std::mem::transmute::<usize, fn() -> bool>(contrast) };
    let loses_focus = message == WM_NCACTIVATE && wparam == 0 && !contrast();
    // the window library still learns that the focus is gone
    let answer = unsafe { DefSubclassProc(hwnd, message, wparam, if loses_focus { NO_REPAINT } else { lparam }) };
    // the setting changed may be the contrast theme
    if loses_focus || message == WM_SETTINGCHANGE || message >= REGISTERED {
        draw(hwnd, !contrast() || has_focus(hwnd));
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::ptr::null;
    use windows_sys::Win32::Graphics::Dwm::{DWMSBT_NONE, DwmSetWindowAttribute};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GWLP_WNDPROC, GetWindowInfo, SendMessageW, SetWindowLongPtrW, WINDOWINFO, WM_SETTEXT, WS_ACTIVECAPTION, WS_OVERLAPPEDWINDOW,
    };

    const NEW_THEME: u32 = REGISTERED;
    const ANOTHER_WINDOW: LPARAM = 0x506;

    thread_local!(static REACHED: RefCell<Vec<(u32, WPARAM, LPARAM)>> = const { RefCell::new(Vec::new()) });

    /// The window library: it hears every message, and draws the title bar by itself for a new theme
    unsafe extern "system" fn library(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        REACHED.with_borrow_mut(|reached| reached.push((message, wparam, lparam)));
        if message == NEW_THEME {
            draw(hwnd, true);
            draw(hwnd, false);
            return 7;
        }
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    struct HiddenWindow(HWND);

    impl HiddenWindow {
        fn new(acrylic: bool, contrast: fn() -> bool) -> Self {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let hwnd = unsafe { CreateWindowExW(0, class.as_ptr(), null(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), null_mut(), null()) };
            assert!(!hwnd.is_null());
            unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, library as *const () as isize) };
            let window = Self(hwnd);
            window.set_glass(acrylic, contrast);
            window
        }

        fn set_glass(&self, acrylic: bool, contrast: fn() -> bool) {
            let backdrop = if acrylic { DWMSBT_TRANSIENTWINDOW } else { DWMSBT_NONE };
            let set = unsafe { DwmSetWindowAttribute(self.0, DWMWA_SYSTEMBACKDROP_TYPE as u32, (&raw const backdrop).cast(), size_of_val(&backdrop) as u32) };
            assert_eq!(set, 0, "Windows 11 22H2 or later runs this test");
            follow_with(self.0, contrast);
        }

        fn send(&self, message: u32, wparam: WPARAM, lparam: LPARAM) -> (LRESULT, Vec<(u32, WPARAM, LPARAM)>) {
            REACHED.take();
            (unsafe { SendMessageW(self.0, message, wparam, lparam) }, REACHED.take())
        }

        fn drawn_active(&self) -> bool {
            let mut info = WINDOWINFO { cbSize: size_of::<WINDOWINFO>() as u32, ..Default::default() };
            assert_ne!(unsafe { GetWindowInfo(self.0, &mut info) }, 0);
            info.dwWindowStatus == WS_ACTIVECAPTION
        }
    }

    impl Drop for HiddenWindow {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    #[test]
    fn a_window_with_the_acrylic_is_drawn_as_active_without_the_focus_and_the_library_hears_that_it_is_gone() {
        let window = HiddenWindow::new(true, || false);
        assert!(window.drawn_active(), "put on while another window has the focus");
        window.send(WM_NCACTIVATE, 1, 0);
        assert_eq!(window.send(WM_NCACTIVATE, 0, ANOTHER_WINDOW), (1, vec![(WM_NCACTIVATE, 0, NO_REPAINT)]));
        assert!(window.drawn_active());
    }

    #[test]
    fn a_theme_chosen_while_another_window_has_the_focus_keeps_the_glass() {
        let window = HiddenWindow::new(true, || false);
        assert_eq!(window.send(NEW_THEME, 3, 4), (7, vec![(NEW_THEME, 3, 4)]));
        assert!(window.drawn_active());
    }

    #[test]
    fn a_window_without_the_acrylic_or_in_a_contrast_theme_is_drawn_as_windows_wants() {
        for (acrylic, contrast) in [(false, (|| false) as fn() -> bool), (true, || true)] {
            let window = HiddenWindow::new(acrylic, contrast);
            assert!(!window.drawn_active(), "{acrylic}");
            window.send(WM_NCACTIVATE, 1, 0);
            assert!(window.drawn_active(), "{acrylic}");
            assert_eq!(window.send(WM_NCACTIVATE, 0, ANOTHER_WINDOW).1, [(WM_NCACTIVATE, 0, ANOTHER_WINDOW)]);
            assert!(!window.drawn_active(), "{acrylic}");
            window.send(NEW_THEME, 0, 0);
            assert!(!window.drawn_active(), "{acrylic}");
        }
    }

    #[test]
    fn a_contrast_theme_switched_on_or_off_while_another_window_has_the_focus_is_followed_at_once() {
        thread_local!(static CONTRAST: Cell<bool> = const { Cell::new(false) });
        let window = HiddenWindow::new(true, || CONTRAST.get());
        for on in [true, false] {
            CONTRAST.set(on);
            assert_eq!(window.send(WM_SETTINGCHANGE, 0, 0).1, [(WM_SETTINGCHANGE, 0, 0)]);
            assert_eq!(window.drawn_active(), !on);
        }
    }

    #[test]
    fn the_glass_switched_off_leaves_the_window_to_windows_at_once() {
        let window = HiddenWindow::new(true, || false);
        window.set_glass(false, || false);
        assert!(!window.drawn_active());
        window.send(WM_NCACTIVATE, 1, 0);
        window.send(WM_NCACTIVATE, 0, 0);
        assert!(!window.drawn_active());
        window.set_glass(true, || false);
        assert!(window.drawn_active());
    }

    #[test]
    fn other_messages_pass_as_they_are() {
        let window = HiddenWindow::new(true, || false);
        for message in [(WM_NCACTIVATE, 1, ANOTHER_WINDOW), (WM_SETTEXT, 0, 0)] {
            assert_eq!(window.send(message.0, message.1, message.2).1, [message]);
        }
    }
}
