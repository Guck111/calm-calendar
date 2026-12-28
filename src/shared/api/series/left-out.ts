// The days missing from a series though its rule has them: left out by an EXDATE line, or deleted one by one.
import { wallInstant } from "@/shared/api/event-time";
import { type FullEvent, instant } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { toDateKey, toTimeKey } from "@/shared/lib/date";
import { daysInCount, excludedTimes, isEndedByCount, occurrencePlace, parseRecurrence, rdateInstants, type Rule } from "@/shared/lib/rrule";
import { fromZoned } from "@/shared/lib/tz";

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

/** An EXDATE line, or a deletion, at a time the series has no day at takes nothing out: it may be left from an earlier
 *  time of the series. Of a rule this app cannot follow only the time of the day can be told
 *  @param deleted the days Google has as cancelled
 *  @param from only the days from this one on */
export const leftOutOf = (master: FullEvent, zone: string, deleted: EventTime[] = [], from?: Date): LeftOut => {
  // Stryker disable next-line ArrayDeclaration: a line that is no recurrence leaves out no day, like no lines
  const lines = master.recurrence ?? [];
  const start = wallInstant(master.start, zone) as Date;
  const { rule } = parseRecurrence(lines, start, zone);
  const added = new Set(rdateInstants(lines, zone).map(Number));
  const isOfRule = (day: EventTime): boolean => {
    if (Boolean(day.date) !== Boolean((master.start as EventTime).date)) return false;
    const wall = wallInstant(day, zone) as Date;
    // the series' time may be one the clock skips on that day
    const atItsTime = Boolean(day.date) || Number(instant(day, zone)) === Number(fromZoned(toDateKey(wall), toTimeKey(start), zone));
    return atItsTime && (!rule || isDayOf(rule, start, wall));
  };
  const days = [...excludedTimes(lines, zone), ...deleted.map((day): EventTime => (day.date ? day : { dateTime: (instant(day, zone) as Date).toISOString() }))];
  // Stryker disable next-line EqualityOperator: the day a series is split at was opened on screen, so nothing left it out
  const later = days.filter((day) => !from || (instant(day, zone) as Date).getTime() >= from.getTime());
  return { ofRule: later.filter((day) => !added.has(Number(instant(day, zone))) && isOfRule(day)), added: later.filter((day) => added.has(Number(instant(day, zone)))) };
};
