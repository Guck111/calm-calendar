// What every window reads the same way: which calendars it shows and their events in a range.
// The main window and the small ones (widget, tray agenda, quick add) keep their own state on top of it.
import { toAppError } from "./bridge";
import { listEvents } from "./calendar";
import type { Calendar, CalendarEvent } from "./types";
import type { DateRange } from "../lib/date";
import { feedCalendar, type Feed } from "../lib/feeds";
import { mergeSharedMeetings } from "../lib/shared-meetings";

/** manual on/off toggles of calendars: written by the main window, read by the small ones */
export const VISIBILITY_KEY = "calm.calendarVisibility";

/** Google's calendars in account order, then the holiday calendar of the country from settings, then .ics subscriptions */
export const composeCalendars = (google: Calendar[], holiday: Calendar | null, feeds: Feed[]): Calendar[] => [
  ...google,
  ...(holiday ? [holiday] : []),
  ...feeds.map(feedCalendar),
];

export type LoadedEvents = {
  events: CalendarEvent[];
  /** names of the calendars that failed to load */
  failed: string[];
  /** sign-in expired in some account, the others loaded */
  lost: boolean;
};

const canWrite = (c: Calendar): boolean => c.accessRole === "owner" || c.accessRole === "writer";

/** Events of the calendars in the range; a meeting several accounts were invited to comes once.
 *  An error only if no calendar answered (offline, sign-in expired) */
export const loadEvents = async (calendars: Calendar[], range: DateRange): Promise<LoadedEvents> => {
  const results = await Promise.allSettled(calendars.map((c) => listEvents(c.id, range)));
  const errors = results.flatMap((r) => (r.status === "rejected" ? [toAppError(r.reason)] : []));
  if (calendars.length && errors.length === calendars.length) throw errors[0];
  const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  return {
    events: mergeSharedMeetings(all, new Set(calendars.filter(canWrite).map((c) => c.id))),
    failed: calendars.filter((_, i) => results[i].status === "rejected").map((c) => c.name),
    lost: errors.some((e) => e.kind === "not_signed_in"),
  };
};
