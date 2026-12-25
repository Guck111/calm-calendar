// Saves an event: from the form, and by a quick change without it.
import { t } from "@/shared/i18n";
import { toAppError } from "./bridge";
import { inOneMessage, type Write } from "./changes";
import { answerLost, removeCreated, type Send, withProgress } from "./create-once";
import { createFromDraft } from "./event-create";
import { api, currentCalendar, getEvent, notify, notifyOfChange, one, saveQuery } from "./event-requests";
import { changedFields, draftToBody, eventBody, toCalendarEvent } from "./google-events";
import { guestsNowIn, keptInGoogle } from "./guest-lists";
import { type CopyNotMarked, markCopies } from "./meeting-copies";
import { splitRef } from "./ref";
import { changeOrganizersCopy, changesOwnFields, changesShared, onOrganizersDay, type OrganizersCopy, organizersCopy, unlessItComes } from "./organizer-copy";
import { notInGoogle } from "./repeated-save";
import { recurrenceEdited } from "./series/plan";
import { calendarOf, onDayNow, openedDayNow } from "./series/read";
import { giveAnswersBack, saveFollowing } from "./series/save";
import type { CalendarEvent, EventDraft, Scope } from "./types";
import { afterEarlierWritesOf, asWrite, noteMove } from "./write-queue";

/** Fields of the request body that a form field writes */
const BODY_FIELDS: Partial<Record<keyof EventDraft, string[]>> = {
  title: ["summary"],
  location: ["location"],
  description: ["description"],
  allDay: ["start", "end"],
  startDate: ["start", "end"],
  startTime: ["start", "end"],
  endDate: ["start", "end"],
  endTime: ["start", "end"],
  timeZone: ["start", "end"],
  endTimeZone: ["start", "end"],
  travelMinutes: ["extendedProperties"],
  remindInQuiet: ["extendedProperties"],
  guests: ["attendees"],
  attachments: ["attachments"],
  colorId: ["colorId"],
  addMeet: ["conferenceData"],
};

/** Quick change of an existing event without the form (drag, Ctrl+K): only the changed fields go to Google.
 *  Two quick changes in a row each carry a copy of the event from before the other one; a full body would put
 *  the other change back (a new color, then a drag that sends the old color) */
export const patchEvent = async (draft: EventDraft & { id: string }, changed: (keyof EventDraft)[]): Promise<void> => {
  await patchDay(draft, changed);
};

/** before: what is to be known of the event before the change, in the calendar and under the id it has now */
const patchDay = (
  draft: EventDraft & { id: string }, changed: (keyof EventDraft)[], before?: (calendarId: string, id: string) => Promise<CalendarEvent | undefined>,
): Promise<CalendarEvent | undefined> => {
  const full: Record<string, unknown> = draftToBody(draft);
  // Stryker disable next-line ArrayDeclaration: no field of the request has the name Stryker puts in
  const keys = new Set(changed.flatMap((k) => BODY_FIELDS[k] ?? []));
  const body = Object.fromEntries(Object.entries(full).filter(([k]) => keys.has(k)));
  return afterEarlierWritesOf(draft, () =>
    inOneMessage(api, (write) =>
      onDayNow(write, draft, async (day) => {
        const calendarId = await currentCalendar(day);
        const known = await before?.(calendarId, day.id);
        const { left, comes, before: organizers } = await changeOrganizersCopy(write, day, body);
        if (left) await unlessItComes(comes, write.send(calendarId, "PATCH", one(day.id), saveQuery(draft, notifyOfChange(draft)), left));
        return organizers ?? known;
      })));
};

/** A move without the form: only start and end.
 *  @returns the event as it was before, when it is not the one on screen but its day in a new series: "Undo" goes by it */
export const moveEvent = (draft: EventDraft & { id: string }): Promise<CalendarEvent | undefined> =>
  patchDay(draft, ["startDate"], async (calendarId, id) =>
    id === draft.id ? undefined : (toCalendarEvent(calendarId, await getEvent(calendarId, id)) ?? undefined));

export type SaveOutcome = { newSeries?: true; notMarked?: CopyNotMarked[] };

// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEvent = async (draft: EventDraft, scope: Scope = "this"): Promise<void> => {
  await inOneMessage(api, (write) => saveAndTell(write, draft, scope));
};

/** a save that failed after Google was only asked found something else there than on screen */
const saveAndTell = (write: Write, draft: EventDraft, scope: Scope): Promise<boolean> =>
  (draft.id ? afterEarlierWritesOf(draft, () => onDayNow(write, draft, (now) => saveShown(write, now, scope))) : asWrite(() => saveShown(write, draft, scope))).catch((e: unknown) => {
    write.touch(draft.originalCalendarId ?? draft.calendarId);
    throw e;
  });

/** The form's save: the event, then its changed mark goes to the other copies of the meeting. A copy that could not be
 *  marked does not undo the save: it is returned, not thrown. A new series started by "This and following" is
 *  no longer the meeting of the other copies, so they are left alone */
// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEditedEvent = (draft: EventDraft, scope: Scope = "this"): Promise<SaveOutcome | undefined> =>
  inOneMessage(api, async (write) => {
    if (await saveAndTell(write, draft, scope)) return { newSeries: true };
    const notMarked = await markCopies(write.send, draft, scope);
    return notMarked && { notMarked };
  });

/** no other calendar was chosen in this form: an event an earlier save moved stays where that put it */
const staysPut = (draft: EventDraft): boolean => !draft.movingTo && draft.calendarId === calendarOf(draft);

/** moves the event to the calendar chosen in the form
 *  @returns the calendar it is in then */
const inChosenCalendar = async (send: Send, draft: EventDraft): Promise<string> => {
  const id = draft.id as string;
  let calendarId = await currentCalendar(draft);
  if (calendarId !== draft.calendarId && !staysPut(draft)) {
    const from = splitRef(calendarId);
    const to = splitRef(draft.calendarId);
    // Google moves an event only between calendars of one account; the form doesn't offer others
    if (from.account !== to.account) throw { kind: "other", message: t.errors.otherAccount };
    const originalCalendarId = calendarId;
    await send(calendarId, "POST", `${one(id)}/move`, { destination: to.googleId }).catch((e: unknown) => {
      const mayBeMoved = answerLost(toAppError(e));
      if (mayBeMoved) noteMove(originalCalendarId, id, draft.calendarId);
      throw withProgress(e, { originalCalendarId, movingTo: mayBeMoved ? draft.calendarId : undefined });
    });
    noteMove(originalCalendarId, id, draft.calendarId);
    calendarId = draft.calendarId;
  }
  return calendarId;
};

const saveShown = async (write: Write, draft: EventDraft, scope: Scope): Promise<boolean> => {
  const { send } = write;
  const organizers = changesShared(draft) ? await organizersCopy(draft) : undefined;
  if (draft.recurringEventId && scope === "following") {
    if (sendsNothing(draft, scope)) return false;
    return (organizers && (await saveOrganizersSeries(write, draft, organizers))) ?? saveFollowing(write, draft);
  }
  await giveAnswersBack(send, calendarOf(organizers?.draft ?? draft), draft, [], {});
  const body = eventBody(draft);
  if (!draft.id) {
    await createFromDraft(write, draft, draft.calendarId, body, saveQuery(draft));
    return false;
  }
  // "This and following" was tried first: without its answer the new series may be there, next to the whole old one
  if (draft.creation && !draft.splitSeries) await removeCreated(send, draft.creation, organizers ? { sendUpdates: "all" } : notify(draft));
  const changed = changedFields(body, draft.baseline);
  // the organizer's copy first: without it nothing is changed, also not the calendar of this one
  const { left, comes } = await changeOrganizersCopy(write, draft, changed, organizers);
  const calendarId = await inChosenCalendar(send, draft);
  // nothing changed: no request, so guests don't get an empty update
  if (!left || !Object.keys(left).length) return false;
  const day = await openedDayNow(draft);
  const id = day?.id ?? draft.id;
  const sendChanged = async () => {
    const attendees = left.attendees ? (await getEvent(calendarId, id)).attendees : undefined;
    const now = guestsNowIn(draft, keptInGoogle(draft, left, attendees), attendees);
    const patch = day ? notInGoogle({ ...day, attendees }, now) : now;
    if (Object.keys(patch).length) await send(calendarId, "PATCH", one(id), saveQuery(draft, notifyOfChange(draft)), patch);
  };
  await unlessItComes(comes, sendChanged()).catch((e: unknown) => {
    throw staysPut(draft) ? e : withProgress(e, { originalCalendarId: calendarId, movingTo: undefined });
  });
  return false;
};

/** "This and following" of a meeting another account of the person organizes. A new series is made by the organizer alone:
 *  one made in the copy on screen would be another meeting. A series changed whole is changed in both
 *  @returns undefined when the organizer has not got that day */
const saveOrganizersSeries = async (write: Write, shown: EventDraft, organizers: OrganizersCopy): Promise<boolean | undefined> => {
  const isDone = await onOrganizersDay(write, organizers, async ({ draft, isMoved }) => (await saveFollowing(write, draft)) || isMoved);
  if (isDone === undefined) return undefined;
  write.touch(calendarOf(shown));
  if (isDone) return true;
  // the opened day was the first one, and the change may have reached this copy already
  // Stryker disable next-line ArrayDeclaration: the text Stryker puts in is no day, so nothing is given back
  const changedWhole = { answersBack: [] };
  await unlessItComes(!changesOwnFields(shown), saveFollowing(write, { ...shown, ...changedWhole, addMeet: undefined })).catch((e: unknown) => {
    throw withProgress(e, changedWhole);
  });
  return false;
};

const fieldsChanged = (draft: EventDraft): boolean => Object.keys(changedFields(eventBody(draft), draft.baseline)).length > 0;

/** a save of an opened event that changed nothing in it: no request goes to Google. "This and following" keeps the
 *  series' calendar, so only its fields and its rule count, unless a split it began earlier is to be finished. Answers
 *  an earlier save did not give back go to Google with any save */
export const sendsNothing = (draft: EventDraft, scope: Scope): boolean =>
  !draft.answersBack &&
  !fieldsChanged(draft) &&
  (draft.recurringEventId && scope === "following"
    ? !draft.creation && !recurrenceEdited(draft)
    : (draft.originalCalendarId ?? draft.calendarId) === draft.calendarId);
