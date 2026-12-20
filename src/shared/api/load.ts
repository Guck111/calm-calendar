// What every window reads the same way: which calendars it shows and their events in a range.
// The main window and the small ones (widget, tray agenda, quick add) keep their own state on top of it.
import { firstFailure, isTransient, toAppError } from "./bridge";
import { listEvents, pageBatch, type AllCalendars } from "./calendar";
import type { AppError, Calendar, CalendarEvent } from "./types";
import type { DateRange } from "../lib/date";
import { feedCalendar, type Feed } from "../lib/feeds";
import { mergeSharedMeetings } from "../lib/shared-meetings";

/** Google's calendars in account order, then the holiday calendar of the country from settings, then .ics subscriptions */
export const composeCalendars = (google: Calendar[], holiday: Calendar | null, feeds: Feed[]): Calendar[] => [
  ...google,
  ...(holiday ? [holiday] : []),
  ...feeds.map(feedCalendar),
];

/** missing: accounts that failed for a while with no earlier calendars to show */
export type ListedCalendars = { calendars: Calendar[]; cachedAt: Partial<Record<string, number>>; missing?: string[] };

export const NOTHING_LISTED: ListedCalendars = { calendars: [], cachedAt: {} };

export const withoutAccount = ({ calendars, cachedAt }: ListedCalendars, account: string): ListedCalendars => ({
  calendars: calendars.filter((c) => c.account !== account),
  cachedAt: { ...cachedAt, [account]: undefined },
});

/** An account that failed temporarily keeps its previous calendars and the age of their saved copy */
export const keepTemporarilyFailed = (
  previous: ListedCalendars, accounts: string[], loaded: Pick<AllCalendars, "calendars" | "cachedAt" | "temporarilyFailed">,
): ListedCalendars => {
  const failed = loaded.temporarilyFailed ?? [];
  if (!failed.length) return { calendars: loaded.calendars, cachedAt: loaded.cachedAt ?? {} };
  const source = (account: string) => (failed.includes(account) ? previous : loaded);
  return {
    missing: failed.filter((account) => !previous.calendars.some((c) => c.account === account)),
    calendars: accounts.flatMap((account) => source(account).calendars.filter((c) => c.account === account)),
    cachedAt: Object.fromEntries(accounts.map((account) => [account, source(account).cachedAt?.[account]])),
  };
};

export type LoadedEvents = {
  /** the age of the oldest saved copy shown, by account */
  cachedAt?: Partial<Record<string, number>>;
  events: CalendarEvent[];
  /** names of the calendars that failed to load */
  failed: string[];
  /** names of the calendars that failed to load for a reason that passes by itself */
  temporarilyFailed?: string[];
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
  const results = await Promise.allSettled(calendars.map((c) => pages.whole((read) => listEvents(c.id, range, read))));
  const errorByCalendar = results.map((r) => (r.status === "rejected" ? toAppError(r.reason) : null));
  const errors = errorByCalendar.filter((e) => e !== null);
  if (calendars.length && errors.length === calendars.length) throw firstFailure(errors);
  const all = results.flatMap((r) => (r.status === "fulfilled" ? r.value : []));
  const namesWhere = (test: (e: AppError) => boolean) =>
    calendars.filter((_, i) => errorByCalendar[i] !== null && test(errorByCalendar[i])).map((c) => c.name);
  const temporarilyFailed = namesWhere(isTransient);
  return {
    ...pages.ageByAccount(),
    events: oneCopyPerMeeting(all, calendars),
    failed: namesWhere(() => true),
    ...(temporarilyFailed.length ? { temporarilyFailed } : {}),
    lost: errors.some((e) => e.kind === "not_signed_in"),
  };
};
