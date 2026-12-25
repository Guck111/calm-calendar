// The organizer's copy of a meeting, in another account of the person, when it is not the one on screen: its calendar is
// hidden in the app, or did not answer. Google passes a change on to the guests only from there.
// https://developers.google.com/workspace/calendar/api/concepts/inviting-attendees-to-events
import type { Write } from "./changes";
import { eventsPath, getEvent, notifyOfChange, one, saveQuery } from "./event-requests";
import { changedFields, eventBody, type FullEvent, instant, toCalendarEvent } from "./google-events";
import { ownCalendarOf } from "./own-calendars";
import { fetchAllPages, readFresh } from "./pages";
import { splitRef } from "./ref";
import { notInGoogle } from "./repeated-save";
import { recurrenceEdited } from "./series/plan";
import { calendarOf, occurrenceAt, onDayNow } from "./series/read";
import type { CalendarEvent, EventDraft } from "./types";

type Body = Record<string, unknown>;

/** what Google keeps for each account apart */
const OF_EACH_COPY = ["colorId", "extendedProperties", "reminders"];
/** made once, by the organizer: a call asked for in both copies would be two calls */
const OF_ORGANIZER = ["conferenceData", "recurrence"];

const without = (body: Body, fields: string[]): Body => Object.fromEntries(Object.entries(body).filter(([k]) => !fields.includes(k)));

/** the fields of a change that every guest is to see */
const sharedFields = (body: Body): Body => without(body, OF_EACH_COPY);

const changesOwn = (body: Body): boolean => OF_EACH_COPY.some((field) => field in body);
/** the save changes what each account has for itself: Google does not bring that from the organizer */
export const changesOwnFields = (draft: EventDraft): boolean => changesOwn(changedFields(eventBody(draft), draft.baseline));

/** the save changes what the guests see, or finishes an earlier one that did */
export const changesShared = (draft: EventDraft): boolean =>
  Boolean(draft.answersBack ?? draft.creation) || recurrenceEdited(draft) ||
  Object.keys(sharedFields(changedFields(eventBody(draft), draft.baseline))).length > 0;

/** draft: the one on screen, with the calendar and the series of the organizer's copy. event: that copy, undefined when the organizer's series has that day
 *  no more; it may be in the new series this app has made of it */
export type OrganizersCopy = { draft: EventDraft; event?: FullEvent };

/** undefined: someone else organizes the meeting, or the organizer has it no more. An organizer's calendar that does not
 *  answer throws: nothing has been changed yet, and a change in one copy alone would split the meeting in two */
export const organizersCopy = async (draft: EventDraft): Promise<OrganizersCopy | undefined> => {
  const calendarId = draft.organizedBy && ownCalendarOf(draft.organizedBy.email);
  if (!calendarId) return undefined;
  const { account, googleId } = splitRef(calendarId);
  if (account === splitRef(calendarOf(draft)).account) return undefined;
  const { iCalUID } = draft.organizedBy as NonNullable<EventDraft["organizedBy"]>;
  const kept = await fetchAllPages<FullEvent>(account, eventsPath(googleId), { iCalUID }, readFresh);
  const inCalendar = (event: FullEvent | undefined, recurringEventId?: string): OrganizersCopy =>
    ({ draft: { ...draft, calendarId, originalCalendarId: calendarId, movingTo: undefined, recurringEventId }, event });
  const whole = kept.find((e) => !e.recurringEventId && e.organizer?.self);
  if (!whole) return undefined;
  if (!draft.recurringEventId) {
    const invitedTo = kept.find((e) => e.id === draft.id) ?? whole;
    return invitedTo.recurrence ? undefined : inCalendar(invitedTo, invitedTo.recurringEventId);
  }
  if (!whole.recurrence) return undefined;
  const planned = instant(draft.answersBack ? whole.start : draft.originalStart) as Date;
  // a day moved far from its place is not found by the time. Google gives the cancelled ones here too
  const changed = kept.find((e) => Number(instant(e.originalStartTime)) === planned.getTime());
  const day = changed ?? (await occurrenceAt(calendarId, whole.id, planned));
  return inCalendar(day?.status === "cancelled" ? undefined : day, whole.id);
};

/** The draft of the copy on screen as one of the organizer's copy: without what each account has for itself. guests: a list
 *  nobody has changed, whoever is in it, tells that the meeting is one's own and its guests get emails */
const asOrganizer = (draft: EventDraft): EventDraft => ({
  ...draft,
  guests: [],
  ...(draft.baseline ? { baseline: { ...draft.baseline, attendees: "[]" } } : {}),
  organizedBy: undefined,
  alsoIn: undefined,
  colorId: undefined,
  travelMinutes: undefined,
  remindInQuiet: undefined,
  reminders: undefined,
});

/** isMoved: this app has split the organizer's series, and the day on screen is still of the series before that: Google will
 *  take it away */
type OrganizersDay = { draft: EventDraft; event: FullEvent; isMoved: boolean };

/** undefined: the organizer has not got that day */
export const onOrganizersDay = <T>(write: Write, { draft, event }: OrganizersCopy, change: (day: OrganizersDay) => Promise<T>): Promise<T | undefined> =>
  onDayNow(write, draft, async (now) => {
    const isMoved = now.id !== draft.id;
    const there = isMoved ? await getEvent(now.calendarId, now.id as string) : event;
    return there && change({ draft: asOrganizer(now), event: there, isMoved });
  });

/** left: what is to be changed in the copy on screen, if anything. comes: Google brings all of that from the organizer anyway.
 *  before: the organizer's day as it was, when the one on screen is of the series before its split */
type AfterOrganizer = { left?: Body; comes?: boolean; before?: CalendarEvent };

/** A change of the copy on screen that comes from the organizer anyway is written only to be seen sooner: the meeting has been
 *  changed and its guests told, so a failure here is none of the change */
export const unlessItComes = async (comes: boolean | undefined, write: Promise<unknown>): Promise<void> => {
  await write.catch((e: unknown) => {
    if (!comes) throw e;
  });
};

/** The organizer's copy first, its guests get the emails. What is left goes to the copy on screen, the new time too: that
 *  copy is right at once, whenever Google passes the change on */
export const changeOrganizersCopy = async (write: Write, shown: EventDraft, changed: Body, found?: OrganizersCopy): Promise<AfterOrganizer> => {
  const shared = sharedFields(changed);
  const copy = Object.keys(shared).length ? (found ?? (await organizersCopy(shown))) : undefined;
  const taken = copy && (await onOrganizersDay(write, copy, async ({ draft, event, isMoved }) => {
    const patch = notInGoogle(event, shared);
    if (Object.keys(patch).length) await write.send(draft.calendarId, "PATCH", one(event.id), saveQuery(draft, notifyOfChange(draft)), patch);
    write.touch(calendarOf(shown));
    if (isMoved) return { before: toCalendarEvent(draft.calendarId, event) ?? undefined };
    const left = without(changed, OF_ORGANIZER);
    return Object.keys(left).length ? { left, comes: !changesOwn(changed) } : {};
  }));
  return taken ?? { left: changed };
};
