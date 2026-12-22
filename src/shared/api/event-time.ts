// When an event is, by the times Google gives
import { addDays, fromDateKey, localTimeZone } from "../lib/date";
import { fromZonedParts, isTimeZone } from "../lib/tz";
import type { EventTime } from "./types";

const OFFSET_FREE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?$/i;

/** a zone name the system doesn't know (newer than its time zone data) is treated as absent */
export const knownZone = (zone: string | undefined): string | undefined => (isTimeZone(zone) ? zone : undefined);

/** zones: the ones to read a time without an offset in when it has none of its own: the first known one, else the
 *  computer's. They are looked at only for such a time: the check of a zone is slow for all the saved events */
export const parseTime = (t: EventTime | undefined, ...zones: (string | undefined)[]): { date: Date; allDay: boolean } | null => {
  if (t?.dateTime) {
    const local = OFFSET_FREE.exec(t.dateTime);
    if (!local) return { date: new Date(t.dateTime), allDay: false };
    const [, y, mo, d, h, mi, s = 0, fraction = ""] = local;
    const date = fromZonedParts(+y, +mo, +d, +h, +mi, +s, [t.timeZone, ...zones].find(isTimeZone) ?? localTimeZone());
    date.setUTCMilliseconds(Number(fraction.padEnd(3, "0").slice(0, 3)));
    return { date, allDay: false };
  }
  if (t?.date) return { date: fromDateKey(t.date), allDay: true };
  return null;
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
