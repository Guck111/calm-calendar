// A Google to read from, in place of googleRequest of the bridge. A test says what a calendar has in the events and
// calendars of the app; they go as Google writes them, so the app reads them as it reads Google's
import { vi } from "vitest";
import { type DateRange, toDateKey } from "@/shared/lib/date";
import { REMIND_IN_QUIET_KEY, type RawEvent, toCalendarEvent } from "./google-events";
import { calendarRef, splitRef } from "./ref";
import type { Calendar, CalendarEvent } from "./types";

const rawEvent = (e: CalendarEvent): RawEvent => {
  const time = (at: Date) => (e.allDay ? { date: toDateKey(at) } : { dateTime: at.toISOString() });
  return {
    id: e.id, iCalUID: e.iCalUID, summary: e.title, start: time(e.start), end: time(e.end),
    recurringEventId: e.recurringEventId, originalStartTime: e.originalStart, attendees: e.attendees,
    ...(e.organizerSelf === false ? { organizer: { email: "boss@x" } } : {}),
    ...(Array.isArray(e.reminders) ? { reminders: { useDefault: false, overrides: e.reminders.map((minutes) => ({ method: "popup", minutes })) } } : {}),
    ...(e.remindInQuiet ? { extendedProperties: { private: { [REMIND_IN_QUIET_KEY]: "1" } } } : {}),
  };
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
  /** what a calendar finds in a period, in the order of time; a call is a request for one page of it */
  const searchEvents = vi.fn<(calendarId: string, words: string, range: DateRange) => Promise<CalendarEvent[]>>(async () => []);
  /** how many matches Google gives at once, when fewer than it is asked for */
  const search = { page: Infinity };
  const request = async (account: string, method: string, path: string, query: Record<string, string>) => {
    if (method !== "GET") throw { kind: "google", status: 405, message: "405: only reads are answered here" };
    if (path === "/calendar/v3/users/me/calendarList") return { items: (await listCalendars(account)).map(rawCalendar) };
    const [, googleId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path) as RegExpExecArray;
    const range = { start: new Date(query.timeMin), end: new Date(query.timeMax) };
    const calendar = calendarRef(account, decodeURIComponent(googleId));
    if (query.q === undefined) return { items: (await listEvents(calendar, range)).map(rawEvent) };
    const found = (await searchEvents(calendar, query.q, range)).map(rawEvent);
    const from = Number(query.pageToken ?? 0);
    const end = from + Math.min(search.page, Number(query.maxResults));
    return { items: found.slice(from, end), ...(end < found.length ? { nextPageToken: String(end) } : {}) };
  };
  return { listEvents, listCalendars, searchEvents, search, request };
};
