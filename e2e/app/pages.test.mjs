// What a starting app lists at its DevTools port, as recorded from the real one
import { describe, expect, it } from "vitest";
import { startWindowsLoaded } from "./pages.mjs";

const MAIN = "http://tauri.localhost/";
const WIDGET = "http://tauri.localhost/index.html?window=widget";
const page = (url, title, type = "page") => ({ type, url, title });

describe("the windows a starting app opens", () => {
  it.each([
    ["nothing listens yet", []],
    ["a window without a page", [page("about:blank", "")]],
    ["a window that only goes to its page", [page(MAIN, "about:blank")]],
    ["the main window alone, the widget is not there yet", [page(MAIN, "Calm Calendar")]],
    ["the widget has no page yet", [page(MAIN, "Calm Calendar"), page("about:blank", "")]],
    ["both have their address, neither its page", [page(WIDGET, "about:blank"), page(MAIN, "about:blank")]],
    ["the widget only goes to its page", [page(WIDGET, "about:blank"), page(MAIN, "Calm Calendar")]],
    ["the page is there, its head is not read yet", [page(WIDGET, "Calm Calendar"), page(MAIN, "tauri.localhost")]],
  ])("are not ready: %s", (_, targets) => {
    expect(startWindowsLoaded(targets)).toBe(false);
  });

  it("are ready with both pages loaded, whatever else is listed", () => {
    const both = [page(WIDGET, "Calm Calendar"), page(MAIN, "Calm Calendar")];
    expect(startWindowsLoaded(both)).toBe(true);
    expect(startWindowsLoaded([...both, page("about:blank", "", "tab")])).toBe(true);
  });

  it("are not ready while a third window, the alert, only goes to its page", () => {
    const alert = page("http://tauri.localhost/index.html?window=alert", "about:blank");
    expect(startWindowsLoaded([page(WIDGET, "Calm Calendar"), page(MAIN, "Calm Calendar"), alert])).toBe(false);
  });
});
