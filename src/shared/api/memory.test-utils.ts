// A Google that keeps its events, in place of googleRequest of the bridge: a test looks at what it was asked to write and at
// what is left in it
import { toCalendarEvent, type RawEvent } from "./google-events";
import { memoryEvents } from "./memory";
import { calendarRef } from "./ref";
import type { AppError, CalendarEvent } from "./types";

const EVENTS = /^\/calendar\/v3\/calendars\/([^/]+)\/events(?:\/([^/?]+))?(\/instances|\/move)?$/;
type Asked = [account: string, method: string, path: string, query?: Record<string, string>, body?: Record<string, unknown>];
type Written = { account: string; method: string; id: string };

export const googleThatKeeps = () => {
  const google = {
    /** by the id a calendar has in the app; another one is not there */
    calendars: {} as Record<string, Record<string, unknown>[]>,
    /** each write passes here on its way: an error thrown is its answer, a promise holds it */
    onTheWay: undefined as ((write: Written) => unknown) | undefined,
    /** the writes that came, "DELETE e1" */
    writes: [] as string[],
    request: async (...[account, method, path, query = {}, body]: Asked): Promise<unknown> => {
      const parts = EVENTS.exec(path) as RegExpExecArray;
      const calendar = calendarRef(account, decodeURIComponent(parts[1]));
      if (!google.calendars[calendar]) throw { kind: "google", status: 404, message: "404: Not Found" } satisfies AppError;
      if (method !== "GET") {
        const id = decodeURIComponent(parts[2] ?? "");
        google.writes.push(`${method} ${id}`);
        await google.onTheWay?.({ account, method, id });
      }
      try {
        return memoryEvents(google.calendars, calendar, parts, () => "made", method, query, body);
      } catch (e) {
        throw { ...(e as AppError), status: Number((e as AppError).message.slice(0, 3)) };
      }
    },
    /** what the app reads of the year 2026 */
    events: (): CalendarEvent[] =>
      Object.keys(google.calendars).flatMap((calendar) => {
        const parts = EVENTS.exec("/calendar/v3/calendars/any/events") as RegExpExecArray;
        const { items } = memoryEvents(google.calendars, calendar, parts, () => "", "GET", { timeMin: "2026-01-01T00:00:00Z", timeMax: "2027-01-01T00:00:00Z" }) as { items: RawEvent[] };
        return items.map((raw) => toCalendarEvent(calendar, raw) as CalendarEvent);
      }),
  };
  return google;
};
