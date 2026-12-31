import { calendarRef } from "@/shared/api/ref";
import { listEvents } from "@/shared/api/calendar";
import { loadSeries } from "@/shared/api/series/read";
import type { RawEvent } from "@/shared/api/google-events";
import { fromEvent } from "@/model/event-draft";
import type { CalendarEvent, EventDraft } from "@/shared/api/types";
import { google, scope } from "./bridge";
import { TEAM_CALENDAR, teamCalendarOf, type ListedCalendar } from "./team";

const ZONE = "America/New_York";
const MARK = "calmLiveCheck";
const CASE = "calmLiveCase";
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2028-01-01T00:00:00Z") };

type Page<T> = { items?: T[]; nextPageToken?: string };
export type Calendars = { primary: string; team: string };

const eventsPath = (calendar: string, suffix = "") => `/calendar/v3/calendars/${encodeURIComponent(calendar)}/events${suffix}`;

const raw = <T>(calendar: string, method: string, suffix = "", query?: Record<string, string>, body?: unknown): Promise<T> =>
  google<T>({ account: scope.account, method, path: eventsPath(calendar, suffix), query: query && Object.entries(query), body });

const all = async <T>(calendar: string, suffix: string, query: Record<string, string>): Promise<T[]> => {
  const items: T[] = [];
  let pageToken: string | undefined;
  do {
    const page = await raw<Page<T>>(calendar, "GET", suffix, { ...query, ...(pageToken ? { pageToken } : {}) });
    items.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return items;
};

const calendarList = async () =>
  (
    await google<Page<ListedCalendar>>({
      account: scope.account,
      method: "GET",
      path: "/calendar/v3/users/me/calendarList",
    })
  ).items ?? [];

const primaryOf = (items: ListedCalendar[]): string => {
  const primary = items.find((c) => c.primary)?.id;
  if (primary?.toLowerCase() !== scope.account) throw new Error(`the primary calendar of ${scope.account} is not in its list`);
  scope.calendars.add(primary);
  return primary;
};

/** the account's primary calendar alone: a check that needs no team calendar runs with either test account */
export const primaryCalendar = async (): Promise<string> => primaryOf(await calendarList());

export const testCalendars = async (): Promise<Calendars> => {
  const items = await calendarList();
  const primary = primaryOf(items);
  const team = teamCalendarOf(items);
  if (!team) throw new Error(`${scope.account} owns no calendar named like ${TEAM_CALENDAR}: see the Google test setup`);
  scope.calendars.add(team);
  return { primary, team };
};

/** Another test account, for a check of two: its own primary calendar alone. It is known by a team calendar of its own, as the
 *  first one is: an account that may only be invited has none */
export const secondAccount = async (): Promise<string> => {
  const [email] = [...scope.guests];
  if (!email || email === scope.account) throw new Error("set CALM_LIVE_GUESTS to another test account");
  const own = new Set<string>();
  scope.others?.set(email, own);
  const { items = [] } = await google<Page<ListedCalendar>>({ account: email, method: "GET", path: "/calendar/v3/users/me/calendarList" });
  const primary = items.find((c) => c.primary)?.id;
  if (primary?.toLowerCase() !== email) throw new Error(`the primary calendar of ${email} is not in its list`);
  if (!teamCalendarOf(items)) throw new Error(`${email} owns no calendar named like ${TEAM_CALENDAR}: it is no test account`);
  own.add(primary);
  return primary;
};

/** public holidays, which nobody may delete: a real refusal of Google */
export const holidayCalendar = async (): Promise<string> => {
  const found = (await calendarList()).find((c) => c.accessRole === "reader" && c.id.endsWith("#holiday@group.v.calendar.google.com"));
  if (!found) throw new Error(`${scope.account} has no calendar of public holidays`);
  scope.readOnly?.add(found.id);
  return found.id;
};

let cases = 0;
const started = new Date();
const run = started.getTime().toString(36);

export const titled = (text: string): string => `[live-check] ${started.toISOString().slice(0, 10)} ${text}`;

export type Series = { calendar: string; ref: string; tag: string; id: string };

/** start: "2027-01-06T09:00" in New York, or "2027-01-06" for a series of all-day events, which Google keeps without a zone */
export const createSeries = async (
  calendar: string,
  { start, recurrence, title, minutes = 60, extra = {} }: { start: string; recurrence: string[]; title: string; minutes?: number; extra?: Record<string, unknown> },
): Promise<Series> => {
  const tag = `${run}-${++cases}`;
  const [date, time] = start.split("T");
  const end = new Date(Date.parse(`${date}T${time ?? "00:00"}:00Z`) + (time ? minutes * 60_000 : DAY_MS)).toISOString();
  const span = time
    ? { start: { dateTime: `${date}T${time}:00`, timeZone: ZONE }, end: { dateTime: end.slice(0, 19), timeZone: ZONE } }
    : { start: { date }, end: { date: end.slice(0, 10) } };
  const created = await raw<RawEvent>(calendar, "POST", "", undefined, {
    summary: title,
    ...span,
    recurrence,
    extendedProperties: { private: { [MARK]: "1", [CASE]: tag } },
    ...extra,
  });
  return { calendar, ref: calendarRef(scope.account, calendar), tag, id: created.id };
};

/** @param day "2027-04-05"; @param hour in New York */
export const createEvent = (calendar: string, day: string, hour: number, title: string, extra: Record<string, unknown> = {}): Promise<RawEvent> => {
  const at = (h: number) => ({ dateTime: `${day}T${String(h).padStart(2, "0")}:00:00`, timeZone: ZONE });
  return raw<RawEvent>(calendar, "POST", "", undefined, { summary: title, start: at(hour), end: at(hour + 1), extendedProperties: { private: { [MARK]: "1", [CASE]: `${run}-${++cases}` } }, ...extra });
};

export const patchEvent = (calendar: string, id: string, body: Record<string, unknown>): Promise<RawEvent> =>
  raw<RawEvent>(calendar, "PATCH", `/${encodeURIComponent(id)}`, undefined, body);

export const moveEvent = (calendar: string, id: string, destination: string): Promise<RawEvent> =>
  raw<RawEvent>(calendar, "POST", `/${encodeURIComponent(id)}/move`, { destination });

/** what stands in Google, in words: "confirmed 2027-04-05T13:00:00.000Z", "cancelled", "not found" */
export const stands = async (calendar: string, id: string, account = scope.account): Promise<string> => {
  try {
    const event = await google<RawEvent>({ account, method: "GET", path: eventsPath(calendar, `/${encodeURIComponent(id)}`) });
    return event.status === "cancelled" ? "cancelled" : `${event.status} ${instantOf(event.start)}${event.recurrence ? " series" : ""}`;
  } catch (e) {
    if (/^40[4]|^410/.test((e as { message?: string }).message ?? "")) return "not found";
    throw e;
  }
};

export const instances = (s: Series, showDeleted = false): Promise<RawEvent[]> =>
  all<RawEvent>(s.calendar, `/${encodeURIComponent(s.id)}/instances`, { showDeleted: String(showDeleted), maxResults: "2500" });

export const master = (s: Series): Promise<RawEvent> => raw<RawEvent>(s.calendar, "GET", `/${encodeURIComponent(s.id)}`);

export const masters = async (s: Series): Promise<RawEvent[]> =>
  (await all<RawEvent>(s.calendar, "", { privateExtendedProperty: `${CASE}=${s.tag}`, maxResults: "2500" })).filter((e) => e.recurrence);

export const cancel = (s: Series, occurrence: RawEvent): Promise<void> => raw(s.calendar, "DELETE", `/${encodeURIComponent(occurrence.id)}`);

export const shift = (s: Series, occurrence: RawEvent, minutes: number): Promise<RawEvent> => {
  const moved = (t: RawEvent["start"]) => ({
    dateTime: new Date(Date.parse(t?.dateTime ?? "") + minutes * 60_000).toISOString(),
    timeZone: ZONE,
  });
  return raw<RawEvent>(s.calendar, "PATCH", `/${encodeURIComponent(occurrence.id)}`, undefined, {
    start: moved(occurrence.start),
    end: moved(occurrence.end),
  });
};

export const patchSeries = (s: Series, body: Record<string, unknown>): Promise<RawEvent> =>
  raw<RawEvent>(s.calendar, "PATCH", `/${encodeURIComponent(s.id)}`, undefined, body);

export const patchOccurrence = (s: Series, occurrence: RawEvent, body: Record<string, unknown>): Promise<RawEvent> =>
  raw<RawEvent>(s.calendar, "PATCH", `/${encodeURIComponent(occurrence.id)}`, undefined, body);

export type Shown = { at: string; title: string; planned: string };

const instantOf = (t: RawEvent["start"]): string => (t?.date ? t.date : new Date(t?.dateTime ?? "").toISOString());

export const timeline = async (s: Series): Promise<Shown[]> => {
  const items = await all<RawEvent>(s.calendar, "", {
    privateExtendedProperty: `${CASE}=${s.tag}`,
    singleEvents: "true",
    orderBy: "startTime",
    timeMin: WINDOW.start.toISOString(),
    timeMax: WINDOW.end.toISOString(),
    maxResults: "2500",
  });
  return items.map((e) => ({ at: instantOf(e.start), title: e.summary ?? "", planned: instantOf(e.originalStartTime ?? e.start) }));
};

export const opened = async (s: Series, occurrence: RawEvent): Promise<EventDraft> => {
  const at = Date.parse(occurrence.start?.dateTime ?? occurrence.start?.date ?? "");
  const shown = await listEvents(s.ref, { start: new Date(at - DAY_MS), end: new Date(at + DAY_MS) });
  const event = shown.find((e: CalendarEvent) => e.id === occurrence.id);
  if (!event) throw new Error(`the app does not show ${occurrence.id}`);
  const series = await loadSeries(s.ref, s.id);
  return fromEvent(event, series.recurrence);
};
