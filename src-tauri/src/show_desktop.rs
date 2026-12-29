//! Show Desktop (Win+D, the end of the taskbar) lifts the desktop above every window that is not on top, the widget
//! included. The widget goes back in front of it, and behind the window that covered it when the desktop goes down.
//! Not by making the desktop its owner: once the widget is clicked, Windows then activates the widget in place of the
//! desktop, and Win+D shows no desktop any more.

use std::cell::{Cell, RefCell};
use std::io::Error;
use std::ptr::null_mut;
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{ERROR_SUCCESS, HWND, LPARAM, RECT, SetLastError};
use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAKED, DwmGetWindowAttribute};
use windows_sys::Win32::UI::Accessibility::{HWINEVENTHOOK, SetWinEventHook, UnhookWinEvent};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DestroyWindow, EVENT_OBJECT_REORDER, EnumWindows, FindWindowExW, GWL_EXSTYLE, GetDesktopWindow, GetForegroundWindow,
    GetWindowLongW, GetWindowRect, HWND_NOTOPMOST, HWND_TOP, HWND_TOPMOST, IsIconic, IsWindow, IsWindowVisible, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SetWindowLongW, SetWindowPos,
    WINEVENT_OUTOFCONTEXT, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW, WS_EX_TOPMOST,
};
use windows_sys::core::{BOOL, PCWSTR, w};

/// Progman holds the icons in Windows 11 24H2 and later, one of the WorkerW windows can hold them before it
const DESKTOP_CLASSES: [PCWSTR; 2] = [w!("Progman"), w!("WorkerW")];

struct Watch {
    widget: HWND,
    /// a window never shown or moved: the desktop is above it only while Show Desktop lasts
    mark: HWND,
    hook: HWINEVENTHOOK,
    desktop: fn() -> Option<HWND>,
    active: fn() -> HWND,
    show: Cell<Show>,
    before: Cell<Settled>,
}

#[derive(Clone, Copy)]
enum Show {
    Never,
    Lasts,
    Ended { at: Instant, widget_back: Option<Instant> },
}

/// How long Windows takes to minimize the other windows before it lifts the desktop, and to bring them back after
const SETTLING: Duration = Duration::from_millis(500);

/// The pause between the last window Windows brings back and the first one a person can bring forward
const PAUSE: Duration = Duration::from_millis(150);

/// The nearest windows that share a part of the screen with the widget
#[derive(Clone, Copy, Default, PartialEq)]
struct Neighbours {
    cover: Option<HWND>,
    covered: Option<HWND>,
}

/// The neighbours of the widget without the changes Show Desktop itself makes to them on its way
#[derive(Clone, Copy)]
struct Settled {
    settled: Neighbours,
    latest: Neighbours,
    since: Instant,
}

impl Settled {
    fn new(neighbours: Neighbours, now: Instant) -> Self {
        Self { settled: neighbours, latest: neighbours, since: now }
    }

    fn at(self, now: Instant) -> Neighbours {
        if now.duration_since(self.since) >= SETTLING { self.latest } else { self.settled }
    }

    fn seen(self, neighbours: Neighbours, now: Instant) -> Self {
        if neighbours == self.latest { self } else { Self { settled: self.at(now), latest: neighbours, since: now } }
    }
}

thread_local!(static WATCH: RefCell<Option<Watch>> = const { RefCell::new(None) });

/// Call on the thread of the widget's window. Explorer may restart: the desktop is looked for anew each time
pub fn keep_visible(widget: HWND) -> Result<(), Error> {
    if desktop().is_none() {
        log::warn!("show desktop: no desktop window yet, the widget may hide with the other windows");
    }
    watch(widget, desktop, || unsafe { GetForegroundWindow() })
}

fn watch(widget: HWND, desktop: fn() -> Option<HWND>, active: fn() -> HWND) -> Result<(), Error> {
    let mut watch = Watch::new(widget, desktop, active)?;
    watch.follow(Instant::now());
    watch.hook = unsafe {
        SetWinEventHook(EVENT_OBJECT_REORDER, EVENT_OBJECT_REORDER, null_mut(), Some(reordered), 0, 0, WINEVENT_OUTOFCONTEXT)
    };
    if watch.hook.is_null() {
        watch.stop();
        return Err(Error::other("Windows refused the window order hook"));
    }
    // the widget made anew
    if let Some(earlier) = WATCH.replace(Some(watch)) {
        earlier.stop();
    }
    Ok(())
}

fn mark() -> Result<HWND, Error> {
    let hwnd = unsafe {
        CreateWindowExW(0, w!("STATIC"), null_mut(), 0, 0, 0, 0, 0, null_mut(), null_mut(), null_mut(), null_mut())
    };
    if hwnd.is_null() { Err(Error::last_os_error()) } else { Ok(hwnd) }
}

unsafe extern "system" fn reordered(_: HWINEVENTHOOK, _: u32, parent: HWND, _: i32, _: i32, _: u32, _: u32) {
    if parent == unsafe { GetDesktopWindow() } {
        if let Some(closed) = take_closed() {
            closed.stop();
        }
        WATCH.with_borrow(|watch| watch.iter().for_each(|watch| watch.follow(Instant::now())));
    }
}

/// The widget closed with Alt+F4. Windows may call the hook again while it moves the widget: the next call takes it then
fn take_closed() -> Option<Watch> {
    WATCH.with(|watch| watch.try_borrow_mut().ok()?.take_if(|watch| unsafe { IsWindow(watch.widget) } == 0))
}

impl Watch {
    fn new(widget: HWND, desktop: fn() -> Option<HWND>, active: fn() -> HWND) -> Result<Self, Error> {
        let before = Settled::new(neighbours(widget, &windows_in_order()), Instant::now());
        Ok(Self { widget, mark: mark()?, hook: null_mut(), desktop, active, show: Cell::new(Show::Never), before: Cell::new(before) })
    }

    fn stop(self) {
        unsafe {
            UnhookWinEvent(self.hook);
            DestroyWindow(self.mark);
        }
    }

    fn follow(&self, now: Instant) {
        let order = windows_in_order();
        let desktop = (self.desktop)();
        let place = order.iter().position(|&hwnd| Some(hwnd) == desktop);
        if desktop.is_some() && place.is_none() {
            return;
        }
        let shown_at = place.filter(|&at| order[at..].contains(&self.mark));
        let stood = match shown_at {
            Some(at) => self.stand_on(&order[..at], now),
            None => self.stand_among(&order, now),
        };
        if let Err(e) = stood {
            log::warn!("show desktop: Windows refused to move the widget: {e}");
        }
    }

    fn stand_on(&self, in_front_of_desktop: &[HWND], now: Instant) -> Result<(), Error> {
        if !matches!(self.show.replace(Show::Lasts), Show::Lasts) {
            self.before.set(Settled::new(self.before.get().at(now), now));
        }
        clicked_without_leaving_the_desktop(self.widget, true)?;
        if in_front_of_desktop.contains(&self.widget) {
            return Ok(());
        }
        self.move_behind(in_front_of_desktop.last().copied().unwrap_or(HWND_TOP))
    }

    fn stand_among(&self, order: &[HWND], now: Instant) -> Result<(), Error> {
        if let Show::Lasts = self.show.get() {
            self.show.set(Show::Ended { at: now, widget_back: None });
            clicked_without_leaving_the_desktop(self.widget, false)?;
        }
        if let Show::Ended { at, widget_back } = self.show.get() {
            let over = widget_back.is_some_and(|back| now.duration_since(back) >= PAUSE);
            if !over && now.duration_since(at) < SETTLING {
                let widget_back = self.return_among(order)?.then_some(now);
                self.show.set(Show::Ended { at, widget_back });
                return Ok(());
            }
            self.show.set(Show::Never);
        }
        self.before.set(self.before.get().seen(neighbours(self.widget, order), now));
        Ok(())
    }

    /// Whether the widget is where it was, as far as its neighbours are back
    fn return_among(&self, order: &[HWND]) -> Result<bool, Error> {
        let Neighbours { cover, covered } = self.before.get().latest;
        if is_on_top(self.widget) {
            return Ok(true);
        }
        if let Some(cover) = cover.filter(|&cover| overlap(cover, self.widget)) {
            if neighbours(self.widget, order).cover != Some(cover) {
                self.move_behind(cover)?;
            }
            return Ok(true);
        }
        let in_front = order.iter().take_while(|&&hwnd| hwnd != self.widget);
        let chosen_by_person = (self.active)();
        if let Some(at) = in_front.clone().position(|&hwnd| Some(hwnd) == covered && hwnd != chosen_by_person && overlap(hwnd, self.widget)) {
            self.move_behind(in_front.take(at).last().copied().unwrap_or(HWND_TOP))?;
        }
        Ok(cover.is_none() && covered.is_none_or(|covered| overlap(covered, self.widget)))
    }

    /// Never puts the widget on top. A replacement taskbar raises itself while the watch reads the order, and
    /// a window put between two windows on top is on top from then on. Taken off it, the widget is in front of all the others
    fn move_behind(&self, front: HWND) -> Result<(), Error> {
        let on_top = is_on_top(self.widget);
        place_behind(self.widget, front)?;
        if on_top || !is_on_top(self.widget) { Ok(()) } else { place_behind(self.widget, HWND_NOTOPMOST) }
    }
}

fn neighbours(widget: HWND, order: &[HWND]) -> Neighbours {
    let near = |hwnd: &&HWND| overlap(**hwnd, widget);
    order.iter().position(|&hwnd| hwnd == widget).map_or_else(Neighbours::default, |at| Neighbours {
        cover: order[..at].iter().rev().find(near).copied(),
        covered: order[at + 1..].iter().find(near).copied(),
    })
}

/// Windows ends Show Desktop once a window with a place in Alt+Tab is activated, and the windows it minimized do not
/// come back on the next Win+D. A tool window has no such place
fn clicked_without_leaving_the_desktop(widget: HWND, on: bool) -> Result<(), Error> {
    let style = ex_style(widget);
    let (add, remove) = if on { (WS_EX_TOOLWINDOW, WS_EX_APPWINDOW) } else { (WS_EX_APPWINDOW, WS_EX_TOOLWINDOW) };
    let wanted = style & !remove | add;
    if style == wanted { Ok(()) } else { set_ex_style(widget, wanted) }
}

fn overlap(hwnd: HWND, widget: HWND) -> bool {
    let seen = unsafe { IsWindowVisible(hwnd) != 0 && IsIconic(hwnd) == 0 } && !is_cloaked(hwnd) && !is_on_top(hwnd);
    seen && rect(hwnd).zip(rect(widget)).is_some_and(|(a, b)| a.left.max(b.left) < a.right.min(b.right) && a.top.max(b.top) < a.bottom.min(b.bottom))
}

fn rect(hwnd: HWND) -> Option<RECT> {
    let mut rect = RECT::default();
    (unsafe { GetWindowRect(hwnd, &mut rect) } != 0).then_some(rect)
}

/// On another virtual desktop, or an app from the Store Windows has put to sleep
fn is_cloaked(hwnd: HWND) -> bool {
    let mut cloaked = 0u32;
    unsafe { DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as _, size_of::<u32>() as u32) };
    cloaked != 0
}

pub fn is_on_top(hwnd: HWND) -> bool {
    ex_style(hwnd) & WS_EX_TOPMOST != 0
}

fn ex_style(hwnd: HWND) -> u32 {
    unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 }
}

fn set_ex_style(hwnd: HWND, style: u32) -> Result<(), Error> {
    let previous = unsafe {
        SetLastError(ERROR_SUCCESS);
        SetWindowLongW(hwnd, GWL_EXSTYLE, style as i32)
    };
    let error = Error::last_os_error();
    if previous != 0 || error.raw_os_error() == Some(ERROR_SUCCESS as i32) { Ok(()) } else { Err(error) }
}

/// The switch turned on: Windows may raise only the windows the widget owns and leave the widget itself
pub fn put_on_top(widget: HWND) -> Result<(), Error> {
    place_behind(widget, HWND_TOPMOST)?;
    if is_on_top(widget) { Ok(()) } else { Err(Error::other("the widget is not on top")) }
}

/// The switch as it is now, for a widget made while the person changed it. One that agrees keeps its place in the order
pub fn follow_switch(widget: HWND, on_top: bool) -> Result<(), Error> {
    match (is_on_top(widget), on_top) {
        (false, true) => put_on_top(widget),
        (true, false) => place_behind(widget, HWND_NOTOPMOST),
        _ => Ok(()),
    }
}

/// Without the windows it owns: one of them left on top makes Windows skip the move and still report success
fn place_behind(hwnd: HWND, front: HWND) -> Result<(), Error> {
    let moved = unsafe { SetWindowPos(hwnd, front, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) };
    if moved == 0 { Err(Error::last_os_error()) } else { Ok(()) }
}

pub fn windows_in_order() -> Vec<HWND> {
    unsafe extern "system" fn add(hwnd: HWND, order: LPARAM) -> BOOL {
        unsafe { (*(order as *mut Vec<HWND>)).push(hwnd) };
        1
    }
    let mut order = Vec::new();
    unsafe { EnumWindows(Some(add), &mut order as *mut Vec<HWND> as LPARAM) };
    order
}

fn desktop() -> Option<HWND> {
    icon_holder(&DESKTOP_CLASSES)
}

fn icon_holder(classes: &[PCWSTR]) -> Option<HWND> {
    let next = |parent, after, class| Some(unsafe { FindWindowExW(parent, after, class, null_mut()) }).filter(|hwnd| !hwnd.is_null());
    let of_class = |&class| std::iter::successors(next(null_mut(), null_mut(), class), move |&hwnd| next(null_mut(), hwnd, class));
    classes.iter().flat_map(of_class).find(|&hwnd| next(hwnd, null_mut(), w!("SHELLDLL_DefView")).is_some())
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use proptest::prelude::*;
    use proptest::test_runner::TestRunner;
    use std::sync::{Mutex, MutexGuard};
    use windows_sys::Win32::Foundation::TRUE;
    use windows_sys::Win32::Graphics::Dwm::{DWMWA_CLOAK, DwmSetWindowAttribute};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        DefWindowProcW, DispatchMessageW, MSG, PM_REMOVE, PeekMessageW, RegisterClassW, SW_HIDE, SW_SHOWMINNOACTIVE, SW_SHOWNOACTIVATE, SWP_NOZORDER, ShowWindow, WNDCLASSW,
        WS_CHILD, WS_EX_NOACTIVATE, WS_POPUP, WS_VISIBLE,
    };

    const OFF_SCREEN: i32 = -20_000;

    pub struct Window(pub HWND);

    impl Window {
        fn create(class: PCWSTR, ex_style: u32, style: u32, parent: HWND) -> Self {
            let hwnd = unsafe {
                CreateWindowExW(ex_style, class, null_mut(), style, OFF_SCREEN, OFF_SCREEN, 10, 10, parent, null_mut(), null_mut(), null_mut())
            };
            assert!(!hwnd.is_null(), "{}", Error::last_os_error());
            Self(hwnd)
        }

        pub fn app() -> Self {
            Self::create(w!("STATIC"), WS_EX_NOACTIVATE, WS_POPUP | WS_VISIBLE, null_mut())
        }

        fn widget() -> Self {
            Self::create(w!("STATIC"), WS_EX_APPWINDOW, WS_POPUP, null_mut())
        }

        pub fn on_top(&self) {
            unsafe { SetWindowPos(self.0, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE) };
        }

        fn place(&self) -> [i32; 4] {
            let place = rect(self.0).unwrap();
            [place.left, place.top, place.right, place.bottom]
        }

        fn style(&self) -> u32 {
            ex_style(self.0) & (WS_EX_APPWINDOW | WS_EX_TOOLWINDOW)
        }
    }

    impl Drop for Window {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.0) };
        }
    }

    thread_local!(static DESKTOP: Cell<Option<HWND>> = const { Cell::new(None) });
    thread_local!(static ACTIVE: Cell<HWND> = const { Cell::new(null_mut()) });

    /// One order of windows for the whole computer: the tests take turns
    pub static ORDER: Mutex<()> = Mutex::new(());

    /// The windows of a screen from the front to the back, the desktop at the very back
    struct Screen {
        widget: Window,
        cover: Window,
        behind: Window,
        desktop: Window,
        watch: Watch,
        now: Cell<Instant>,
        _turn: MutexGuard<'static, ()>,
    }

    pub fn put_in_order(windows: &[HWND]) {
        for pair in windows.windows(2) {
            place_behind(pair[1], pair[0]).unwrap();
        }
    }

    impl Screen {
        fn new() -> Self {
            let turn = ORDER.lock().unwrap_or_else(|e| e.into_inner());
            let (behind, widget, cover, desktop) = (Window::app(), Window::widget(), Window::app(), Window::app());
            let watch = Watch::new(widget.0, || DESKTOP.get(), || ACTIVE.get()).unwrap();
            DESKTOP.set(Some(desktop.0));
            put_in_order(&[cover.0, widget.0, behind.0, watch.mark, desktop.0]);
            let screen = Self { widget, cover, behind, desktop, watch, now: Cell::new(Instant::now()), _turn: turn };
            screen.follow_after(Duration::ZERO);
            screen
        }

        fn follow_after(&self, time: Duration) {
            self.now.set(self.now.get() + time);
            self.watch.follow(self.now.get());
        }

        /// In front of every window that is not on top, as Show Desktop does
        fn lift_desktop(&self) {
            let own = [self.widget.0, self.cover.0, self.behind.0];
            let front = windows_in_order().into_iter().find(|&hwnd| own.contains(&hwnd) && !is_on_top(hwnd)).unwrap();
            put_in_order(&[front, self.desktop.0, front]);
        }

        fn show_desktop(&self) {
            self.lift_desktop();
            self.follow_after(SETTLING);
        }

        fn hide_desktop(&self) {
            put_in_order(&[self.watch.mark, self.desktop.0]);
            self.follow_after(SETTLING);
        }

        fn order(&self) -> String {
            let name = |hwnd| [(self.widget.0, 'w'), (self.cover.0, 'c'), (self.behind.0, 'b'), (self.desktop.0, 'D')].iter().find(|w| w.0 == hwnd).map(|w| w.1);
            windows_in_order().into_iter().filter_map(name).collect()
        }
    }

    impl Drop for Screen {
        fn drop(&mut self) {
            unsafe { DestroyWindow(self.watch.mark) };
        }
    }

    #[test]
    fn the_shown_desktop_leaves_the_widget_in_front_of_it_and_nothing_else() {
        let screen = Screen::new();
        assert_eq!(screen.order(), "cwbD");
        screen.show_desktop();
        assert_eq!(screen.order(), "wDcb");
        assert_eq!(screen.widget.place(), [OFF_SCREEN, OFF_SCREEN, OFF_SCREEN + 10, OFF_SCREEN + 10]);
    }

    #[test]
    fn a_window_in_front_of_the_shown_desktop_stays_in_front_of_the_widget_too() {
        let screen = Screen::new();
        screen.lift_desktop();
        put_in_order(&[screen.desktop.0, screen.behind.0, screen.desktop.0]);
        screen.follow_after(SETTLING);
        assert_eq!(screen.order(), "bwDc");
    }

    #[test]
    fn a_desktop_missing_from_the_order_of_windows_changes_nothing() {
        let screen = Screen::new();
        screen.show_desktop();
        DESKTOP.set(Some(HWND_TOPMOST));
        screen.follow_after(SETTLING);
        assert_eq!(screen.widget.style(), WS_EX_TOOLWINDOW);
    }

    #[test]
    fn the_widget_returns_behind_the_window_that_covered_it() {
        let screen = Screen::new();
        for _ in 0..2 {
            screen.show_desktop();
            screen.hide_desktop();
            assert_eq!(screen.order(), "cwbD");
        }
    }

    #[test]
    fn the_widget_returns_behind_a_window_minimized_before_the_desktop_was_lifted_and_restored_after_it_went_down() {
        let screen = Screen::new();
        let (step, show) = (Duration::from_millis(30), |command| unsafe { ShowWindow(screen.cover.0, command) });
        screen.follow_after(SETTLING);
        show(SW_SHOWMINNOACTIVE);
        screen.follow_after(step);
        screen.lift_desktop();
        screen.follow_after(step);
        assert_eq!(screen.order().find('w'), Some(0));

        put_in_order(&[screen.watch.mark, screen.desktop.0]);
        screen.follow_after(SETTLING);
        show(SW_SHOWNOACTIVATE);
        put_in_order(&[screen.widget.0, screen.behind.0, screen.cover.0]);
        screen.follow_after(step);
        assert_eq!(screen.order(), "bcwD");
    }

    #[test]
    fn a_cover_restored_long_after_the_desktop_went_down_does_not_pull_the_widget() {
        let screen = Screen::new();
        screen.follow_after(SETTLING);
        screen.show_desktop();
        unsafe { ShowWindow(screen.cover.0, SW_SHOWMINNOACTIVE) };
        screen.hide_desktop();
        unsafe { ShowWindow(screen.cover.0, SW_SHOWNOACTIVATE) };
        put_in_order(&[screen.widget.0, screen.behind.0, screen.cover.0]);
        screen.follow_after(SETTLING);
        assert_eq!(screen.order(), "wbcD");
    }

    /// Show Desktop is over: Windows restores what it minimized in front of what it left alone
    fn restore_in_front_of_widget(screen: &Screen, windows: [HWND; 2]) {
        put_in_order(&[screen.watch.mark, screen.desktop.0]);
        put_in_order(&[windows[0], windows[1], screen.widget.0]);
        screen.follow_after(Duration::ZERO);
    }

    #[test]
    fn a_visible_widget_is_not_a_neighbour_of_itself() {
        let screen = Screen::new();
        unsafe { ShowWindow(screen.widget.0, SW_SHOWNOACTIVATE) };
        let order = [screen.cover.0, screen.widget.0, screen.behind.0];
        let neighbours = neighbours(screen.widget.0, &order);
        assert_eq!((neighbours.cover, neighbours.covered), (Some(screen.cover.0), Some(screen.behind.0)));
    }

    #[test]
    fn a_window_nobody_sees_or_beside_the_widget_does_not_cover_it() {
        let cloak = |window: &Window| unsafe { DwmSetWindowAttribute(window.0, DWMWA_CLOAK as u32, &TRUE as *const _ as _, 4) };
        let resize = |window: &Window, [x, y, width, height]: [i32; 4]| {
            assert!(unsafe { SetWindowPos(window.0, null_mut(), OFF_SCREEN + x, OFF_SCREEN + y, width, height, SWP_NOZORDER | SWP_NOACTIVATE) } != 0);
        };
        for place in [None, Some([0; 4]), Some([10, 0, 10, 10]), Some([0, 10, 10, 10]), Some([-10, 0, 10, 10]), Some([0, -10, 10, 10]), Some([5, 5, 0, 0]), Some([5, 0, 0, 10]), Some([0, 5, 10, 0])] {
            let screen = Screen::new();
            let unseen = Window::app();
            match place {
                Some([0, 0, 0, 0]) => _ = unsafe { ShowWindow(unseen.0, SW_HIDE) },
                Some(place) => resize(&unseen, place),
                None => assert_eq!(cloak(&unseen), 0),
            }
            put_in_order(&[screen.cover.0, unseen.0, screen.widget.0]);
            screen.follow_after(SETTLING);
            screen.show_desktop();
            restore_in_front_of_widget(&screen, [screen.cover.0, screen.behind.0]);
            assert_eq!(screen.order(), "cwbD", "{place:?}");
        }
    }

    #[test]
    fn a_widget_nothing_covered_returns_in_front_of_the_window_it_covered() {
        let screen = Screen::new();
        put_in_order(&[screen.widget.0, screen.behind.0, screen.cover.0]);
        screen.follow_after(SETTLING);
        for (active, order) in [(null_mut(), "wbcD"), (screen.behind.0, "bcwD")] {
            screen.show_desktop();
            ACTIVE.set(active);
            restore_in_front_of_widget(&screen, [screen.behind.0, screen.cover.0]);
            assert_eq!(screen.order(), order);
        }
    }

    #[test]
    fn a_widget_nothing_covered_waits_for_the_window_it_covered_to_be_restored() {
        let screen = Screen::new();
        put_in_order(&[screen.widget.0, screen.behind.0, screen.cover.0]);
        screen.follow_after(SETTLING);
        unsafe { ShowWindow(screen.behind.0, SW_SHOWMINNOACTIVE) };
        screen.show_desktop();
        put_in_order(&[screen.watch.mark, screen.desktop.0]);
        screen.follow_after(Duration::ZERO);
        unsafe { ShowWindow(screen.behind.0, SW_SHOWNOACTIVATE) };
        put_in_order(&[screen.behind.0, screen.widget.0]);
        screen.follow_after(PAUSE + Duration::from_millis(50));
        assert_eq!(screen.order(), "wbcD");
    }

    #[test]
    fn a_click_right_after_the_desktop_went_down_brings_the_widget_in_front() {
        let screen = Screen::new();
        screen.show_desktop();
        screen.hide_desktop();
        put_in_order(&[screen.widget.0, screen.cover.0]);
        screen.follow_after(PAUSE - Duration::from_millis(1));
        assert_eq!(screen.order(), "cwbD");

        for _ in 0..2 {
            put_in_order(&[screen.widget.0, screen.cover.0]);
            screen.follow_after(PAUSE);
            assert_eq!(screen.order(), "wcbD");
        }
    }

    #[test]
    fn a_widget_nothing_covered_or_covered_by_a_window_closed_since_stays_in_front() {
        let screen = Screen::new();
        put_in_order(&[screen.widget.0, screen.cover.0]);
        screen.follow_after(Duration::ZERO);
        screen.show_desktop();
        screen.hide_desktop();
        assert_eq!(screen.order(), "wcbD");
        drop(screen);

        let screen = Screen::new();
        screen.show_desktop();
        unsafe { DestroyWindow(screen.cover.0) };
        screen.hide_desktop();
        assert_eq!(screen.order(), "wbD");
    }

    #[test]
    fn a_click_on_the_widget_keeps_the_desktop_shown_only_while_it_is() {
        let screen = Screen::new();
        assert_eq!(screen.widget.style(), WS_EX_APPWINDOW);
        set_ex_style(screen.widget.0, WS_EX_APPWINDOW | WS_EX_TOOLWINDOW).unwrap();
        screen.show_desktop();
        assert_eq!(screen.widget.style(), WS_EX_TOOLWINDOW);
        screen.hide_desktop();
        assert_eq!(screen.widget.style(), WS_EX_APPWINDOW);
    }

    #[test]
    fn a_widget_on_top_stays_on_top() {
        let screen = Screen::new();
        screen.widget.on_top();
        screen.follow_after(Duration::ZERO);
        screen.show_desktop();
        assert_eq!(screen.widget.style(), WS_EX_TOOLWINDOW);
        screen.hide_desktop();
        assert!(ex_style(screen.widget.0) & WS_EX_TOPMOST != 0);
        assert!(screen.order().starts_with('w'));
    }

    #[test]
    fn a_widget_put_on_top_while_the_desktop_is_shown_stays_on_top() {
        let screen = Screen::new();
        screen.show_desktop();
        screen.widget.on_top();
        screen.hide_desktop();
        assert!(ex_style(screen.widget.0) & WS_EX_TOPMOST != 0);
    }

    /// The second one in front, as a replacement taskbar that raised itself after the watch had read the order
    fn two_windows_on_top() -> [Window; 2] {
        let windows = [Window::app(), Window::app()];
        windows.iter().for_each(Window::on_top);
        windows
    }

    #[test]
    fn a_window_on_top_raised_meanwhile_does_not_take_the_widget_with_it() {
        let screen = Screen::new();
        screen.follow_after(SETTLING);
        screen.lift_desktop();
        let [_low, raised] = two_windows_on_top();
        screen.watch.stand_on(&[raised.0], screen.now.get()).unwrap();
        assert!(!is_on_top(screen.widget.0));
        assert_eq!(screen.order(), "wDcb");
        screen.hide_desktop();
        assert_eq!(screen.order(), "cwbD");
    }

    #[test]
    fn a_window_on_top_raised_while_the_widget_returns_does_not_take_it_along() {
        let screen = Screen::new();
        put_in_order(&[screen.widget.0, screen.behind.0, screen.cover.0]);
        screen.follow_after(SETTLING);
        screen.show_desktop();
        put_in_order(&[screen.watch.mark, screen.desktop.0]);
        put_in_order(&[screen.behind.0, screen.widget.0]);
        let [_low, raised] = two_windows_on_top();
        screen.watch.return_among(&[raised.0, screen.behind.0, screen.widget.0]).unwrap();
        assert!(!is_on_top(screen.widget.0));
        assert_eq!(screen.order(), "wbcD");
    }

    #[test]
    fn the_switch_changed_while_the_desktop_is_shown_wins_over_a_window_on_top_raised_meanwhile() {
        let screen = Screen::new();
        screen.show_desktop();
        put_on_top(screen.widget.0).unwrap();
        let [_low, raised] = two_windows_on_top();
        screen.watch.move_behind(raised.0).unwrap();
        assert!(is_on_top(screen.widget.0));

        place_behind(screen.widget.0, HWND_NOTOPMOST).unwrap();
        screen.watch.move_behind(raised.0).unwrap();
        assert!(!is_on_top(screen.widget.0));
        assert_eq!(screen.order(), "wDcb");
    }

    /// WebView2 gives the widget hidden windows for text input, and Windows may leave them on top without the widget
    fn input_window_left_on_top(owner: &Window) -> Window {
        let input = Window(unsafe {
            CreateWindowExW(0, w!("STATIC"), null_mut(), WS_POPUP, 0, 0, 0, 0, owner.0, null_mut(), null_mut(), null_mut())
        });
        assert!(unsafe { SetWindowPos(input.0, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER) } != 0);
        assert!(is_on_top(input.0) && !is_on_top(owner.0));
        input
    }

    #[test]
    fn an_input_window_left_on_top_does_not_hold_the_widget_behind_the_desktop() {
        let screen = Screen::new();
        let _input = input_window_left_on_top(&screen.widget);
        screen.show_desktop();
        assert_eq!(screen.order(), "wDcb");
        restore_in_front_of_widget(&screen, [screen.cover.0, screen.behind.0]);
        assert_eq!(screen.order(), "cwbD");
    }

    #[test]
    fn an_input_window_left_on_top_does_not_keep_the_widget_from_going_on_top() {
        let screen = Screen::new();
        let _input = input_window_left_on_top(&screen.widget);
        put_on_top(screen.widget.0).unwrap();
        assert!(is_on_top(screen.widget.0));
        assert!(put_on_top(null_mut()).is_err());
    }

    #[test]
    fn a_move_behind_any_window_in_any_order_never_puts_the_widget_on_top() {
        let screen = Screen::new();
        let [low, high] = two_windows_on_top();
        let input = input_window_left_on_top(&screen.widget);
        let others = [low.0, high.0, screen.cover.0, screen.behind.0, screen.desktop.0, input.0];
        let fronts = [others.as_slice(), &[HWND_TOP, HWND_TOPMOST, HWND_NOTOPMOST]].concat();
        let moves = prop::collection::vec((prop::sample::select(others.to_vec()), prop::sample::select(fronts)), 0..8);
        let config = ProptestConfig { cases: 200, failure_persistence: None, ..ProptestConfig::default() };
        TestRunner::new(config)
            .run(&(moves, prop::sample::select(others.to_vec()), any::<bool>()), |(moves, front, on_top)| {
                for (window, place) in moves.into_iter().filter(|(window, place)| window != place) {
                    place_behind(window, place).unwrap();
                }
                place_behind(screen.widget.0, if on_top { HWND_TOPMOST } else { HWND_NOTOPMOST }).unwrap();
                let front_on_top = is_on_top(front);
                screen.watch.move_behind(front).unwrap();
                prop_assert_eq!(is_on_top(screen.widget.0), on_top && front_on_top);
                Ok(())
            })
            .unwrap();
    }

    #[test]
    fn a_widget_that_missed_the_switch_follows_it_and_one_that_agrees_keeps_its_place() {
        let screen = Screen::new();
        let above = Window::app();
        above.on_top();
        for (on_top, order) in [(false, "cwbD"), (true, "wcbD"), (true, "wcbD"), (false, "wcbD")] {
            follow_switch(screen.widget.0, on_top).unwrap();
            assert_eq!((is_on_top(screen.widget.0), screen.order().as_str()), (on_top, order));
        }
        screen.widget.on_top();
        place_behind(screen.widget.0, above.0).unwrap();
        let behind_above = || windows_in_order().into_iter().find(|hwnd| [above.0, screen.widget.0].contains(hwnd)) == Some(above.0);
        assert!(is_on_top(screen.widget.0) && behind_above());
        follow_switch(screen.widget.0, true).unwrap();
        assert!(is_on_top(screen.widget.0) && behind_above());
    }

    #[test]
    fn a_hidden_widget_stays_hidden() {
        let screen = Screen::new();
        screen.show_desktop();
        assert_eq!(unsafe { IsWindowVisible(screen.widget.0) }, 0);
        screen.hide_desktop();
        assert_eq!(unsafe { IsWindowVisible(screen.widget.0) }, 0);
    }

    #[test]
    fn a_desktop_that_went_away_ends_its_show_and_the_new_one_is_followed() {
        let mut screen = Screen::new();
        screen.show_desktop();
        DESKTOP.set(None);
        screen.follow_after(Duration::ZERO);
        assert_eq!(screen.widget.style(), WS_EX_APPWINDOW);

        screen.desktop = Window::app();
        DESKTOP.set(Some(screen.desktop.0));
        screen.hide_desktop();
        screen.show_desktop();
        assert!(screen.order().starts_with("wD"), "{}", screen.order());
    }

    fn pump_until(done: impl Fn() -> bool) {
        let end = Instant::now() + Duration::from_secs(5);
        while !done() && Instant::now() < end {
            let mut message: MSG = unsafe { std::mem::zeroed() };
            while unsafe { PeekMessageW(&mut message, null_mut(), 0, 0, PM_REMOVE) } != 0 {
                unsafe { DispatchMessageW(&message) };
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn a_closed_widget_is_not_followed_any_more() {
        let screen = Screen::new();
        let widget = Window::widget();
        unsafe { ShowWindow(widget.0, SW_SHOWNOACTIVATE) };
        watch(widget.0, || DESKTOP.get(), || ACTIVE.get()).unwrap();
        let (mark, hook) = WATCH.with_borrow(|watch| watch.as_ref().map(|watch| (watch.mark, watch.hook)).unwrap());
        put_in_order(&[screen.behind.0, screen.cover.0]);
        let start = Instant::now();
        pump_until(|| start.elapsed() > Duration::from_millis(200));
        assert!(WATCH.with_borrow(Option::is_some));

        drop(widget);
        put_in_order(&[screen.cover.0, screen.behind.0]);
        pump_until(|| WATCH.with_borrow(Option::is_none));
        assert!(WATCH.with_borrow(Option::is_none));
        assert_eq!(unsafe { (IsWindow(mark), UnhookWinEvent(hook)) }, (0, 0));
    }

    #[test]
    fn windows_tells_about_the_shown_desktop_by_itself() {
        let screen = Screen::new();
        watch(screen.widget.0, || DESKTOP.get(), || ACTIVE.get()).unwrap();
        let mark = WATCH.with_borrow(|watch| watch.as_ref().unwrap().mark);
        put_in_order(&[screen.behind.0, mark, screen.desktop.0]);
        screen.lift_desktop();
        pump_until(|| screen.order().starts_with("wD"));
        assert_eq!(screen.order(), "wDcb");
    }

    #[test]
    fn a_refused_move_is_an_error() {
        let closed = Window::app().0;
        assert!(place_behind(closed, HWND_TOP).is_err());
        assert!(set_ex_style(closed, WS_EX_TOOLWINDOW).is_err());
    }

    #[test]
    fn a_window_without_extended_styles_takes_one() {
        let plain = Window::create(w!("STATIC"), 0, WS_POPUP, null_mut());
        set_ex_style(plain.0, WS_EX_TOOLWINDOW).unwrap();
        assert_eq!(plain.style(), WS_EX_TOOLWINDOW);
    }

    #[test]
    fn the_desktop_is_the_window_of_its_class_that_holds_the_icons() {
        let register = |class: PCWSTR| {
            let class = WNDCLASSW { lpfnWndProc: Some(DefWindowProcW), hInstance: unsafe { GetModuleHandleW(null_mut()) }, lpszClassName: class, ..unsafe { std::mem::zeroed() } };
            unsafe { RegisterClassW(&class) };
        };
        let classes = [w!("CalmTestProgman"), w!("CalmTestWorkerW")];
        classes.into_iter().chain([w!("SHELLDLL_DefView")]).for_each(register);
        let create = |class| Window::create(class, WS_EX_NOACTIVATE, WS_POPUP, null_mut());
        let windows = [create(classes[0]), create(classes[1]), create(classes[1]), create(classes[1])];
        assert_eq!(icon_holder(&classes), None);
        for holder in [&windows[2], &windows[1], &windows[0]] {
            let icons = Window::create(w!("SHELLDLL_DefView"), 0, WS_CHILD, holder.0);
            assert_eq!(icon_holder(&classes), Some(holder.0));
            drop(icons);
        }
    }
}
