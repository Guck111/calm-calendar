// Saves an event: from the form, and by a quick change without it.
import { t } from "@/shared/i18n";
import { toAppError } from "./bridge";
import { inOneMessage, type Write } from "./changes";
import { answerLost, removeCreated, withProgress } from "./create-once";
import { createFromDraft } from "./event-create";
import { api, currentCalendar, getEvent, notify, notifyOfChange, one, saveQuery } from "./event-requests";
import { changedFields, draftToBody, eventBody, type FullEvent, toCalendarEvent } from "./google-events";
import { guestsNowIn, keptInGoogle } from "./guest-lists";
import { type CopyNotMarked, markCopies } from "./meeting-copies";
import { splitRef } from "./ref";
import { notInGoogle } from "./repeated-save";
import { changeDay, dayAlive } from "./series/opened-day";
import { recurrenceEdited } from "./series/plan";
import { onDayNow, openedDayNow } from "./series/read";
import { giveAnswersBack, type SavedFollowing, saveFollowing } from "./series/save";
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
const patchDay = <T>(
  draft: EventDraft & { id: string }, changed: (keyof EventDraft)[], before?: (calendarId: string, id: string) => Promise<T>,
): Promise<T | undefined> => {
  const full: Record<string, unknown> = draftToBody(draft);
  // Stryker disable next-line ArrayDeclaration: no field of the request has the name Stryker puts in
  const keys = new Set(changed.flatMap((k) => BODY_FIELDS[k] ?? []));
  const body = Object.fromEntries(Object.entries(full).filter(([k]) => keys.has(k)));
  return afterEarlierWritesOf(draft, () =>
    inOneMessage(api, (write) =>
      onDayNow(write, draft, async (day) => {
        const calendarId = await currentCalendar(day);
        const known = await before?.(calendarId, day.id);
        await write.send(calendarId, "PATCH", one(day.id), saveQuery(draft, notifyOfChange(draft)), body);
        return known;
      })));
};

/** A move without the form: only start and end.
 *  @returns the event as it was before, when it is not the one on screen but its day in a new series: "Undo" goes by it */
export const moveEvent = (draft: EventDraft & { id: string }): Promise<CalendarEvent | undefined> =>
  patchDay(draft, ["startDate"], async (calendarId, id) =>
    id === draft.id ? undefined : (toCalendarEvent(calendarId, await getEvent(calendarId, id)) ?? undefined));

export type SaveOutcome = SavedFollowing & { notMarked?: CopyNotMarked[] };

// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEvent = async (draft: EventDraft, scope: Scope = "this"): Promise<void> => {
  await inOneMessage(api, (write) => saveAndTell(write, draft, scope));
};

/** a save that failed after Google was only asked found something else there than on screen */
const saveAndTell = (write: Write, draft: EventDraft, scope: Scope): Promise<SavedFollowing> =>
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
    const saved = await saveAndTell(write, draft, scope);
    const notMarked = saved.newSeries ? undefined : await markCopies(write.send, draft, scope);
    const outcome = { ...saved, ...(notMarked ? { notMarked } : {}) };
    return Object.keys(outcome).length ? outcome : undefined;
  });

const saveShown = async (write: Write, draft: EventDraft, scope: Scope): Promise<SavedFollowing> => {
  const { send } = write;
  if (draft.recurringEventId && scope === "following") return sendsNothing(draft, scope) ? {} : saveFollowing(write, draft);
  await giveAnswersBack(send, draft.originalCalendarId ?? draft.calendarId, draft, [], {});
  const body = eventBody(draft);
  if (!draft.id) {
    await createFromDraft(write, draft, draft.calendarId, body, saveQuery(draft));
    return {};
  }
  // "This and following" was tried first: without its answer the new series may be there, next to the whole old one
  if (draft.creation && !draft.splitSeries) await removeCreated(send, draft.creation, notify(draft));
  let calendarId = await currentCalendar(draft);
  // no other calendar was chosen in this form: an event an earlier save moved stays where that put it
  const stays = !draft.movingTo && draft.calendarId === (draft.originalCalendarId ?? draft.calendarId);
  if (calendarId !== draft.calendarId && !stays) {
    const from = splitRef(calendarId);
    const to = splitRef(draft.calendarId);
    // Google moves an event only between calendars of one account; the form doesn't offer others
    if (from.account !== to.account) throw { kind: "other", message: t.errors.otherAccount };
    const originalCalendarId = calendarId;
    await send(calendarId, "POST", `${one(draft.id)}/move`, { destination: to.googleId }).catch((e: unknown) => {
      const mayBeMoved = answerLost(toAppError(e));
      if (mayBeMoved) noteMove(originalCalendarId, draft.id as string, draft.calendarId);
      throw withProgress(e, { originalCalendarId, movingTo: mayBeMoved ? draft.calendarId : undefined });
    });
    noteMove(originalCalendarId, draft.id, draft.calendarId);
    calendarId = draft.calendarId;
  }
  const changed = changedFields(body, draft.baseline);
  // nothing changed: no request, so guests don't get an empty update
  if (!Object.keys(changed).length) return {};
  const day = await dayAlive(openedDayNow(draft));
  const id = day?.id ?? draft.id;
  const sendChanged = async () => {
    const read = () => (draft.recurringEventId ? dayAlive(getEvent(calendarId, id)) : getEvent(calendarId, id));
    const attendees = changed.attendees ? (await read()).attendees : undefined;
    const now = guestsNowIn(draft, keptInGoogle(draft, changed, attendees), attendees);
    const patch = day ? notInGoogle({ ...day, attendees }, now) : now;
    if (!Object.keys(patch).length) return;
    const sent = send<FullEvent>(calendarId, "PATCH", one(id), saveQuery(draft, notifyOfChange(draft)), patch);
    await (draft.recurringEventId ? changeDay(calendarId, id, sent) : sent);
  };
  await sendChanged().catch((e: unknown) => {
    throw stays ? e : withProgress(e, { originalCalendarId: calendarId, movingTo: undefined });
  });
  return {};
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
