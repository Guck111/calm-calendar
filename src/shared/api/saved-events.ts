// The events in the saved answers of Google. They are shown without a network, so each change Google takes goes into them
import { ageOrder, amendSaved, recallAll, savedAnswers, type CacheEntry } from "./cache";
import { savedOf } from "./event-requests";
import type { Page } from "./pages";
import type { RawEvent } from "./google-events";
import { guestsAfter } from "./guest-lists";
import { isOlder, placedRaw, staying, type EventsChanged } from "./changes";
import { eventTimes, inItsZone, parseTime } from "./event-time";

/** Google leaves out an event without a length at the very start of a period; one that is there is kept, as the screen
 *  shows it (isIn in load.ts). zone: the time zone of the calendar */
const isAsked = (asked: URLSearchParams, zone?: string) => {
  const [from, to] = ["timeMin", "timeMax"].map((bound) => new Date(asked.get(bound) as string));
  return (e: RawEvent): boolean => {
    const times = eventTimes(e, zone);
    return times !== null && times.start < to && (times.end > from || times.start >= from);
  };
};

/** the answer for a period out of the one for a longer period */
export const partOf = (body: Page<RawEvent>, query: Record<string, string>): Page<RawEvent> =>
  ({ ...body, items: body.items?.filter(isAsked(new URLSearchParams(query), body.timeZone)) });

type SavedAnswer = ReturnType<typeof recallAll>[number];
const boundsOf = ({ asked }: SavedAnswer) => ({ timeMin: asked.get("timeMin") as string, timeMax: asked.get("timeMax") as string });
const pageOf = (asked: URLSearchParams, pageToken?: string): string => {
  const { pageToken: _, ...rest } = Object.fromEntries(asked);
  return new URLSearchParams({ ...rest, ...(pageToken ? { pageToken } : {}) }).toString();
};

/** The saved answers, but for those to a search, with all their pages put together, as old as the oldest page, newest first; one that has not all its
 *  pages is none */
const recallWhole = (pathKey: string): SavedAnswer[] => {
  const pages = recallAll(pathKey);
  const following = ({ asked, saved }: SavedAnswer): SavedAnswer[] | undefined => {
    const token = (saved.body as Page<RawEvent>).nextPageToken;
    if (!token) return [];
    const next = pages.find((page) => page.asked.toString() === pageOf(asked, token));
    const rest = next && following(next);
    return rest && [next, ...rest];
  };
  return pages
    .filter(({ asked }) => !asked.has("pageToken") && !asked.has("q"))
    .flatMap((first) => {
      const rest = following(first);
      if (!rest) return [];
      const all = [first, ...rest];
      const body = { ...(first.saved.body as Page<RawEvent>), items: all.flatMap(({ saved }) => eventsIn(saved.body)), nextPageToken: undefined };
      return [{ asked: first.asked, saved: { at: Math.min(...all.map(({ saved }) => saved.at)), body } }];
    })
    .sort((a, b) => ageOrder(b.saved.at) - ageOrder(a.saved.at));
};

/** The newest saved answer to a request. The events of a period may be in one for a longer period too: a week paged past
 *  was read together with its neighbors */
export const recallNewest = (pathKey: string, query: Record<string, string>): CacheEntry | undefined => {
  const isOwn = ({ asked }: SavedAnswer) => asked.toString() === new URLSearchParams(query).toString();
  // the pages before a further one are there already
  if (query.pageToken) return recallAll(pathKey).find(isOwn)?.saved;
  const hasItsPeriod = (answer: SavedAnswer) => {
    const { timeMin, timeMax } = boundsOf(answer);
    return timeMin <= query.timeMin && timeMax >= query.timeMax;
  };
  const answers = recallWhole(pathKey);
  const [own, longer] = [isOwn, hasItsPeriod].map((fits) => answers.find(fits)?.saved);
  if (!longer || (own && ageOrder(own.at) >= ageOrder(longer.at))) return own;
  return { at: longer.at, body: partOf(longer.body as Page<RawEvent>, query) };
};

export type SavedPeriod = { timeMin: string; timeMax: string; at: number };
/** What the saved answers have of a period, from its start to the first gap: the parts to take from one answer each,
 *  the newest that has them */
export const savedPeriods = (pathKey: string, { timeMin, timeMax }: Record<string, string>): SavedPeriod[] => {
  const answers = recallWhole(pathKey).map((answer) => ({ ...boundsOf(answer), at: answer.saved.at }));
  const periods: SavedPeriod[] = [];
  for (let from = timeMin; from < timeMax; from = periods[periods.length - 1].timeMax) {
    const newest = answers.findIndex((a) => a.timeMin <= from && a.timeMax > from);
    if (newest < 0) break;
    // Stryker disable next-line MethodExpression: the same days would come from the same answers, only in more parts
    const newer = answers.slice(0, newest);
    // Stryker disable next-line EqualityOperator: a newer one that starts here would be the newest
    const newerStarts = newer.map((a) => a.timeMin).filter((start) => start > from);
    const [until] = [timeMax, answers[newest].timeMax, ...newerStarts].sort();
    periods.push({ timeMin: from, timeMax: until, at: answers[newest].at });
  }
  return periods;
};

const eventsIn = (body: unknown): RawEvent[] => (body as Page<RawEvent>).items ?? [];
const zoneOf = (body: unknown): string | undefined => (body as Page<RawEvent>).timeZone;
const startOf = (e: RawEvent, zone?: string): number | undefined => eventTimes(e, zone)?.start.getTime();

/** goes: events to take out; comes: the event to put instead of them, unless the answer has a newer one. It goes on every
 *  page of an answer: listEvents, which joins the pages, gives each event once */
const amendEvents = (change: (calendar: string) => { goes: (e: RawEvent, zone?: string) => boolean; comes?: RawEvent } | undefined): void =>
  amendSaved((key, body) => {
    const [calendar, query] = key.split("?");
    const made = change(calendar);
    if (!made) return body;
    const { goes, comes } = made;
    const events = eventsIn(body);
    if (comes && events.some((e) => e.id === comes.id && isOlder(comes, e))) return body;
    const zone = zoneOf(body);
    const rest = events.filter((e) => !goes(e, zone));
    return { ...(body as Page<RawEvent>), items: comes && isAsked(new URLSearchParams(query))(comes) ? [...rest, comes] : rest };
  });

/** the same calendar, maybe of another account: the keys are "account|path" */
const isSame = (a: string, b: string): boolean => a.slice(a.indexOf("|")) === b.slice(b.indexOf("|"));

const isOfCalendar = (key: string, calendarId: string): boolean => isSame(key.split("?")[0], savedOf(calendarId));

const newestOf = (events: RawEvent[]): RawEvent | undefined =>
  events.reduce<RawEvent | undefined>((newest, e) => (newest && !isOlder(newest, e) ? newest : e), undefined);

/** The newest of an event in the saved answers, of any account that has the calendar, with the reminders this account
 *  has */
export const savedEvent = (calendarId: string, id: string): RawEvent | undefined => {
  const all = savedAnswers()
    .filter(([key]) => isOfCalendar(key, calendarId))
    .map(([key, { body }]) => ({ own: key.startsWith(`${savedOf(calendarId)}?`), events: eventsIn(body).filter((e) => e.id === id) }));
  const newest = newestOf(all.flatMap(({ events }) => events));
  return newest && { ...newest, reminders: newestOf(all.flatMap(({ own, events }) => (own ? events : [])))?.reminders };
};

/** Puts what a write did into the saved answers. Only the main window, which reads them, does it, for every window */
export const keepInSaved = (change: EventsChanged): void => {
  amendSaved((key, body) => ({
    ...(body as Page<RawEvent>),
    items: staying(eventsIn(body), (calendarId) => isOfCalendar(key, calendarId), change, (e) => placedRaw(e, zoneOf(body))),
  }));
  change.comes.forEach(({ calendarId, raw, from }) => keepWritten(raw, savedOf(calendarId), savedOf(from ?? calendarId)));
};

/** The event as Google answered with it, but for the reminders, which each account has its own; its copies in other
 *  calendars go to its time. Of a series only Google can tell the days, so they stay as they were; one that lost its
 *  rule is a single event */
const keepWritten = (raw: RawEvent, calendar: string, from = calendar): void => {
  if (raw.recurrence?.length) return;
  const answers = savedAnswers().map(([key, { body }]) => ({ calendar: key.split("?")[0], body, zone: zoneOf(body) }));
  // a cancelled event may come without a time: it is no copy of anything
  const saved = answers.flatMap(({ body, ...at }) => eventsIn(body).filter((e) => e.start).map((event) => ({ ...at, event })));
  const isIt = (e: RawEvent) => e.id === raw.id || e.recurringEventId === raw.id;
  const before = saved.filter((s) => s.calendar === from && isIt(s.event));
  const old = before[0]?.event;
  // Stryker disable next-line OptionalChaining: asked only of events with a start
  const plannedAt = (e: RawEvent, zone?: string) => parseTime(e.originalStartTime, e.start?.timeZone, zone)?.date.getTime();
  const [uid, wasSeries] = [old?.iCalUID, old?.recurringEventId === raw.id];
  const isMeeting = (e: RawEvent) => uid !== undefined && e.iCalUID === uid;
  // as areOneMeeting tells it: another day of the series may be at the same time
  const isCopy = (e: RawEvent, zone?: string) => isMeeting(e) && before.some((s) => startOf(s.event, s.zone) === startOf(e, zone) && plannedAt(s.event, s.zone) === plannedAt(e, zone));
  const zone = answers.find((a) => a.calendar === calendar)?.zone;
  const [start, end, originalStartTime] = [inItsZone(raw.start, zone), ...[raw.end, raw.originalStartTime].map((t) => inItsZone(t, raw.start?.timeZone, zone))];
  const comes = { ...raw, start, end, attendees: guestsAfter(raw, old?.attendees) };
  amendEvents((other) => {
    if (other === calendar) return { goes: isIt, comes };
    if (isSame(other, calendar)) {
      return { goes: isIt, comes: { ...comes, reminders: saved.find((s) => s.calendar === other && s.event.id === raw.id)?.event.reminders } };
    }
    if (isSame(other, from)) return { goes: isIt };
    const copy = saved.find((s) => s.calendar === other && isCopy(s.event, s.zone))?.event;
    return copy && { goes: wasSeries ? isMeeting : isCopy, comes: { ...copy, start, end, originalStartTime } };
  });
};
