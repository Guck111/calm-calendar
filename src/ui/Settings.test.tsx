// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { allSettled, fork, type Scope } from "effector";
import { Provider } from "effector-react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { $feeds, $holidayRegion, $weekNumbers } from "@/model/display";
import { $uiSound, uiSoundToggled } from "@/model/ui-sound";
import { $secondZoneSetting } from "@/model/zones";
import { listFeedEvents } from "@/shared/api/feeds";
import { readLangSetting, readTimeFormatSetting, readWeekStartSetting, setFormat, setLang, t } from "@/shared/i18n";
import { feedCalendar, FEEDS_KEY } from "@/shared/lib/feeds";
import { APP_VERSION, WHATS_NEW_URL } from "@/shared/lib/version";
import { renderRedrawn } from "./redraw.test-utils";
import { SettingsDialog } from "./Settings";

const mocks = vi.hoisted(() => ({
  tauri: true,
  glassSupported: true,
  broadcast: vi.fn(),
  heard: new Map<string, (payload: unknown) => void>(),
  openExternal: vi.fn(async (_href: string) => {}),
  openLogsFolder: vi.fn(async () => {}),
  fetchFeed: vi.fn(async (_url: string) => "BEGIN:VCALENDAR\r\nX-WR-CALNAME:Matches\r\nEND:VCALENDAR"),
  readDesktop: vi.fn(async () => ({ widget: false, on_top: false, autostart: false })),
  readSettings: vi.fn(
    async (): Promise<{
      notifications: boolean;
      private_notifications: boolean;
      alerts: string;
      quick_hotkey: string | null;
      usage_stats?: boolean;
      sound?: string;
      custom_sound?: string | null;
    }> => ({
      notifications: false,
      private_notifications: false,
      alerts: "off",
      quick_hotkey: "ctrl+alt+space",
      usage_stats: true,
      sound: "windows",
      custom_sound: null,
    }),
  ),
  initGlass: vi.fn((on: (calendar: boolean, widget: boolean) => void) => (on(false, false), () => {})),
  setGlass: vi.fn(async (_on: boolean, _target: string) => {}),
  setWidget: vi.fn(async (_v: object) => {}),
  setAutostart: vi.fn(async (on: boolean) => on),
  setNotifications: vi.fn(async (_on: boolean) => {}),
  setPrivateNotifications: vi.fn(async (_on: boolean) => {}),
  setAlerts: vi.fn(async (_mode: string) => {}),
  setReminderSound: vi.fn(async (_sound: string) => {}),
  chooseReminderSound: vi.fn(async (): Promise<string | null> => null),
  setQuickHotkey: vi.fn(async (_h: string | null) => {}),
  setUsageStats: vi.fn(async (_on: boolean) => {}),
  track: vi.fn((_name: string, _props: object) => {}),
}));

vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  get inTauri() {
    return mocks.tauri;
  },
  broadcast: mocks.broadcast,
  subscribe: (name: string, handler: (payload: unknown) => void) => {
    mocks.heard.set(name, handler);
    return () => mocks.heard.delete(name);
  },
}));
vi.mock("@/shared/api/open", () => ({ openExternal: mocks.openExternal }));
vi.mock("@/shared/telemetry", async (real) => ({ ...(await real<object>()), track: mocks.track, setUsageStats: mocks.setUsageStats }));
vi.mock("@/shared/api/store", () => ({ isStoreBuild: async () => false }));
vi.mock("@/shared/api/bridge", async (real) => ({ ...(await real<object>()), fetchFeed: mocks.fetchFeed }));
vi.mock("@/shared/lib/log", async (real) => ({ ...(await real<object>()), openLogsFolder: mocks.openLogsFolder }));
vi.mock("@/shared/lib/glass", () => ({
  get glassSupported() {
    return mocks.glassSupported;
  },
  initGlass: mocks.initGlass,
  readDesktop: mocks.readDesktop,
  readSettings: mocks.readSettings,
  setAutostart: mocks.setAutostart,
  setWidget: mocks.setWidget,
  setGlass: mocks.setGlass,
  setNotifications: mocks.setNotifications,
  setAlerts: mocks.setAlerts,
  setReminderSound: mocks.setReminderSound,
  chooseReminderSound: mocks.chooseReminderSound,
  setPrivateNotifications: mocks.setPrivateNotifications,
  setQuickHotkey: mocks.setQuickHotkey,
}));

beforeEach(() => {
  setLang("en");
  localStorage.clear();
  mocks.tauri = true;
  mocks.glassSupported = true;
});
afterEach(() => {
  cleanup();
  // also drops one-off answers a test queued but did not use
  vi.resetAllMocks();
  vi.unstubAllGlobals();
  setLang("ru");
  setFormat({ weekStart: "system", timeFormat: "system" });
});

type Settings = Awaited<ReturnType<typeof mocks.readSettings>>;
type Desktop = Awaited<ReturnType<typeof mocks.readDesktop>>;

const failing = () => Promise.reject(new Error("no"));

const show = async (props: { onHeadDrag?: () => void } = {}, values: [unknown, unknown][] = []) => {
  const onClose = vi.fn();
  const onReschedule = vi.fn();
  const scope: Scope = fork({
    values: [[$feeds, []], [$weekNumbers, false], [$holidayRegion, null], [$secondZoneSetting, { enabled: false, zone: "UTC" }], ...values] as never,
  });
  renderRedrawn(() => (
    <Provider value={scope}>
      <SettingsDialog onClose={onClose} onReschedule={onReschedule} {...props} />
    </Provider>
  ));
  // the settings read from Rust have arrived
  await act(async () => {});
  return { scope, onClose, onReschedule };
};

const tab = (name: string) => screen.getByRole("tab", { name });
const open = (name: string) => fireEvent.click(tab(name));
const toggle = (label: string) => screen.getByRole("switch", { name: new RegExp(`^${label}`) }) as HTMLInputElement;
const select = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;
/** an error is told by itself, not only shown */
const error = (text: string) => waitFor(() => expect(screen.getAllByRole("alert").map((alert) => alert.textContent)).toContain(text));

describe("settings window", () => {
  it("opens on Appearance; a click on a section opens it and hides the rest", async () => {
    await show();
    expect(screen.getByRole("dialog", { name: "Settings" }).getAttribute("aria-modal")).toBe("true");
    const tabs = screen.getAllByRole("tab").map((t) => t.textContent);
    expect(tabs).toEqual(["Appearance", "Calendar", "Reminders", "Quick access", "Help"]);
    expect(tab("Appearance").getAttribute("aria-selected")).toBe("true");
    expect(tab("Appearance").tabIndex).toBe(0);
    expect(tab("Help").tabIndex).toBe(-1);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("settings-tab-look");
    open("Reminders");
    expect(tab("Reminders").getAttribute("aria-selected")).toBe("true");
    expect(tab("Appearance").getAttribute("aria-selected")).toBe("false");
    expect(screen.getByRole("tabpanel").id).toBe("settings-panel-reminders");
    expect(within(screen.getByRole("tabpanel")).getByRole("heading", { level: 3 }).textContent).toBe("Reminders");
  });

  it("turns to Appearance when another window asks, and ignores an unknown section", async () => {
    await show();
    open("Calendar");
    act(() => mocks.heard.get("settings-section")?.("nowhere"));
    expect(tab("Calendar").getAttribute("aria-selected")).toBe("true");
    act(() => mocks.heard.get("settings-section")?.("look"));
    expect(tab("Appearance").getAttribute("aria-selected")).toBe("true");
  });

  it("arrows move along the sections and wrap around, focus follows; other keys do nothing", async () => {
    await show();
    const press = (key: string) => fireEvent.keyDown(screen.getByRole("tab", { selected: true }), { key });
    press("ArrowUp");
    expect(tab("Help").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("Help"));
    press("ArrowDown");
    expect(tab("Appearance").getAttribute("aria-selected")).toBe("true");
    press("ArrowDown");
    expect(tab("Calendar").getAttribute("aria-selected")).toBe("true");
    press("a");
    expect(tab("Calendar").getAttribute("aria-selected")).toBe("true");
  });

  it("the version and What's new", async () => {
    await show();
    expect(screen.getByText(`Version ${APP_VERSION}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "What's new" }));
    expect(mocks.openExternal).toHaveBeenCalledWith(WHATS_NEW_URL);
  });

  it("closes by the cross, Esc and a click beside it; not by other keys or a click inside", async () => {
    const { onClose } = await show();
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.mouseDown(screen.getByRole("dialog"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.mouseDown(screen.getByRole("dialog").parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it("in its own window: not modal, the header drags the window, a click beside it doesn't close", async () => {
    const onHeadDrag = vi.fn();
    const { onClose } = await show({ onHeadDrag });
    const dialog = screen.getByRole("dialog");
    expect(dialog.getAttribute("aria-modal")).toBe("false");
    fireEvent.pointerDown(screen.getByRole("heading", { level: 2 }).parentElement as HTMLElement);
    expect(onHeadDrag).toHaveBeenCalled();
    fireEvent.mouseDown(dialog.parentElement as HTMLElement);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("an error goes away when another section opens", async () => {
    mocks.setGlass.mockImplementationOnce(failing);
    await show();
    fireEvent.click(toggle("Widget glass"));
    await error("Couldn't change the glass effect");
    open("Calendar");
    expect(screen.queryByText("Couldn't change the glass effect")).toBeNull();
  });
});

describe("Appearance", () => {
  it("a theme is picked and remembered", async () => {
    // the window theme itself is set through Tauri: not in a test
    mocks.tauri = false;
    await show();
    const themes = screen.getByRole("radiogroup", { name: "Theme" });
    expect(within(themes).getByRole("radio", { name: "System" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(within(themes).getByRole("radio", { name: "Dark" }));
    expect(within(themes).getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
    expect(within(themes).getByRole("radio", { name: "System" }).getAttribute("aria-checked")).toBe("false");
    expect(JSON.parse(localStorage.getItem("calm.theme") ?? "null")).toBe("dark");
  });

  it("a style brings its fonts; a font can be chosen apart from the style", async () => {
    await show();
    const styles = screen.getByRole("radiogroup", { name: "Style" });
    fireEvent.click(within(styles).getByRole("radio", { name: /Paper/ }));
    expect(within(styles).getByRole("radio", { name: /Paper/ }).getAttribute("aria-checked")).toBe("true");
    const display = screen.getByRole("combobox", { name: "Heading and number font" }) as HTMLSelectElement;
    const text = screen.getByRole("combobox", { name: "Text font" }) as HTMLSelectElement;
    expect(display.value).toBe("auto");
    expect(display.options[0].text).toBe("Style default (Cormorant Garamond)");
    expect(text.options[0].text).toBe("Style default (Inter)");
    // the text list has no wide or thin display fonts
    expect([...text.options].map((o) => o.value)).not.toContain("unbounded");
    expect([...display.options].map((o) => o.value)).toContain("unbounded");
    fireEvent.change(text, { target: { value: "manrope" } });
    fireEvent.change(display, { target: { value: "geist" } });
    expect(JSON.parse(localStorage.getItem("calm.appearance") ?? "{}")).toMatchObject({ style: "paper", text: "manrope", display: "geist" });
    expect(display.style.fontFamily).toContain("Geist");
  });

  it("Calm comes first and is chosen when nothing is stored", async () => {
    await show();
    const styles = within(screen.getByRole("radiogroup", { name: "Style" })).getAllByRole("radio");
    expect(styles.map((r) => r.textContent?.replace("Aa", ""))).toEqual(["Calm", "Classic", "Paper", "Obsidian", "Showcase", "Monochrome"]);
    expect(styles[0].getAttribute("aria-checked")).toBe("true");
  });

  it("Calm has three palettes: one is picked, applied and remembered; other styles have none", async () => {
    await show();
    const palettes = () => screen.getByRole("radiogroup", { name: "Palette" });
    const swatch = (name: string) => within(palettes()).getByRole("radio", { name });
    expect(within(palettes()).getAllByRole("radio").map((r) => r.getAttribute("aria-label"))).toEqual(["Yellow", "Scarlet", "Violet"]);
    expect(swatch("Yellow").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(swatch("Violet"));
    expect(swatch("Violet").getAttribute("aria-checked")).toBe("true");
    expect(swatch("Yellow").getAttribute("aria-checked")).toBe("false");
    expect(swatch("Violet").className).toContain("swatchActive");
    expect(swatch("Yellow").className).not.toContain("swatchActive");
    expect(document.documentElement.dataset.accent).toBe("violet");
    expect(JSON.parse(localStorage.getItem("calm.appearance") ?? "{}")).toMatchObject({ style: "calm", accent: "violet" });
    // each swatch shows its own palette
    expect(within(palettes()).getAllByRole("radio").map((r) => r.querySelector("[data-accent-preview]")?.getAttribute("data-accent-preview"))).toEqual([
      "yellow",
      "scarlet",
      "violet",
    ]);
    fireEvent.click(within(screen.getByRole("radiogroup", { name: "Style" })).getByRole("radio", { name: /Paper/ }));
    expect(screen.queryByRole("radiogroup", { name: "Palette" })).toBeNull();
  });

  it("usage statistics count a change of style once with where it went from and to, not a font or the same style again", async () => {
    await show();
    const styles = screen.getByRole("radiogroup", { name: "Style" });
    fireEvent.click(within(styles).getByRole("radio", { name: /Paper/ }));
    fireEvent.click(within(styles).getByRole("radio", { name: /Paper/ }));
    fireEvent.change(screen.getByRole("combobox", { name: "Text font" }), { target: { value: "manrope" } });
    expect(mocks.track.mock.calls).toEqual([["settings_changed", { key: "style", from: "calm", to: "paper" }]]);
  });

  it("waits for the saved glass settings before accepting clicks and rolls back a failed save", async () => {
    let loaded = (_calendar: boolean, _widget: boolean) => {};
    mocks.initGlass.mockImplementationOnce((on) => ((loaded = on), () => {}));
    await show();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    const calendar = toggle("Calendar glass");
    const widget = toggle("Widget glass");
    for (const control of [calendar, widget]) {
      expect(control.checked).toBe(false);
      expect(control.disabled).toBe(true);
      control.click();
    }
    expect(mocks.setGlass).not.toHaveBeenCalled();
    act(() => loaded(true, true));
    expect(calendar.disabled).toBe(false);
    expect(widget.disabled).toBe(false);
    mocks.setGlass.mockImplementationOnce(failing);
    fireEvent.click(widget);
    expect(mocks.setGlass).toHaveBeenCalledWith(false, "widget_glass");
    await error("Couldn't change the glass effect");
    expect(widget.checked).toBe(true);
    expect(calendar.checked).toBe(true);
  });

  it("can turn off widget glass without changing the calendar", async () => {
    mocks.initGlass.mockImplementationOnce((on) => (on(true, true), () => {}));
    await show();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    fireEvent.click(toggle("Widget glass"));
    expect(toggle("Widget glass").checked).toBe(false);
    expect(toggle("Calendar glass").checked).toBe(true);
    fireEvent.click(toggle("Calendar glass"));
    expect(toggle("Calendar glass").checked).toBe(false);
    expect(mocks.setGlass.mock.calls).toEqual([[false, "widget_glass"], [false, "glass"]]);
  });

  it("glass: turned on and off, a failure turns the switch back", async () => {
    await show();
    expect(screen.getByText(/energy saver/)).toBeTruthy();
    fireEvent.click(toggle("Widget glass"));
    expect(mocks.setGlass).toHaveBeenLastCalledWith(true, "widget_glass");
    expect(toggle("Widget glass").checked).toBe(true);
    mocks.setGlass.mockImplementationOnce(failing);
    fireEvent.click(toggle("Widget glass"));
    await error("Couldn't change the glass effect");
    expect(toggle("Widget glass").checked).toBe(true);
  });

  it.each([
    ["Widget glass", false],
    ["Calendar glass", true],
  ] as const)("restores the saved %s after two failed changes", async (label, saved) => {
    mocks.initGlass.mockImplementationOnce((on) => (on(true, false), () => {}));
    const failures: (() => void)[] = [];
    mocks.setGlass.mockImplementation(() => new Promise((_, reject) => failures.push(() => reject(new Error("no")))));
    await show();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    const control = toggle(label);
    fireEvent.click(control);
    expect(control.checked).toBe(!saved);
    fireEvent.click(control);
    await act(async () => failures[0]());
    expect(screen.queryByText("Couldn't change the glass effect")).toBeNull();
    await act(async () => failures[1]());
    await error("Couldn't change the glass effect");
    expect(control.checked).toBe(saved);
  });

  it("a late success and a calendar save cannot replace the last widget choice", async () => {
    let finish = () => {};
    mocks.setGlass.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    await show();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    const control = toggle("Widget glass");
    fireEvent.click(control);
    fireEvent.click(control);
    await act(async () => finish());
    fireEvent.click(toggle("Calendar glass"));
    mocks.setGlass.mockImplementationOnce(failing);
    fireEvent.click(control);
    await error("Couldn't change the glass effect");
    expect(control.checked).toBe(false);
  });

  it("Calm disables only calendar glass and preserves the choice for other styles", async () => {
    mocks.initGlass.mockImplementationOnce((on) => (on(true, false), () => {}));
    await show();
    const styles = within(screen.getByRole("radiogroup", { name: "Style" }));
    expect(screen.getByText("The calendar stays opaque in the Calm style.")).toBeTruthy();
    expect(toggle("Calendar glass").disabled).toBe(true);
    expect(toggle("Widget glass").disabled).toBe(false);
    expect(toggle("Widget glass").checked).toBe(false);
    fireEvent.click(styles.getByRole("radio", { name: "Paper" }));
    expect(screen.getByText("Makes the calendar translucent and blurs the background.")).toBeTruthy();
    expect(toggle("Calendar glass").disabled).toBe(false);
    expect(toggle("Calendar glass").checked).toBe(true);
    fireEvent.click(styles.getByRole("radio", { name: "Calm" }));
    expect(toggle("Calendar glass").disabled).toBe(true);
    expect(mocks.setGlass).not.toHaveBeenCalled();
  });

  it("a late message about glass does not turn back a switch changed since", async () => {
    let heard = (_calendar: boolean, _widget: boolean) => {};
    mocks.initGlass.mockImplementationOnce((on) => ((heard = on), () => {}));
    await show();
    act(() => heard(false, false));
    fireEvent.click(toggle("Widget glass"));
    fireEvent.click(toggle("Widget glass"));
    act(() => heard(true, true));
    expect(toggle("Calendar glass").checked).toBe(true);
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    fireEvent.click(toggle("Calendar glass"));
    act(() => heard(true, true));
    expect(toggle("Calendar glass").checked).toBe(false);
    expect(toggle("Widget glass").checked).toBe(false);
  });

  it("a late message about an earlier look does not undo the palette in the next change", async () => {
    await show();
    const palette = () => within(screen.getByRole("radiogroup", { name: "Palette" }));
    fireEvent.click(palette().getByRole("radio", { name: "Violet" }));
    fireEvent.click(palette().getByRole("radio", { name: "Scarlet" }));
    act(() => mocks.heard.get("appearance-changed")?.({ style: "calm", accent: "violet", display: "auto", text: "auto" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Text font" }), { target: { value: "manrope" } });
    expect(JSON.parse(localStorage.getItem("calm.appearance") ?? "{}")).toMatchObject({ accent: "scarlet", text: "manrope" });
  });

  it("the glass state read from the system is shown", async () => {
    mocks.initGlass.mockImplementationOnce((on) => (on(false, true), () => {}));
    await show();
    expect(toggle("Widget glass").checked).toBe(true);
  });

  it("without Windows glass is off and says why", async () => {
    mocks.glassSupported = false;
    await show();
    fireEvent.click(screen.getByRole("radio", { name: "Paper" }));
    expect(toggle("Calendar glass").disabled).toBe(true);
    expect(toggle("Widget glass").disabled).toBe(true);
    expect(screen.getByText(/Works on Windows only/)).toBeTruthy();
  });
});

describe("Quiet sounds", () => {
  it("are off until turned on here, and the switch follows the toolbar speaker", async () => {
    const { scope } = await show();
    const sounds = toggle("Quiet sounds");
    expect(sounds.checked).toBe(false);
    expect(sounds.closest("label")?.textContent).toContain("Soft clicks when an event is moved");
    fireEvent.click(sounds);
    expect(scope.getState($uiSound)).toBe(true);
    expect(mocks.broadcast).toHaveBeenCalledWith("ui-sound-changed");
    await act(() => allSettled(uiSoundToggled, { scope, params: false }));
    expect(toggle("Quiet sounds").checked).toBe(false);
  });
});

describe("Calendar", () => {
  it("the second time zone: its list works only while it is on; other windows are told", async () => {
    const { scope } = await show();
    open("Calendar");
    const zone = select("Second time zone");
    expect(zone.disabled).toBe(true);
    fireEvent.click(toggle("Second time zone"));
    expect(zone.disabled).toBe(false);
    fireEvent.change(zone, { target: { value: "Asia/Tokyo" } });
    expect(scope.getState($secondZoneSetting)).toEqual({ enabled: true, zone: "Asia/Tokyo" });
    expect(mocks.broadcast).toHaveBeenCalledWith("display-changed");
    expect(mocks.broadcast).toHaveBeenCalledTimes(2);
  });

  it("week numbers and holidays", async () => {
    const { scope } = await show();
    open("Calendar");
    fireEvent.click(toggle("Week numbers"));
    expect(scope.getState($weekNumbers)).toBe(true);
    const holidays = select("Holidays");
    expect(holidays.value).toBe("");
    expect(holidays.options[0].text).toBe("Don't show");
    fireEvent.change(holidays, { target: { value: "PL" } });
    expect(scope.getState($holidayRegion)).toBe("PL");
    fireEvent.change(holidays, { target: { value: "" } });
    expect(scope.getState($holidayRegion)).toBeNull();
    expect(mocks.broadcast.mock.calls.filter(([name]) => name === "display-changed")).toHaveLength(3);
  });

  it("the language list starts with System and is remembered", async () => {
    await show();
    open("Calendar");
    const language = select("Language");
    expect(language.value).toBe("system");
    expect(language.options[0].text).toBe("System");
    fireEvent.change(language, { target: { value: "de" } });
    expect(readLangSetting()).toBe("de");
    expect(mocks.track.mock.calls).toEqual([["settings_changed", { key: "language" }]]);
  });

  it("a new language is taken in place: the section stays open with what is typed in it, the countries are named and ordered anew", async () => {
    await show();
    open("Calendar");
    const link = screen.getByRole("textbox", { name: "Calendar link (.ics)" }) as HTMLInputElement;
    fireEvent.change(link, { target: { value: "https://example.com/half" } });
    const countries = () => [...select(t.settings.holidays).options].slice(1).map((o) => o.text);
    expect(countries()).toContain("Austria");
    fireEvent.change(select("Language"), { target: { value: "de" } });
    expect(tab(t.settings.groupCalendar).getAttribute("aria-selected")).toBe("true");
    expect(t.settings.groupCalendar).toBe("Kalender");
    expect(select(t.settings.language).value).toBe("de");
    expect(link.value).toBe("https://example.com/half");
    expect(countries()).toContain("Österreich");
    expect(countries()).toEqual([...countries()].sort((a, b) => a.localeCompare(b, "de")));
  });

  it("the language already used, chosen by its name, stays chosen", async () => {
    vi.spyOn(navigator, "languages", "get").mockReturnValue(["en-US"]);
    await show();
    open("Calendar");
    fireEvent.change(select("Language"), { target: { value: "en" } });
    expect(select("Language").value).toBe("en");
    expect(readLangSetting()).toBe("en");
  });

  it("errors written in the old language go with it", async () => {
    mocks.setQuickHotkey.mockImplementation(failing);
    mocks.setNotifications.mockImplementation(failing);
    mocks.fetchFeed.mockImplementation(failing);
    await show();
    open("Quick access");
    fireEvent.change(select("Quick add from anywhere"), { target: { value: "off" } });
    await error(t.settings.hotkeyBusy);
    open("Calendar");
    fireEvent.change(screen.getByRole("textbox", { name: "Calendar link (.ics)" }), { target: { value: "https://example.com/a.ics" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    const old = [t.settings.hotkeyBusy, t.settings.feedFailed, t.errors.notificationsFailed];
    await error(t.settings.feedFailed);
    open("Reminders");
    fireEvent.click(toggle(t.settings.notifications));
    await error(t.errors.notificationsFailed);
    fireEvent.change(screen.getByLabelText("Language"), { target: { value: "de" } });
    for (const text of old) expect(screen.queryByText(text)).toBeNull();
  });
});

describe("first day of the week and time format", () => {
  const texts = (el: HTMLSelectElement) => [...el.options].map((o) => o.text.replace(/\s/g, " "));

  it("start on the region's, which the first choice names", async () => {
    await show();
    open("Calendar");
    // English in the US region of the tests: Sunday and AM/PM
    expect(select("First day of the week").value).toBe("system");
    expect(texts(select("First day of the week"))).toEqual(["Automatic (Sunday)", "Monday", "Sunday", "Saturday"]);
    expect(select("Time format").value).toBe("system");
    expect(texts(select("Time format"))).toEqual(["Automatic (1:00 PM)", "12-hour (1:00 PM)", "24-hour (13:00)"]);
  });

  it("a choice is remembered, told to the other windows and shown at once in the same section", async () => {
    await show();
    open("Calendar");
    fireEvent.change(select("First day of the week"), { target: { value: "monday" } });
    expect(readWeekStartSetting()).toBe("monday");
    expect(mocks.broadcast).toHaveBeenCalledWith("format-changed");
    fireEvent.change(select("Time format"), { target: { value: "24h" } });
    expect(readTimeFormatSetting()).toBe("24h");
    expect(tab("Calendar").getAttribute("aria-selected")).toBe("true");
    expect(select("First day of the week").value).toBe("monday");
    expect(select("Time format").value).toBe("24h");
  });
});

describe("calendar subscriptions", () => {
  const link = () => screen.getByRole("textbox", { name: "Calendar link (.ics)" }) as HTMLInputElement;
  const add = () => screen.getByRole("button", { name: "Add" }) as HTMLButtonElement;

  it("a link is downloaded, the calendar is added by its own name, the field is cleared", async () => {
    const { scope } = await show();
    open("Calendar");
    expect(add().disabled).toBe(true);
    fireEvent.change(link(), { target: { value: " https://example.com/sport.ics " } });
    expect(add().disabled).toBe(false);
    fireEvent.click(add());
    await waitFor(() => expect(screen.getByText("Matches")).toBeTruthy());
    expect(mocks.fetchFeed).toHaveBeenCalledWith("https://example.com/sport.ics");
    expect(scope.getState($feeds)[0]).toMatchObject({ url: "https://example.com/sport.ics", name: "Matches" });
    expect(link().value).toBe("");
    expect(link().disabled).toBe(false);
    expect(mocks.broadcast).toHaveBeenCalledWith("display-changed");
  });

  it("a calendar without a name is named after its site", async () => {
    mocks.fetchFeed.mockResolvedValueOnce("BEGIN:VCALENDAR\r\nEND:VCALENDAR");
    const { scope } = await show();
    open("Calendar");
    fireEvent.change(link(), { target: { value: "https://example.com/a.ics" } });
    fireEvent.click(add());
    await waitFor(() => expect(scope.getState($feeds)).toHaveLength(1));
    expect(scope.getState($feeds)[0].name).toBe("example.com");
  });

  it("not a link, the same link again, a failed download and a page that is not .ics each say why", async () => {
    const feed = { id: "f1", url: "https://example.com/sport.ics", name: "Sport", color: "#f00" };
    await show({}, [[$feeds, [feed]]]);
    open("Calendar");
    // a link the field takes but that is no calendar address
    fireEvent.change(link(), { target: { value: "https://sport" } });
    fireEvent.click(add());
    await error("Couldn't download a calendar from this link.");
    expect(mocks.fetchFeed).not.toHaveBeenCalled();

    fireEvent.change(link(), { target: { value: "https://EXAMPLE.com/sport.ics/" } });
    expect(screen.queryByText("Couldn't download a calendar from this link.")).toBeNull();
    fireEvent.click(add());
    await error("This calendar is already added.");

    mocks.fetchFeed.mockResolvedValueOnce("<!doctype html><title>Sport</title>");
    fireEvent.change(link(), { target: { value: "https://example.com/page" } });
    fireEvent.click(add());
    await error("This link doesn't lead to an .ics calendar.");

    mocks.fetchFeed.mockRejectedValueOnce(null);
    fireEvent.click(add());
    await error("Couldn't download a calendar from this link.");
    expect(link().value).toBe("https://example.com/page");
  });

  it("a link pasted with a no-break space after it is taken without it, and that space alone is no link", async () => {
    await show();
    open("Calendar");
    fireEvent.change(link(), { target: { value: "\u00a0" } });
    expect(add().disabled).toBe(true);
    fireEvent.change(link(), { target: { value: "https://example.com/a.ics\u00a0" } });
    fireEvent.click(add());
    await waitFor(() => expect(screen.getByText("Matches")).toBeTruthy());
    expect(mocks.fetchFeed).toHaveBeenCalledWith("https://example.com/a.ics");
  });

  it("a blank field adds nothing", async () => {
    await show();
    open("Calendar");
    fireEvent.change(link(), { target: { value: "   " } });
    fireEvent.submit(link().form as HTMLFormElement);
    expect(mocks.fetchFeed).not.toHaveBeenCalled();
    expect(screen.queryByText("Couldn't download a calendar from this link.")).toBeNull();
  });

  it("the same link tried again takes the old error away while it downloads", async () => {
    mocks.fetchFeed.mockRejectedValueOnce(null).mockImplementationOnce(() => new Promise(() => {}));
    await show();
    open("Calendar");
    fireEvent.change(link(), { target: { value: "https://example.com/a.ics" } });
    fireEvent.click(add());
    await error("Couldn't download a calendar from this link.");
    fireEvent.click(add());
    expect(mocks.fetchFeed).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("Couldn't download a calendar from this link.")).toBeNull();
  });

  it("a subscription is removed with its cache", async () => {
    const feed = { id: "f1", url: "https://example.com/sport.ics", name: "Sport", color: "#f00" };
    const savedFiles = () => Object.values({ ...localStorage }).filter((text) => String(text).includes("BEGIN:VCALENDAR"));
    localStorage.setItem(FEEDS_KEY, JSON.stringify([feed]));
    await listFeedEvents(feedCalendar(feed).id, { start: new Date(2026, 10, 9), end: new Date(2026, 10, 16) });
    expect(savedFiles()).toHaveLength(1);
    const { scope } = await show({}, [[$feeds, [feed]]]);
    open("Calendar");
    expect(screen.getByText("Sport").getAttribute("title")).toBe(feed.url);
    fireEvent.click(screen.getByRole("button", { name: "Remove Sport" }));
    expect(scope.getState($feeds)).toEqual([]);
    expect(savedFiles()).toHaveLength(0);
    expect(mocks.broadcast).toHaveBeenCalledWith("display-changed");
  });
});

describe("Reminders", () => {
  it("shows what is saved; notifications on reschedule the reminders, off does not", async () => {
    mocks.readSettings.mockResolvedValueOnce({ notifications: true, private_notifications: true, alerts: "calls", quick_hotkey: null });
    const { onReschedule } = await show();
    open("Reminders");
    expect(toggle("Event notifications").checked).toBe(true);
    expect(toggle("Hide titles").checked).toBe(true);
    expect(select("Hard-to-miss alert").value).toBe("calls");
    fireEvent.click(toggle("Event notifications"));
    expect(mocks.setNotifications).toHaveBeenLastCalledWith(false);
    await act(async () => {});
    expect(onReschedule).not.toHaveBeenCalled();
    expect(toggle("Hide titles").disabled).toBe(true);
    fireEvent.click(toggle("Event notifications"));
    await waitFor(() => expect(onReschedule).toHaveBeenCalledTimes(1));
  });

  it("a failed notifications change turns the switch back", async () => {
    mocks.setNotifications.mockImplementationOnce(failing);
    const { onReschedule } = await show();
    open("Reminders");
    fireEvent.click(toggle("Event notifications"));
    await error("Couldn't change notifications");
    expect(toggle("Event notifications").checked).toBe(false);
    expect(onReschedule).not.toHaveBeenCalled();
  });

  it("hidden titles: saved, a failure turns the switch back", async () => {
    mocks.readSettings.mockResolvedValueOnce({ notifications: true, private_notifications: false, alerts: "off", quick_hotkey: null });
    await show();
    open("Reminders");
    fireEvent.click(toggle("Hide titles"));
    expect(mocks.setPrivateNotifications).toHaveBeenLastCalledWith(true);
    mocks.setPrivateNotifications.mockImplementationOnce(failing);
    fireEvent.click(toggle("Hide titles"));
    await error("Couldn't save the setting");
    expect(toggle("Hide titles").checked).toBe(true);
  });

  it("the alert: a mode reschedules, off does not; a failure brings the old mode back", async () => {
    const { onReschedule } = await show();
    open("Reminders");
    const alert = select("Hard-to-miss alert");
    expect([...alert.options].map((o) => o.text)).toEqual(["Off", "Video calls only", "All timed events"]);
    fireEvent.change(alert, { target: { value: "all" } });
    await waitFor(() => expect(onReschedule).toHaveBeenCalledTimes(1));
    expect(mocks.setAlerts).toHaveBeenLastCalledWith("all");
    fireEvent.change(alert, { target: { value: "off" } });
    await act(async () => {});
    expect(onReschedule).toHaveBeenCalledTimes(1);
    mocks.setAlerts.mockImplementationOnce(failing);
    fireEvent.change(alert, { target: { value: "calls" } });
    await error("Couldn't save the setting");
    expect(alert.value).toBe("off");
  });

  it("in a browser the switches are off: there is no app behind them", async () => {
    mocks.tauri = false;
    await show();
    open("Reminders");
    expect(toggle("Event notifications").disabled).toBe(true);
    expect(toggle("Hide titles").disabled).toBe(true);
    expect(select("Hard-to-miss alert").disabled).toBe(true);
    expect(select("Reminder sound").disabled).toBe(true);
  });

  const SAVED = { notifications: true, private_notifications: false, alerts: "off", quick_hotkey: null };
  const soundTexts = () => [...select("Reminder sound").options].map((o) => o.text);
  const pickSound = (value: string) => fireEvent.change(select("Reminder sound"), { target: { value } });

  it("a late first read cannot replace a newly chosen sound file", async () => {
    let read = (_s: Settings) => {};
    mocks.readSettings.mockImplementationOnce(() => new Promise((resolve) => (read = resolve)));
    mocks.chooseReminderSound.mockResolvedValueOnce("New.wav");
    await show();
    open("Reminders");
    expect(select("Reminder sound").value).toBe("windows");
    pickSound("choose");
    await waitFor(() => expect(select("Reminder sound").value).toBe("custom"));
    await act(async () => read({ ...SAVED, sound: "bell", custom_sound: "Old.wav", usage_stats: false }));
    expect(select("Reminder sound").selectedOptions[0].text).toBe("Your file: New.wav");
    expect(soundTexts()).not.toContain("Your file: Old.wav");
  });

  it.each(["choose", "bell"])("ignores an earlier failure of %s after a new sound is saved", async (value) => {
    let fail = () => {};
    const save = value === "choose" ? mocks.chooseReminderSound : mocks.setReminderSound;
    save.mockImplementationOnce(() => new Promise<never>((_, reject) => (fail = () => reject(new Error("late")))));
    await show();
    open("Reminders");
    pickSound(value);
    expect(save).toHaveBeenCalledTimes(1);
    pickSound("chime");
    await act(async () => fail());
    expect(select("Reminder sound").value).toBe("chime");
    expect(screen.queryByText("Couldn't save the setting")).toBeNull();
  });

  it("the sound: the saved one is shown, a pick is saved, a failure brings the old one back", async () => {
    mocks.readSettings.mockResolvedValueOnce({ ...SAVED, sound: "bell", custom_sound: null });
    await show();
    open("Reminders");
    expect(select("Reminder sound").value).toBe("bell");
    expect(soundTexts()).toEqual(["No sound", "Windows sound", "Chime", "Bell", "Marimba", "Choose a file…"]);
    pickSound("chime");
    expect(mocks.setReminderSound).toHaveBeenLastCalledWith("chime");
    await act(async () => {});
    expect(select("Reminder sound").value).toBe("chime");
    mocks.setReminderSound.mockImplementationOnce(failing);
    pickSound("off");
    await error("Couldn't save the setting");
    expect(select("Reminder sound").value).toBe("chime");
    expect(mocks.chooseReminderSound).not.toHaveBeenCalled();
  });

  it("the sound: a new install has the Windows sound", async () => {
    await show();
    open("Reminders");
    expect(select("Reminder sound").value).toBe("windows");
  });

  it("the sound: a chosen file becomes the sound and stays in the list", async () => {
    await show();
    open("Reminders");
    mocks.chooseReminderSound.mockResolvedValueOnce("Bell tower.mp3");
    pickSound("choose");
    await waitFor(() => expect(select("Reminder sound").value).toBe("custom"));
    expect(soundTexts()).toEqual(["No sound", "Windows sound", "Chime", "Bell", "Marimba", "Your file: Bell tower.mp3", "Choose a file…"]);
    // the app saved and played the file itself
    expect(mocks.setReminderSound).not.toHaveBeenCalled();
    pickSound("marimba");
    await act(async () => {});
    expect(soundTexts()).toContain("Your file: Bell tower.mp3");
    pickSound("custom");
    expect(mocks.setReminderSound).toHaveBeenLastCalledWith("custom");
    await act(async () => {});
    expect(select("Reminder sound").value).toBe("custom");
  });

  it("the sound: a file chosen earlier is in the list after a restart", async () => {
    mocks.readSettings.mockResolvedValueOnce({ ...SAVED, sound: "custom", custom_sound: "Gong.wav" });
    await show();
    open("Reminders");
    expect(select("Reminder sound").value).toBe("custom");
    expect(select("Reminder sound").selectedOptions[0].text).toBe("Your file: Gong.wav");
  });

  it("the sound: a closed file dialog changes nothing", async () => {
    mocks.readSettings.mockResolvedValueOnce({ ...SAVED, sound: "bell", custom_sound: null });
    await show();
    open("Reminders");
    mocks.chooseReminderSound.mockResolvedValueOnce(null);
    pickSound("choose");
    await act(async () => {});
    expect(mocks.chooseReminderSound).toHaveBeenCalledTimes(1);
    expect(select("Reminder sound").value).toBe("bell");
    expect(soundTexts()).not.toContain("Your file: null");
    expect(soundTexts()).toHaveLength(6);
  });

  it("the sound: a file too large or not a sound is refused with its reason", async () => {
    mocks.readSettings.mockResolvedValueOnce({ ...SAVED, sound: "bell", custom_sound: null });
    await show();
    open("Reminders");
    const refused = async (reason: unknown, text: string) => {
      mocks.chooseReminderSound.mockImplementationOnce(() => Promise.reject(reason));
      pickSound("choose");
      await error(text);
      expect(select("Reminder sound").value).toBe("bell");
      expect(soundTexts()).toHaveLength(6);
    };
    await refused({ kind: "file_too_large", message: "x" }, "The file is larger than 5 MB");
    await refused({ kind: "unsupported_file", message: "x" }, "This is not a WAV or MP3 sound file");
    await refused({ kind: "other", message: "disk" }, "Couldn't save the setting");
    await refused(new Error("no"), "Couldn't save the setting");
    // the next pick clears the message
    pickSound("chime");
    await waitFor(() => expect(screen.queryByText("Couldn't save the setting")).toBeNull());
  });
});

describe("Help: anonymous usage statistics", () => {
  const stats = () => toggle("Send anonymous usage statistics");

  it("starts off and keeps a choice made before the first read completes", async () => {
    let read = (_s: Settings) => {};
    mocks.readSettings.mockImplementationOnce(() => new Promise((resolve) => (read = resolve)));
    await show();
    open("Help");
    expect(stats().checked).toBe(false);
    fireEvent.click(stats());
    expect(mocks.setUsageStats).toHaveBeenCalledWith(true, "settings");
    await act(async () => read({ notifications: false, private_notifications: false, alerts: "off", quick_hotkey: null, usage_stats: false, sound: "windows" }));
    expect(stats().checked).toBe(true);
  });

  it("the switch is on as saved, says what is sent, and saves a change", async () => {
    await show();
    open("Help");
    expect(stats().checked).toBe(true);
    expect(screen.getByText(/a random number for this install, the app version, language, Windows version, country, a few actions from a fixed list \(the app was running, sign-in worked or failed, an event was created, the sign-in card was closed, the examples were tried\), the look you chose \(style, palette, theme, quiet sounds, desktop widget: full or compact\), the use of tasks \(a task was created, completed, changed or deleted, and whether a new task is a subtask; the tasks panel was opened; roughly how many tasks are open: none, 1–9 or 10 or more; and whether the side panel shows tasks or calendars\), a deletion waiting to be sent that met a changed series \(only whether it was sent and, if not, why\), the codes of failed operations and the place in the code where something failed or crashed\. Never the error text and nothing from your calendar or account\. Turning this off sends one last message that says so\./)).toBeTruthy();
    fireEvent.click(stats());
    expect(mocks.setUsageStats).toHaveBeenLastCalledWith(false, "settings");
    expect(stats().checked).toBe(false);
    // the main window takes its notice about statistics off the screen: the choice is made
    await waitFor(() => expect(mocks.broadcast).toHaveBeenCalledWith("stats-notice-answered"));
    fireEvent.click(stats());
    expect(mocks.setUsageStats).toHaveBeenLastCalledWith(true, "settings");
    expect(stats().checked).toBe(true);
  });

  it("turned off earlier: the switch is off", async () => {
    mocks.readSettings.mockResolvedValueOnce({ notifications: false, private_notifications: false, alerts: "off", quick_hotkey: null, usage_stats: false });
    await show();
    open("Help");
    expect(stats().checked).toBe(false);
  });

  it("a failure to save turns the switch back and retrying clears the error", async () => {
    mocks.setUsageStats.mockImplementationOnce(failing);
    await show();
    open("Help");
    fireEvent.click(stats());
    await error("Couldn't save the setting");
    expect(stats().checked).toBe(true);
    expect(mocks.broadcast).not.toHaveBeenCalledWith("stats-notice-answered");
    fireEvent.click(stats());
    expect(screen.queryByText("Couldn't save the setting")).toBeNull();
    expect(stats().checked).toBe(false);
  });

  it("in a browser nothing is sent: the switch is off and locked", async () => {
    mocks.tauri = false;
    mocks.readSettings.mockResolvedValueOnce({ notifications: false, private_notifications: false, alerts: "off", quick_hotkey: null, usage_stats: false });
    await show();
    open("Help");
    expect(stats().checked).toBe(false);
    expect(stats().disabled).toBe(true);
  });
});

describe("Quick access", () => {
  it("the shortcut: the saved one is shown, another is set, Off turns it off", async () => {
    await show();
    open("Quick access");
    const hotkey = select("Quick add from anywhere");
    expect(hotkey.value).toBe("ctrl+alt+space");
    expect([...hotkey.options].map((o) => o.text)).toEqual(["Off", "Ctrl+Alt+Space", "Ctrl+Shift+Space", "Alt+Shift+Space"]);
    fireEvent.change(hotkey, { target: { value: "alt+shift+space" } });
    expect(mocks.setQuickHotkey).toHaveBeenLastCalledWith("alt+shift+space");
    fireEvent.change(hotkey, { target: { value: "off" } });
    expect(mocks.setQuickHotkey).toHaveBeenLastCalledWith(null);
  });

  it("no saved shortcut shows Off", async () => {
    mocks.readSettings.mockResolvedValueOnce({ notifications: false, private_notifications: false, alerts: "off", quick_hotkey: null });
    await show();
    open("Quick access");
    expect(select("Quick add from anywhere").value).toBe("off");
  });

  it("a shortcut taken by another app: the old one stays and the reason is shown until the next try", async () => {
    await show();
    open("Quick access");
    const hotkey = select("Quick add from anywhere");
    mocks.setQuickHotkey.mockImplementationOnce(failing);
    fireEvent.change(hotkey, { target: { value: "ctrl+shift+space" } });
    await error("Another app already uses this shortcut. Choose another one.");
    expect(hotkey.value).toBe("ctrl+alt+space");
    fireEvent.change(hotkey, { target: { value: "alt+shift+space" } });
    expect(screen.queryByText(/Another app already uses/)).toBeNull();
  });

  it("widget, on top and launch with Windows show what the app reports and change it", async () => {
    mocks.readDesktop.mockResolvedValueOnce({ widget: true, on_top: false, autostart: true });
    await show();
    open("Quick access");
    expect(toggle("Desktop widget").checked).toBe(true);
    expect(toggle("Keep the widget on top").checked).toBe(false);
    expect(toggle("Start with Windows").checked).toBe(true);
    fireEvent.click(toggle("Desktop widget"));
    expect(mocks.setWidget).toHaveBeenLastCalledWith({ visible: false });
    fireEvent.click(toggle("Keep the widget on top"));
    expect(mocks.setWidget).toHaveBeenLastCalledWith({ onTop: true });
    expect(toggle("Keep the widget on top").checked).toBe(true);
    fireEvent.click(toggle("Start with Windows"));
    expect(mocks.setAutostart).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(toggle("Start with Windows").checked).toBe(false));
  });

  it("launch with Windows shows what really happened: off in Task Manager stays off", async () => {
    mocks.setAutostart.mockResolvedValueOnce(false);
    await show();
    open("Quick access");
    fireEvent.click(toggle("Start with Windows"));
    expect(toggle("Start with Windows").checked).toBe(true);
    await waitFor(() => expect(toggle("Start with Windows").checked).toBe(false));
  });

  describe.each([false, true])("with all desktop switches initially set to %s", (saved) => {
    const switches = ["Desktop widget", "Keep the widget on top", "Start with Windows"];
    it.each(switches)("a failed change to %s turns back only that switch and says so", async (label) => {
      mocks.readDesktop.mockResolvedValueOnce({ widget: saved, on_top: saved, autostart: saved });
      mocks.setWidget.mockImplementationOnce(failing);
      mocks.setAutostart.mockImplementationOnce(failing);
      await show();
      open("Quick access");
      fireEvent.click(toggle(label));
      for (const name of switches) expect(toggle(name).checked).toBe(name === label ? !saved : saved);
      await error("Couldn't save the setting");
      for (const name of switches) expect(toggle(name).checked).toBe(saved);
    });
  });

  it("a late answer of an older change doesn't undo a newer one", async () => {
    let fail = () => {};
    mocks.setWidget.mockImplementationOnce(() => new Promise((_, reject) => (fail = () => reject(new Error("late")))));
    await show();
    open("Quick access");
    fireEvent.click(toggle("Desktop widget"));
    fireEvent.click(toggle("Desktop widget"));
    fireEvent.click(toggle("Desktop widget"));
    await act(async () => fail());
    expect(toggle("Desktop widget").checked).toBe(true);
    expect(screen.queryByText("Couldn't save the setting")).toBeNull();
  });

  it("a change made before the first read is not overwritten by it", async () => {
    let read = (_d: Desktop) => {};
    mocks.readDesktop.mockImplementationOnce(() => new Promise((r) => (read = r)));
    let settings = (_s: Settings) => {};
    mocks.readSettings.mockImplementationOnce(() => new Promise((r) => (settings = r)));
    await show();
    open("Quick access");
    fireEvent.click(toggle("Desktop widget"));
    fireEvent.change(select("Quick add from anywhere"), { target: { value: "alt+shift+space" } });
    await act(async () => read({ widget: false, on_top: true, autostart: false }));
    await act(async () => settings({ notifications: true, private_notifications: false, alerts: "off", quick_hotkey: "ctrl+alt+space" }));
    expect(toggle("Desktop widget").checked).toBe(true);
    expect(toggle("Keep the widget on top").checked).toBe(true);
    expect(select("Quick add from anywhere").value).toBe("alt+shift+space");
    open("Reminders");
    expect(toggle("Event notifications").checked).toBe(true);
  });

  it("in a browser the switches are off", async () => {
    mocks.tauri = false;
    await show();
    open("Quick access");
    expect(select("Quick add from anywhere").disabled).toBe(true);
    for (const label of ["Desktop widget", "Keep the widget on top", "Start with Windows"]) expect(toggle(label).disabled).toBe(true);
  });
});

describe("Help", () => {
  it("the log folder opens; a failure says so", async () => {
    await show();
    open("Help");
    fireEvent.click(screen.getByRole("button", { name: "Open log folder" }));
    expect(mocks.openLogsFolder).toHaveBeenCalled();
    mocks.openLogsFolder.mockImplementationOnce(failing);
    fireEvent.click(screen.getByRole("button", { name: "Open log folder" }));
    await error("Couldn't save the setting");
  });

  it("a browser has no log folder", async () => {
    mocks.tauri = false;
    await show();
    open("Help");
    expect(screen.queryByRole("button", { name: "Open log folder" })).toBeNull();
    expect(screen.getByRole("heading", { name: "Write to us" })).toBeTruthy();
  });

  it("the Telegram channel opens by its invite link for the app", async () => {
    await show();
    open("Help");
    const channel = screen.getByRole("heading", { name: "Telegram channel" }).closest("section")!;
    expect(within(channel).getByText("New versions and short tips. You can write to us there too.")).toBeTruthy();
    fireEvent.click(within(channel).getByRole("button", { name: "Open the channel" }));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://t.me/+kb7IWpGz_gYyOGY6");
  });

  it("the GitHub issues of the app open, with nothing about the person in the address", async () => {
    await show();
    open("Help");
    const github = screen.getByRole("heading", { name: "GitHub" }).closest("section")!;
    fireEvent.click(within(github).getByRole("button", { name: "Problems and ideas on GitHub" }));
    expect(mocks.openExternal).toHaveBeenCalledWith("https://github.com/Guck111/calm-calendar/issues");
  });
});

describe("settings in detail", () => {
  const cls = (el: Element | null | undefined) => el?.className ?? "";

  it("the open section, the theme and the style are highlighted", async () => {
    mocks.tauri = false;
    await show();
    expect(cls(tab("Appearance"))).toContain("navActive");
    expect(cls(tab("Help"))).not.toContain("navActive");
    expect(tab("Help").getAttribute("aria-controls")).toBe("settings-panel-help");
    const theme = (name: string) => within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", { name });
    fireEvent.click(theme("Light"));
    expect(cls(theme("Light"))).toContain("active");
    expect(cls(theme("Dark"))).not.toContain("active");
    const style = (name: RegExp) => within(screen.getByRole("radiogroup", { name: "Style" })).getByRole("radio", { name });
    fireEvent.click(style(/Monochrome/));
    expect(cls(style(/Monochrome/))).toContain("styleActive");
    expect(style(/Classic/).getAttribute("aria-checked")).toBe("false");
    expect(cls(style(/Classic/))).not.toContain("styleActive");
  });

  it("each font is shown in itself; the style default in the style's font", async () => {
    await show();
    const display = screen.getByRole("combobox", { name: "Heading and number font" }) as HTMLSelectElement;
    expect(display.style.fontFamily).toContain("Jost");
    expect(display.options[0].style.fontFamily).toContain("Jost");
    const inter = [...display.options].find((o) => o.value === "inter") as HTMLOptionElement;
    expect(inter.style.fontFamily).toContain("Inter");
  });

  it("in Ukrainian and Belarusian the style default of Calm is the font it is drawn in", async () => {
    setLang("uk");
    await show();
    const display = screen.getByRole("combobox", { name: t.settings.displayFont }) as HTMLSelectElement;
    expect(display.options[0].text).toBe(t.settings.fontAuto("Manrope"));
    expect(display.style.fontFamily).toContain("Manrope");
  });

  it("arrow keys don't scroll the page", async () => {
    await show();
    expect(fireEvent.keyDown(screen.getByRole("tablist"), { key: "ArrowDown" })).toBe(false);
    expect(fireEvent.keyDown(screen.getByRole("tablist"), { key: "Tab" })).toBe(true);
  });

  it("a theme or look chosen in another window shows here too", async () => {
    mocks.tauri = false;
    await show();
    act(() => {
      localStorage.setItem("calm.theme", JSON.stringify("dark"));
      localStorage.setItem("calm.appearance", JSON.stringify({ style: "paper", display: "auto", text: "auto" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "calm.theme" }));
      window.dispatchEvent(new StorageEvent("storage", { key: "calm.appearance" }));
    });
    expect(within(screen.getByRole("radiogroup", { name: "Theme" })).getByRole("radio", { name: "Dark" }).getAttribute("aria-checked")).toBe("true");
    expect(within(screen.getByRole("radiogroup", { name: "Style" })).getByRole("radio", { name: /Paper/ }).getAttribute("aria-checked")).toBe("true");
  });

  it("once closed, Esc no longer reaches it", async () => {
    const { onClose } = await show();
    cleanup();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Esc does what closing means now, not when the settings opened", async () => {
    const [first, now] = [vi.fn(), vi.fn()];
    const dialog = (onClose: () => void) => (
      <Provider value={fork()}>
        <SettingsDialog onClose={onClose} onReschedule={vi.fn()} />
      </Provider>
    );
    const { rerender } = render(dialog(first));
    await act(async () => {});
    rerender(dialog(now));
    fireEvent.keyDown(window, { key: "Escape" });
    expect([first, now].map((fn) => fn.mock.calls.length)).toEqual([0, 1]);
  });

  it("before the app answers, everything shows off", async () => {
    mocks.readSettings.mockImplementationOnce(() => new Promise(() => {}));
    mocks.readDesktop.mockImplementationOnce(() => new Promise(() => {}));
    await show();
    open("Reminders");
    expect(toggle("Event notifications").checked).toBe(false);
    expect(toggle("Hide titles").checked).toBe(false);
    expect(select("Hard-to-miss alert").value).toBe("off");
    open("Quick access");
    for (const label of ["Desktop widget", "Keep the widget on top", "Start with Windows"]) expect(toggle(label).checked).toBe(false);
  });

  it("changes made before the first read are kept for every setting", async () => {
    let read = (_d: Desktop) => {};
    mocks.readDesktop.mockImplementationOnce(() => new Promise((r) => (read = r)));
    let settings = (_s: Settings) => {};
    mocks.readSettings.mockImplementationOnce(() => new Promise((r) => (settings = r)));
    await show();
    open("Quick access");
    fireEvent.click(toggle("Keep the widget on top"));
    fireEvent.click(toggle("Start with Windows"));
    open("Reminders");
    fireEvent.click(toggle("Event notifications"));
    fireEvent.click(toggle("Hide titles"));
    fireEvent.change(select("Hard-to-miss alert"), { target: { value: "all" } });
    await act(async () => read({ widget: true, on_top: false, autostart: false }));
    await act(async () => settings({ notifications: false, private_notifications: false, alerts: "calls", quick_hotkey: "ctrl+alt+space" }));
    expect(toggle("Event notifications").checked).toBe(true);
    expect(toggle("Hide titles").checked).toBe(true);
    expect(select("Hard-to-miss alert").value).toBe("all");
    open("Quick access");
    expect(toggle("Desktop widget").checked).toBe(true);
    expect(toggle("Keep the widget on top").checked).toBe(true);
    expect(toggle("Start with Windows").checked).toBe(true);
  });

  it("a late failure of an older change undoes nothing, for every setting", async () => {
    const fails: (() => void)[] = [];
    const late = () => new Promise<never>((_, reject) => fails.push(() => reject(new Error("late"))));
    mocks.readSettings.mockResolvedValueOnce({ notifications: true, private_notifications: false, alerts: "off", quick_hotkey: "ctrl+alt+space" });
    for (const fn of [mocks.setGlass, mocks.setWidget, mocks.setNotifications, mocks.setPrivateNotifications, mocks.setAlerts, mocks.setQuickHotkey, mocks.setUsageStats]) {
      fn.mockImplementationOnce(late);
    }
    mocks.setAutostart.mockImplementationOnce(late);
    await show();
    fireEvent.click(toggle("Widget glass"));
    fireEvent.click(toggle("Widget glass"));
    open("Quick access");
    fireEvent.click(toggle("Keep the widget on top"));
    fireEvent.click(toggle("Keep the widget on top"));
    fireEvent.click(toggle("Start with Windows"));
    fireEvent.click(toggle("Start with Windows"));
    fireEvent.change(select("Quick add from anywhere"), { target: { value: "alt+shift+space" } });
    fireEvent.change(select("Quick add from anywhere"), { target: { value: "ctrl+shift+space" } });
    open("Reminders");
    fireEvent.click(toggle("Hide titles"));
    fireEvent.click(toggle("Hide titles"));
    fireEvent.change(select("Hard-to-miss alert"), { target: { value: "calls" } });
    fireEvent.change(select("Hard-to-miss alert"), { target: { value: "all" } });
    fireEvent.click(toggle("Event notifications"));
    fireEvent.click(toggle("Event notifications"));
    open("Help");
    fireEvent.click(toggle("Send anonymous usage statistics"));
    fireEvent.click(toggle("Send anonymous usage statistics"));
    await act(async () => fails.forEach((fail) => fail()));
    expect(screen.queryByText(/Couldn't/)).toBeNull();
    expect(toggle("Send anonymous usage statistics").checked).toBe(false);
    open("Reminders");
    expect(toggle("Event notifications").checked).toBe(true);
    expect(toggle("Hide titles").checked).toBe(false);
    expect(select("Hard-to-miss alert").value).toBe("all");
    open("Quick access");
    expect(select("Quick add from anywhere").value).toBe("ctrl+shift+space");
    expect(screen.queryByText(/Another app already uses/)).toBeNull();
    expect(toggle("Keep the widget on top").checked).toBe(false);
    expect(toggle("Start with Windows").checked).toBe(false);
    open("Appearance");
    expect(toggle("Widget glass").checked).toBe(false);
  });

  it("an older launch answer arriving late doesn't override a newer one", async () => {
    let first = (_v: boolean) => {};
    mocks.setAutostart.mockImplementationOnce(() => new Promise((r) => (first = r)));
    await show();
    open("Quick access");
    fireEvent.click(toggle("Start with Windows"));
    fireEvent.click(toggle("Start with Windows"));
    await act(async () => {});
    await act(async () => first(true));
    expect(toggle("Start with Windows").checked).toBe(false);
  });

  it("a successful change takes an old error away", async () => {
    mocks.setGlass.mockImplementationOnce(failing);
    await show();
    fireEvent.click(toggle("Widget glass"));
    await error("Couldn't change the glass effect");
    fireEvent.click(toggle("Widget glass"));
    expect(screen.queryByText("Couldn't change the glass effect")).toBeNull();
    mocks.setGlass.mockImplementationOnce(failing);
    fireEvent.click(toggle("Widget glass"));
    await error("Couldn't change the glass effect");
    open("Reminders");
    open("Appearance");
    mocks.setNotifications.mockImplementationOnce(failing);
    open("Reminders");
    fireEvent.click(toggle("Event notifications"));
    await error("Couldn't change notifications");
    fireEvent.change(select("Hard-to-miss alert"), { target: { value: "all" } });
    expect(screen.queryByText("Couldn't change notifications")).toBeNull();
    mocks.setNotifications.mockImplementationOnce(failing);
    fireEvent.click(toggle("Event notifications"));
    await error("Couldn't change notifications");
    fireEvent.click(toggle("Event notifications"));
    expect(screen.queryByText("Couldn't change notifications")).toBeNull();
  });

  it("hidden titles work only with notifications on", async () => {
    mocks.readSettings.mockResolvedValueOnce({ notifications: true, private_notifications: false, alerts: "off", quick_hotkey: null });
    await show();
    open("Reminders");
    expect(toggle("Hide titles").disabled).toBe(false);
  });

  it("the saved holiday country is chosen", async () => {
    await show({}, [[$holidayRegion, "PL"]]);
    open("Calendar");
    expect(select("Holidays").value).toBe("PL");
  });

  it("subscriptions: no list without them, each with its color, the field locked while downloading", async () => {
    let done = (_text: string) => {};
    mocks.fetchFeed.mockImplementationOnce(() => new Promise((r) => (done = r)));
    await show({}, [[$feeds, [{ id: "f1", url: "https://example.com/a.ics", name: "A", color: "rgb(255, 0, 0)" }]]]);
    open("Calendar");
    expect((screen.getByText("A").previousElementSibling as HTMLElement).style.background).toBe("rgb(255, 0, 0)");
    const field = screen.getByRole("textbox", { name: "Calendar link (.ics)" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "https://example.com/b.ics" } });
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect(field.disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    await act(async () => done("BEGIN:VCALENDAR\r\nX-WR-CALNAME:B\r\nEND:VCALENDAR"));
    expect(field.disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Remove A" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove B" }));
    expect(document.querySelector("[class*=feeds]")).toBeNull();
    expect(document.querySelector("[class*=error]")).toBeNull();
  });

  it("submitting a subscription doesn't reload the page", async () => {
    await show();
    open("Calendar");
    const field = screen.getByRole("textbox", { name: "Calendar link (.ics)" }) as HTMLInputElement;
    fireEvent.change(field, { target: { value: "https://example.com/c.ics" } });
    expect(fireEvent.submit(field.form as HTMLFormElement)).toBe(false);
    await waitFor(() => expect(mocks.fetchFeed).toHaveBeenCalled());
  });

  it("no shortcut error until one fails", async () => {
    await show();
    open("Quick access");
    expect(document.querySelector("[class*=error]")).toBeNull();
  });
});
