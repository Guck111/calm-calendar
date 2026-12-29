import { afterEach, describe, expect, it } from "vitest";
import { setFormat, setLang } from "@/shared/i18n";
import {
  WallClockDate,
  formatClock,
  formatDayMonth,
  formatDayMonthYear,
  formatDayNumber,
  formatFirstOfMonth,
  formatFullDate,
  formatMonthShort,
  formatMonthYear,
  formatShortDate,
  formatSpan,
  formatTime,
  formatTimeRange,
  formatWeekNumber,
  formatWeekdayAndDate,
  formatWeekdayAndDateShort,
  formatWeekdayAndDay,
  formatWeekdayLong,
  periodLeadsClock,
  formatWeekdayShort,
  isSameDay,
  isSameMonth,
  shiftCursor,
  toDateKey,
  viewDays,
  viewTitle,
  viewYear,
  yearFirst,
  weekdayLabels,
} from "./date";

afterEach(() => setLang("ru"));

// Wednesday, November 4, 2026, 9:30
const wed = new Date(2026, 10, 4, 9, 30);
const plain = (s: string) => s.replace(/[   ]/g, " ");

describe("same day and month", () => {
  it("compares the year, the month and the day", () => {
    expect(isSameDay(wed, new Date(2027, 10, 4))).toBe(false);
    expect(isSameDay(wed, new Date(2026, 9, 4))).toBe(false);
    expect(isSameDay(wed, new Date(2026, 10, 4, 23))).toBe(true);
    expect(isSameMonth(wed, new Date(2027, 10, 1))).toBe(false);
    expect(isSameMonth(wed, new Date(2026, 9, 4))).toBe(false);
  });
});

describe("views", () => {
  it("the month view shows six weeks", () => {
    expect(viewDays("month", wed)).toHaveLength(42);
  });

  it("paging back moves by a month, a week, a day or the schedule length", () => {
    expect((["month", "week", "day", "agenda"] as const).map((view) => toDateKey(shiftCursor(view, wed, -1))))
      .toEqual(["2026-10-04", "2026-10-28", "2026-11-03", "2026-10-07"]);
  });

  it("month and day titles name the month or the date, the year goes apart", () => {
    expect(viewTitle("month", wed)).toBe("Ноябрь");
    expect(viewTitle("day", wed)).toBe("Среда, 4 ноября");
    expect([viewYear("month", wed), viewYear("day", wed)]).toEqual(["2026", "2026"]);
    setLang("ar");
    expect(viewYear("month", wed)).toBe("٢٠٢٦");
    setLang("en", "en-US");
    expect([viewTitle("month", wed), viewTitle("day", wed)]).toEqual(["November", "Wednesday, November 4"]);
  });

  it("Chinese, Japanese and Korean put the year before the month, the month in digits as with a year", () => {
    expect(yearFirst()).toBe(false);
    setLang("zh");
    expect([yearFirst(), viewYear("month", wed), viewTitle("month", wed)]).toEqual([true, "2026年", "11月"]);
    setLang("ja");
    expect([yearFirst(), viewYear("day", wed), viewTitle("month", wed)]).toEqual([true, "2026年", "11月"]);
    setLang("ko");
    expect([yearFirst(), viewYear("day", wed), viewTitle("month", wed)]).toEqual([true, "2026년", "11월"]);
  });

  it("the month title keeps no word that joins it to the year", () => {
    setLang("es");
    expect(viewTitle("month", wed)).toBe("Noviembre");
    setLang("pt");
    expect(viewTitle("month", wed)).toBe("Novembro");
  });

  it("the week and the schedule keep the year in their range", () => {
    expect(viewYear("week", wed)).toBeNull();
    expect(viewYear("agenda", wed)).toBeNull();
  });
});

describe("numbers in the language's digits", () => {
  it("day and week numbers follow the current language", () => {
    setLang("ar");
    expect(formatWeekNumber(new Date(2026, 10, 2))).toBe("٤٥");
    expect(formatDayNumber(wed)).toBe("٤");
    setLang("en", "en-GB");
    expect(formatDayNumber(wed)).toBe("4");
    expect(formatWeekNumber(new Date(2026, 10, 2))).toBe("45");
  });
});

describe("date and time labels", () => {
  it.each([
    ["ru", "ru-RU", 4, "мая"],
    ["ru", "ru-RU", 2, "мар."],
    ["be", "be-BY", 4, "мая"],
    ["uk", "uk-UA", 4, "трав."],
    ["de", "de-DE", 8, "Sept."],
    ["bn", "bn-BD", 7, "আগ"],
    ["en", "en-GB", 4, "May"],
    ["pt", "pt-BR", 4, "mai."],
    ["ja", "ja-JP", 10, "11月"],
    ["ko", "ko-KR", 10, "11월"],
    ["zh", "zh-CN", 4, "5月"],
  ] as const)("the month next to a day number in %s (%s), month %i: %s", (lang, region, month, expected) => {
    setLang(lang, region);
    expect(formatMonthShort(new Date(2026, month, 1))).toBe(expected);
    setLang("ru");
  });

  it("month, weekday and date labels in Russian", () => {
    expect(formatMonthYear(wed)).toBe("Ноябрь 2026");
    expect(formatMonthShort(wed)).toBe("нояб.");
    expect(formatWeekdayShort(wed)).toBe("ср");
    expect(formatWeekdayLong(wed)).toBe("Среда");
    expect(formatDayMonth(wed)).toBe("4 ноября");
    expect(formatDayMonthYear(wed)).toBe("4 ноября 2026");
    expect(formatFullDate(wed)).toBe("Среда, 4 ноября 2026");
  });

  it("a short date has the weekday this year and the year otherwise", () => {
    expect(plain(formatShortDate(wed, new Date(2026, 0, 1)))).toBe("ср, 4 нояб.");
    expect(plain(formatShortDate(wed, new Date(2027, 0, 1)))).toBe("4 нояб. 2026");
  });

  it("the parts the app joins itself stand in the order of the language", () => {
    const joined = () => [formatWeekdayAndDate(wed), formatWeekdayAndDateShort(wed), formatWeekdayAndDay(wed), formatFirstOfMonth(new Date(2026, 10, 1)), periodLeadsClock()];
    expect(joined()).toEqual(["Среда, 4 ноября", "ср, 4 ноября", "ср, 4", "1 нояб.", false]);
    setLang("ko", "ko-KR");
    expect(joined()).toEqual(["11월 4일 수요일", "11월 4일 (수)", "4일 (수)", "11월 1일", true]);
    setLang("ja", "ja-JP");
    expect(joined()).toEqual(["水曜日, 11月4日", "水, 11月4日", "水, 4", "1 11月", false]);
  });

  it("the clock keeps AM and PM apart in 12-hour regions", () => {
    expect(formatClock(wed)).toEqual({ time: "09:30", period: "" });
    setLang("en", "en-US");
    expect(formatClock(wed)).toEqual({ time: "9:30", period: "AM" });
  });

  it("wall clock dates are formatted as written, whatever the system time zone", () => {
    const wall = new WallClockDate(Date.UTC(2026, 10, 4, 9, 30));
    expect(formatTime(wall)).toBe("09:30");
    expect(wall.getTimezoneOffset()).toBe(0);
  });

  it("weekday labels: short by default, narrow on request, but never narrow in Slavic languages", () => {
    setLang("en", "en-GB");
    expect(weekdayLabels()).toEqual(["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]);
    expect(weekdayLabels("narrow")).toEqual(["M", "T", "W", "T", "F", "S", "S"]);
    setLang("ru");
    expect(weekdayLabels("narrow")).toEqual(["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]);
  });

  it("a span in hours and minutes", () => {
    expect(formatSpan(90)).toBe("1 ч 30 мин");
    expect(formatSpan(45)).toBe("45 мин");
  });
});

describe("a range of times", () => {
  const range = (from: [number, number], to: [number, number], day = 4) => plain(formatTimeRange(new Date(2026, 10, 4, ...from), new Date(2026, 10, day, ...to)));

  // the half of the day once and its side: CLDR, dateTimeFormats/intervalFormats/hm of these languages
  it.each([
    ["ko", "ko-KR", "오후 2:30–3:30", "오전 11:00–오후 12:30"],
    ["en", "en-US", "2:30–3:30 PM", "11:00 AM–12:30 PM"],
    ["es", "es-MX", "2:30–3:30 p.m.", "11:00 a.m.–12:30 p.m."],
    ["hi", "hi-IN", "2:30–3:30 pm", "11:00 am–12:30 pm"],
    ["bn", "bn-BD", "২:৩০–৩:৩০ PM", "১১:০০ AM–১২:৩০ PM"],
    ["ar", "ar-EG", "٢:٣٠–٣:٣٠ م", "١١:٠٠ ص–١٢:٣٠ م"],
    ["ko", "ko-KR-u-hc-h23", "14:30–15:30", "11:00–12:30"],
    ["en", "en-GB", "14:30–15:30", "11:00–12:30"],
  ] as const)("in %s (%s) names AM or PM once when both ends share it", (lang, region, one, two) => {
    setLang(lang, region);
    expect(range([14, 30], [15, 30])).toBe(one);
    expect(range([11, 0], [12, 30])).toBe(two);
  });

  it("with 12 hours chosen for a language that writes the half of the day first", () => {
    for (const [lang, region, one] of [["ja", "ja-JP", "午後2:30–3:30"], ["zh", "zh-CN", "下午2:30–3:30"]] as const) {
      setLang(lang, region);
      setFormat({ timeFormat: "12h" });
      expect(range([14, 30], [15, 30])).toBe(one);
    }
    setFormat({ timeFormat: "system" });
  });

  it("names both when the ends are on different days", () => {
    setLang("en", "en-US");
    expect(range([14, 30], [15, 30], 5)).toBe("2:30 PM–3:30 PM");
  });
});
