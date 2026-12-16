// What every window reads the same way: which calendars it shows and their events in a range.
// The main window and the small ones (widget, tray agenda, quick add) keep their own state on top of it.
import { toAppError } from "./bridge";
import { listEvents, pageBatch, type AllCalendars } from "./calendar";
import type { Calendar, CalendarEvent } from "./types";
import type { DateRange } from "../lib/date";
import { feedCalendar, type Feed } from "../lib/feeds";
import { mergeSharedMeetings } from "../lib/shared-meetings";

/** Google's calendars in account order, then the holiday calendar of the country from settings, then .ics subscriptions */
export const composeCalendars = (google: Calendar[], holiday: Calendar | null, feeds: Feed[]): Calendar[] => [
  ...google,
  ...(holiday ? [holiday] : []),
  ...feeds.map(feedCalendar),
];

export type ListedCalendars = { calendars: Calendar[]; cachedAt: Record<string, number> };

export const NOTHING_LISTED: ListedCalendars = { calendars: [], cachedAt: {} };

/** An account that failed temporarily keeps its previous calendars and the age of their saved copy */
export const keepTemporarilyFailed = (
  previous: ListedCalendars, accounts: string[], loaded: Pick<AllCalendars, "calendars" | "cachedAt" | "temporarilyFailed">,
): ListedCalendars => {
  if (!loaded.temporarilyFailed?.length) return { calendars: loaded.calendars, cachedAt: loaded.cachedAt ?? {} };
  const source = (account: string) => (loaded.temporarilyFailed?.includes(account) ? previous : loaded);
  return {
    calendars: accounts.flatMap((account) => source(account).calendars.filter((c) => c.account === account)),
    cachedAt: Object.fromEntries(accounts.flatMap((account) => {
      const at = source(account).cachedAt?.[account];
      return at === undefined ? [] : [[account, at]];
    })),
  };
};

export type LoadedEvents = {
  cachedAt?: number;
  events: CalendarEvent[];
  /** names of the calendars that failed to load */
  failed: string[];
  /** sign-in expired in some account, the others loaded */
  lost: boolean;
};

export const canWrite = (c: Pick<Calendar, "accessRole">): boolean => c.accessRole === "owner" || c.accessRole === "writer";

/** A meeting several accounts were invited to comes once: the copy that can be edited, if there is one */
export const oneCopyPerMeeting = (events: CalendarEvent[], calendars: Calendar[]): CalendarEvent[] =>
  mergeSharedMeetings(
    events,
    new Set(calendars.filter(canWrite).map((c) => c.id)),
    new Set(calendars.filter((c) => c.owned).map((c) => c.id)),
  );

/** Events of the calendars in the range; a meeting several accounts were invited to comes once.
 *  An error only if no calendar answered (offline, sign-in expired) */
export const loadEvents = async (calendars: Calendar[], range: DateRange): Promise<LoadedEvents> => {
  const pages = pageBatch();
  const results = await Promise.allSettled(calendars.map((c) => listEvents(c.id, range, pages.read)));
  const errors = results.flatMap((r) => (r.status === "rejected" ? [toAppError(r.reason)] : []));
  if (calendars.length && errors.length === calendars.length) throw errors[0];
  const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  return {
    ...pages.age(),
    events: oneCopyPerMeeting(all, calendars),
    failed: calendars.filter((_, i) => results[i].status === "rejected").map((c) => c.name),
    lost: errors.some((e) => e.kind === "not_signed_in"),
  };
};
