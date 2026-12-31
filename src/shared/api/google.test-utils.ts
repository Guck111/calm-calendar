// A Google to read from, in place of googleRequest of the bridge. A test says what a calendar has in the events and
// calendars of the app; they go as Google writes them, so the app reads them as it reads Google's
import { expect, vi } from "vitest";
import { type DateRange, toDateKey } from "@/shared/lib/date";
import { REMIND_IN_QUIET_KEY, type RawEvent, toCalendarEvent } from "./google-events";
import { calendarRef, splitRef } from "./ref";
import type { Calendar, CalendarEvent } from "./types";

/** key and alsoIn are not Google's: the app makes them itself */
const lostFields = ({ key: _key, alsoIn: _alsoIn, ...written }: CalendarEvent, read: CalendarEvent | null): string[] =>
  Object.entries(written).filter(([field, value]) => value !== undefined && JSON.stringify(value) !== JSON.stringify(read?.[field as keyof CalendarEvent])).map(([field]) => field);

const rawEvent = (e: CalendarEvent): RawEvent => {
  const time = (at: Date) => (e.allDay ? { date: toDateKey(at) } : { dateTime: at.toISOString() });
  const raw: RawEvent = {
    id: e.id, iCalUID: e.iCalUID, summary: e.title, start: time(e.start), end: time(e.end),
    recurringEventId: e.recurringEventId, originalStartTime: e.originalStart, attendees: e.attendees,
    ...(Array.isArray(e.reminders) ? { reminders: { useDefault: false, overrides: e.reminders.map((minutes) => ({ method: "popup", minutes })) } } : {}),
    ...(e.organizerSelf === false ? { organizer: { email: "boss@x" } } : {}),
    ...(e.remindInQuiet ? { extendedProperties: { private: { [REMIND_IN_QUIET_KEY]: "1" } } } : {}),
  };
  const lost = lostFields(e, toCalendarEvent(e.calendarId, raw));
  // or a test of such a field would check nothing
  if (lost.length) throw new Error(`the Google of the tests does not give back ${lost.join(", ")} of "${e.title}": write it in rawEvent`);
  return raw;
};

/** The app takes an error of an answer for a calendar that failed, so the test is told of it as well */
const answered = (events: CalendarEvent[]): RawEvent[] => {
  try {
    return events.map(rawEvent);
  } catch (e) {
    expect.soft(e, (e as Error).message).toBeUndefined();
    throw e;
  }
};

/** the event as the app has it once it is read */
export const asRead = (e: CalendarEvent): CalendarEvent => toCalendarEvent(e.calendarId, rawEvent(e)) as CalendarEvent;

const rawCalendar = (c: Calendar) => ({
  id: splitRef(c.id).googleId, summary: c.name, accessRole: c.accessRole, primary: c.primary, selected: c.selected,
  ...(c.owned ? { dataOwner: c.account } : {}),
});

export const googleToRead = () => {
  /** the events of a calendar in a period; a call is a request Google got */
  const listEvents = vi.fn<(calendarId: string, range: DateRange) => Promise<CalendarEvent[]>>(async () => []);
  /** the calendars of an account */
  const listCalendars = vi.fn<(account: string) => Promise<Calendar[]>>(async () => []);
  /** what a calendar finds, in the order of time; a call is a request for one page of it */
  const searchEvents = vi.fn<(calendarId: string, words: string) => Promise<CalendarEvent[]>>(async () => []);
  /** how many matches Google gives at once, when fewer than it is asked for */
  const search = { page: Infinity };
  const request = async (account: string, method: string, path: string, query: Record<string, string>) => {
    if (method !== "GET") throw { kind: "google", status: 405, message: "405: only reads are answered here" };
    if (path === "/calendar/v3/users/me/calendarList") return { items: (await listCalendars(account)).map(rawCalendar) };
    const [, googleId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path) as RegExpExecArray;
    const calendar = calendarRef(account, decodeURIComponent(googleId));
    if (query.q === undefined) return { items: answered(await listEvents(calendar, { start: new Date(query.timeMin), end: new Date(query.timeMax) })) };
    const found = answered(await searchEvents(calendar, query.q));
    const from = Number(query.pageToken ?? 0);
    const end = from + Math.min(search.page, Number(query.maxResults));
    return { items: found.slice(from, end), ...(end < found.length ? { nextPageToken: String(end) } : {}) };
  };
  return { listEvents, listCalendars, searchEvents, search, request };
};
