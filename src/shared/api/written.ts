// What Google answered to a change made in the app, put into the events read before it: a calendar Google refuses for
// a while is not read again right after the change
import { sameCalendar } from "./ref";
import { toCalendarEvent } from "./google-events";
import type { TouchedCalendars, WrittenEvent } from "./event-requests";
import { plannedAt } from "@/shared/lib/shared-meetings";
import { isOlder, staying, type EventsChanged } from "./changes";
import { guestsAfter } from "./guest-lists";
import type { Calendar, CalendarEvent } from "./types";

export type EventsByCalendar = Record<string, CalendarEvent[]>;

export const inEach = (known: EventsByCalendar, change: (events: CalendarEvent[], calendarId: string) => CalendarEvent[]): EventsByCalendar =>
  Object.fromEntries(Object.entries(known).map(([id, events]) => [id, change(events, id)]));

export const placed = ({ id, recurringEventId: series, originalStart: planned, start, allDay, timeZone: zone }: CalendarEvent) =>
  ({ id, series, planned, start, allDay, zone });

/** a series, whose occurrences only Google can tell */
const isSeries = ({ raw }: WrittenEvent): boolean => Boolean(raw.recurrence?.length);

/** The calendars whose events a change may have altered: the ones it was made in, for every account that has them, and,
 *  as copies, the ones that have a copy of the meeting or get one from Google. now: the ones to read at once. The copies
 *  are left out of them when the event Google answered with moves them on screen: Google itself updates them seconds
 *  later. Guests are told to be the user's own accounts by their calendars, but an address can be another name of an
 *  account or a group with it, so a meeting with guests may be in every primary one */
export const affectedBy = (
  change: TouchedCalendars | WrittenEvent, known: CalendarEvent[], calendars: Pick<Calendar, "id" | "googleId" | "primary">[],
): { now: string[]; copies: string[] } => {
  const raw = "raw" in change ? change.raw : undefined;
  const changedIn = "raw" in change ? [change.calendarId, change.from ?? change.calendarId] : change.calendarIds;
  const isChanged = (calendarId: string) => changedIn.some((c) => sameCalendar(c, calendarId));
  const id = "raw" in change ? change.raw.id : change.id;
  const before = known.filter((e) => id !== undefined && isChanged(e.calendarId) && (e.id === id || e.recurringEventId === id));
  const meetings = [raw, ...before].map((e) => e?.iCalUID);
  const invited = (change as Partial<TouchedCalendars>).guests ?? [];
  const guests = [...[raw, ...before].flatMap((e) => e?.attendees ?? []).map(({ email }) => email), ...invited].map((email) => email.toLowerCase());
  const changed = calendars.map((c) => c.id).filter(isChanged);
  const copies = calendars
    .filter((c) => !isChanged(c.id) && (
      known.some((e) => e.calendarId === c.id && e.iCalUID !== undefined && meetings.includes(e.iCalUID)) ||
      (guests.length > 0 && (c.primary || guests.includes(c.googleId.toLowerCase())))))
    .map((c) => c.id);
  return { now: "raw" in change && !isSeries(change) ? changed : [...changed, ...copies], copies };
};

/** the calendars a whole write may have altered */
export const affectedByWrite = (
  { comes, touched }: EventsChanged, known: CalendarEvent[], calendars: Pick<Calendar, "id" | "googleId" | "primary">[],
): { now: string[]; copies: string[] } => {
  const parts = [...comes, ...touched].map((change) => affectedBy(change, known, calendars));
  const all = (of: "now" | "copies") => [...new Set(parts.flatMap((part) => part[of]))];
  return { now: all("now"), copies: all("copies") };
};

/** what a write did, put into the events read before it */
export const withChange = (known: EventsByCalendar, change: EventsChanged, shown?: EventsByCalendar): EventsByCalendar => {
  const left = inEach(known, (events, id) => staying(events, (calendarId) => sameCalendar(calendarId, id), change, placed));
  return change.comes.reduce((events, come) => withWritten(events, come, shown), left);
};

/** The event goes into its calendar in every account that has it; there it keeps the reminders, which each account has
 *  its own. The copies of the meeting in other calendars go to its new time too: they are told to be one meeting by the time
 *  @param shown for an answer that was on its way during the change: the events it is already in. The answer may have the
 *  event at the new time and a copy at the old one */
export const withWritten = (known: EventsByCalendar, written: WrittenEvent, shown: EventsByCalendar = {}): EventsByCalendar => {
  if (isSeries(written)) return known;
  const { calendarId, raw, from = calendarId } = written;
  // a series that lost its rule is a single event now: its days go
  const isDay = (e: CalendarEvent) => e.recurringEventId === raw.id;
  const old = known[from]?.find((e) => e.id === raw.id) ?? known[from]?.find(isDay);
  // read after the change: it is there, with what came later. An event moved is there no more, whatever its time
  if (old && !written.from && isOlder(raw, old)) return known;
  const eventIn = (id: string, reminders?: Pick<CalendarEvent, "reminders" | "emailReminders">) => {
    const read = toCalendarEvent(id, raw, old?.timeZone);
    return read && { ...read, attendees: guestsAfter({ ...raw, attendees: read.attendees }, old?.attendees), ...reminders };
  };
  const now = eventIn(calendarId);
  const isMeeting = (e: CalendarEvent) => old?.iCalUID !== undefined && e.iCalUID === old.iCalUID;
  const start = old?.start.getTime();
  // another day of the series may be at the same time
  const isOtherDay = (e: CalendarEvent) => Math.abs(plannedAt(e) - plannedAt(old as CalendarEvent)) > 0;
  const isCopy = (e: CalendarEvent) => isMeeting(e) && e.start.getTime() === start && !isOtherDay(e);
  const wentAlong = (e: CalendarEvent, id: string, start: Date) =>
    shown[id]?.some((s) => s.id === e.id && s.iCalUID !== undefined && s.iCalUID === raw.iCalUID && s.start.getTime() === start.getTime());
  return inEach(known, (events, id) => {
    const isHere = sameCalendar(id, calendarId);
    const others = events
      .filter((e) => (isHere || sameCalendar(id, from) ? e.id !== raw.id && !isDay(e) : isCopy(e) || !(old && isDay(old) && isMeeting(e))))
      .map((e) => (now && (isCopy(e) || wentAlong(e, id, now.start)) ? { ...e, start: now.start, end: now.end, allDay: now.allDay } : e));
    const own = events.find((e) => e.id === raw.id);
    if (isHere && own && isOlder(raw, own)) return [...others, own];
    const event = id === calendarId ? now : isHere && eventIn(id, { reminders: own?.reminders ?? "default", emailReminders: own?.emailReminders });
    return event ? [...others, event] : others;
  });
};
