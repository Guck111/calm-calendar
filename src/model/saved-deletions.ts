// The deletions that wait on the disk for the next start (src/model/undo.ts): which entries of the list may be sent
import type { EventDraft, Scope } from "@/shared/api/types";
import { logError } from "@/shared/lib/log";
import type { FromJson } from "@/shared/lib/json";

type Check = (value: unknown) => boolean;
const isText: Check = (v) => typeof v === "string" && v !== "";
const orNone = (check: Check): Check => (v) => v === undefined || check(v);
const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check);
const has = (checks: Record<string, Check>): Check => (v) =>
  typeof v === "object" && v !== null && Object.entries(checks).every(([field, check]) => check((v as Record<string, unknown>)[field]));

const isTrue: Check = (v) => v === true;
const isCopy = has({ id: isText, calendarId: isText, recurringEventId: orNone(isText), own: orNone(isTrue), readOnly: orNone(isTrue), notifiesGuests: orNone((v) => typeof v === "boolean") });
/** a number in place of a text would be read as a time of 1970, before the series, and the whole of it would go */
const isTime = has({ date: orNone(isText), dateTime: orNone(isText), timeZone: orNone(isText) });
const isDraft = has({
  id: isText, calendarId: isText, originalCalendarId: orNone(isText), movingTo: orNone(isText), recurringEventId: orNone(isText), originalStart: orNone(isTime),
  guests: orNone(listOf(has({}))), alsoIn: orNone(listOf(isCopy)), answersBack: orNone(listOf(has({}))),
});
/** What is deleted, how much of its series and who hears of it is told by these fields: an entry with one of them damaged
 *  could delete more than was chosen, or write to the wrong people */
const isDeletion = has({ draft: isDraft, scope: (v) => v === "this" || v === "following" });

type Saved = FromJson<{ draft: EventDraft; scope: Scope }>;
export const wholeDeletions = (saved: unknown): Saved[] => {
  if (!Array.isArray(saved)) return [];
  const whole = saved.filter(isDeletion) as Saved[];
  if (whole.length < saved.length) logError("a waiting deletion is damaged and is not sent");
  return whole;
};
