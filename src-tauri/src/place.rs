//! Where the windows are on the screen, to put new ones in their place: the same windows above them, the focus where it was

use std::collections::{HashMap, HashSet};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, WebviewWindow};
use windows_sys::Win32::Foundation::HWND;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, GetWindowPlacement, HWND_TOP, HWND_TOPMOST, IsWindow, IsWindowVisible, SHOW_WINDOW_CMD, SW_HIDE, SW_SHOWMINNOACTIVE,
    SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_SHOWWINDOW, SetForegroundWindow, SetWindowPlacement, SetWindowPos,
    WINDOWPLACEMENT, WPF_RESTORETOMAXIMIZED,
};

use crate::settings::SETTINGS;
use crate::show_desktop::{is_on_top, windows_in_order};

/// A window handle for another thread
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct Handle(isize);

impl Handle {
    fn hwnd(self) -> HWND {
        self.0 as HWND
    }
}

pub struct Place {
    pub label: String,
    pub shown: bool,
    /// where a minimized window goes when it is restored. The window-state plugin takes a maximized one for an ordinary
    /// one once it is minimized
    minimized: Option<WINDOWPLACEMENT>,
    /// None: Windows did not tell, or the window is minimized and lies off the screen
    bounds: Option<(PhysicalPosition<i32>, PhysicalSize<u32>)>,
    behind: Option<Handle>,
}

pub struct Places {
    /// from the lowest window to the highest, so that each new one goes right behind its neighbour
    pub windows: Vec<Place>,
    /// the window of the app that has the focus
    focused: Option<String>,
    /// the window of another program that has it
    foreground: Handle,
    /// the window in front once the old ones were gone and Windows gave the focus away
    after_the_old_ones: Handle,
    /// the program the person went to between two tries
    went_to: Option<Handle>,
    /// the windows this try has made
    pub back: HashSet<String>,
}

/// The nearest window above that is on the screen and not of this app: those are made anew. Windows on top are an order
/// of their own
fn neighbour_above(at: usize, order: &[Handle], own: &[Handle], shown: impl Fn(Handle) -> bool, on_top: impl Fn(Handle) -> bool) -> Option<Handle> {
    let layer = on_top(order[at]);
    order[..at].iter().rev().copied().find(|h| shown(*h) && on_top(*h) == layer && !own.contains(h))
}

fn placement(window: Handle) -> WINDOWPLACEMENT {
    let mut placement: WINDOWPLACEMENT = unsafe { std::mem::zeroed() };
    placement.length = size_of::<WINDOWPLACEMENT>() as u32;
    unsafe { GetWindowPlacement(window.hwnd(), &mut placement) };
    placement
}

fn set_placement(window: Handle, mut placement: WINDOWPLACEMENT, show: SHOW_WINDOW_CMD) {
    placement.showCmd = show as u32;
    unsafe { SetWindowPlacement(window.hwnd(), &placement) };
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
            let minimized = window.is_minimized().unwrap_or(false).then(|| placement(order[at]));
            Some(Place {
                label: window.label().to_owned(),
                shown: shown(order[at]),
                minimized,
                bounds: window.outer_position().ok().zip(window.inner_size().ok()).filter(|_| minimized.is_none()),
                behind: neighbour_above(at, &order, &own, shown, on_top),
            })
        })
        .collect();
    Places { windows, focused, foreground, after_the_old_ones: Handle(0), went_to: None, back: HashSet::new() }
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
        if let Some(minimized) = self.minimized {
            set_placement(handle, minimized, SW_SHOWMINNOACTIVE);
        } else {
            self.put_behind(handle, gone_to, SWP_SHOWWINDOW);
        }
        let _ = window.show();
        // a maximized one comes forward when the library maximizes it
        if self.minimized.is_none() {
            self.put_behind(handle, gone_to, 0);
        }
    }

    /// One minimized and then closed to the tray: it opens as it would have been restored
    pub fn keep_hidden(&self, window: &WebviewWindow) {
        let (Some(handle), Some(minimized)) = (handle_of(window), self.minimized) else { return };
        set_placement(handle, minimized, SW_HIDE);
        if minimized.flags & WPF_RESTORETOMAXIMIZED != 0 {
            let _ = window.maximize();
        }
    }

    /// The window stays in the layer it was made in, on top or not: that is what the settings say now. It goes to the front
    /// of its layer if no neighbour is there any more
    fn put_behind(&self, window: Handle, gone_to: Option<Handle>, flags: u32) {
        let on_top = is_on_top(window.hwnd());
        let same_layer = |h: &Handle| unsafe { IsWindow(h.hwnd()) } != 0 && is_on_top(h.hwnd()) == on_top;
        let front = match gone_to.into_iter().chain(self.behind).find(same_layer) {
            Some(neighbour) => neighbour.hwnd(),
            None if on_top => HWND_TOPMOST,
            None => HWND_TOP,
        };
        unsafe { SetWindowPos(window.hwnd(), front, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER | flags) };
    }
}

fn foreground_now() -> Handle {
    Handle(unsafe { GetForegroundWindow() } as isize)
}

impl Places {
    /// Before the next try: the windows made by the last one are as the person has left them, and so is the focus
    pub fn look_again(self, app: &AppHandle) -> Places {
        let now = take(app);
        let there: Vec<&str> = now.windows.iter().map(|place| place.label.as_str()).collect();
        let missing: Vec<Place> = self.windows.into_iter().filter(|place| is_missing(&place.label, &there, &self.back)).collect();
        let to_come: Vec<&str> = missing.iter().map(|place| place.label.as_str()).collect();
        let focused = focus_before_next_try(now.focused, self.focused, &to_come, is_elsewhere(now.foreground, self.after_the_old_ones));
        let went_to = (focused.is_none() && now.foreground != Handle(0)).then_some(now.foreground);
        let mut windows: Vec<Place> = missing.into_iter().chain(now.windows).collect();
        // after the main window that owns them
        windows.sort_by_key(|place| place.label == SETTINGS);
        Places { windows, focused, foreground: now.foreground, after_the_old_ones: Handle(0), went_to, back: HashSet::new() }
    }

    pub fn old_ones_gone(&mut self) {
        self.after_the_old_ones = foreground_now();
    }

    /// The program the person went to since the old windows are gone
    pub fn gone_to(&self, app: &AppHandle) -> Option<Handle> {
        let now = foreground_now();
        if self.went_to == Some(now) {
            return self.went_to;
        }
        let own = app.webview_windows().into_values().any(|w| handle_of(&w) == Some(now));
        (!own && now != self.after_the_old_ones && now != self.foreground && now != Handle(0)).then_some(now)
    }

    /// opened: the windows the person opened once they were made anew, the last one at the end
    pub fn give_focus_back(&self, app: &AppHandle, opened: &[String]) {
        let now = foreground_now();
        let windows = app.webview_windows();
        let holder = windows.iter().find(|(_, w)| handle_of(w) == Some(now)).map(|(label, _)| label.as_str());
        let shown: Vec<&str> = self.windows.iter().filter(|place| place.shown).map(|place| place.label.as_str()).collect();
        let on_screen = |label: &&str| windows.get(*label).is_some_and(|w| w.is_visible().unwrap_or(false));
        let opened: Vec<&str> = opened.iter().map(String::as_str).filter(on_screen).collect();
        let nobody_took_it = now == self.after_the_old_ones || now == Handle(0);
        match focus_after(holder, nobody_took_it, &shown, &opened, self.focused.as_deref()) {
            Focus::Stays => {}
            Focus::To(label) => {
                if let Some(window) = windows.get(label) {
                    let _ = window.set_focus();
                }
            }
            Focus::ToTheOtherProgram => {
                unsafe { SetForegroundWindow(self.foreground.hwnd()) };
            }
        }
    }
}

/// One made by the last try and gone since was closed by the person
fn is_missing(window: &str, there: &[&str], back: &HashSet<String>) -> bool {
    !there.contains(&window) && !back.contains(window)
}

/// The person went to another program since Windows gave the focus away. No window has it for a moment at times
fn is_elsewhere(now: Handle, after_the_old_ones: Handle) -> bool {
    ![now, after_the_old_ones].contains(&Handle(0)) && now != after_the_old_ones
}

/// The window of the app that has the focus now, or the one that had it, is still to come and the person went nowhere else
fn focus_before_next_try(now: Option<String>, before: Option<String>, to_come: &[&str], elsewhere: bool) -> Option<String> {
    now.or_else(|| before.filter(|window| !elsewhere && to_come.contains(&window.as_str())))
}

#[derive(Debug, PartialEq)]
enum Focus<'a> {
    Stays,
    To(&'a str),
    ToTheOtherProgram,
}

/// Once the windows are made anew. A window that comes back may take the focus by itself: it goes to the window the
/// person opened meanwhile, or to where it was. Where the person went, to a window or to another program, it stays.
/// holder: the window of the app that has it; nobody_took_it: Windows gave it away when the old windows ended;
/// shown: the windows on the screen before; opened: since; focused: the window of the app that had it before
fn focus_after<'a>(holder: Option<&str>, nobody_took_it: bool, shown: &[&str], opened: &[&'a str], focused: Option<&'a str>) -> Focus<'a> {
    match holder {
        // hidden before, or new: only the person opens such a window
        Some(holder) if opened.contains(&holder) || !shown.contains(&holder) => Focus::Stays,
        Some(_) => opened.last().copied().or(focused).map_or(Focus::ToTheOtherProgram, Focus::To),
        None if nobody_took_it => focused.map_or(Focus::Stays, Focus::To),
        None => Focus::Stays,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::show_desktop::tests::{ORDER, Window, put_in_order};

    const HIDDEN: Handle = Handle(9);

    fn handle(window: &Window) -> Handle {
        Handle(window.0 as isize)
    }

    /// The windows from the front to the back by their names, `*` after one on top
    fn order_of(windows: &[(&Window, char)]) -> String {
        let named = windows_in_order().into_iter().filter_map(|hwnd| windows.iter().find(|(window, _)| window.0 == hwnd));
        named.flat_map(|(window, name)| [Some(*name), is_on_top(window.0).then_some('*')]).flatten().collect()
    }

    /// w: the window made anew, n: its old neighbour, f and b: windows in front of the neighbour and behind it
    fn put_back(made_on_top: bool, neighbour_on_top: bool, gone_to: bool) -> String {
        let (f, n, b, w) = (Window::app(), Window::app(), Window::app(), Window::app());
        put_in_order(&[f.0, n.0, b.0]);
        if neighbour_on_top {
            [&b, &n, &f].into_iter().for_each(Window::on_top);
        }
        if made_on_top {
            w.on_top();
        }
        let place = Place { label: "widget".into(), shown: true, minimized: None, bounds: None, behind: Some(handle(&n)) };
        for _ in 0..2 {
            place.put_behind(handle(&w), gone_to.then(|| handle(&b)), 0);
        }
        order_of(&[(&f, 'f'), (&n, 'n'), (&b, 'b'), (&w, 'w')])
    }

    #[test]
    fn a_window_made_anew_stays_in_the_layer_it_was_made_in_behind_its_neighbour_of_that_layer() {
        let _turn = ORDER.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(put_back(false, false, false), "fnwb");
        assert_eq!(put_back(true, true, false), "f*n*w*b*");
        assert_eq!(put_back(false, true, false), "f*n*b*w");
        assert_eq!(put_back(true, false, false), "w*fnb");
    }

    #[test]
    fn a_window_made_anew_does_not_cover_the_program_the_person_went_to() {
        let _turn = ORDER.lock().unwrap_or_else(|e| e.into_inner());
        assert_eq!(put_back(false, false, true), "fnbw");
        assert_eq!(put_back(true, true, true), "f*n*b*w*");
    }

    #[test]
    fn a_window_whose_neighbour_is_closed_or_of_the_other_layer_stands_in_front_of_its_own() {
        let _turn = ORDER.lock().unwrap_or_else(|e| e.into_inner());
        let (other, on_top, w) = (Window::app(), Window::app(), Window::app());
        on_top.on_top();
        put_in_order(&[other.0, w.0]);
        let closed = handle(&Window::app());
        for behind in [None, Some(closed), Some(handle(&on_top))] {
            put_in_order(&[other.0, w.0]);
            Place { label: "main".into(), shown: true, minimized: None, bounds: None, behind }.put_behind(handle(&w), None, 0);
            assert_eq!(order_of(&[(&other, 'o'), (&on_top, 't'), (&w, 'w')]), "t*wo", "{behind:?}");
        }
    }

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

    const SHOWN: [&str; 2] = ["main", "widget"];

    #[test]
    fn a_window_the_person_opened_while_the_windows_were_made_anew_keeps_the_focus() {
        for focused in [None, Some("main")] {
            // quick add hidden before the fall, also when the app has not noted yet that it was opened
            for opened in [&["quick"][..], &[]] {
                assert_eq!(focus_after(Some("quick"), false, &SHOWN, opened, focused), Focus::Stays);
            }
            assert_eq!(focus_after(Some("main"), false, &SHOWN, &["main"], focused), Focus::Stays);
            assert_eq!(focus_after(Some("main"), false, &SHOWN, &["agenda", "quick"], focused), Focus::To("quick"));
        }
    }

    #[test]
    fn a_program_the_person_went_to_between_two_tries_is_told_from_the_one_windows_gave_the_focus() {
        let (word, given) = (Handle(1), Handle(2));
        assert!(is_elsewhere(word, given));
        assert!(!is_elsewhere(given, given));
        assert!(!is_elsewhere(Handle(0), given));
        assert!(!is_elsewhere(word, Handle(0)));
    }

    #[test]
    fn the_next_try_leaves_the_focus_where_the_person_went_and_gives_it_to_a_window_still_to_come() {
        let focus = |now: Option<&str>, to_come: &[&str], elsewhere| focus_before_next_try(now.map(str::to_owned), Some("main".to_owned()), to_come, elsewhere);
        assert_eq!(focus(None, &["main"], false).as_deref(), Some("main"));
        assert_eq!(focus(None, &["main"], true), None);
        assert_eq!(focus(Some("widget"), &["main"], false).as_deref(), Some("widget"));
        // the main window had come back, and the person left it
        assert_eq!(focus(None, &["widget"], false), None);
    }

    #[test]
    fn a_window_that_could_not_be_made_is_tried_again_and_one_closed_by_the_person_is_not() {
        let back = HashSet::from(["alert".to_owned(), "widget".to_owned()]);
        let missing: Vec<_> = ["main", "widget", "alert"].into_iter().filter(|w| is_missing(w, &["widget"], &back)).collect();
        assert_eq!(missing, ["main"]);
        assert!(!is_missing("main", &["main"], &back));
    }

    #[test]
    fn the_focus_a_window_took_by_coming_back_goes_where_it_was() {
        assert_eq!(focus_after(Some("main"), false, &SHOWN, &[], None), Focus::ToTheOtherProgram);
        assert_eq!(focus_after(Some("main"), false, &SHOWN, &[], Some("widget")), Focus::To("widget"));
    }

    #[test]
    fn the_focus_windows_gave_away_comes_back_and_the_program_the_person_went_to_keeps_it() {
        assert_eq!(focus_after(None, true, &SHOWN, &[], Some("main")), Focus::To("main"));
        assert_eq!(focus_after(None, true, &SHOWN, &[], None), Focus::Stays);
        assert_eq!(focus_after(None, false, &SHOWN, &[], Some("main")), Focus::Stays);
    }
}
