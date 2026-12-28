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

/** ofRule: by their place in the rule; added: dates added to the series (RDATE) and taken out again */
export type LeftOut = { ofRule: EventTime[]; added: EventTime[] };

/** Whether a day is one of the series' rule: at its time, on a date the rule has
 *  @returns isAtItsTime stands for a rule this app cannot follow: only the time of the day can be told then */
export const daysOfRule = (series: Pick<RawEvent, "start" | "recurrence">, zone: string) => {
  const start = wallInstant(series.start, zone) as Date;
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence has no rule, like no lines
  const { rule } = parseRecurrence(series.recurrence ?? [], start, zone);
  return (day: EventTime, isAtItsTime: boolean): boolean => {
    if (Boolean(day.date) !== Boolean((series.start as EventTime).date)) return false;
    const wall = wallInstant(day, zone) as Date;
    // the series' time may be one the clock skips on that day
    const planned = () => fromZonedParts(wall.getFullYear(), wall.getMonth() + 1, wall.getDate(), start.getHours(), start.getMinutes(), start.getSeconds(), zone);
    if (!day.date && Number(instant(day, zone)) !== planned().getTime()) return false;
    return rule ? isDayOf(rule, start, wall) : isAtItsTime;
  };
};

/** Whether a day is a date added to the series (RDATE) and none of its rule */
export const addedDatesOf = (master: Pick<RawEvent, "start" | "recurrence">, zone: string) => {
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence adds no date, like no lines
  const added = new Set(rdateInstants(master.recurrence ?? [], zone).map(Number));
  const isOfRule = daysOfRule(master, zone);
  return (day: EventTime): boolean => added.has(Number(instant(day, zone))) && !isOfRule(day, false);
};

export const asExcluded = (day: EventTime, zone: string): ExcludedTime =>
  (day.date ? { date: day.date } : { dateTime: (instant(day, zone) as Date).toISOString() });

/** An EXDATE line, or a deletion, at a time the series has no day at takes nothing out: it may be left from an earlier
 *  time of the series. A date added on a day of the rule is in both lists: it keeps its time when the rule moves
 *  @param deleted the days Google has as cancelled
 *  @param from only the days from this one on */
export const leftOutOf = (master: FullEvent, zone: string, deleted: EventTime[] = [], from?: Date): LeftOut => {
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence leaves out no day, like no lines
  const lines = master.recurrence ?? [];
  const addedDates = new Set(rdateInstants(lines, zone).map(Number));
  const isAdded = (day: EventTime) => addedDates.has(Number(instant(day, zone)));
  const isOfRule = daysOfRule(master, zone);
  const days = [...excludedTimes(lines, zone), ...deleted.map((day) => asExcluded(day, zone))];
  // Stryker disable next-line EqualityOperator: the day a series is split at was opened on screen, so nothing left it out
  const later = days.filter((day) => !from || (instant(day, zone) as Date).getTime() >= from.getTime());
  return { ofRule: later.filter((day) => isOfRule(day, !isAdded(day))), added: later.filter(isAdded) };
};
