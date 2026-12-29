// A repeat whose meetings are on other dates because their time zone was changed.
import { addCalendarDays, fromDateKey, toDateKey } from "@/shared/lib/date";
import { followStart, occurrences, type Rule, WEEKDAYS, type Weekday } from "@/shared/lib/rrule";

const later = (day: Weekday, days: number): Weekday => WEEKDAYS[(WEEKDAYS.indexOf(day) + days + 7) % 7];

/** 29 February and the weekdays of a month repeat in 12 years, or show earlier that they differ */
// Stryker disable next-line MethodExpression: a longer look finds the same, only slower
const yearsToCompare = ({ freq, interval }: Rule): number => (freq === "YEARLY" ? Math.min(12 * interval, 100) : 12);

const sameMeetings = (rule: Rule, from: Date, shifted: Rule, days: number): boolean => {
  const end = new Date(from.getFullYear() + yearsToCompare(rule), from.getMonth(), from.getDate());
  const dates = (of: Rule, by: number) => occurrences(of, addCalendarDays(from, by), addCalendarDays(end, by)).map((day) => toDateKey(addCalendarDays(day, days - by)));
  return dates(rule, 0).join() === dates(shifted, days).join();
};

/** The rule of the same meetings, each so many days later (earlier when negative); null: no rule says it, as the day after
 *  the second Tuesday is not always the second Wednesday
 *  @param from the day the rule is counted from */
export const shiftRule = (rule: Rule, from: Date, days: number): Rule | null => {
  const end = rule.end.kind === "until" ? { ...rule.end, date: toDateKey(addCalendarDays(fromDateKey(rule.end.date), days)) } : rule.end;
  if (rule.freq === "WEEKLY") {
    // every second week: which days are of one week is told by the day it starts on
    const week = rule.interval > 1 ? { weekStartsOn: later(rule.weekStartsOn ?? "MO", days) } : {};
    return { ...rule, days: rule.days.map((day) => later(day, days)), end, ...week };
  }
  if (rule.freq === "DAILY") return { ...rule, end };
  const shifted = { ...followStart(rule, from, addCalendarDays(from, days)), end };
  return sameMeetings(rule, from, shifted, days) ? shifted : null;
};
