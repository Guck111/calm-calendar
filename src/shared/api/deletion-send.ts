// Sends a deletion that waited to Google. What stands at its addresses now decides, the organizer's first: not read, it
// waits; empty, it is done; another event, the whole deletion ends; the same one, it goes.
import { fromOf, inOneMessage, type From, type Write } from "./changes";
import { toAppError, triedAgainLater } from "./bridge";
import { api, deletedBefore, getEvent, one } from "./event-requests";
import { eventTimes, knownZone } from "./event-time";
import { type FullEvent, instant, organizesIt, type RawEvent } from "./google-events";
import type { Page } from "./pages";
import { splitRef } from "./ref";
import { noOccurrenceFrom, sameLines, trimBefore } from "./series/plan";
import { lastFromGoogle } from "./series/read";
import type { AppError, EventTime, Scope } from "./types";
import { afterEarlierWrites } from "./write-queue";
import { t } from "@/shared/i18n";
import { addDays, toDateKey } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { rdateInstants } from "@/shared/lib/rrule";
import { wallClock } from "@/shared/lib/tz";

/** day: of a series, zone: of its time at the press; organizes: not there when only Google can tell */
export type Address = { calendarId: string; id: string; day?: { series: string; from: From; zone?: string }; organizes?: boolean };
/** Why it is another event. to: where the series has its day of that date now */
type Other = { why: "series" | "single" | "changed" | "calendar" } | { why: "moved"; to: EventTime };
/** not found: empty too, but it may be the account that has lost its access */
type Stands = "empty" | "not found" | { other: Other } | { remove: (write: Write) => Promise<unknown> };
type IsListed = (calendarId: string) => boolean;
/** until: when the event was to end, as the person saw it, ms */
type How = {
  scope: Scope;
  until?: number;
  isListed: IsListed;
  /** start: where the event stood when Google deleted it; not told of a series that was cut */
  onDeleted?: (start: EventTime | undefined) => void;
};

/** 404 alone does not tell a deleted event from a calendar the account may not see any more */
const unlessGone = (calendarId: string, isListed: IsListed) => (e: unknown): undefined => {
  const error = toAppError(e);
  if (!deletedBefore(error) && !(error.status === 404 && isListed(calendarId))) throw error;
};

/** an answer that says nothing is not "nothing is there": the deletion waits */
const notTold = (): AppError => {
  logError("Google did not tell what the event to delete is");
  // Stryker disable next-line ObjectLiteral,StringLiteral: what is known of it is only that it is tried again
  return { kind: "other", internal: true, message: t.errors.network };
};

const read = async (calendarId: string, id: string, isListed: IsListed): Promise<FullEvent | undefined> => {
  const event = await getEvent(calendarId, id).catch(unlessGone(calendarId, isListed));
  if (event !== undefined && !event.id) throw notTold();
  return event;
};
/** What Google gives in a calendar an event was moved from: seen live, not promised in its documentation. A deleted one
 *  keeps its title and time. Without this mark the deletion ends without a word, and nothing is deleted either */
const isMovedAway = (event: FullEvent): boolean => event.summary === undefined && Date.parse(String(event.start?.dateTime)) === Date.UTC(2000, 0, 1);
const goneOf = (event: FullEvent | undefined): Stands => {
  // Stryker disable next-line StringLiteral: any word but "empty"
  if (!event) return "not found";
  return isMovedAway(event) ? { other: { why: "calendar" } } : "empty";
};
const isAlive = (event: FullEvent | undefined): event is FullEvent => event !== undefined && event.status !== "cancelled";

/** by the clock of the series, not of the computer */
const dateOf = (from: From, zone: string): string => ("day" in from ? from.day : toDateKey(wallClock(new Date(from.at), zone)));

const isSeries = (event: FullEvent): boolean => (event.recurrence?.length ?? 0) > 0;
const emailsOf = ({ organizes }: Address, event: FullEvent) => ((organizes ?? organizesIt(event)) ? { sendUpdates: "all" } : undefined);
/** nobody is written to about a meeting that is over, for the person when they deleted it and in Google now */
// Stryker disable next-line EqualityOperator: one millisecond of all
const isOver = (event: FullEvent, until = Infinity): boolean => Math.max(until, eventTimes(event)?.end.getTime() ?? Infinity) < Date.now();
const wholeOf = (address: Address, event: FullEvent, { until, onDeleted }: How): Stands => ({
  remove: ({ send }) =>
    send(address.calendarId, "DELETE", one(event.id), isOver(event, until) ? undefined : emailsOf(address, event)).then(() => onDeleted?.(event.start)),
});

const standsAt = async (address: Address, asked: How): Promise<Stands> => {
  const { calendarId, id, day } = address;
  if (day) return dayStandsAt(address, day, asked);
  const event = await read(calendarId, id, asked.isListed);
  if (!isAlive(event)) return goneOf(event);
  return isSeries(event) ? { other: { why: "series" } } : wholeOf(address, event, asked);
};

const dayStandsAt = async (address: Address, { series: id, from, zone: before }: NonNullable<Address["day"]>, asked: How): Promise<Stands> => {
  const { calendarId } = address;
  const { scope, isListed } = asked;
  const series = await read(calendarId, id, isListed);
  if (isAlive(series) && !isSeries(series)) return { other: { why: "single" } };
  const chosen = await read(calendarId, address.id, isListed);
  // the id of a day is made of its moment. A cancelled day names its series too, but not once the series goes at another time
  const isThere = chosen?.recurringEventId === id;
  // the account may be invited to this day alone and not see the series
  if (isThere && isAlive(chosen) && (scope === "this" || !isAlive(series))) return wholeOf(address, chosen, asked);
  if (!isAlive(series)) return goneOf(series);
  const zone = knownZone(series.start?.timeZone) ?? knownZone(before) ?? "UTC";
  if (isThere) return scope === "this" ? "empty" : cutAt(calendarId, series, from, zone, emailsOf(address, series));
  const to = await sameDate(calendarId, series, from, zone, scope);
  return to ? { other: { why: "moved", to } } : "empty";
};

/** The day the series has on the date now, for "this and following" any from it on: something is left, but not what was
 *  deleted */
const sameDate = async (calendarId: string, series: FullEvent, from: From, zone: string, scope: Scope): Promise<EventTime | undefined> => {
  const near = "day" in from ? new Date(`${from.day}T00:00:00Z`) : new Date(from.at);
  const page = await api<Page<RawEvent>>(calendarId, "GET", `${one(series.id)}/instances`, {
    timeMin: addDays(near, -2).toISOString(), ...(scope === "this" ? { timeMax: addDays(near, 3).toISOString() } : {}),
  });
  const date = dateOf(from, zone);
  const isLeft = (day: RawEvent) => {
    const own = dateOf(fromOf(day.originalStartTime, new Date(NaN)), zone);
    return scope === "this" ? own === date : own >= date;
  };
  if (!page.items) throw notTold();
  return page.items.find(isLeft)?.originalStartTime;
};

const cutAt = async (calendarId: string, series: FullEvent, from: From, zone: string, emails: Record<string, string> | undefined): Promise<Stands> => {
  const at = instant("day" in from ? { date: from.day } : { dateTime: new Date(from.at).toISOString() }, zone) as Date;
  const first = instant(series.start, zone);
  // where it would be cut cannot be told
  if (!first || Number.isNaN(first.getTime())) return { other: { why: "changed" } };
  const lines = series.recurrence as string[];
  const isFirst = at <= first && !rdateInstants(lines, zone).some((added) => added < at);
  if (isFirst) return { remove: ({ send }) => send(calendarId, "DELETE", one(series.id), emails) };
  const last = await lastFromGoogle(calendarId, series, zone);
  const recurrence = at > first ? trimBefore(series, at, zone, last) : lines;
  if (sameLines(recurrence, lines)) return noOccurrenceFrom(series, at, zone, last) ? "empty" : { other: { why: "changed" } };
  return {
    remove: async ({ send, goes }) => {
      await send(calendarId, "PATCH", one(series.id), emails, { recurrence });
      goes({ calendarId, series: series.id, from });
    },
  };
};

/** ends: for all addresses; it is over, with the reason or without a word. waits: these addresses, to be tried again */
export type Sent = { ends?: { other?: Other }; done: Address[]; refused: { address: Address; error: AppError }[]; waits: Address[]; };
type Asked = How & {
  copies: Address[];
  /** the account is in the app and signed in */
  isReached: (account: string) => boolean;
  /** asked right before each request: the person may have taken the deletion back */
  isWanted: () => boolean | Promise<boolean>;
  /** why an address waits, or was refused */
  onFailure?: (error: AppError) => void;
};

/** Behind the earlier writes of all its events. The copies of a meeting often have one id: each is entered once and always
 *  in one order, or a deletion would wait for itself */
const afterEarlierWritesOfAll = <T>(copies: Address[], write: () => Promise<T>): Promise<T> =>
  [...new Set(copies.map(({ id, day }) => day?.series ?? id))].sort().reduceRight((next, id) => () => afterEarlierWrites(id, next), write)();

export const sendDeletion = (asked: Asked): Promise<Sent> =>
  afterEarlierWritesOfAll(asked.copies, () => inOneMessage(api, (write) => sendNow(write, asked)));

/** With no request that would tell it, an event that is gone would come back on the screen once its deletion has ended */
const tellOf = ({ calendarId, id, day }: Address, stands: Stands, scope: Scope, write: Write): void => {
  if (stands === "empty") write.goes({ calendarId, ...(day && scope === "following" ? { series: day.series, from: day.from } : { id }) });
  if (typeof stands === "string" || "other" in stands) write.touch(calendarId);
};

const sendNow = async (write: Write, { copies, scope, until, isListed, isReached, isWanted, onFailure, onDeleted }: Asked): Promise<Sent> => {
  const sent: Sent = { done: [], refused: [], waits: [] };
  const isOrganizer = ({ organizes }: Address) => organizes === true;
  const inOrder = [...copies].sort((a, b) => Number(isOrganizer(b)) - Number(isOrganizer(a)));
  const failed = (address: Address, e: unknown): void => {
    const error = toAppError(e);
    onFailure?.(error);
    if (triedAgainLater(error)) sent.waits.push(address);
    else sent.refused.push({ address, error });
  };

  const found = new Map<Address, Stands>();
  for (const address of inOrder) {
    if (!isReached(splitRef(address.calendarId).account)) sent.waits.push(address);
    else {
      try {
        found.set(address, await standsAt(address, { scope, until, isListed, onDeleted }));
      } catch (e) {
        failed(address, e);
      }
    }
    if (isOrganizer(address) && !found.has(address)) return { ...sent, waits: sent.refused.length > 0 ? [] : copies };
  }
  for (const [address, stands] of found) tellOf(address, stands, scope, write);
  const same = new Map<Address, Exclude<Stands, { other: Other }>>();
  for (const [address, stands] of found) {
    if (typeof stands !== "string" && "other" in stands) return { ...sent, ends: { other: stands.other } };
    same.set(address, stands);
  }
  for (const [address, stands] of same) {
    if (!(await isWanted())) return sent;
    try {
      let isGone = typeof stands === "string";
      if (typeof stands !== "string") await stands.remove(write).catch((e: unknown) => {
        unlessGone(address.calendarId, isListed)(e);
        isGone = true;
      });
      if (isGone && isOrganizer(address)) return { ...sent, ends: {} };
      sent.done.push(address);
    } catch (e) {
      failed(address, e);
      if (isOrganizer(address)) return { ...sent, waits: sent.refused.length > 0 ? [] : copies };
    }
  }
  return sent;
};
