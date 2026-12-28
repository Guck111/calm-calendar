// When an event is, by the times Google gives
import { addDays, fromDateKey, localTimeZone, toDateKey } from "@/shared/lib/date";
import { fromZonedParts, isTimeZone, wallClock } from "@/shared/lib/tz";
import type { CalendarEvent, EventTime } from "./types";

const OFFSET_FREE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/i;

/** a zone name the system doesn't know (newer than its time zone data) is treated as absent */
export const knownZone = (zone: string | undefined): string | undefined => (isTimeZone(zone) ? zone : undefined);

/** the zone a time without an offset is in: its own, else the first known one of zones, else the computer's */
const zoneOf = (t: EventTime, zones: (string | undefined)[]): string => [t.timeZone, ...zones].find(isTimeZone) ?? localTimeZone();

/** the time as it is in a calendar of any zone: one without an offset is given the zone it is in */
export const inItsZone = (t: EventTime | undefined, ...zones: (string | undefined)[]): EventTime | undefined =>
  t?.dateTime && OFFSET_FREE.test(t.dateTime) ? { ...t, timeZone: zoneOf(t, zones) } : t;

/** zones: where a time without an offset is when it has no zone of its own */
export const parseTime = (t: EventTime | undefined, ...zones: (string | undefined)[]): { date: Date; allDay: boolean } | null => {
  if (t?.dateTime) {
    const local = OFFSET_FREE.exec(t.dateTime);
    if (!local) return { date: new Date(t.dateTime), allDay: false };
    const [, y, mo, d, h, mi, s = 0, fraction = ""] = local;
    const date = fromZonedParts(+y, +mo, +d, +h, +mi, +s, zoneOf(t, zones));
    date.setUTCMilliseconds(Number(fraction.padEnd(3, "0").slice(0, 3)));
    return { date, allDay: false };
  }
  if (t?.date) return { date: fromDateKey(t.date), allDay: true };
  return null;
};

/** the same time in the event's time zone clock: the recurrence rule counts weekdays and dates by it */
export const wallInstant = (time: EventTime | undefined, zone: string): Date | null => {
  const date = parseTime(time, zone)?.date ?? null;
  // Stryker disable next-line OptionalChaining: there is a date only when there is a time it was read from
  return date && time?.dateTime ? wallClock(date, zone) : date;
};

/** calendarZone: the calendar's time zone, an event without its own is in it. An all-day event is on the same dates in
 *  any zone. null: a cancelled event may come without a time */
export const eventTimes = (
  { start: from, end: to }: { start?: EventTime; end?: EventTime }, calendarZone?: string,
): { start: Date; end: Date; allDay: boolean } | null => {
  const start = parseTime(from, calendarZone);
  if (!start) return null;
  const end = parseTime(to, (from as EventTime).timeZone, calendarZone);
  const byDefault = start.allDay ? addDays(start.date, 1) : start.date;
  return { start: start.date, end: end && end.date > start.date ? end.date : byDefault, allDay: start.allDay };
};

/** All-day events are at the midnights of the computer's zone. After Windows changed it from the given one they go to
 *  the midnights of the same days there */
export const onSameDays = (zoneBefore: string) => (events: CalendarEvent[]): CalendarEvent[] => {
  const here = (midnight: Date) => fromDateKey(toDateKey(wallClock(midnight, zoneBefore)));
  return events.map((e) => (e.allDay ? { ...e, start: here(e.start), end: here(e.end) } : e));
};
