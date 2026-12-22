// What Google answered to a change made in the app, put into the events read before it: a calendar Google refuses for
// a while is not read again right after the change
import { toCalendarEvent, type WrittenEvent } from "./calendar";
import { guestsAfter } from "./saved-events";
import type { CalendarEvent } from "./types";

export type EventsByCalendar = Record<string, CalendarEvent[]>;

export const inEach = (known: EventsByCalendar, change: (events: CalendarEvent[], calendarId: string) => CalendarEvent[]): EventsByCalendar =>
  Object.fromEntries(Object.entries(known).map(([id, events]) => [id, change(events, id)]));

/** a series, whose occurrences only Google can tell */
export const isSeries = ({ raw }: WrittenEvent): boolean => Boolean(raw.recurrence?.length);

/** The copies of the meeting in other calendars go to its new time too: they are told to be one meeting by the time
 *  @param shown for an answer that was on its way during the change: the events it is already in. The answer may have the
 *  event at the new time and a copy at the old one */
export const withWritten = (known: EventsByCalendar, written: WrittenEvent, shown: EventsByCalendar = {}): EventsByCalendar => {
  if (isSeries(written)) return known;
  const { calendarId, raw, from = calendarId } = written;
  // a series that lost its rule is a single event now: its days go
  const isDay = (e: CalendarEvent) => e.recurringEventId === raw.id;
  const old = known[from]?.find((e) => e.id === raw.id) ?? known[from]?.find(isDay);
  const read = toCalendarEvent(calendarId, raw, old?.timeZone);
  const now = read && { ...read, attendees: guestsAfter({ ...raw, attendees: read.attendees }, old?.attendees) };
  const isMeeting = (e: CalendarEvent) => old?.iCalUID !== undefined && e.iCalUID === old.iCalUID;
  const start = old?.start.getTime();
  const isCopy = (e: CalendarEvent) => isMeeting(e) && e.start.getTime() === start;
  const wentAlong = (e: CalendarEvent, id: string, start: Date) =>
    shown[id]?.some((s) => s.id === e.id && s.iCalUID !== undefined && s.iCalUID === raw.iCalUID && s.start.getTime() === start.getTime());
  return inEach(known, (events, id) => {
    const others = events
      .filter((e) => (id === calendarId || id === from ? e.id !== raw.id && !isDay(e) : isCopy(e) || !(old && isDay(old) && isMeeting(e))))
      .map((e) => (now && (isCopy(e) || wentAlong(e, id, now.start)) ? { ...e, start: now.start, end: now.end, allDay: now.allDay } : e));
    return now && id === calendarId ? [...others, now] : others;
  });
};
