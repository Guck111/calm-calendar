// A deletion that waits for Google, as it lies in mine.db: what the person chose and at which addresses. An address is
// written once, at the press, and never changes. What is hidden and what may be deleted is told by the same `takes`.
import { fromOf, isFrom, type From } from "@/shared/api/changes";
import { notifyOfChange } from "@/shared/api/event-requests";
import { draftInstant } from "@/shared/api/google-events";
import { deletedCopies } from "@/shared/api/meeting-copies";
import { sameCalendar } from "@/shared/api/ref";
import type { CalendarEvent, EventDraft, Scope } from "@/shared/api/types";
import { placed } from "@/shared/api/written";
import { type Check, type Checked, either, fields, isBoolean, isNumber, isString, isText, listOf, maybe, oneOf } from "@/shared/lib/checks";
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
  /** what it was, for the person and to notice that it was moved */
  before: fields({ title: isString, from: isFromHere }),
  copies: listOf(isAddress),
});
export type Deletion = Checked<typeof isDeletion>;
type Address = Deletion["copies"][number];

/** @param id made up by the window where it was chosen: asked for twice, it is still one */
export const deletionOf = ({ draft, scope }: { draft: EventDraft; scope: Scope }, id: string): Deletion => {
  const start = draft.allDay ? draftStart(draft) : draftInstant(draft, "start");
  const from = fromOf(draft.originalStart, start, draft.timeZone, draft.allDay);
  const zone = "at" in from && draft.timeZone ? { zone: draft.timeZone } : {};
  const at = (calendarId: string, eventId: string, series: string | undefined, organizes: boolean | undefined): Address =>
    ({ calendarId, id: eventId, ...(series ? { day: { series, from, ...zone } } : {}), organizes, state: "waiting" });
  return {
    id, kind: "delete", scope, before: { title: draft.title, from },
    copies: [
      at(draft.originalCalendarId ?? draft.calendarId, draft.id as string, draft.recurringEventId, notifyOfChange(draft) !== undefined),
      ...deletedCopies(draft).map((copy) => at(copy.calendarId, copy.id, copy.recurringEventId, copy.notifiesGuests)),
    ],
  };
};

/** Whether the deletion takes the event: one that is hidden, and that no change is accepted of */
export const takes = ({ scope, copies }: Deletion, event: CalendarEvent): boolean =>
  copies.some((copy) => sameCalendar(copy.calendarId, event.calendarId) && isAt(copy, scope, event));

const isAt = ({ id, day }: Address, scope: Scope, event: CalendarEvent): boolean => {
  if (!day) return event.id === id;
  if (event.recurringEventId !== day.series) return false;
  return scope === "following" ? isFrom(day.from, placed(event)) : isSameMoment(day.from, event);
};

const isSameMoment = (from: From, { originalStart, start, timeZone, allDay }: CalendarEvent): boolean => {
  const own = fromOf(originalStart, start, timeZone, allDay);
  return "day" in from ? "day" in own && own.day === from.day : "at" in own && own.at === from.at;
};
