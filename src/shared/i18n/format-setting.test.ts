// @vitest-environment jsdom
// The first day of the week and 12 or 24 hours: the region's, or chosen in the settings
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  followFormat,
  localeVersion,
  onLocaleChange,
  readTimeFormatSetting,
  readWeekStartSetting,
  saveFormatSetting,
  setFormat,
  setLang,
  uses12h,
  weekStart,
} from "./index";
import { formatClock, formatHour, formatTime, formatTimeAs, startOfWeek, toDateKey, weekdayLabels } from "@/shared/lib/date";

const mocks = vi.hoisted(() => ({ broadcast: vi.fn(), listeners: new Map<string, () => void>() }));
vi.mock("@/shared/api/bus", async (real) => ({
  ...(await real<object>()),
  broadcast: mocks.broadcast,
  subscribe: (name: string, handler: () => void) => {
    mocks.listeners.set(name, handler);
    return () => mocks.listeners.delete(name);
  },
}));

const reload = vi.fn();
const plain = (s: string) => s.replace(/\s/g, " ");
const wednesday = new Date(2026, 10, 4);
const at = (h: number, m: number) => new Date(2026, 0, 1, h, m);

/** the first day of the week and the clock at each change the app is told about */
const heard: [number, boolean][] = [];
let stopListening = () => {};

beforeEach(() => {
  vi.stubGlobal("location", { ...window.location, reload });
  heard.length = 0;
  stopListening = onLocaleChange(() => heard.push([weekStart(), uses12h()]));
});

afterEach(() => {
  expect(reload).not.toHaveBeenCalled();
  stopListening();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  reload.mockReset();
  mocks.broadcast.mockReset();
  mocks.listeners.clear();
  localStorage.clear();
  setLang("ru");
  setFormat({ weekStart: "system", timeFormat: "system" });
});

describe("the first day of the week", () => {
  it("is the region's until one is chosen", () => {
    setLang("en", "en-US");
    expect(weekStart()).toBe(0);
    setLang("en", "en-GB");
    expect(weekStart()).toBe(1);
  });

  it("a chosen one overrides the region: weeks, the month grid's labels", () => {
    setLang("en", "en-US");
    setFormat({ weekStart: "monday" });
    expect(weekStart()).toBe(1);
    expect(toDateKey(startOfWeek(wednesday))).toBe("2026-11-02");
    expect(weekdayLabels("narrow")).toEqual(["M", "T", "W", "T", "F", "S", "S"]);

    setLang("ru", "ru-RU");
    setFormat({ weekStart: "sunday" });
    expect(toDateKey(startOfWeek(wednesday))).toBe("2026-11-01");
    setFormat({ weekStart: "saturday" });
    expect(weekStart()).toBe(6);
    expect(toDateKey(startOfWeek(wednesday))).toBe("2026-10-31");
  });
});

describe("12 or 24 hours", () => {
  it("are the region's until a format is chosen", () => {
    setLang("en", "en-US");
    expect(uses12h()).toBe(true);
    expect(plain(formatTime(at(21, 5)))).toBe("9:05 PM");
    setLang("en", "en-GB");
    expect(uses12h()).toBe(false);
    expect(formatTime(at(21, 5))).toBe("21:05");
  });

  it("24 hours in a 12-hour region: times, the grid's hours, the big clock", () => {
    setLang("en", "en-US");
    setFormat({ timeFormat: "24h" });
    expect(uses12h()).toBe(false);
    expect(formatTime(at(9, 5))).toBe("09:05");
    expect(formatTime(at(21, 5))).toBe("21:05");
    expect(formatHour(15)).toBe("15:00");
    expect(formatClock(at(21, 5))).toEqual({ time: "21:05", period: "" });
  });

  it("12 hours in a 24-hour region", () => {
    setLang("en", "en-GB");
    setFormat({ timeFormat: "12h" });
    expect(uses12h()).toBe(true);
    expect(plain(formatTime(at(0, 5)))).toBe("12:05 am");
    expect(plain(formatHour(15))).toBe("3 pm");
    expect(formatClock(at(21, 5)).time).toBe("9:05");
    expect(formatClock(at(21, 5)).period).toBe("pm");
  });

  it("the grid's hours are written as the times of events: the language's digits, no leading zero", () => {
    setLang("ar", "ar-EG");
    setFormat({ timeFormat: "24h" });
    expect(formatHour(13)).toBe(formatTime(at(13, 0)));
    expect(formatHour(13)).toBe("١٣:٠٠");
    setLang("be", "be-BY");
    setFormat({ timeFormat: "12h" });
    expect(plain(formatHour(13))).toBe("1 PM");
    expect(plain(formatHour(0))).toBe("12 AM");
  });

  it("the examples of each format do not depend on the chosen one", () => {
    setLang("en", "en-US");
    setFormat({ timeFormat: "24h" });
    expect(plain(formatTimeAs(at(13, 0), true))).toBe("1:00 PM");
    expect(formatTimeAs(at(13, 0), false)).toBe("13:00");
  });
});

describe("the stored settings", () => {
  const store = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

  it("are the region's until something is chosen, and after something unknown", () => {
    expect([readWeekStartSetting(), readTimeFormatSetting()]).toEqual(["system", "system"]);
    store("calm.weekStart", "friday");
    store("calm.timeFormat", 24);
    expect([readWeekStartSetting(), readTimeFormatSetting()]).toEqual(["system", "system"]);
    store("calm.weekStart", "saturday");
    store("calm.timeFormat", "12h");
    expect([readWeekStartSetting(), readTimeFormatSetting()]).toEqual(["saturday", "12h"]);
  });

  it("a change is remembered, applied without a reload, told to the app and the other windows", () => {
    setLang("en", "en-US");
    const before = localeVersion;
    saveFormatSetting({ timeFormat: "24h" });
    expect(readTimeFormatSetting()).toBe("24h");
    expect(readWeekStartSetting()).toBe("system");
    expect(formatTime(at(21, 5))).toBe("21:05");
    expect(mocks.broadcast).toHaveBeenCalledWith("format-changed");
    expect(heard).toEqual([[0, false]]);
    expect(localeVersion).toBe(before + 1);
  });

  it("a change of one leaves the other as it was stored", () => {
    saveFormatSetting({ weekStart: "sunday" });
    expect(localStorage.getItem("calm.timeFormat")).toBeNull();
    saveFormatSetting({ timeFormat: "12h" });
    saveFormatSetting({ weekStart: "saturday" });
    expect([readWeekStartSetting(), readTimeFormatSetting()]).toEqual(["saturday", "12h"]);
  });

  it("are applied when the app starts", async () => {
    store("calm.lang", "ru");
    store("calm.weekStart", "saturday");
    store("calm.timeFormat", "12h");
    vi.stubEnv("MODE", "production");
    vi.resetModules();
    const started = await import("./index");
    expect(started.weekStart()).toBe(6);
    expect(started.uses12h()).toBe(true);
  });

  it("are not applied on their own in tests", async () => {
    store("calm.weekStart", "saturday");
    store("calm.timeFormat", "12h");
    vi.resetModules();
    const started = await import("./index");
    started.setLang("en", "en-GB");
    expect(started.weekStart()).toBe(1);
    expect(started.uses12h()).toBe(false);
  });
});

describe("following another window", () => {
  const storageEvent = (key: string) => window.dispatchEvent(new StorageEvent("storage", { key }));

  it("takes the stored settings once, when they differ from the current ones", () => {
    const off = followFormat();
    mocks.listeners.get("format-changed")?.();
    localStorage.setItem("calm.weekStart", JSON.stringify("system"));
    storageEvent("calm.weekStart");
    expect(heard).toEqual([]);

    localStorage.setItem("calm.timeFormat", JSON.stringify("12h"));
    storageEvent("calm.view");
    expect(heard).toEqual([]);
    storageEvent("calm.timeFormat");
    expect(heard).toEqual([[1, true]]);
    mocks.listeners.get("format-changed")?.();
    expect(heard).toEqual([[1, true]]);
    expect(mocks.broadcast).not.toHaveBeenCalled();
    off();
  });

  it.each([
    ["the app's message", () => mocks.listeners.get("format-changed")?.()],
    ["the change of the storage", () => storageEvent("calm.weekStart")],
  ])("takes the first day of the week chosen in another window by %s alone", (_, tell) => {
    const off = followFormat();
    localStorage.setItem("calm.weekStart", JSON.stringify("saturday"));
    tell();
    expect(heard).toEqual([[6, false]]);
    off();
  });

  it("stops once turned off", () => {
    const off = followFormat();
    off();
    expect(mocks.listeners.size).toBe(0);
    localStorage.setItem("calm.weekStart", JSON.stringify("saturday"));
    storageEvent("calm.weekStart");
    expect(heard).toEqual([]);
  });
});
