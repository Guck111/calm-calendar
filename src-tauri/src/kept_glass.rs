//! The Acrylic of Windows 11 turns into a solid color under a window drawn as inactive. The main window is drawn as
//! active also without the focus, so its glass stays, and the paler text of its title bar tells that the focus is gone.
//! Microsoft does not promise that the Acrylic follows WM_NCACTIVATE: a Windows where it does not takes the glass away
//! without the focus, as if this file were not here.

use std::ptr::null_mut;
use windows_sys::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{
    DWMSBT_TRANSIENTWINDOW, DWMWA_COLOR_DEFAULT, DWMWA_SYSTEMBACKDROP_TYPE, DWMWA_TEXT_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE, DwmGetWindowAttribute, DwmSetWindowAttribute,
};
use windows_sys::Win32::UI::Accessibility::{HCF_HIGHCONTRASTON, HIGHCONTRASTW};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    DefWindowProcW, GetForegroundWindow, KillTimer, SPI_GETHIGHCONTRAST, SetTimer, SystemParametersInfoW, WM_NCACTIVATE, WM_SETTINGCHANGE, WM_TIMER,
};

/// Where the messages registered by name begin. The window library draws the title bar anew for a chosen theme in one
/// of its own, past this file
const REGISTERED: u32 = 0xC000;
const NO_REPAINT: LPARAM = -1;

/// After a change of the theme Windows 11 at times leaves its solid color under the active window, until the window turns
/// inactive and active once more. Right after the change that does not help, 300 ms later it did in every try
const NEW_THEME_TIMER: usize = 506;
const NEW_THEME_SETTLES_MS: u32 = 300;

/// The text of the title bar without the focus: 0.7 of black or white over the solid color Windows has for the
/// Acrylic of the theme, #D3D3D3 or #545454
const PALER_ON_LIGHT: COLORREF = 0x3F_3F_3F;
const PALER_ON_DARK: COLORREF = 0xCC_CC_CC;

/// What the person has chosen for the title bars in Windows
#[derive(Clone, Copy, Debug, PartialEq)]
enum TitleBars {
    Plain,
    /// in the accent color, on which only Windows knows a readable text
    Accent,
    /// a contrast theme: it has no glass, and there the title bar tells which window has the focus
    Contrast,
}

/// Call after each change of the glass, on the thread of the window
pub fn follow(hwnd: HWND) {
    follow_with(hwnd, title_bars);
}

fn follow_with(hwnd: HWND, title_bars: fn() -> TitleBars) {
    let kept = has_acrylic(hwnd);
    let changed = unsafe {
        if kept { SetWindowSubclass(hwnd, Some(kept_active), 0, title_bars as usize) } else { RemoveWindowSubclass(hwnd, Some(kept_active), 0) }
    };
    if !kept {
        unsafe { KillTimer(hwnd, NEW_THEME_TIMER) };
    }
    if changed != 0 {
        draw(hwnd, kept, title_bars(), has_focus(hwnd));
    } else if kept {
        log::warn!("glass: Windows refused to keep it without the focus");
    }
}

/// Windows 10 has no such attribute, and its older blur stays without the focus by itself
fn has_acrylic(hwnd: HWND) -> bool {
    attribute(hwnd, DWMWA_SYSTEMBACKDROP_TYPE) == Some(DWMSBT_TRANSIENTWINDOW)
}

fn attribute(hwnd: HWND, name: i32) -> Option<i32> {
    let mut value = 0;
    let read = unsafe { DwmGetWindowAttribute(hwnd, name as u32, (&raw mut value).cast(), size_of_val(&value) as u32) };
    (read == 0).then_some(value)
}

fn has_focus(hwnd: HWND) -> bool {
    unsafe { GetForegroundWindow() == hwnd }
}

/// The color after the title bar: before it, Windows shows the window as inactive for a moment
fn draw(hwnd: HWND, glass: bool, title_bars: TitleBars, focused: bool) {
    let kept = glass && title_bars != TitleBars::Contrast;
    unsafe { DefWindowProcW(hwnd, WM_NCACTIVATE, (kept || focused) as WPARAM, 0) };
    let paler = glass && title_bars == TitleBars::Plain && !focused;
    color_text(hwnd, text_color(paler, attribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE)));
}

/// dark: None when Windows does not tell the theme of the title bar, so no color of ours could be sure to be readable
fn text_color(paler: bool, dark: Option<i32>) -> COLORREF {
    match dark {
        Some(0) if paler => PALER_ON_LIGHT,
        Some(_) if paler => PALER_ON_DARK,
        _ => DWMWA_COLOR_DEFAULT,
    }
}

fn color_text(hwnd: HWND, color: COLORREF) {
    // Windows does not tell the color back
    #[cfg(test)]
    tests::TEXT.set(color);
    unsafe { DwmSetWindowAttribute(hwnd, DWMWA_TEXT_COLOR as u32, (&raw const color).cast(), size_of_val(&color) as u32) };
}

fn title_bars() -> TitleBars {
    let accent = || windows_registry::CURRENT_USER.open(r"Software\Microsoft\Windows\DWM").and_then(|key| key.get_u32("ColorPrevalence")).is_ok_and(|on| on != 0);
    if contrast_theme() {
        TitleBars::Contrast
    } else if accent() {
        TitleBars::Accent
    } else {
        TitleBars::Plain
    }
}

fn contrast_theme() -> bool {
    let mut contrast = HIGHCONTRASTW { cbSize: size_of::<HIGHCONTRASTW>() as u32, dwFlags: 0, lpszDefaultScheme: null_mut() };
    let read = unsafe { SystemParametersInfoW(SPI_GETHIGHCONTRAST, contrast.cbSize, (&raw mut contrast).cast(), 0) };
    read != 0 && contrast.dwFlags & HCF_HIGHCONTRASTON != 0
}

unsafe extern "system" fn kept_active(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM, _: usize, title_bars: usize) -> LRESULT {
    let title_bars = unsafe { std::mem::transmute::<usize, fn() -> TitleBars>(title_bars) };
    if message == WM_TIMER && wparam == NEW_THEME_TIMER {
        unsafe {
            KillTimer(hwnd, NEW_THEME_TIMER);
            DefWindowProcW(hwnd, WM_NCACTIVATE, 0, 0);
        }
        draw(hwnd, true, title_bars(), has_focus(hwnd));
        return 0;
    }
    let loses_focus = message == WM_NCACTIVATE && wparam == 0 && title_bars() != TitleBars::Contrast;
    if message == WM_NCACTIVATE && wparam != 0 {
        color_text(hwnd, DWMWA_COLOR_DEFAULT);
    }
    // the window library still learns that the focus is gone
    let answer = unsafe { DefSubclassProc(hwnd, message, wparam, if loses_focus { NO_REPAINT } else { lparam }) };
    // the setting changed may be the one of the title bars
    let new_theme = message == WM_SETTINGCHANGE || message >= REGISTERED;
    if new_theme {
        unsafe { SetTimer(hwnd, NEW_THEME_TIMER, NEW_THEME_SETTLES_MS, None) };
    }
    if loses_focus || new_theme {
        draw(hwnd, true, title_bars(), if loses_focus { false } else { has_focus(hwnd) });
    }
    answer
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::{Cell, RefCell};
    use std::ptr::null;
    use windows_sys::Win32::Graphics::Dwm::DWMSBT_NONE;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DestroyWindow, GWLP_WNDPROC, GetWindowInfo, SendMessageW, SetWindowLongPtrW, WINDOWINFO, WM_SETTEXT, WS_ACTIVECAPTION, WS_OVERLAPPEDWINDOW,
    };

    const NEW_THEME: u32 = REGISTERED;
    const ANOTHER_WINDOW: LPARAM = 0x506;

    thread_local!(pub(super) static TEXT: Cell<COLORREF> = const { Cell::new(DWMWA_COLOR_DEFAULT) });
    thread_local!(static REACHED: RefCell<Vec<(u32, WPARAM, LPARAM)>> = const { RefCell::new(Vec::new()) });

    /// The window library: it hears every message, and draws the title bar by itself for a new theme
    unsafe extern "system" fn library(hwnd: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        REACHED.with_borrow_mut(|reached| reached.push((message, wparam, lparam)));
        if message == NEW_THEME {
            for active in [1, 0] {
                unsafe { DefWindowProcW(hwnd, WM_NCACTIVATE, active, 0) };
            }
            return 7;
        }
        unsafe { DefWindowProcW(hwnd, message, wparam, lparam) }
    }

    struct HiddenWindow(HWND);

    impl HiddenWindow {
        fn new(acrylic: bool, title_bars: fn() -> TitleBars) -> Self {
            let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
            let hwnd = unsafe { CreateWindowExW(0, class.as_ptr(), null(), WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, null_mut(), null_mut(), null_mut(), null()) };
            assert!(!hwnd.is_null());
            unsafe { SetWindowLongPtrW(hwnd, GWLP_WNDPROC, library as *const () as isize) };
            let window = Self(hwnd);
            window.set_glass(acrylic, title_bars);
            window
        }

        fn set_glass(&self, acrylic: bool, title_bars: fn() -> TitleBars) {
            self.set(DWMWA_SYSTEMBACKDROP_TYPE, if acrylic { DWMSBT_TRANSIENTWINDOW } else { DWMSBT_NONE });
            follow_with(self.0, title_bars);
        }

        fn set(&self, attribute: i32, value: i32) {
            let set = unsafe { DwmSetWindowAttribute(self.0, attribute as u32, (&raw const value).cast(), size_of_val(&value) as u32) };
            assert_eq!(set, 0, "Windows 11 22H2 or later runs this test");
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
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        assert!(window.drawn_active(), "put on while another window has the focus");
        window.send(WM_NCACTIVATE, 1, 0);
        assert_eq!(window.send(WM_NCACTIVATE, 0, ANOTHER_WINDOW), (1, vec![(WM_NCACTIVATE, 0, -1)]));
        assert!(window.drawn_active());
    }

    #[test]
    fn a_theme_chosen_while_another_window_has_the_focus_keeps_the_glass() {
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        assert_eq!(window.send(NEW_THEME, 3, 4), (7, vec![(NEW_THEME, 3, 4)]));
        assert!(window.drawn_active());
    }

    #[test]
    fn the_glass_is_drawn_once_more_when_a_new_theme_has_settled() {
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        let waits = || unsafe { KillTimer(window.0, NEW_THEME_TIMER) != 0 };
        window.send(WM_NCACTIVATE, 0, 0);
        assert!(!waits());
        for message in [NEW_THEME, WM_SETTINGCHANGE] {
            window.send(message, 0, 0);
            assert!(waits(), "{message:#x}");
        }
        window.send(NEW_THEME, 0, 0);
        unsafe { DefWindowProcW(window.0, WM_NCACTIVATE, 0, 0) };
        assert_eq!(window.send(WM_TIMER, NEW_THEME_TIMER, 0), (0, vec![]));
        assert!(window.drawn_active());
        assert!(!waits(), "once");
        window.send(NEW_THEME, 0, 0);
        window.set_glass(false, || TitleBars::Plain);
        assert!(!waits(), "the glass is off");
    }

    #[test]
    fn a_window_without_the_acrylic_or_in_a_contrast_theme_is_drawn_as_windows_wants() {
        for (acrylic, title_bars) in [(false, (|| TitleBars::Plain) as fn() -> TitleBars), (true, || TitleBars::Contrast)] {
            let window = HiddenWindow::new(acrylic, title_bars);
            assert!(!window.drawn_active(), "{acrylic}");
            window.send(WM_NCACTIVATE, 1, 0);
            assert!(window.drawn_active(), "{acrylic}");
            assert_eq!(window.send(WM_NCACTIVATE, 0, ANOTHER_WINDOW).1, [(WM_NCACTIVATE, 0, ANOTHER_WINDOW)]);
            assert!(!window.drawn_active(), "{acrylic}");
            window.send(NEW_THEME, 0, 0);
            assert!(!window.drawn_active(), "{acrylic}");
            assert_eq!(TEXT.get(), DWMWA_COLOR_DEFAULT, "{acrylic}");
        }
    }

    #[test]
    fn a_contrast_theme_switched_on_or_off_while_another_window_has_the_focus_is_followed_at_once() {
        thread_local!(static CONTRAST: Cell<bool> = const { Cell::new(false) });
        let window = HiddenWindow::new(true, || if CONTRAST.get() { TitleBars::Contrast } else { TitleBars::Plain });
        for on in [true, false] {
            CONTRAST.set(on);
            assert_eq!(window.send(WM_SETTINGCHANGE, 0, 0).1, [(WM_SETTINGCHANGE, 0, 0)]);
            assert_eq!(window.drawn_active(), !on);
            assert_eq!(TEXT.get() == DWMWA_COLOR_DEFAULT, on);
        }
    }

    #[test]
    fn the_glass_switched_off_leaves_the_window_to_windows_at_once() {
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        window.set_glass(false, || TitleBars::Plain);
        assert!(!window.drawn_active());
        window.send(WM_NCACTIVATE, 1, 0);
        window.send(WM_NCACTIVATE, 0, 0);
        assert!(!window.drawn_active());
        window.set_glass(true, || TitleBars::Plain);
        assert!(window.drawn_active());
    }

    #[test]
    fn the_title_is_paler_without_the_focus_by_the_theme_and_has_the_color_of_windows_again_with_it() {
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        assert_eq!(TEXT.get(), 0x3F_3F_3F);
        window.set(DWMWA_USE_IMMERSIVE_DARK_MODE, 1);
        window.send(NEW_THEME, 0, 0);
        assert_eq!(TEXT.get(), 0xCC_CC_CC);
        window.send(WM_NCACTIVATE, 1, 0);
        assert_eq!(TEXT.get(), DWMWA_COLOR_DEFAULT);
        window.send(WM_NCACTIVATE, 0, 0);
        assert_eq!(TEXT.get(), 0xCC_CC_CC);
        window.set_glass(false, || TitleBars::Plain);
        assert_eq!(TEXT.get(), DWMWA_COLOR_DEFAULT);
        assert_eq!(text_color(true, None), DWMWA_COLOR_DEFAULT);
    }

    #[test]
    fn a_title_bar_in_the_accent_color_keeps_the_text_of_windows_and_the_glass() {
        let window = HiddenWindow::new(true, || TitleBars::Accent);
        window.send(WM_NCACTIVATE, 0, 0);
        assert!(window.drawn_active());
        assert_eq!(TEXT.get(), DWMWA_COLOR_DEFAULT);
    }

    #[test]
    fn other_messages_pass_as_they_are() {
        let window = HiddenWindow::new(true, || TitleBars::Plain);
        for (message, text) in [((WM_SETTEXT, 1, 0), PALER_ON_LIGHT), ((WM_TIMER, 1, 0), PALER_ON_LIGHT), ((WM_NCACTIVATE, 1, ANOTHER_WINDOW), DWMWA_COLOR_DEFAULT)] {
            assert_eq!(window.send(message.0, message.1, message.2).1, [message]);
            assert_eq!(TEXT.get(), text);
        }
    }
}
