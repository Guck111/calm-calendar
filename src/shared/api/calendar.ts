// Google Calendar API v3: the calendars of the accounts, their events and the search in them.
import { locale } from "@/shared/i18n";
import { addDays, type DateRange, localTimeZone } from "@/shared/lib/date";
import { FEED_ACCOUNT } from "@/shared/lib/feeds";
import { fromZonedParts, wallClock } from "@/shared/lib/tz";
import { firstFailure, isAppError, isTransient, pauseOf, toAppError } from "./bridge";
import { api, eventsPath } from "./event-requests";
import { knownZone } from "./event-time";
import { listFeedEvents, searchFeedEvents } from "./feeds";
import { popupMinutes, type RawEvent, type RawReminder, toCalendarEvent } from "./google-events";
import { fetchAllPages, fetchPages, type Page, pageBatch, type PageReader, readWithCache } from "./pages";
import { noteOwnCalendars } from "./own-calendars";
import { calendarRef, splitRef } from "./ref";
import type { AccessRole, AppError, Calendar, CalendarEvent } from "./types";

type RawCalendar = {
  id: string;
  summary?: string;
  summaryOverride?: string;
  backgroundColor?: string;
  foregroundColor?: string;
  accessRole: AccessRole;
  primary?: boolean;
  dataOwner?: string;
  selected?: boolean;
  hidden?: boolean;
  defaultReminders?: RawReminder[];
  timeZone?: string;
};

const toCalendar = (account: string, raw: RawCalendar): Calendar => ({
  id: calendarRef(account, raw.id),
  googleId: raw.id,
  account,
  name: raw.summaryOverride ?? raw.summary ?? raw.id,
  color: raw.backgroundColor ?? "#8ab4f8",
  textColor: raw.foregroundColor ?? "#000000",
  accessRole: raw.accessRole,
  primary: Boolean(raw.primary),
  ...(raw.primary || raw.dataOwner === account ? { owned: true } : {}),
  selected: Boolean(raw.selected),
  defaultReminders: popupMinutes(raw.defaultReminders),
  timeZone: raw.timeZone,
});

const roleOrder = (c: Calendar): number => (c.primary ? 0 : c.accessRole === "owner" ? 1 : 2);

export const listCalendars = (account: string): Promise<Calendar[]> => readCalendars(account, readWithCache);

const readCalendars = async (account: string, read: PageReader): Promise<Calendar[]> => {
  const raw = await fetchAllPages<RawCalendar>(account, "/calendar/v3/users/me/calendarList", {
    minAccessRole: "reader",
  }, read);
  const listed = raw.map((c) => toCalendar(account, c));
  noteOwnCalendars(account, listed.filter((c) => c.owned && c.accessRole === "owner").map((c) => c.id));
  return listed
    .filter((_, i) => !raw[i].hidden)
    .sort((a, b) => roleOrder(a) - roleOrder(b) || a.name.localeCompare(b.name, locale));
};

/** manual on/off toggles of calendars: written by the main window, read by the small ones */
export const VISIBILITY_KEY = "calm.calendarVisibility";

export const visibilityId = (c: Calendar): string => c.visibilityId ?? c.id;

/** Whether a calendar is enabled: manual setting, then the setting from the pre-multi-account version (by Google id),
 *  then the choice in Google itself */
export const calendarVisible = (c: Calendar, visibility: Record<string, boolean>): boolean =>
  visibility[visibilityId(c)] ?? visibility[c.id] ?? visibility[c.googleId] ?? c.selected;

export type AllCalendars = {
  /** time of the oldest saved copy read, by account */
  cachedAt?: Record<string, number>;
  /** by account in sign-in order */
  calendars: Calendar[];
  /** accounts whose calendars failed to load */
  failed: string[];
  temporarilyFailed?: string[];
  /** those of temporarilyFailed only wait for the end of a pause: the first ends in this many ms */
  retryIn?: number;
  /** accounts where Google no longer accepts the sign-in */
  lost: string[];
};

/** Calendars of all accounts. An error only if no account responded */
export const listAllCalendars = async (accounts: string[]): Promise<AllCalendars> => {
  const pages = pageBatch();
  const results = await Promise.allSettled(accounts.map((a) => pages.whole((read) => readCalendars(a, read))));
  const rejected = (i: number) => results[i].status === "rejected";
  const reason = (i: number) => (results[i] as PromiseRejectedResult).reason as unknown;
  if (accounts.length && accounts.every((_, i) => rejected(i))) {
    throw firstFailure(accounts.map((_, i) => toAppError(reason(i))));
  }
  const temporarilyFailed = accounts.filter((_, i) => rejected(i) && isTransient(toAppError(reason(i))));
  return {
    calendars: results.flatMap((r) => (r.status === "fulfilled" ? r.value : [])),
    ...pages.ageByAccount(),
    ...(temporarilyFailed.length ? { temporarilyFailed, retryIn: pauseOf(temporarilyFailed.map((a) => toAppError(reason(accounts.indexOf(a))))) } : {}),
    failed: accounts.filter((_, i) => rejected(i)),
    lost: accounts.filter((_, i) => rejected(i) && isAppError(reason(i)) && (reason(i) as AppError).kind === "not_signed_in"),
  };
};

export const eventsQuery = ({ start, end }: DateRange): Record<string, string> => ({
  singleEvents: "true",
  orderBy: "startTime",
  timeMin: start.toISOString(),
  timeMax: end.toISOString(),
  maxResults: "2500",
});

export const listEvents = async (calendarId: string, range: DateRange, read?: PageReader): Promise<CalendarEvent[]> => {
  const { account, googleId } = splitRef(calendarId);
  // .ics subscription: a file by link, Google is not involved
  if (account === FEED_ACCOUNT) return listFeedEvents(calendarId, range);
  const { items, timeZone } = await fetchPages<RawEvent>(account, eventsPath(googleId), eventsQuery(range), read);
  // an event moved between two pages comes with both, the later one has its new time
  const once = [...new Map(items.map((e) => [e.id, e])).values()];
  return once.flatMap((e) => toCalendarEvent(calendarId, e, timeZone) ?? []);
};

const SEARCH_SPAN_DAYS = 730;
const SEARCH_LIMIT = 2500;
const SEARCH_PAGES = 10;

/** completeBefore: the search stopped with more matches at Google, the ones from this start on may be missing */
export type Found = { events: CalendarEvent[]; completeBefore?: Date };

const searchCompleteBefore = (last: CalendarEvent, calendarZone?: string): Date => {
  const zone = knownZone(calendarZone) ?? localTimeZone();
  const s = last.start;
  const ordered = last.allDay ? fromZonedParts(s.getFullYear(), s.getMonth() + 1, s.getDate(), 0, 0, 0, zone) : s;
  const day = wallClock(ordered, zone);
  const dayStart = fromZonedParts(day.getFullYear(), day.getMonth() + 1, day.getDate(), 0, 0, 0, zone);
  const firstAllDayLeftOut = new Date(day.getFullYear(), day.getMonth(), day.getDate() + (dayStart < ordered ? 1 : 0));
  return new Date(Math.min(firstAllDayLeftOut.getTime(), ordered.getTime()));
};

/** Search by title, description and location — done by Google, two years in both directions */
export const searchEvents = async (calendarId: string, query: string, now: Date): Promise<Found> => {
  const range = { start: addDays(now, -SEARCH_SPAN_DAYS), end: addDays(now, SEARCH_SPAN_DAYS) };
  if (splitRef(calendarId).account === FEED_ACCOUNT) return searchFeedEvents(calendarId, query, range, SEARCH_LIMIT);
  const asked = {
    q: query,
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: range.start.toISOString(),
    timeMax: range.end.toISOString(),
    maxResults: String(SEARCH_LIMIT),
  };
  const events: CalendarEvent[] = [];
  let pageToken: string | undefined;
  let calendarZone: string | undefined;
  for (let pages = 0; pages < SEARCH_PAGES && events.length < SEARCH_LIMIT; pages++) {
    const page = await api<Page<RawEvent>>(calendarId, "GET", "", pageToken ? { ...asked, pageToken } : asked);
    events.push(...(page.items ?? []).flatMap((e) => toCalendarEvent(calendarId, e, page.timeZone) ?? []));
    pageToken = page.nextPageToken;
    calendarZone = page.timeZone;
    if (!pageToken) return { events };
  }
  const last = events.at(-1);
  return { events, completeBefore: last ? searchCompleteBefore(last, calendarZone) : range.start };
};

/** Nearest upcoming first, then past ones from newest to oldest */
export const sortByRelevance = (events: CalendarEvent[], now: Date): CalendarEvent[] => {
  const future = events.filter((e) => e.end >= now).sort((a, b) => a.start.getTime() - b.start.getTime());
  const past = events.filter((e) => e.end < now).sort((a, b) => b.start.getTime() - a.start.getTime());
  return [...future, ...past];
};
