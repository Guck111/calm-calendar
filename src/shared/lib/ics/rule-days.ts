// The days of a recurrence rule, one period (day, week, month, year) after another: the days between are not looked at.
import type { IcsRule } from "./rule";
import { dayNumber, daysInMonth, daysInYear, fromDayNumber } from "./time";

/** How many more periods and days a large or old series may take; isOut: something was left out for want of them;
 *  zones: steps the time zones took, which count for the file and not for the event that happened to be the first in them */
export type Steps = { left: number; isOut?: boolean; zones?: number };

/** BYMONTHDAY with a day counted from the end of the month too */
const hasMonthDay = (monthDays: Set<number>, d: number, inMonth: number): boolean =>
  monthDays.has(d) || monthDays.has(d - inMonth - 1);

/** the first period, of this length, that may hold a day from `from` on */
const periodAt = (first: number, stride: number, from: number): number =>
  first + Math.floor((from - first) / stride) * stride;

/** DAILY and WEEKLY: a number in BYDAY has no meaning here */
function* daysOfWeeks(rule: IcsRule, start: number, from: number, lastDay: number, steps: Steps): Iterable<number> {
  const { wd } = fromDayNumber(start);
  const weekly = rule.freq === "WEEKLY";
  const length = weekly ? 7 : 1;
  const first = weekly ? start - ((wd - rule.wkst + 7) % 7) : start;
  const stride = length * rule.interval;
  const weekdays = new Set(rule.byDay.map((day) => day.wd));
  if (weekly && !weekdays.size) weekdays.add(wd);
  const monthDays = new Set(rule.byMonthDay);
  const months = new Set(rule.byMonth);
  for (let period = periodAt(first, stride, from); period <= lastDay && steps.left-- > 0; period += stride) {
    for (let day = Math.max(period, from); day < period + length && day <= lastDay; day++) {
      const c = fromDayNumber(day);
      if (weekdays.size && !weekdays.has(c.wd)) continue;
      if (months.size && !months.has(c.mo)) continue;
      if (monthDays.size && !hasMonthDay(monthDays, c.d, daysInMonth(c.y, c.mo))) continue;
      yield day;
    }
  }
}

/** "2TU" and "-1FR" as one number, a weekday without a number as itself */
// Stryker disable next-line ArithmeticOperator: any number of its own for each pair does
const weekdayKey = (wd: number, n = 0): number => n * 7 + wd;

/** the day is the weekday of BYDAY; index: its place, from zero, in a month or a year of `total` days */
const hasWeekday = (weekdays: Set<number>, wd: number, index: number, total: number): boolean =>
  weekdays.has(weekdayKey(wd))
  || weekdays.has(weekdayKey(wd, Math.floor(index / 7) + 1))
  || weekdays.has(weekdayKey(wd, -Math.floor((total - 1 - index) / 7) - 1));

type MonthFilter = { weekdays: Set<number>; monthDays: Set<number>; inYear: boolean };

/** The days of one month that fit BYDAY and BYMONTHDAY; inYear: a number in BYDAY counts within the year */
function* daysOfMonth(y: number, mo: number, { weekdays, monthDays, inYear }: MonthFilter): Iterable<number> {
  const start = dayNumber(y, mo, 1);
  const inMonth = daysInMonth(y, mo);
  const before = inYear ? start - dayNumber(y, 1, 1) : 0;
  const total = inYear ? daysInYear(y) : inMonth;
  const { wd } = fromDayNumber(start);
  for (let i = 0; i < inMonth; i++) {
    if (monthDays.size && !hasMonthDay(monthDays, i + 1, inMonth)) continue;
    if (weekdays.size && !hasWeekday(weekdays, (wd + i) % 7, before + i, total)) continue;
    yield start + i;
  }
}

/** months counted from the year zero */
const monthOf = (day: number): number => {
  const { y, mo } = fromDayNumber(day);
  return y * 12 + mo - 1;
};

/** MONTHLY and YEARLY. A number in BYDAY counts within the month, or within the year for YEARLY without BYMONTH */
function* daysOfMonths(rule: IcsRule, start: number, from: number, lastDay: number, steps: Steps): Iterable<number> {
  const s = fromDayNumber(start);
  const yearly = rule.freq === "YEARLY";
  const bare = !rule.byDay.length && !rule.byMonthDay.length;
  const inYear = yearly && !rule.byMonth.length;
  const months = new Set(inYear && bare ? [s.mo] : rule.byMonth);
  const filter = {
    weekdays: new Set(rule.byDay.map(({ wd, n }) => weekdayKey(wd, n))),
    monthDays: new Set(bare ? [s.d] : rule.byMonthDay),
    inYear,
  };
  const length = yearly ? 12 : 1;
  const stride = length * rule.interval;
  const first = yearly ? s.y * 12 : monthOf(start);
  const last = monthOf(lastDay);
  for (let period = periodAt(first, stride, monthOf(from)); period <= last && steps.left-- > 0; period += stride) {
    for (let month = period; month < period + length; month++) {
      const mo = (month % 12) + 1;
      if (months.size && !months.has(mo)) continue;
      if (yearly && steps.left-- <= 0) return;
      for (const day of daysOfMonth(Math.floor(month / 12), mo, filter)) if (day >= from && day <= lastDay) yield day;
    }
  }
}

/** Day numbers that fit the rule, between `from` and `lastDay`; start: the day number of the series start */
export const ruleDays = (rule: IcsRule, start: number, from: number, lastDay: number, steps: Steps): Iterable<number> =>
  (rule.freq === "DAILY" || rule.freq === "WEEKLY" ? daysOfWeeks : daysOfMonths)(rule, start, from, lastDay, steps);
