//! Where the windows are on the screen, to put new ones in their place: the same windows above them, the focus where it was

use std::collections::HashMap;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, HWND_TOP, HWND_TOPMOST, IsWindow, IsWindowVisible, SW_SHOWMINNOACTIVE, SWP_NOACTIVATE, SWP_NOMOVE,
    SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_SHOWWINDOW, SetForegroundWindow, SetWindowPos, ShowWindow,
};

use crate::show_desktop::{is_on_top, windows_in_order};

/// A window handle for another thread
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Handle(isize);

impl Handle {
    fn hwnd(self) -> HWND {
        self.0 as HWND
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Place {
    pub label: String,
    pub shown: bool,
    minimized: bool,
    /// None: Windows did not tell, or the window is minimized and lies off the screen
    bounds: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
    on_top: bool,
    behind: Option<Handle>,
}

pub struct Places {
    /// from the lowest window to the highest, so that each new one goes right behind its neighbour
    pub windows: Vec<Place>,
    /// the window of the app that has the focus
    focused: Option<String>,
    /// the window of another program that has it
    foreground: Handle,
}

/// The nearest window above that is on the screen and not of this app: those are made anew. Windows on top are an order
/// of their own
fn neighbour_above(at: usize, order: &[Handle], own: &[Handle], shown: impl Fn(Handle) -> bool, on_top: impl Fn(Handle) -> bool) -> Option<Handle> {
    let layer = on_top(order[at]);
    order[..at].iter().rev().copied().find(|h| shown(*h) && on_top(*h) == layer && !own.contains(h))
}

fn handle_of(window: &WebviewWindow) -> Option<Handle> {
    window.hwnd().ok().map(|hwnd| Handle(hwnd.0 as isize))
}

pub fn take(app: &AppHandle) -> Places {
    let mut windows: HashMap<Handle, WebviewWindow> = app.webview_windows().into_values().filter_map(|w| Some((handle_of(&w)?, w))).collect();
    let own: Vec<Handle> = windows.keys().copied().collect();
    let order: Vec<Handle> = windows_in_order().into_iter().map(|hwnd| Handle(hwnd as isize)).collect();
    let foreground = Handle(unsafe { GetForegroundWindow() } as isize);
    let focused = windows.get(&foreground).map(|w| w.label().to_owned());
    let shown = |h: Handle| unsafe { IsWindowVisible(h.hwnd()) != 0 };
    let on_top = |h: Handle| is_on_top(h.hwnd());
    let windows = (0..order.len())
        .rev()
        .filter_map(|at| {
            let window = windows.remove(&order[at])?;
            let minimized = window.is_minimized().unwrap_or(false);
            Some(Place {
                label: window.label().to_owned(),
                shown: shown(order[at]),
                minimized,
                bounds: window.outer_position().ok().zip(window.inner_size().ok()).filter(|_| !minimized),
                on_top: on_top(order[at]),
                behind: neighbour_above(at, &order, &own, shown, on_top),
            })
        })
        .collect();
    Places { windows, focused, foreground }
}

impl Place {
    /// Moves the window there. The main window and the widget are put by the window-state plugin, a maximized one too
    pub fn move_there(&self, window: &WebviewWindow) {
        if let Some((position, size)) = self.bounds {
            let _ = window.set_size(size);
            let _ = window.set_position(position);
        }
    }

    /// On the screen without the focus. The window library shows a window only with it, so Windows is asked first, and
    /// the library, told after, finds the window shown.
    /// gone_to: the program the person went to meanwhile, not to be covered
    pub fn show(&self, window: &WebviewWindow, gone_to: Option<Handle>) {
        let Some(handle) = handle_of(window) else { return };
        if self.minimized {
            unsafe { ShowWindow(handle.hwnd(), SW_SHOWMINNOACTIVE) };
        } else {
            self.put_behind(handle, gone_to, SWP_SHOWWINDOW);
        }
        let _ = window.show();
        // a maximized one comes forward when the library maximizes it
        if !self.minimized {
            self.put_behind(handle, gone_to, 0);
        }
    }

    fn put_behind(&self, window: Handle, gone_to: Option<Handle>, flags: u32) {
        let front = match gone_to.filter(|h| is_on_top(h.hwnd()) == self.on_top).or(self.behind) {
            Some(h) if unsafe { IsWindow(h.hwnd()) } != 0 => h.hwnd(),
            _ if self.on_top => HWND_TOPMOST,
            _ => HWND_TOP,
        };
        unsafe { SetWindowPos(window.hwnd(), front, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | flags) };
    }
}

/// Which window has the focus once the old ones are gone and Windows gave it to another program
pub fn foreground_now() -> Handle {
    Handle(unsafe { GetForegroundWindow() } as isize)
}

impl Places {
    /// The program the person went to since the old windows are gone
    pub fn gone_to(&self, app: &AppHandle, after_the_old_ones: Handle) -> Option<Handle> {
        let now = foreground_now();
        let own = app.webview_windows().into_values().any(|w| handle_of(&w) == Some(now));
        (!own && now != after_the_old_ones && now != self.foreground && now != Handle(0)).then_some(now)
    }

    /// The person may have gone to another program while the windows were made: then the focus is left there
    pub fn give_focus_back(&self, app: &AppHandle, after_the_old_ones: Handle) {
        let now = foreground_now();
        // a window opened by the person meanwhile keeps the focus
        let own = self.windows.iter().filter_map(|place| app.get_webview_window(&place.label)).any(|w| handle_of(&w) == Some(now));
        match &self.focused {
            Some(label) if own || now == after_the_old_ones || now == Handle(0) => {
                if let Some(window) = app.get_webview_window(label) {
                    let _ = window.set_focus();
                }
            }
            None if own => {
                unsafe { SetForegroundWindow(self.foreground.hwnd()) };
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const HIDDEN: Handle = Handle(9);

    fn above(at: usize, order: &[isize], own: &[isize], topmost: &[isize]) -> Option<isize> {
        let handles = |list: &[isize]| list.iter().map(|h| Handle(*h)).collect::<Vec<_>>();
        let topmost = handles(topmost);
        neighbour_above(at, &handles(order), &handles(own), |h| h != HIDDEN, |h| topmost.contains(&h)).map(|h| h.0)
    }

    #[test]
    fn a_window_goes_back_behind_the_nearest_window_of_another_program_on_the_screen() {
        assert_eq!(above(3, &[1, 2, 9, 5], &[5], &[]), Some(2));
        assert_eq!(above(3, &[1, 4, 9, 5], &[4, 5], &[]), Some(1));
        assert_eq!(above(0, &[5, 1], &[5], &[]), None);
        assert_eq!(above(2, &[9, 4, 5], &[4, 5], &[]), None);
    }

    #[test]
    fn windows_on_top_are_no_neighbours_of_the_others() {
        assert_eq!(above(2, &[1, 2, 5], &[5], &[1, 2]), None);
        assert_eq!(above(2, &[1, 2, 5], &[5], &[1, 2, 5]), Some(2));
    }
}
