// A save repeated after a lost answer: what Google already has is not sent again.
import { knownZone } from "./event-time";
import { type FullEvent, sameTime } from "./google-events";
import { addressOf } from "./guest-lists";
import { sameLines } from "./series/plan";
import { excludedTimes, withoutExcluded } from "@/shared/lib/rrule";
import { sameZone } from "@/shared/lib/tz";
import type { Attendee, EventTime } from "./types";

/** the guests sent to a series take its answers, so the same addresses, each optional or not, are the same guests */
const sameGuests = (sent: Attendee[], now: Attendee[]): boolean => {
  // an address pasted twice is one guest
  const [asked, known] = [sent, now].map((guests) => new Map(guests.map((a) => [addressOf(a), Boolean(a.optional)])));
  return asked.size === known.size && [...asked].every(([address, optional]) => known.get(address) === optional);
};

/** The same recurrence but for the days taken out. Google keeps its lines, the parts of a line and the values of a part in
 *  its own order */
export const sameRule = (sent: string[], now: string[]): boolean => {
  const values = (part: string) => part.split(/[=,]/).sort().join();
  const parts = (lines: string[]) => withoutExcluded(lines).map((line) => line.split(/[:;]/).map(values).sort().join()).sort();
  return sameLines(parts(sent), parts(now));
};

/** the days taken out are compared by their time, however it is written */
const sameRecurrence = (sent: string[], now: string[], zone?: string): boolean => {
  const excluded = (lines: string[]) => [...new Set(excludedTimes(lines, zone).map((day) => Object.values(day).join()))].sort();
  return sameRule(sent, now) && sameLines(excluded(sent), excluded(now));
};

/** Google leaves out what is empty, adds fields of its own and keeps a list, of reminders or files, in its own order */
const holds = (now: unknown, sent: unknown): boolean => {
  if (!sent || typeof sent !== "object") return (now || null) === (sent || null);
  if (Array.isArray(sent)) {
    const list = (now ?? []) as unknown[];
    return list.length === sent.length && sent.every((v) => list.some((kept) => holds(kept, v)));
  }
  return Object.entries(sent).every(([k, v]) => holds((now as Record<string, unknown> | undefined)?.[k], v));
};

/** Google may give the other name of a zone */
const inZoneOf = (sent: EventTime, now?: EventTime): EventTime | undefined =>
  knownZone(now?.timeZone) && sent.timeZone && sameZone(sent.timeZone, now?.timeZone as string) ? { ...now, timeZone: sent.timeZone } : now;

/** https://developers.google.com/workspace/calendar/api/v3/reference/events (conferenceData.createRequest.status) */
const isCallFailed = (call: unknown): boolean =>
  (call as { createRequest?: { status?: { statusCode?: string } } }).createRequest?.status?.statusCode === "failure";

export const isSameTime = (sent: EventTime, now?: EventTime): boolean => sameTime(sent, inZoneOf(sent, now));

/** a field the series or the day already has, as after a change Google applied while its answer was lost, is not sent
 *  again. Only for a repeated save: on a first one the opened day may differ from the series in that field. Start
 *  and end go together; a video meeting is asked for by a new id every time, so any Google has is the one */
export const notInGoogle = <T extends Record<string, unknown>>(event: FullEvent, patch: T): Partial<T> => {
  const { start, end } = patch as unknown as { start: EventTime; end: EventTime };
  const has = (k: string, v: unknown): boolean => {
    // to be cleared
    if (!v) return holds(event[k], v);
    if (k === "attendees") return sameGuests(v as Attendee[], event.attendees ?? []);
    if (k === "recurrence") return sameRecurrence(v as string[], event.recurrence ?? [], event.start?.timeZone);
    if (k === "start" || k === "end") return isSameTime(start, event.start) && isSameTime(end, event.end);
    // one Google could not make is asked for again
    if (k === "conferenceData") return Boolean(event.conferenceData) && !isCallFailed(event.conferenceData);
    // left out: those of the calendar
    if (k === "reminders") return holds(event.reminders ?? { useDefault: true }, v);
    return holds(event[k], v);
  };
  return Object.fromEntries(Object.entries(patch).filter(([k, v]) => !has(k, v))) as Partial<T>;
};
