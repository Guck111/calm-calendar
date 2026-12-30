// A deletion that waits for Google, as it lies in mine.db: what the person chose and at which addresses. An address is
// written once, at the press, and never changes. What is hidden and what may be deleted is told by the same `takes`.
import { fromOf, isFrom, type From } from "@/shared/api/changes";
import { notifyOfChange } from "@/shared/api/event-requests";
import { draftInstant } from "@/shared/api/google-events";
import type { Other, Sent } from "@/shared/api/deletion-send";
import { deletedCopies } from "@/shared/api/meeting-copies";
import { sameCalendar } from "@/shared/api/ref";
import type { AppError, CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { type Check, type Checked, either, fields, isBoolean, isNumber, isString, isText, listOf, maybe, oneOf } from "@/shared/lib/checks";
import { addDays, fromDateKey } from "@/shared/lib/date";
import { draftStart, validDate } from "./event-draft";

const isDay: Check<string> = (v): v is string => isText(v) && validDate(v);
/** far numbers make no date */
const isMoment: Check<number> = (v): v is number => isNumber(v) && isNumber(new Date(v).getTime());
const isFromHere: Check<From> = either(fields({ day: isDay }), fields({ at: isMoment }));

const isAddress = fields({
  calendarId: isText,
  id: isText,
  /** of a day: its series and planned moment tell which one it is, as a series moved to another time gives its days new ids.
   *  zone: by which clock to tell its date once the series is all-day and has none */
  day: maybe(fields({ series: isText, from: isFromHere, zone: maybe(isText) })),
  /** whether the account organizes the meeting; not there when only Google can tell */
  organizes: maybe(isBoolean),
  state: oneOf("waiting", "needs_you", "done"),
});

export const isDeletion = fields({
  id: isText,
  kind: oneOf("delete"),
  scope: oneOf("this", "following"),
  /** what it was and when, wherever its day is planned: for the person, and to notice that it was moved */
  before: fields({ title: isString, from: isFromHere, /** its end, ms */ until: maybe(isMoment) }),
  copies: listOf(isAddress),
});
export type Deletion = Checked<typeof isDeletion>;
type Address = Deletion["copies"][number];

/** @param id made up by the window where it was chosen: asked for twice, it is still one */
export const deletionOf = ({ draft, scope }: { draft: EventDraft; scope: Scope }, id: string): Deletion => {
  // as it was on the screen, not as it is typed in the form
  const start = draft.allDay ? draftStart(draft) : (draft.originalTimes?.start ?? draftInstant(draft, "start"));
  const from = fromOf(draft.originalStart, start, draft.timeZone, draft.allDay);
  const until = Number(draft.allDay ? addDays(fromDateKey(draft.endDate), 1) : (draft.originalTimes?.end ?? draftInstant(draft, "end")));
  // without its moment a day is told by its id alone: it can go, but not the later ones with it
  const isReadable = draft.originalStart !== undefined && isFromHere(from);
  const zone = "at" in from && draft.timeZone ? { zone: draft.timeZone } : {};
  const at = (calendarId: string, eventId: string, series: string | undefined, organizes: boolean | undefined): Address =>
    ({ calendarId, id: eventId, ...(series && isReadable ? { day: { series, from, ...zone } } : {}), organizes, state: "waiting" });
  return {
    id, kind: "delete", scope, before: { title: draft.title, from: fromOf(undefined, start, undefined, draft.allDay), ...(isMoment(until) ? { until } : {}) },
    copies: [
      at(draft.originalCalendarId ?? draft.calendarId, draft.id as string, draft.recurringEventId, notifyOfChange(draft) !== undefined),
      ...deletedCopies(draft).map((copy) => at(copy.calendarId, copy.id, copy.recurringEventId, copy.notifiesGuests)),
    ],
  };
};

/** what tells which event it is, on the screen or in a form */
export type Placed = Pick<CalendarEvent, "id" | "calendarId" | "recurringEventId" | "originalStart" | "start" | "timeZone" | "allDay">;
/** Whether the deletion takes the event: one that is hidden, and that no change is accepted of. What is deleted already and
 *  came back, as an invitation accepted again, is seen: the deletion does not go there any more */
export const takes = ({ scope, copies }: Deletion, event: Placed): boolean =>
  copies.some((copy) => copy.state !== "done" && sameCalendar(copy.calendarId, event.calendarId) && isAt(copy, scope, event));

const isAt = ({ id, day }: Address, scope: Scope, event: Placed): boolean => {
  if (!day) return event.id === id;
  if (event.recurringEventId !== day.series) return false;
  return scope === "following" ? isFrom(day.from, { id: event.id, planned: event.originalStart, start: event.start, allDay: event.allDay, zone: event.timeZone }) : isSameMoment(day.from, event);
};

const isSameMoment = (from: From, { originalStart, start, timeZone, allDay }: Placed): boolean => {
  const own = fromOf(originalStart, start, timeZone, allDay);
  return "day" in from ? "day" in own && own.day === from.day : "at" in own && own.at === from.at;
};

/** left: it still hides what it takes; without it the deletion is over. other, refused: why, for the person */
export type After = { left?: Deletion; other?: Other; refused?: AppError };
/** Deleted anywhere and waiting nowhere, it is over: a copy that was refused is seen again. Refused everywhere, it stays
 *  hidden and goes no more */
export const afterSending = (deletion: Deletion, { ends, done, refused, waits }: Sent): After => {
  if (ends) return ends;
  const stateNow = (copy: Address): Address["state"] => {
    if (copy.state !== "waiting") return copy.state;
    if (done.includes(copy)) return "done";
    // not sent because the organizer's was refused: it is not to go without it later either
    return waits.includes(copy) ? "waiting" : "needs_you";
  };
  const [first, ...others] = deletion.copies.map((copy) => ({ ...copy, state: stateNow(copy) }));
  const copies: Deletion["copies"] = [first, ...others];
  const isOver = copies.some(({ state }) => state === "done") && !copies.some(({ state }) => state === "waiting");
  return { ...(isOver ? {} : { left: { ...deletion, copies } }), ...(refused.length ? { refused: refused[0].error } : {}) };
};
