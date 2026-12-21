// @vitest-environment jsdom
// App settings kept in Rust: read with offline defaults, changed by commands; the glass effect on <html>
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as glass from "./glass";
import { DEFAULT_QUICK_HOTKEY } from "./hotkeys";

const mocks = vi.hoisted(() => ({
  tauri: true,
  invoke: vi.fn(async (_cmd: string, _args?: object): Promise<unknown> => undefined),
  register: vi.fn((ready: () => void) => ready()),
  listeners: new Map<string, (payload: unknown) => void>(),
}));
vi.mock("../api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  subscribe: (name: string, handler: (payload: unknown) => void, listening?: () => void) => {
    mocks.register(() => {
      mocks.listeners.set(name, handler);
      listening?.();
    });
    return () => mocks.listeners.delete(name);
  },
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));

const load = async ({ tauri = true } = {}) => {
  mocks.tauri = tauri;
  return glass;
};

/** glassSupported is decided once on import */
const loadFresh = async ({ tauri = true, userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)" } = {}) => {
  mocks.tauri = tauri;
  vi.spyOn(navigator, "userAgent", "get").mockReturnValue(userAgent);
  vi.resetModules();
  return import("./glass");
};

/** the app refuses the command (a rejected promise made up front would be reported as unhandled) */
const fail = (message: string) =>
  mocks.invoke.mockImplementation(async () => {
    throw new Error(message);
  });

const html = document.documentElement;

describe("two quick changes of one setting", () => {
  it.each([
    ["set_notifications", () => [glass.setNotifications(true), glass.setNotifications(false)], [{ enabled: true }, { enabled: false }]],
    ["set_reminder_sound", () => [glass.setReminderSound("bell"), glass.setReminderSound("off")], [{ sound: "bell" }, { sound: "off" }]],
  ])("%s: the second leaves without waiting for the answer to the first, so closing the settings does not lose it", async (cmd, change, args) => {
    mocks.invoke.mockImplementation(() => new Promise(() => {}));
    change();
    await new Promise((done) => setTimeout(done));
    expect(mocks.invoke.mock.calls).toEqual([[cmd, args[0]], [cmd, args[1]]]);
  });
});

const OFFLINE = {
  glass: false,
  notifications: false,
  private_notifications: false,
  alerts: "off",
  quick_hotkey: DEFAULT_QUICK_HOTKEY,
  usage_stats: false,
  sound: "windows",
  custom_sound: null,
};

// mockClear, not mockReset: after a reset a throwing implementation fails the test (vitest 5)
beforeEach(() => void mocks.invoke.mockClear().mockImplementation(async () => undefined));
afterEach(() => {
  vi.restoreAllMocks();
  mocks.listeners.clear();
  delete html.dataset.glass;
  delete html.dataset.focused;
});

describe("reading the settings", () => {
  it("fills what the app left out with the offline defaults", async () => {
    const { readSettings } = await load();
    mocks.invoke.mockResolvedValue({ glass: true, alerts: "calls" });
    expect(await readSettings()).toEqual({ ...OFFLINE, glass: true, alerts: "calls" });
    expect(mocks.invoke).toHaveBeenCalledWith("get_settings");
  });

  it("are the offline defaults in a browser or when the app fails", async () => {
    const { readSettings } = await load({ tauri: false });
    expect(await readSettings()).toEqual(OFFLINE);
    expect(mocks.invoke).not.toHaveBeenCalled();
    const app = await load();
    fail("no app");
    expect(await app.readSettings()).toEqual(OFFLINE);
  });

  it("the desktop state comes from the app, else everything is off", async () => {
    const { readDesktop } = await load();
    mocks.invoke.mockResolvedValue({ widget: true, position: "on_desktop", autostart: false });
    expect(await readDesktop()).toEqual({ widget: true, position: "on_desktop", autostart: false });
    expect(mocks.invoke).toHaveBeenCalledWith("get_desktop");
    fail("no app");
    expect(await readDesktop()).toEqual({ widget: false, position: "normal", autostart: false });
    const browser = await load({ tauri: false });
    expect(await browser.readDesktop()).toEqual({ widget: false, position: "normal", autostart: false });
  });

  it("inherits the calendar glass setting when the widget has no override", async () => {
    const { readGlass } = await load();
    mocks.invoke.mockResolvedValue({ glass: true });
    expect(await readGlass()).toEqual({ glass: true, widget_glass: true });
    expect(mocks.invoke).toHaveBeenCalledWith("get_settings");
  });

  it("returns null when the app rejects the glass settings read", async () => {
    const { readGlass } = await load();
    fail("no app");
    expect(await readGlass()).toBeNull();
    expect(mocks.invoke).toHaveBeenCalledWith("get_settings");
  });

  it("reports glass off for both windows in a browser", async () => {
    const browser = await load({ tauri: false });
    expect(await browser.readGlass()).toEqual({ glass: false, widget_glass: false });
  });
});

describe("changing the settings", () => {
  it("sends each change to the app", async () => {
    await load();
    mocks.invoke.mockResolvedValue(true);
    await glass.setQuickHotkey("Ctrl+Alt+K");
    await glass.setQuickHotkey(null);
    await glass.setAlerts("all");
    await glass.setPrivateNotifications(true);
    await glass.setWidget({ visible: true });
    await glass.setWidget({ position: "on_desktop" });
    await glass.setNotifications(false);
    expect(await glass.setAutostart(true)).toBe(true);
    expect(mocks.invoke.mock.calls).toEqual([
      ["set_quick_hotkey", { hotkey: "Ctrl+Alt+K" }],
      ["set_quick_hotkey", { hotkey: null }],
      ["set_alerts", { mode: "all" }],
      ["set_private_notifications", { enabled: true }],
      ["set_widget", { visible: true, position: undefined }],
      ["set_widget", { visible: undefined, position: "on_desktop" }],
      ["set_notifications", { enabled: false }],
      ["set_autostart", { enabled: true }],
    ]);
  });

  it("the reminder sound: a choice is saved by the app, which also plays it", async () => {
    await load();
    await glass.setReminderSound("bell");
    await glass.setReminderSound("custom");
    expect(mocks.invoke.mock.calls).toEqual([
      ["set_reminder_sound", { sound: "bell" }],
      ["set_reminder_sound", { sound: "custom" }],
    ]);
  });

  it("the user's own sound file: the app opens the dialog and tells the name of the file, or nothing", async () => {
    await load();
    mocks.invoke.mockResolvedValue("Bell tower.mp3");
    expect(await glass.chooseReminderSound()).toBe("Bell tower.mp3");
    expect(mocks.invoke.mock.calls).toEqual([["choose_reminder_sound"]]);
    mocks.invoke.mockResolvedValue(null);
    expect(await glass.chooseReminderSound()).toBeNull();
    fail("too large");
    await expect(glass.chooseReminderSound()).rejects.toThrow("too large");
  });

  it("in a browser there is no sound to choose", async () => {
    const browser = await load({ tauri: false });
    await browser.setReminderSound("bell");
    expect(await browser.chooseReminderSound()).toBeNull();
    expect(mocks.invoke).not.toHaveBeenCalled();
  });

  it("a taken hotkey fails and says so", async () => {
    const { setQuickHotkey } = await load();
    fail("taken");
    await expect(setQuickHotkey("Ctrl+K")).rejects.toThrow("taken");
  });

  it("goes nowhere in a browser, where autostart stays off", async () => {
    const glass = await load({ tauri: false });
    await glass.setQuickHotkey("Ctrl+K");
    await glass.setAlerts("all");
    await glass.setPrivateNotifications(true);
    await glass.setWidget({ visible: true });
    await glass.setNotifications(true);
    await glass.setGlass(true, "glass");
    expect(await glass.setAutostart(true)).toBe(false);
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});

describe("the glass effect", () => {
  it("picks up a widget change made while Tauri was registering the listener", async () => {
    await load();
    html.dataset.window = "widget";
    let register = () => {};
    mocks.register.mockImplementationOnce((ready) => (register = ready));
    mocks.invoke.mockResolvedValue({ glass: false, widget_glass: false });
    const changed = vi.fn();
    const stop = glass.initGlass(changed);
    try {
      const saved = { glass: false, widget_glass: true };
      mocks.invoke.mockResolvedValue(saved);
      mocks.listeners.get("glass-changed")?.(saved);
      register();
      await vi.waitFor(() => expect(changed.mock.calls).toEqual([[false, true]]));
      expect(html.dataset.glass).toBe("");
    } finally {
      stop();
      delete html.dataset.window;
    }
  });

  it("does not report a failed read as both switches off and still accepts a later change", async () => {
    await load();
    fail("no settings");
    const changed = vi.fn();
    const stop = glass.initGlass(changed);
    try {
      await new Promise((done) => setTimeout(done));
      expect(changed).not.toHaveBeenCalled();
      mocks.listeners.get("glass-changed")!({ glass: true, widget_glass: false });
      expect(changed).toHaveBeenCalledWith(true, false);
      expect(html.dataset.glass).toBe("");
    } finally {
      stop();
    }
  });

  it("keeps widget glass independent at startup and after a calendar change", async () => {
    await load();
    html.dataset.window = "widget";
    mocks.invoke.mockResolvedValue({ glass: true, widget_glass: false });
    const onChange = vi.fn();
    const stop = glass.initGlass(onChange);
    try {
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(true, false));
      expect(html.dataset).not.toHaveProperty("glass");
      mocks.listeners.get("glass-changed")!({ glass: false, widget_glass: true });
      expect(html.dataset.glass).toBe("");
      mocks.listeners.get("glass-changed")!({ glass: true, widget_glass: false });
      expect(html.dataset).not.toHaveProperty("glass");
    } finally {
      stop();
      delete html.dataset.window;
    }
  });

  it("saves widget glass without changing the settings window", async () => {
    await load();
    await glass.setGlass(true, "glass");
    await glass.setGlass(false, "widget_glass");
    expect(mocks.invoke).toHaveBeenCalledWith("set_glass", { enabled: false, widget: true });
    expect(html.dataset.glass).toBe("");
    html.dataset.window = "widget";
    try {
      await glass.setGlass(false, "widget_glass");
      expect(html.dataset).not.toHaveProperty("glass");
      await glass.setGlass(true, "widget_glass");
      expect(html.dataset.glass).toBe("");
      await glass.setGlass(false, "glass");
      expect(html.dataset.glass).toBe("");
    } finally {
      delete html.dataset.window;
    }
  });

  it.each(["change", "stop"])("ignores the initial read after a %s", async (action) => {
    await load();
    mocks.invoke.mockResolvedValue({ glass: true });
    const onChange = vi.fn();
    const stop = glass.initGlass(onChange);
    if (action === "change") mocks.listeners.get("glass-changed")!({ glass: false, widget_glass: true });
    else stop();
    await new Promise((done) => setTimeout(done));
    expect(html.dataset).not.toHaveProperty("glass");
    expect(onChange.mock.calls).toEqual(action === "change" ? [[false, true]] : []);
    stop();
  });

  it("turning it on marks the page and tells the app", async () => {
    const { setGlass } = await load();
    await setGlass(true, "glass");
    expect(html.dataset.glass).toBe("");
    await setGlass(false, "glass");
    expect(html.dataset).not.toHaveProperty("glass");
    expect(mocks.invoke.mock.calls).toEqual([
      ["set_glass", { enabled: true, widget: false }],
      ["set_glass", { enabled: false, widget: false }],
    ]);
  });

  it("a refused change leaves the page as it was", async () => {
    const { setGlass } = await load();
    await setGlass(true, "glass");
    fail("refused");
    await expect(setGlass(false, "glass")).rejects.toThrow("refused");
    expect(html.dataset.glass).toBe("");
  });

  it("is applied on start and follows other windows until stopped", async () => {
    const { initGlass } = await load();
    mocks.invoke.mockResolvedValue({ glass: true });
    const onChange = vi.fn();
    const stop = initGlass(onChange);
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledWith(true, true));
    expect(html.dataset.glass).toBe("");

    mocks.listeners.get("glass-changed")!({ glass: false, widget_glass: true });
    expect(html.dataset).not.toHaveProperty("glass");
    expect(onChange).toHaveBeenLastCalledWith(false, true);
    stop();
    expect(mocks.listeners.size).toBe(0);
  });

  it("can be followed without a callback", async () => {
    const { initGlass } = await load();
    mocks.invoke.mockResolvedValue({ glass: true });
    const stop = initGlass();
    await vi.waitFor(() => expect(html.dataset.glass).toBe(""));
    mocks.listeners.get("glass-changed")!({ glass: false, widget_glass: true });
    expect(html.dataset).not.toHaveProperty("glass");
    stop();
  });

  it("marks whether the window has focus: Windows fades the glass without it", async () => {
    const { initGlass } = await load();
    vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const stop = initGlass();
    expect(html.dataset.focused).toBe("");
    window.dispatchEvent(new Event("blur"));
    expect(html.dataset).not.toHaveProperty("focused");
    window.dispatchEvent(new Event("focus"));
    expect(html.dataset.focused).toBe("");
    stop();
    window.dispatchEvent(new Event("blur"));
    expect(html.dataset.focused).toBe("");
    delete html.dataset.focused;
    window.dispatchEvent(new Event("focus"));
    expect(html.dataset).not.toHaveProperty("focused");
  });

  it("starts unfocused when the window opened in the background", async () => {
    const { initGlass } = await load();
    vi.spyOn(document, "hasFocus").mockReturnValue(false);
    initGlass()();
    expect(html.dataset).not.toHaveProperty("focused");
  });

  it("is supported only in the app on Windows", async () => {
    expect((await loadFresh()).glassSupported).toBe(true);
    expect((await loadFresh({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)" })).glassSupported).toBe(false);
    expect((await loadFresh({ tauri: false })).glassSupported).toBe(false);
  });
});
