// The days of a series' rule, and the ones its EXDATE lines leave out.
import { wallInstant } from "@/shared/api/event-time";
import { type FullEvent, instant, type RawEvent } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { toDateKey } from "@/shared/lib/date";
import { daysInCount, excludedTimes, isEndedByCount, isRuleDay, occurrencePlace, parseRecurrence, rdateInstants, type Rule } from "@/shared/lib/rrule";
import { fromZonedParts } from "@/shared/lib/tz";

/** Whether the rule has a day on this date. The day may be one of another clock, so dates are compared */
export const isDayOf = (rule: Rule, start: Date, day: Date): boolean => {
  const [date, first] = [toDateKey(day), toDateKey(start)];
  if (date < first || (date !== first && !isRuleDay(rule, start, day))) return false;
  if (isEndedByCount(rule)) return (occurrencePlace(rule, start, start, day) as number) < daysInCount(rule, start);
  return rule.end.kind !== "until" || date <= rule.end.date;
};

/** Whether a day is at the time of the series */
export const atTimeOf = (series: Pick<RawEvent, "start">, zone: string) => {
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

/** The days of the rule its EXDATE lines leave out. A line at a time the series has no day at takes nothing out: it may be
 *  left from an earlier time of the series. Of a rule the app cannot read only the time of the day can be told */
export const excludedOfRule = (master: FullEvent, zone: string): EventTime[] => {
  const lines = master.recurrence as string[];
  const start = wallInstant(master.start, zone) as Date;
  const { rule } = parseRecurrence(lines, start, zone);
  const added = new Set(rdateInstants(lines, zone).map(Number));
  return excludedTimes(lines, zone).filter((day) =>
    !added.has(Number(instant(day, zone))) && atTimeOf(master, zone)(day) && (!rule || isDayOf(rule, start, wallInstant(day, zone) as Date)));
};
