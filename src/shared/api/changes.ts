// What one write of the user did at Google, told once, when its outcome is known. Every place that keeps events (the
// screen, the reminders, the small windows, the saved answers) puts in the same message, so none of them can miss a part
import { calendarRef, sameCalendar, splitRef } from "./ref";
import { deletedBefore, type TouchedCalendars, type WrittenEvent } from "./event-requests";
import type { RawEvent } from "./google-events";
import { toAppError, type HttpMethod } from "./bridge";
import { answerLost, type Send } from "./create-once";
import { parseTime } from "./event-time";
import { guestsAfter } from "./guest-lists";
import type { EventTime } from "./types";
import { noteUnanswered } from "./write-queue";
import { toDateKey } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";

/** Where a series is cut. An all-day one at a day, the same in every time zone of the computer, any other at an instant, ms */
export type From = { day: string } | { at: number };

/** The place of a day in its series, whatever was made of the day: a day of a timed series may be an all-day event */
export const fromOf = (planned: EventTime | undefined, start: Date, zone?: string, allDay = false): From =>
  planned?.date || (allDay && !planned) ? { day: planned?.date ?? toDateKey(start) } : { at: (parseTime(planned, zone)?.date ?? start).getTime() };

/** The fields of an event, as Google gave it or as it is on screen, that tell whether it is gone. planned: its place in
 *  the series, Google gives it with every day */
type Placed = { id: string; series?: string; planned?: EventTime; start?: Date; allDay?: boolean; zone?: string };

const NEVER = new Date(NaN);
export const isFrom = (from: From, { planned, start = NEVER, allDay, zone }: Placed): boolean => {
  const own = fromOf(planned, start, zone, allDay);
  if ("day" in from) return ("day" in own ? own.day : toDateKey(new Date(own.at))) >= from.day;
  return ("at" in own ? own.at : start.getTime()) >= from.at;
};

/** When something was sent or answered. In one window by a count, which no change of the computer's clock turns round;
 *  between windows by the clock, ms */
export type Moment = { run: string; n: number; wall: number };
const run = crypto.randomUUID();
let count = 0;
const moment = (): Moment => ({ run, n: ++count, wall: Date.now() });

/** a time of another window in the future is from before the clock was set back */
const isLater = (a: Moment | undefined, b: Moment, now: number): boolean =>
  a !== undefined && (a.run === b.run ? a.n > b.n : a.wall > b.wall && a.wall <= now);

export const placedRaw = (e: RawEvent, zone?: string): Placed => ({ id: e.id, series: e.recurringEventId, planned: e.originalStartTime, zone });

/** an event, and with a series all its days; or the days of a series from one on */
type WhatGoes = { calendarId: string } & ({ id: string } | { series: string; from: From });
/** at: when Google answered */
export type Gone = WhatGoes & { at: Moment };
/** sent: the fields the request sent; began: when it left; at: when Google answered */
export type Come = WrittenEvent & { sent: string[]; began: Moment; at: Moment };

export type EventsChanged = {
  goes: Gone[];
  comes: Come[];
  /** "This and following" made the new series into out of the days of series from one on. Only Google can tell its days,
   *  so the old ones stay until one of them is read */
  split?: { calendarId: string; series: string; from: From; into: string };
  /** where something may have changed, though no event came back */
  touched: TouchedCalendars[];
};

/** whether these are the events of the calendar */
type IsHere = (calendarId: string) => boolean;

export const isGone = (gone: WhatGoes, isHere: IsHere, e: Placed): boolean =>
  isHere(gone.calendarId) &&
  ("id" in gone ? gone.id === e.id || gone.id === e.series : gone.series === e.series && isFrom(gone.from, e));

/** The events that stay in a place after the message, before the new ones come. The old days of a split go once the place
 *  has a day of the new series from a read: then the others are there too. The days the message brings itself say nothing */
export const staying = <E>(events: E[], isHere: IsHere, { goes, comes, split }: EventsChanged, placed: (e: E) => Placed): E[] => {
  const brought = comes.map(({ raw }) => raw.id);
  const isRead = split !== undefined && isHere(split.calendarId) &&
    events.map(placed).some((e) => e.series === split.into && !brought.includes(e.id));
  const all: WhatGoes[] = isRead ? [...goes, split] : goes;
  return events.filter((e) => !all.some((gone) => isGone(gone, isHere, placed(e))));
};

const HIDDEN = "extendedProperties";
/** between the parts of a hidden field's name: the name of a property may have any other sign in it */
const SEP = "\u0000";
const listeners = new Set<(change: EventsChanged) => void>();
/** each write this window made at Google */
export const onEventsChanged = (listener: (change: EventsChanged) => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

/** The fields of a request. The hidden ones each by its own name, as Google keeps the others; null clears all that are
 *  under it. https://developers.google.com/workspace/calendar/api/guides/performance (Semantics of a patch request) */
const sentIn = (body: object = {}): string[] =>
  Object.entries(body).flatMap(([field, value]) => (field === HIDDEN ? namesIn(field, value) : [field]));
const namesIn = (name: string, value: unknown): string[] =>
  value !== null && typeof value === "object" ? Object.entries(value).flatMap(([key, inside]) => namesIn(`${name}${SEP}${key}`, inside)) : [name];

/** Google has taken the write: an error in what is noted of it is no failure of the write */
const note = (what: () => void, otherwise = () => {}): void => {
  try {
    what();
  } catch (e) {
    logError("a write is not noted", e);
    otherwise();
  }
};

/** One write of the user, of one request or many */
export type Write = {
  send: Send;
  goes: (gone: WhatGoes) => void;
  split: (split: NonNullable<EventsChanged["split"]>) => void;
  /** whether Google kept this series is not known: nothing is shown of it, its calendar is read again */
  leaveOut: (calendarId: string, series: string) => void;
  /** the calendar is not as this window knows it, though no request changed it */
  touch: (calendarId: string) => void;
  /** Called before Google is asked for an event. What it returns tells that the event is as this write is to leave it */
  look: (calendarId: string) => (event: { id: string }) => void;
};

/** The event in the calendar it was moved to. Google's answer to a move is of the calendar left: there the event is
 *  "cancelled", with the time and the reminders from before (seen live;
 *  https://developers.google.com/workspace/calendar/api/v3/reference/events/move says only that an event is returned).
 *  The new calendar is its organizer now, and the reminders are the default ones there */
const arrived = (raw: RawEvent): RawEvent =>
  ({ ...raw, status: "confirmed", organizer: { ...raw.organizer, self: true }, reminders: { useDefault: true } });

const isOf = (id: string) => ({ raw }: Come): boolean => raw.id === id || raw.recurringEventId === id;

/** request: sends to Google. What the write did is told once it ends, also with an error: a part may be done */
export const inOneMessage = async <T>(request: Send, run: (write: Write) => Promise<T>): Promise<T> => {
  const change: EventsChanged = { goes: [], comes: [], touched: [] };
  const goes: Write["goes"] = (gone) => {
    change.goes.push({ ...gone, at: moment() });
    if ("id" in gone) change.comes = change.comes.filter((come) => !(sameCalendar(come.calendarId, gone.calendarId) && isOf(gone.id)(come)));
  };
  const send: Send = async <A>(calendarId: string, method: HttpMethod, suffix: string, query?: Record<string, string>, body?: Record<string, unknown>) => {
    if (method === "GET") return request<A>(calendarId, method, suffix, query, body);
    const began = moment();
    const id = decodeURIComponent(suffix.split("/")[1] ?? "");
    const movedTo = query?.destination && calendarRef(splitRef(calendarId).account, query.destination);
    const guests = (body as Partial<RawEvent> | undefined)?.attendees?.map(({ email }) => email) ?? [];
    const touch = () => change.touched.push({ calendarIds: movedTo ? [calendarId, movedTo] : [calendarId], ...(id ? { id } : {}), ...(guests.length ? { guests } : {}) });
    let answer: A;
    try {
      answer = await request<A>(calendarId, method, suffix, query, body);
    } catch (e) {
      // 404 proves nothing: Google gives it also for a calendar the account may not see any more
      // https://developers.google.com/workspace/calendar/api/guides/errors
      if (method === "DELETE" && deletedBefore(toAppError(e))) goes({ calendarId, id });
      // every change of an event goes through here, whoever asks for it
      if (method === "PATCH" && answerLost(toAppError(e))) noteUnanswered(calendarId, id);
      touch();
      throw e;
    }
    note(() => {
      const raw = answer as RawEvent | null | undefined;
      if (method === "DELETE") goes({ calendarId, id });
      if (raw?.id) {
        const come = movedTo ? { calendarId: movedTo, raw: arrived(raw), from: calendarId } : { calendarId, raw };
        change.comes.push({ ...come, sent: sentIn(body), began, at: moment() });
      } else touch();
    }, touch);
    return answer;
  };
  try {
    return await run({
      send,
      goes,
      split: (split) => void (change.split = split),
      leaveOut: (calendarId, series) => {
        change.comes = change.comes.filter((come) => !isOf(series)(come));
        change.touched.push({ calendarIds: [calendarId], id: series });
      },
      look: (calendarId) => {
        const began = moment();
        return (event) => void change.comes.push({ calendarId, raw: event, sent: sentIn(), began, at: moment() });
      },
      touch: (calendarId) => {
        const isNamed = change.touched.some(({ calendarIds }) => calendarIds.includes(calendarId));
        if (!isNamed) change.touched.push({ calendarIds: [calendarId] });
      },
    });
  } finally {
    if (change.goes.length || change.comes.length || change.touched.length) listeners.forEach((l) => note(() => l(change)));
  }
};

/** The last this app knows of an event it has written: as Google gave it, with when each field was sent by a request.
 *  reminders: by account, as each has its own and Google's version does not tell of them */
type Version = { account: string; at: Moment; raw: RawEvent; sent: Record<string, Moment>; reminders: Record<string, OwnReminders> };
type OwnReminders = { value: RawEvent["reminders"]; began: Moment; at: Moment };
/** events: by calendar at Google and event; gone: what was deleted, moved away or cut off */
export type Versions = { events: Record<string, Version>; gone: Gone[] };
export const NO_VERSIONS: Versions = { events: {}, gone: [] };

const versionKey = (calendarId: string, id: string): string => `${splitRef(calendarId).googleId}\u0000${id}`;

type Dated = Pick<RawEvent, "updated">;
/** Below 0: a is from before b; NaN: one of them does not tell. By `updated`, for Google the time of the last change but
 *  of the reminders (https://developers.google.com/workspace/calendar/api/v3/reference/events). That it grows with every
 *  change is not promised there: two changes may have the same one
 */
const versionOrder = (a: Dated, b?: Dated): number => Date.parse(String(a.updated)) - Date.parse(String(b?.updated));

export const isOlder = (a: Dated, b: Dated): boolean => versionOrder(a, b) < 0;

/** isTaken: whether the request set the hidden field last */
const hiddenAfter = (known: RawEvent, came: RawEvent, isTaken: (name: string) => boolean): RawEvent["extendedProperties"] =>
  Object.fromEntries((["private", "shared"] as const).map((scope) => {
    const [was, is] = [known, came].map((e): Record<string, string> => ({ ...e.extendedProperties?.[scope] }));
    return [scope, Object.fromEntries(Object.keys({ ...was, ...is }).map((key) => [key, (isTaken([HIDDEN, scope, key].join(SEP)) ? is : was)[key]]))];
  }));

/** a name with those it is under */
const withParents = (name: string): string[] => name.split(SEP).map((_, i, parts) => parts.slice(0, i + 1).join(SEP));

const REMINDERS = "reminders";

/** no answer comes this long after its request, ms: a request ends in 30 seconds, the tries of a day of a split in minutes */
const KEPT_MS = 60 * 60_000;

/** the newest state of an event in the saved answers, with the reminders of the calendar's account */
type Lookup = (calendarId: string, id: string) => RawEvent | undefined;

/** The message as it is to be put in: an answer that is late goes out of it, and one of the same version brings only
 *  what its request sent */
export const settled = (versions: Versions, change: EventsChanged, saved: Lookup, now = Date.now()): { versions: Versions; change: EventsChanged } => {
  const isKept = ({ at }: { at: Moment }) => now - at.wall < KEPT_MS;
  const events = Object.fromEntries(Object.entries(versions.events).filter(([, version]) => isKept(version)));
  const movedAway = change.comes.flatMap(({ from, raw, at }) => (from ? [{ calendarId: from, id: raw.id, at }] : []));
  const gone = [...versions.gone.filter(isKept), ...change.goes, ...movedAway];
  /** the change began before the event was gone */
  const isAway = ({ calendarId, raw, began }: Come): boolean =>
    gone.some((g) => isLater(g.at, began, now) && isGone(g, (id) => sameCalendar(id, calendarId), placedRaw(raw)));
  const settle = (come: Come): Come[] => {
    if (isAway(come)) return [];
    const { calendarId, raw, sent, began, at } = come;
    const { account } = splitRef(calendarId);
    const key = versionKey(calendarId, raw.id);
    const last = events[key];
    const inSaved = saved(calendarId, raw.id);
    const known = inSaved && !(last && isOlder(inSaved, last.raw)) ? inSaved : last?.raw;
    const order = versionOrder(raw, known);
    const isNew = !(order <= 0);
    const before = last?.sent ?? {};
    const isTaken = (field: string) =>
      withParents(field).some((name) => sent.includes(name)) && withParents(field).every((name) => !isLater(before[name], began, now));
    const taken = sent.filter(isTaken);
    const own = last?.reminders[account];
    const reminders = sent.includes(REMINDERS) && !isLater(own?.began, began, now) ? { value: raw.reminders, began, at } : own;
    const whole = known ? { ...raw, attendees: guestsAfter(raw, known.attendees), attendeesOmitted: undefined } : raw;
    const mixed = (e: RawEvent): RawEvent => ({
      ...e,
      ...Object.fromEntries(taken.filter((field) => !field.startsWith(HIDDEN)).map((field) => [field, whole[field as keyof RawEvent]])),
      // Google answers a request for a call with the link apart
      ...(taken.includes("conferenceData") ? { hangoutLink: whole.hangoutLink } : {}),
      extendedProperties: hiddenAfter(e, whole, isTaken),
    });
    const merged = isNew ? whole : order < 0 ? known as RawEvent : mixed(known as RawEvent);
    const sentAt = { ...before, ...Object.fromEntries(taken.map((field) => [field, began])) };
    // it is in its place already, but an event moved here is to be in every place of this calendar
    if (order < 0 && !sent.includes(REMINDERS) && !come.from) return [];
    events[key] = { account, at, raw: merged, sent: sentAt, reminders: { ...last?.reminders, ...(reminders ? { [account]: reminders } : {}) } };
    // the saved answers may have the event only from the other account of the calendar, whose reminders are its own
    const inAnswer = (order < 0 && inSaved?.reminders) || raw.reminders;
    // reminders set while this request was on its way may not be in its answer
    const value = reminders && isLater(reminders.at, began, now) ? reminders.value : inAnswer;
    return [{ ...come, raw: { ...merged, reminders: value } }];
  };
  const comes = change.comes.flatMap(settle);
  // one deleted in its new calendar meanwhile is not in the old one either
  const goes = [...change.goes, ...movedAway.filter(({ id }) => !comes.some(({ raw }) => raw.id === id))];
  return { versions: { events, gone }, change: { ...change, goes, comes } };
};

/** what the accounts wrote: of one signed out nothing stays */
export const versionsOf = ({ events, gone }: Versions, accounts: string[]): Versions => {
  const stays = (account: string) => accounts.includes(account);
  return {
    events: Object.fromEntries(Object.entries(events).filter(([, v]) => stays(v.account)).map(([key, v]) =>
      [key, { ...v, reminders: Object.fromEntries(Object.entries(v.reminders).filter(([of]) => stays(of))) }])),
    gone: gone.filter(({ calendarId }) => stays(splitRef(calendarId).account)),
  };
};
