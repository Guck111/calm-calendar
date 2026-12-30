// The deletions that wait on the disk for the next start (src/model/undo.ts): which entries of the list may be sent, and
// the same ones as records of mine.db
import { draftFromJson } from "@/shared/api/google-events";
import type { EventDraft, Scope } from "@/shared/api/types";
import { logError } from "@/shared/lib/log";
import type { FromJson } from "@/shared/lib/json";
import { type Deletion, deletionOf } from "./deletion";
import { validDate } from "./event-draft";

type Check = (value: unknown) => boolean;
const isText: Check = (v) => typeof v === "string" && v !== "";
const orNone = (check: Check): Check => (v) => v === undefined || check(v);
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const has = (checks: Record<string, Check>): Check => (v) =>
  typeof v === "object" && v !== null && Object.entries(checks).every(([field, check]) => check((v as Record<string, unknown>)[field]));

const isTrue: Check = (v) => v === true;
const isCopy = has({ id: isText, calendarId: isText, recurringEventId: orNone(isText), own: orNone(isTrue), readOnly: orNone(isTrue), notifiesGuests: orNone((v) => typeof v === "boolean") });
const isString: Check = (v) => typeof v === "string";
const isDay: Check = (v) => typeof v === "string" && validDate(v);
/** a damaged time may be read as one before the series, and the whole of it would go: "1" is in 2001, the day 00 in the month before */
const isMoment: Check = (v) => typeof v === "string" && v[10] === "T" && validDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v));
const isTime = has({ date: orNone(isDay), dateTime: orNone(isMoment), timeZone: orNone(isText) });
const isGuestList = listOf(has({}));
/** with any of these the whole series goes */
const isAnswer = has({ id: isText, guests: isGuestList, series: isGuestList });
const isDraft = has({
  id: isText, calendarId: isText, originalCalendarId: orNone(isText), movingTo: orNone(isText), recurringEventId: orNone(isText), originalStart: orNone(isTime),
  startDate: isString, startTime: isString, timeZone: orNone(isString), originalRecurrence: orNone(listOf(isString)),
  originalTimes: orNone(has({ zone: isText, start: isMoment, end: isMoment })),
  guests: orNone(isGuestList), alsoIn: orNone(listOf(isCopy)), answersBack: orNone(listOf(isAnswer)),
});
/** What is deleted, how much of its series and who hears of it is told by these fields: an entry with one of them damaged
 *  could delete more than was chosen, or write to the wrong people */
const isDeletion = has({ draft: isDraft, scope: (v) => v === "this" || v === "following" });

type Saved = FromJson<{ draft: EventDraft; scope: Scope }>;
const wholeDeletions = (saved: unknown): Saved[] => {
  if (!Array.isArray(saved)) return [];
  const whole = saved.filter(isDeletion) as Saved[];
  if (whole.length < saved.length) logError("a waiting deletion is damaged and is not sent");
  return whole;
};

const hashOf = async (text: string): Promise<string> =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
/** The id is made of the entry: read again after a crash, it is still one deletion. Short, as mine.db takes no long ones */
export const deletionsBefore = async (saved: unknown): Promise<Deletion[]> =>
  (await Promise.all(wholeDeletions(saved).map(async ({ draft, scope }) => {
    try {
      return [deletionOf({ draft: { ...draftFromJson(draft), title: isString(draft.title) ? draft.title : "" }, scope }, await hashOf(JSON.stringify([draft.originalCalendarId ?? draft.calendarId, draft.id, scope])))];
    } catch {
      // one that no record can be made of costs only itself, not the reading of the others
      logError("a waiting deletion is damaged and is not sent");
      return [];
    }
  }))).flat();
