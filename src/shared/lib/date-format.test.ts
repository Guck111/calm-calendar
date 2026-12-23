// Belarusian dates: WebView2 has none and would write them in the language of Windows, Node has the CLDR ones to compare with
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  WallClockDate, formatDayMonth, formatFullDate, formatHour, formatMonthShort, formatMonthYear, formatShortDate, formatTime, formatWeekdayDayMonth,
  formatWeekdayLong, formatWeekdayShort, viewTitle, viewYear, weekdayLabels,
} from "./date";
import { displayDate, parseDate } from "./date-input";
import { describeRule, weekdayLabel, weekdayLongName } from "./rrule";
import { parseTime } from "./time-input";
import { dateFormat } from "./date-format";
import { regionUses12h, setFormat, setLang } from "@/shared/i18n";

const Real = Intl.DateTimeFormat;
const plain = (s: string): string => s.replace(/[\u00a0\u202f\u2009]/g, " ");
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2026, i, 9, 14, 5));
const WEEK = Array.from({ length: 7 }, (_, i) => new Date(2026, 10, 8 + i));

beforeEach(() => {
  vi.spyOn(Intl, "DateTimeFormat").mockImplementation(function (tag, options) {
    return new Real(String(tag).startsWith("be") ? "en-US" : tag, options);
  } as typeof Intl.DateTimeFormat);
  setLang("be", "be-BY");
});
afterEach(() => {
  vi.restoreAllMocks();
  setFormat({ timeFormat: "system" });
  setLang("ru");
});

describe("Belarusian dates in a window that has none", () => {
  it.each<Intl.DateTimeFormatOptions>([
    { month: "long" },
    { month: "short" },
    { month: "long", year: "numeric" },
    { day: "numeric", month: "long" },
    { day: "numeric", month: "short" },
    { day: "numeric", month: "short", year: "numeric" },
    { weekday: "short", day: "numeric", month: "short" },
    { weekday: "long", day: "numeric", month: "long" },
    { weekday: "long", day: "numeric", month: "long", year: "numeric" },
    { weekday: "short" },
    { weekday: "long" },
    { day: "2-digit", month: "2-digit", year: "numeric" },
    { hour: "2-digit", minute: "2-digit" },
    { hour: "numeric", minute: "2-digit", hourCycle: "h12" },
  ])("are the same as in CLDR: %o", (options) => {
    const cldr = new Real("be-BY", options);
    const own = dateFormat(options);
    for (const d of [...MONTHS, ...WEEK]) {
      const expected = plain(cldr.format(d)).replace(/ г\.$/, "");
      expect(plain(own.format(d))).toBe(expected);
      expect(plain(own.formatToParts(d).map((p) => p.value).join(""))).toBe(expected);
    }
  });

  it.each([
    [new Date(2026, 10, 2), new Date(2026, 10, 8), "2–8 лістапада 2026"],
    [new Date(2026, 3, 27), new Date(2026, 4, 3), "27 красавіка – 3 мая 2026"],
    [new Date(2026, 11, 28), new Date(2027, 0, 3), "28 снежня 2026 – 3 студзеня 2027"],
  ])("a range has both months in the case of a date", (from, to, expected) => {
    const options = { day: "numeric", month: "long", year: "numeric" } as const;
    expect(plain(dateFormat(options).formatRange(from, to))).toBe(expected);
    expect(plain(new Real("be-BY", options).formatRange(from, to))).toBe(expected);
  });

  it("every date of the app", () => {
    const d = new Date(2026, 4, 9, 14, 5);
    expect(
      [
        formatMonthYear(d), formatMonthShort(d), formatWeekdayShort(d), formatWeekdayLong(d), formatDayMonth(d), formatFullDate(d),
        formatShortDate(d, d), formatShortDate(d, new Date(2025, 0, 1)), formatWeekdayDayMonth(d),
        viewTitle("month", d), viewTitle("day", d), viewTitle("week", d), viewYear("day", d), weekdayLabels().join(" "),
        formatTime(d), formatHour(14), displayDate("2026-05-09"), weekdayLabel("SA"), weekdayLongName("SA"),
      ].map((text) => plain(text ?? "")),
    ).toEqual([
      "Май 2026", "мая", "сб", "Субота", "9 мая", "Субота, 9 мая 2026",
      "сб, 9 мая", "9 мая 2026", "Сб, 9 мая",
      "Май", "Субота, 9 мая", "4–10 мая 2026", "2026", "Пн Аў Ср Чц Пт Сб Нд",
      "14:05", "14:00", "09.05.2026", "сб", "субота",
    ]);
  });

  it("a wall clock date has the day of the week of the same plain date, in any time zone", () => {
    const wall = Array.from({ length: 7 }, (_, i) => formatWeekdayLong(new WallClockDate(Date.UTC(2026, 10, 8 + i, 9))));
    expect(wall).toEqual(WEEK.map(formatWeekdayLong));
  });

  it("the end of a repeat and the day of a yearly one", () => {
    const rule = { freq: "YEARLY", interval: 1, days: [], nth: null, end: { kind: "until", date: "2028-05-09" } } as never;
    expect(plain(describeRule(rule, new Date(2026, 4, 9)))).toBe("Кожны год, 9 мая, да 9 мая 2028");
  });

  it("the region has 24 hours; 12 hours can be chosen and typed", () => {
    expect(regionUses12h()).toBe(false);
    setFormat({ timeFormat: "12h" });
    expect([plain(formatTime(new Date(2026, 4, 9, 14, 5))), plain(formatHour(14))]).toEqual(["2:05 PM", "2 PM"]);
    expect(parseTime("2:05 PM")).toBe(14 * 60 + 5);
  });

  it("a typed date is read day first", () => {
    expect(parseDate("9.5.2026", new Date(2026, 0, 1))).toBe("2026-05-09");
  });
});

describe("the other languages", () => {
  it("take their dates from the system as before", () => {
    const options = { weekday: "long", day: "numeric", month: "long", year: "numeric" } as const;
    const d = new Date(2026, 4, 9);
    for (const [lang, region] of [["ru", "ru-RU"], ["uk", "uk-UA"], ["en", "en-GB"], ["ar", "ar-EG"]] as const) {
      setLang(lang, region);
      expect(dateFormat(options).format(d)).toBe(new Real(region, options).format(d));
    }
  });
});
