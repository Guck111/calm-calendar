// A Google to read from, in place of googleRequest of the bridge. A test says what a calendar has in the events and
// calendars of the app; they go as Google writes them, so the app reads them as it reads Google's
import { vi } from "vitest";
import { type DateRange, toDateKey } from "@/shared/lib/date";
import type { RawEvent } from "./google-events";
import { calendarRef, splitRef } from "./ref";
import type { Calendar, CalendarEvent } from "./types";

const rawEvent = (e: CalendarEvent): RawEvent => {
  const time = (at: Date) => (e.allDay ? { date: toDateKey(at) } : { dateTime: at.toISOString() });
  return {
    id: e.id, iCalUID: e.iCalUID, summary: e.title, start: time(e.start), end: time(e.end),
    recurringEventId: e.recurringEventId, attendees: e.attendees, ...(e.organizerSelf === false ? { organizer: { email: "boss@x" } } : {}),
  };
};

const rawCalendar = (c: Calendar) => ({
  id: splitRef(c.id).googleId, summary: c.name, accessRole: c.accessRole, primary: c.primary, selected: c.selected,
  ...(c.owned ? { dataOwner: c.account } : {}),
});

export const googleToRead = () => {
  /** the events of a calendar in a period; a call is a request Google got */
  const listEvents = vi.fn<(calendarId: string, range: DateRange) => Promise<CalendarEvent[]>>(async () => []);
  /** the calendars of an account */
  const listCalendars = vi.fn<(account: string) => Promise<Calendar[]>>(async () => []);
  const request = async (account: string, method: string, path: string, query: Record<string, string>) => {
    if (method !== "GET") throw { kind: "google", status: 405, message: "405: only reads are answered here" };
    if (path === "/calendar/v3/users/me/calendarList") return { items: (await listCalendars(account)).map(rawCalendar) };
    const [, googleId] = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(path) as RegExpExecArray;
    const range = { start: new Date(query.timeMin), end: new Date(query.timeMax) };
    return { items: (await listEvents(calendarRef(account, decodeURIComponent(googleId)), range)).map(rawEvent) };
  };
  return { listEvents, listCalendars, request };
};
