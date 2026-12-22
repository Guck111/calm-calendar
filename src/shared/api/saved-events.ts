// The events in the saved answers of Google. They are shown without a network, so each change Google takes goes into them
import { amendSaved, recallAll, savedAnswers, type CacheEntry } from "./cache";
import type { Page, RawEvent } from "./calendar";
import { eventTimes, inItsZone } from "./event-time";
import type { Attendee } from "./types";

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

/** The events of a period from a saved answer for a longer one: a week paged past was read together with its neighbors */
export const recallLonger = (calendar: string, query: Record<string, string>): CacheEntry | undefined => {
  const { timeMin, timeMax, pageToken } = query;
  // the pages before this one are there already
  if (pageToken) return undefined;
  const longer = recallAll(calendar).find(({ asked, saved }) =>
    !asked.has("q") && !asked.has("pageToken") && !(saved.body as Page<RawEvent>).nextPageToken &&
    (asked.get("timeMin") as string) <= timeMin && (asked.get("timeMax") as string) >= timeMax);
  if (!longer) return undefined;
  return { at: longer.saved.at, body: partOf(longer.saved.body as Page<RawEvent>, query) };
};

/** the guests of an event Google answered with: it may leave out those it was not asked to change */
export const guestsAfter = ({ attendees, attendeesOmitted }: Pick<RawEvent, "attendees" | "attendeesOmitted">, before?: Attendee[]): Attendee[] | undefined =>
  attendeesOmitted ? before?.map((a) => attendees?.find(({ email }) => email === a.email) ?? a) : attendees;

const eventsIn = (body: unknown): RawEvent[] => (body as Page<RawEvent>).items ?? [];
const zoneOf = (body: unknown): string | undefined => (body as Page<RawEvent>).timeZone;
const startOf = (e: RawEvent, zone?: string): number | undefined => eventTimes(e, zone)?.start.getTime();

/** goes: events to take out; comes: the event to put instead of them. It goes on every page of an answer: listEvents,
 *  which joins the pages, gives each event once */
const amendEvents = (change: (calendar: string) => { goes: (e: RawEvent, zone?: string) => boolean; comes?: RawEvent } | undefined): void =>
  amendSaved((key, body) => {
    const [calendar, query] = key.split("?");
    const made = change(calendar);
    if (!made) return body;
    const { goes, comes } = made;
    const zone = zoneOf(body);
    const rest = eventsIn(body).filter((e) => !goes(e, zone));
    return { ...(body as Page<RawEvent>), items: comes && isAsked(new URLSearchParams(query))(comes) ? [...rest, comes] : rest };
  });

/** the same calendar, maybe of another account: the keys are "account|path" */
const isSame = (a: string, b: string): boolean => a.slice(a.indexOf("|")) === b.slice(b.indexOf("|"));

export const forgetSaved = (calendar: string, goes: (e: RawEvent) => boolean): void =>
  amendEvents((other) => (isSame(other, calendar) ? { goes } : undefined));

/** The event as Google answered with it, but for the reminders, which each account has its own; its copies in other
 *  calendars go to its time. Of a series only Google can tell the days, so they stay as they were; one that lost its
 *  rule is a single event */
export const keepWritten = (raw: RawEvent, calendar: string, from = calendar): void => {
  if (raw.recurrence?.length) return;
  const answers = savedAnswers().map(([key, { body }]) => ({ calendar: key.split("?")[0], body, zone: zoneOf(body) }));
  const saved = answers.flatMap(({ body, ...at }) => eventsIn(body).map((event) => ({ ...at, event })));
  const isIt = (e: RawEvent) => e.id === raw.id || e.recurringEventId === raw.id;
  const before = saved.filter((s) => s.calendar === from && isIt(s.event));
  const old = before[0]?.event;
  const [uid, wasSeries, starts] = [old?.iCalUID, old?.recurringEventId === raw.id, before.map((s) => startOf(s.event, s.zone))];
  const isMeeting = (e: RawEvent) => uid !== undefined && e.iCalUID === uid;
  const isCopy = (e: RawEvent, zone?: string) => isMeeting(e) && starts.includes(startOf(e, zone));
  const zone = answers.find((a) => a.calendar === calendar)?.zone;
  const [start, end] = [inItsZone(raw.start, zone), inItsZone(raw.end, raw.start?.timeZone, zone)];
  const comes = { ...raw, start, end, attendees: guestsAfter(raw, old?.attendees) };
  amendEvents((other) => {
    if (other === calendar) return { goes: isIt, comes };
    if (isSame(other, calendar)) {
      return { goes: isIt, comes: { ...comes, reminders: saved.find((s) => s.calendar === other && s.event.id === raw.id)?.event.reminders } };
    }
    if (isSame(other, from)) return { goes: isIt };
    const copy = saved.find((s) => s.calendar === other && isCopy(s.event, s.zone))?.event;
    return copy && { goes: wasSeries ? isMeeting : isCopy, comes: { ...copy, start, end } };
  });
};
