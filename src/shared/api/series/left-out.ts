// The days missing from a series though its rule has them: left out by an EXDATE line, or deleted one by one.
import { wallInstant } from "@/shared/api/event-time";
import { type FullEvent, instant, type RawEvent } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { toDateKey } from "@/shared/lib/date";
import { daysInCount, type ExcludedTime, excludedTimes, isEndedByCount, occurrencePlace, parseRecurrence, rdateInstants, type Rule } from "@/shared/lib/rrule";
import { fromZonedParts } from "@/shared/lib/tz";

/** Whether the rule has a day on this date. The day may be one of another clock, so dates are compared */
export const isDayOf = (rule: Rule, start: Date, day: Date): boolean => {
  const [date, first] = [toDateKey(day), toDateKey(start)];
  const place = date >= first ? occurrencePlace(rule, start, start, day) : null;
  if (place === null) return false;
  if (isEndedByCount(rule)) return place < daysInCount(rule, start);
  return rule.end.kind !== "until" || date <= rule.end.date;
};

/** all: whatever is left out of the series; ofRule: the days of its rule among them */
export type LeftOut = { all: EventTime[]; ofRule: EventTime[] };

/** Whether a day is one of the series' rule: at its time, on a date the rule has; undefined: the app cannot read the rule */
export const daysOfRule = (series: Pick<RawEvent, "start" | "recurrence">, zone: string) => {
  const isAtItsTime = atTimeOf(series, zone);
  const start = wallInstant(series.start, zone) as Date;
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence has no rule, like no lines
  const { rule } = parseRecurrence(series.recurrence ?? [], start, zone);
  return (day: EventTime): boolean | undefined => (rule ? isAtItsTime(day) && isDayOf(rule, start, wallInstant(day, zone) as Date) : undefined);
};

const atTimeOf = (series: Pick<RawEvent, "start">, zone: string) => {
  const start = wallInstant(series.start, zone) as Date;
  return (day: EventTime): boolean => {
    if (Boolean(day.date) !== Boolean((series.start as EventTime).date)) return false;
    if (day.date) return true;
    const wall = wallInstant(day, zone) as Date;
    // the series' time may be one the clock skips on that day
    const planned = fromZonedParts(wall.getFullYear(), wall.getMonth() + 1, wall.getDate(), start.getHours(), start.getMinutes(), start.getSeconds(), zone);
    return Number(instant(day, zone)) === planned.getTime();
  };
};

/** Whether a day is a date added to the series (RDATE) and none of its rule */
export const addedDatesOf = (master: Pick<RawEvent, "start" | "recurrence">, zone: string) => {
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence adds no date, like no lines
  const added = new Set(rdateInstants(master.recurrence ?? [], zone).map(Number));
  const isOfRule = daysOfRule(master, zone);
  return (day: EventTime): boolean => added.has(Number(instant(day, zone))) && !isOfRule(day);
};

export const asExcluded = (day: EventTime, zone: string): ExcludedTime =>
  (day.date ? { date: day.date } : { dateTime: (instant(day, zone) as Date).toISOString() });

/** the rule gives its days other times than the first day's, or several in one day */
const hasOwnTimes = (lines: string[]): boolean => lines.some((line) => /^RRULE:(?:.*;)?(?:BYHOUR|BYMINUTE|BYSECOND|FREQ=(?:HOUR|MINUTE|SECOND)LY)/i.test(line));

/** An EXDATE line at a time the series has no day at takes nothing out: it may be left from an earlier time of the series.
 *  Of a rule the app cannot read only the time of such a day can be told, when all its days have one, while a day Google
 *  has as cancelled was there
 *  @param cancelled the days Google has as cancelled
 *  @param from only the days from this one on */
export const leftOutOf = (master: FullEvent, zone: string, cancelled: EventTime[] = [], from?: Date): LeftOut => {
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence leaves out no day, like no lines
  const lines = master.recurrence ?? [];
  const addedDates = new Set(rdateInstants(lines, zone).map(Number));
  const isAdded = (day: EventTime) => addedDates.has(Number(instant(day, zone)));
  const [isOfRule, isAtItsTime] = [daysOfRule(master, zone), atTimeOf(master, zone)];
  // Stryker disable next-line EqualityOperator: the day a series is split at was opened on screen, so nothing left it out
  const later = (days: EventTime[]) => days.filter((day) => !from || (instant(day, zone) as Date).getTime() >= from.getTime());
  const [excluded, deleted] = [later(excludedTimes(lines, zone)), later(cancelled)];
  const mayBeOfRule = (day: EventTime) => !isAdded(day) && (hasOwnTimes(lines) || isAtItsTime(day));
  return {
    all: [...excluded, ...deleted],
    ofRule: [...excluded.filter((day) => isOfRule(day) ?? mayBeOfRule(day)), ...deleted.filter((day) => isOfRule(day) ?? !isAdded(day))],
  };
};
