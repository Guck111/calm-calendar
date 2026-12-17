import { calendarRef, listEvents, loadSeries, type RawEvent } from "../../src/shared/api/calendar";
import { fromEvent } from "../../src/model/editor";
import type { CalendarEvent, EventDraft } from "../../src/shared/api/types";
import { createdEvents, google, scope } from "./bridge";

const TEAM_CALENDAR = "Calm test team";
const ZONE = "America/New_York";
const MARK = "calmLiveCheck";
const CASE = "calmLiveCase";
const LEFT_OVER_AFTER_MS = 60 * 60 * 1000;
const WINDOW = { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2028-01-01T00:00:00Z") };

type Page<T> = { items?: T[]; nextPageToken?: string };
type Listed = RawEvent & { created?: string };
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

const gone = (e: unknown): boolean => [404, 410].includes(Number(/^(\d{3}):/.exec((e as { message?: string }).message ?? "")?.[1]));

const remove = (calendar: string, id: string): Promise<void> =>
  raw(calendar, "DELETE", `/${encodeURIComponent(id)}`).then(
    () => undefined,
    (e: unknown) => {
      if (!gone(e)) throw e;
    },
  );

const marked = (calendar: string): Promise<Listed[]> =>
  all<Listed>(calendar, "", { privateExtendedProperty: `${MARK}=1`, showDeleted: "false", maxResults: "2500" });

const sweep = async (calendars: Calendars, keep: (e: Listed) => boolean): Promise<void> => {
  for (const calendar of [calendars.primary, calendars.team]) {
    for (const e of await marked(calendar)) if (!keep(e)) await remove(calendar, e.id);
  }
};

export const testCalendars = async (): Promise<Calendars> => {
  const list = await google<Page<{ id: string; summary?: string; primary?: boolean; accessRole?: string }>>({
    account: scope.account,
    method: "GET",
    path: "/calendar/v3/users/me/calendarList",
  });
  const items = list.items ?? [];
  const primary = items.find((c) => c.primary)?.id;
  const team = items.find((c) => c.summary === TEAM_CALENDAR && c.accessRole === "owner")?.id;
  if (primary?.toLowerCase() !== scope.account) throw new Error(`the primary calendar of ${scope.account} is not in its list`);
  if (!team) throw new Error(`${scope.account} owns no calendar "${TEAM_CALENDAR}": see the Google test setup`);
  scope.calendars.add(primary);
  scope.calendars.add(team);
  const calendars = { primary, team };
  await sweep(calendars, (e) => Date.now() - Date.parse(e.created ?? "") < LEFT_OVER_AFTER_MS);
  return calendars;
};

export const cleanUp = async (calendars: Calendars | undefined): Promise<void> => {
  if (calendars) await sweep(calendars, () => false);
  for (const { calendar, id } of createdEvents()) await remove(calendar, id);
};

let cases = 0;
const run = Date.now().toString(36);

export type Series = { calendar: string; ref: string; tag: string; id: string };

export const createSeries = async (
  calendar: string,
  { start, recurrence, title = "Live check", minutes = 60, extra = {} }: { start: string; recurrence: string[]; title?: string; minutes?: number; extra?: Record<string, unknown> },
): Promise<Series> => {
  const tag = `${run}-${++cases}`;
  const [date, time] = start.split("T");
  const end = new Date(Date.parse(`${date}T${time}:00Z`) + minutes * 60_000).toISOString().slice(0, 19);
  const created = await raw<RawEvent>(calendar, "POST", "", undefined, {
    summary: title,
    start: { dateTime: `${date}T${time}:00`, timeZone: ZONE },
    end: { dateTime: end, timeZone: ZONE },
    recurrence,
    extendedProperties: { private: { [MARK]: "1", [CASE]: tag } },
    ...extra,
  });
  return { calendar, ref: calendarRef(scope.account, calendar), tag, id: created.id };
};

export const instances = (s: Series, showDeleted = false): Promise<RawEvent[]> =>
  all<RawEvent>(s.calendar, `/${encodeURIComponent(s.id)}/instances`, { showDeleted: String(showDeleted), maxResults: "2500" });

export const master = (s: Series): Promise<RawEvent> => raw<RawEvent>(s.calendar, "GET", `/${encodeURIComponent(s.id)}`);

export const masters = async (s: Series): Promise<RawEvent[]> =>
  (await all<RawEvent>(s.calendar, "", { privateExtendedProperty: `${CASE}=${s.tag}`, maxResults: "2500" })).filter((e) => e.recurrence);

export const cancel = (s: Series, occurrence: RawEvent): Promise<void> => remove(s.calendar, occurrence.id);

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
  const shown = await listEvents(s.ref, WINDOW);
  const event = shown.find((e: CalendarEvent) => e.id === occurrence.id);
  if (!event) throw new Error(`the app does not show ${occurrence.id}`);
  const series = await loadSeries(s.ref, s.id);
  return fromEvent(event, series.recurrence);
};
