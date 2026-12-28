// The days the EXDATE lines leave out of a series' rule.
import { wallInstant } from "@/shared/api/event-time";
import { type FullEvent, instant, type RawEvent } from "@/shared/api/google-events";
import type { EventTime } from "@/shared/api/types";
import { toDateKey } from "@/shared/lib/date";
import { excludedTimes, isRuleDay, parseRecurrence, rdateInstants } from "@/shared/lib/rrule";
import { fromZonedParts } from "@/shared/lib/tz";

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
  const isOfRule = (day: Date) => !rule || (day >= start && isRuleDay(rule, start, day)) || toDateKey(day) === toDateKey(start);
  return excludedTimes(lines, zone).filter((day) => !added.has(Number(instant(day, zone))) && atTimeOf(master, zone)(day) && isOfRule(wallInstant(day, zone) as Date));
};
