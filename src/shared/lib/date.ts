// Working with dates on native Date and Intl, no libraries.
// Language and region (first day of week, 12 or 24 hours) come from i18n.
import { dateFormat, type DateFormat } from "./date-format";
import { hourCycle, lang, locale, ownWords, t, uses12h, weekStart } from "@/shared/i18n";

export type ViewMode = "month" | "week" | "day" | "agenda";

/** how many days "Schedule" shows and pages by */
export const AGENDA_DAYS = 28;

export type DateRange = { start: Date; end: Date };

export const MINUTES_IN_DAY = 24 * 60;

/** Calendar day boundary, even if midnight was skipped on the original day. */
export const addCalendarDays = (d: Date, n: number): Date =>
  new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export const startOfDay = (d: Date): Date => addCalendarDays(d, 0);

/** Wall clock hours stored in UTC so the system time zone doesn't normalize them. */
export class WallClockDate extends Date {
  override getFullYear() { return this.getUTCFullYear(); }
  override getMonth() { return this.getUTCMonth(); }
  override getDate() { return this.getUTCDate(); }
  override getDay() { return this.getUTCDay(); }
  override getHours() { return this.getUTCHours(); }
  override getMinutes() { return this.getUTCMinutes(); }
  override getSeconds() { return this.getUTCSeconds(); }
  override getTimezoneOffset() { return 0; }
}

// Shift by calendar days: correct across the switch to summer and winter time
export const addDays = (d: Date, n: number): Date =>
  new Date(
    d.getFullYear(),
    d.getMonth(),
    d.getDate() + n,
    d.getHours(),
    d.getMinutes(),
    d.getSeconds(),
  );

export const addMinutes = (d: Date, n: number): Date => new Date(d.getTime() + n * 60_000);

export const startOfMonth = (d: Date): Date => new Date(d.getFullYear(), d.getMonth(), 1);

export const addMonths = (d: Date, n: number): Date => {
  const target = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate();
  return new Date(target.getFullYear(), target.getMonth(), Math.min(d.getDate(), lastDay));
};

/** day index in the week considering the region's first day of week: 0 — the first column */
export const weekdayIndex = (d: Date): number => (d.getDay() - weekStart() + 7) % 7;

export const startOfWeek = (d: Date): Date => addCalendarDays(d, -weekdayIndex(d));

export const isSameDay = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

export const isSameMonth = (a: Date, b: Date): boolean =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth();

const pad = (n: number): string => String(n).padStart(2, "0");

/** "2026-11-04" in local time */
export const toDateKey = (d: Date): string =>
  `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

/** "2026-11-04" → midnight local time */
export const fromDateKey = (key: string): Date => {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y, m - 1, d);
};

/** "09:30" */
export const toTimeKey = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const combineDateTime = (dateKey: string, timeKey: string): Date => {
  const [h, m] = timeKey.split(":").map(Number);
  const day = fromDateKey(dateKey);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), h || 0, m || 0);
};

export const minutesOfDay = (d: Date): number => d.getHours() * 60 + d.getMinutes();

export const daysBetween = (start: Date, end: Date): number =>
  Math.round((startOfDay(end).getTime() - startOfDay(start).getTime()) / 86_400_000);

/** 6 weeks of 7 days, like a regular wall calendar */
export const monthGrid = (cursor: Date): Date[] => {
  const first = startOfWeek(startOfMonth(cursor));
  return Array.from({ length: 42 }, (_, i) => addCalendarDays(first, i));
};

const weekDays = (cursor: Date): Date[] => {
  const first = startOfWeek(cursor);
  return Array.from({ length: 7 }, (_, i) => addCalendarDays(first, i));
};

export const viewDays = (view: ViewMode, cursor: Date): Date[] => {
  switch (view) {
    case "month":
      return monthGrid(cursor);
    case "week":
      return weekDays(cursor);
    case "day":
      return [startOfDay(cursor)];
    case "agenda":
      return Array.from({ length: AGENDA_DAYS }, (_, i) => addCalendarDays(cursor, i));
  }
};

export const viewRange = (view: ViewMode, cursor: Date): DateRange => {
  const days = viewDays(view, cursor);
  return { start: days[0], end: addCalendarDays(days[days.length - 1], 1) };
};

export const shiftCursor = (view: ViewMode, cursor: Date, step: 1 | -1): Date => {
  switch (view) {
    case "month":
      return addMonths(cursor, step);
    case "week":
      return addDays(cursor, 7 * step);
    case "day":
      return addDays(cursor, step);
    case "agenda":
      return addDays(cursor, AGENDA_DAYS * step);
  }
};

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
/** «ноябрь 2026 г.» → «ноябрь 2026», and the Ukrainian «р.» */
const dropYearSuffix = (s: string): string => s.replace(/\s*[гр]\.$/, "");

// Formatters remember the time zone on creation, so it is part of the key.
const cache = new Map<string, DateFormat>();
const formatter = (options: Intl.DateTimeFormatOptions, date?: Date): DateFormat => {
  const timeZone = date instanceof WallClockDate ? "UTC" : localTimeZone();
  const key = `${locale}|${timeZone}|${JSON.stringify(options)}`;
  let f = cache.get(key);
  if (!f) {
    f = dateFormat({ ...options, timeZone });
    cache.set(key, f);
  }
  return f;
};
const fmt = (options: Intl.DateTimeFormatOptions) => (d: Date) => formatter(options, d).format(d);

let numbers: { locale: string; f: Intl.NumberFormat } | null = null;
/** Day number in the language's digits: «٨» in Arabic, «৮» in Bengali, without «日» and «일» that the date format would add */
export const formatDayNumber = (d: Date): string => {
  if (numbers?.locale !== locale) numbers = { locale, f: new Intl.NumberFormat(locale, { useGrouping: false }) };
  return numbers.f.format(d.getDate());
};

/** ISO 8601 week number: week from Monday, the first one contains the year's first Thursday */
export const isoWeek = (d: Date): number => {
  const day = startOfDay(d);
  const thursday = addDays(day, 3 - ((day.getDay() + 6) % 7));
  const firstThursday = new Date(thursday.getFullYear(), 0, 4);
  const firstWeekThursday = addDays(firstThursday, 3 - ((firstThursday.getDay() + 6) % 7));
  return 1 + Math.round((thursday.getTime() - firstWeekThursday.getTime()) / (7 * 86_400_000));
};

/** Week number of a calendar row starting at d. A row may start on Sunday or Saturday,
 *  so take its middle: that way the whole row has one number */
export const weekNumberOf = (rowStart: Date): number => isoWeek(addDays(rowStart, 3));

/** week number in the language's digits */
export const formatWeekNumber = (rowStart: Date): string => {
  if (numbers?.locale !== locale) numbers = { locale, f: new Intl.NumberFormat(locale, { useGrouping: false }) };
  return numbers.f.format(weekNumberOf(rowStart));
};

export const formatMonthYear = (d: Date): string =>
  capitalize(dropYearSuffix(fmt({ month: "long", year: "numeric" })(d)));
/** The month next to a day number: «мая», not «май». Japanese, Korean and Chinese name it by a number, there it keeps its sign: «11月» */
export const formatMonthShort = (d: Date): string => {
  const parts = formatter({ day: "numeric", month: "short" }, d).formatToParts(d);
  const named = parts.find((p) => p.type === "month" && Number.isNaN(Number(p.value)));
  return named?.value ?? fmt({ month: "short" })(d);
};
export const formatWeekdayShort = fmt({ weekday: "short" });
export const formatWeekdayLong = (d: Date): string => capitalize(fmt({ weekday: "long" })(d));
export const formatDayMonth = fmt({ day: "numeric", month: "long" });
export const formatDayMonthYear = (d: Date): string => dropYearSuffix(fmt({ day: "numeric", month: "long", year: "numeric" })(d));
/** Korean writes the month, then the day, then the weekday; the parts the app joins itself follow that order there */
const inKorean = (): boolean => lang === "ko";
/** The date under the widget's clock: «Среда, 4 ноября», «11월 4일 수요일» */
export const formatWeekdayAndDate = (d: Date): string =>
  inKorean() ? fmt({ weekday: "long", day: "numeric", month: "long" })(d) : `${formatWeekdayLong(d)}, ${formatDayMonth(d)}`;
/** The same in the compact widget: «ср, 4 ноября», «11월 4일 (수)» */
export const formatWeekdayAndDateShort = (d: Date): string =>
  inKorean() ? formatWeekdayDayMonth(d) : `${formatWeekdayShort(d)}, ${formatDayMonth(d)}`;
/** A day of the coming week: «ср, 4», «4일 (수)» */
export const formatWeekdayAndDay = (d: Date): string =>
  inKorean() ? fmt({ weekday: "short", day: "numeric" })(d) : `${formatWeekdayShort(d)}, ${formatDayNumber(d)}`;
/** The first day of a month in the month grid: «1 нояб.», «11월 1일» */
export const formatFirstOfMonth = (d: Date): string =>
  inKorean() ? formatDayMonth(d) : `${formatDayNumber(d)} ${formatMonthShort(d)}`;
export const formatFullDate = (d: Date): string =>
  capitalize(dropYearSuffix(fmt({ weekday: "long", day: "numeric", month: "long", year: "numeric" })(d)));
/** hours and minutes: "09:30" or "9:30 AM", by region or as chosen in the settings */
const timeOptions = (): Intl.DateTimeFormatOptions => ({
  hour: uses12h() ? "numeric" : "2-digit",
  minute: "2-digit",
  ...hourCycle(),
});
/** "09:30" or "9:30 AM" by region or the chosen format */
export const formatTime = (d: Date): string => fmt(timeOptions())(d);
/** A time in the given format whatever is chosen: the examples in the settings, "1:00 PM" or "13:00" */
export const formatTimeAs = (d: Date, twelveHours: boolean): string =>
  fmt({ hour: twelveHours ? "numeric" : "2-digit", minute: "2-digit", hourCycle: twelveHours ? "h12" : "h23" })(d);
/** The parts of a time as the app writes it: the hour, the minutes and AM or PM ("" in 24 hours),
 *  and the order they stand in ("午前9:05" has AM or PM first) */
export const timeParts = (d: Date): { hour: string; minute: string; period: string; order: ("hour" | "minute" | "period")[] } => {
  const parts = formatter(timeOptions(), d).formatToParts(d);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? "";
  const order = parts.flatMap((p) =>
    p.type === "hour" ? ["hour" as const] : p.type === "minute" ? ["minute" as const] : p.type === "dayPeriod" ? ["period" as const] : [],
  );
  return { hour: get("hour"), minute: get("minute"), period: get("dayPeriod"), order };
};
/** «오전 9:30»: the big clock has its AM or PM before the digits */
export const periodLeadsClock = inKorean;
const joined = (parts: Intl.DateTimeFormatPart[]): string => parts.map((p) => p.value).join("");
/** The parts as `format` writes them: Chrome has a plain space there for the narrow one of the parts, and a language with
 *  dates of our own is written from the parts */
const textOf = (parts: Intl.DateTimeFormatPart[]): string => (ownWords ? joined(parts) : joined(parts).replaceAll("\u202f", " "));
/** Digits apart from AM or PM, both from one pass of the formatter */
const clockOf = (parts: Intl.DateTimeFormatPart[]): { time: string; period: string } => ({
  time: joined(parts.filter((p) => p.type !== "dayPeriod")).trim(),
  period: parts.find((p) => p.type === "dayPeriod")?.value ?? "",
});
/** Time for the big clock: digits apart from AM/PM so they can be set smaller */
export const formatClock = (d: Date): { time: string; period: string } => clockOf(formatter(timeOptions(), d).formatToParts(d));
/** «14:30–15:30», «2:30–3:30 PM», «오후 2:30–3:30»: AM or PM that both ends share is named once, on the side where the
 *  language writes it, as CLDR has it in every language of the app; ends on two days name both */
export const formatTimeRange = (start: Date, end: Date): string => {
  // a week writes hundreds of ranges at every redraw: each end is formatted once
  if (!uses12h() || !isSameDay(start, end)) return `${formatTime(start)}–${formatTime(end)}`;
  const [first, last] = [start, end].map((d) => formatter(timeOptions(), d).formatToParts(d));
  const [from, to] = [clockOf(first), clockOf(last)];
  if (from.period !== to.period) return `${textOf(first)}–${textOf(last)}`;
  return first[0].type === "dayPeriod" ? `${textOf(first)}–${to.time}` : `${from.time}–${textOf(last)}`;
};
/** hour label in the grid: "09:00" or "9 AM" */
export const formatHour = (h: number): string => {
  const d = new Date(2000, 0, 1, h);
  // 24 hours as the times of events are written, in the language's digits: "١٣:٠٠" in Arabic
  if (!uses12h()) return formatTime(d);
  // the hour as in the times of events: CLDR writes "01 PM" in Belarusian for an hour alone, "1:05 PM" with minutes
  const hour = timeParts(d).hour;
  return formatter({ hour: "numeric", ...hourCycle() }, d)
    .formatToParts(d)
    .map((p) => (p.type === "hour" ? hour : p.value))
    .join("");
};
/** «Чт, 5 нояб.» for dates of this year and «5 нояб. 2027 г.» for others */
export const formatShortDate = (d: Date, now = new Date()): string =>
  dropYearSuffix(
    d.getFullYear() === now.getFullYear()
      ? fmt({ weekday: "short", day: "numeric", month: "short" })(d)
      : fmt({ day: "numeric", month: "short", year: "numeric" })(d),
  );
/** «Чт, 5 ноября» */
export const formatWeekdayDayMonth = (d: Date): string =>
  capitalize(fmt({ weekday: "short", day: "numeric", month: "long" })(d));

/** Weekday labels from the region's first day of week: «Пн», «Вт»… or «S», «M»… in the mini month */
export const weekdayLabels = (style: "short" | "narrow" = "short"): string[] => {
  const ref = startOfWeek(new Date(2026, 0, 7));
  // narrow letters П В С Ч П С can't be told apart in Slavic languages
  const format = fmt({ weekday: /^(ru|be|uk)\b/.test(locale) ? "short" : style });
  return Array.from({ length: 7 }, (_, i) => capitalize(format(addDays(ref, i))));
};

const monthAndYear = (cursor: Date) => {
  const parts = formatter({ month: "long", year: "numeric" }, cursor).formatToParts(cursor);
  const at = (type: Intl.DateTimeFormatPartTypes) => parts.findIndex((part) => part.type === type);
  return { parts, month: at("month"), year: at("year") };
};

/** Chinese, Japanese and Korean put the year before the month: «2026年11月» */
export const yearFirst = (): boolean => monthAndYear(new Date(2026, 0, 1)).year === 0;

/** The month as it reads next to the year: «November», but «11月» in Chinese, not «十一月» */
const monthName = (cursor: Date): string => {
  const { parts, month, year } = monthAndYear(cursor);
  // after the year the month keeps its sign («11» + «月»); before it, a joining word stays out («noviembre de»)
  return parts
    .slice(month, year === 0 ? undefined : month + 1)
    .map((part) => part.value)
    .join("");
};

export const viewTitle = (view: ViewMode, cursor: Date): string => {
  if (view === "month") return capitalize(monthName(cursor));
  if (view === "day") return capitalize(fmt({ weekday: "long", day: "numeric", month: "long" })(cursor));
  const days = viewDays(view, cursor);
  // «2–8 ноября 2026», «November 2 – 8, 2026»: a range by the language's rules
  return dropYearSuffix(
    formatter({ day: "numeric", month: "long", year: "numeric" }).formatRange(days[0], days[days.length - 1]),
  );
};

/** The month and the day put the year next to the title, the week and the schedule keep it in the range */
export const viewYear = (view: ViewMode, cursor: Date): string | null =>
  view === "month" || view === "day" ? dropYearSuffix(fmt({ year: "numeric" })(cursor)) : null;

/** «30 мин», «1 ч 30 мин» */
export const formatSpan = (minutes: number): string => t.time.span(Math.floor(minutes / 60), minutes % 60);

export const localTimeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;
