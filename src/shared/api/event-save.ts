// Saves an event: from the form, and by a quick change without it.
import { t } from "@/shared/i18n";
import { fromDateKey } from "@/shared/lib/date";
import { reasonOf, toAppError } from "./bridge";
import { changeOnce, unlessCancelled } from "./change-once";
import { fromOf, inOneMessage, type Write } from "./changes";
import { answerLost, mayBeMade, removeCreated, withProgress } from "./create-once";
import { createFromDraft } from "./event-create";
import { api, currentCalendar, getEvent, notify, notifyOfChange, one, saveQuery } from "./event-requests";
import { baselineAfterMove, changedFields, draftInstant, draftToBody, eventBody, type RawEvent, toCalendarEvent, withRemindersOf } from "./google-events";
import { guestsNowIn, keptInGoogle } from "./guest-lists";
import { kept } from "./kept-changes";
import { type CopyNotMarked, markCopies } from "./meeting-copies";
import { unlessPutBack } from "./put-back";
import { splitRef } from "./ref";
import { notInGoogle } from "./repeated-save";
import { changeDay, dayAlive } from "./series/opened-day";
import { recurrenceEdited } from "./series/plan";
import { onDayNow, openedDayNow } from "./series/read";
import { giveAnswersBack, type SavedFollowing, saveFollowing } from "./series/save";
import type { CalendarEvent, EventDraft, Scope } from "./types";
import { afterEarlierWrites, afterEarlierWritesOf, asWrite, isUnanswered, noteMove } from "./write-queue";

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
  return kept(shownAs(draft), (written) => afterEarlierWritesOf(draft, () => written.then(() =>
    inOneMessage(api, (write) =>
      onDayNow(write, draft, async (day) => {
        const calendarId = await currentCalendar(day);
        const known = await before?.(calendarId, day.id);
        await changeOnce(write, { calendarId, id: day.id, queryOf: () => saveQuery(draft, notifyOfChange(draft)), body });
        return known;
      })))));
};

/** A move without the form: only start and end.
 *  @returns the event as it was before, when it is not the one on screen but its day in a new series: "Undo" goes by it */
export const moveEvent = (draft: EventDraft & { id: string }): Promise<CalendarEvent | undefined> =>
  patchDay(draft, ["startDate"], async (calendarId, id) =>
    id === draft.id ? undefined : (toCalendarEvent(calendarId, await getEvent(calendarId, id)) ?? undefined));

export type SaveOutcome = SavedFollowing & { notMarked?: CopyNotMarked[] };

// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEvent = async (draft: EventDraft, scope: Scope = "this"): Promise<void> => {
  await keptSave(draft, scope, (written) => inOneMessage(api, (write) => saveAndTell(write, draft, scope, written)));
};

/** a new event saved again may be on the screen already, and a change of it there waits for this one */
const createInTurn = <T>(draft: EventDraft, create: () => Promise<T>): Promise<T> => (draft.creation ? afterEarlierWrites(draft.creation.id, create) : asWrite(create));

/** a save that failed after Google was only asked found something else there than on screen */
const saveAndTell = (write: Write, draft: EventDraft, scope: Scope, written: Promise<void>): Promise<SavedFollowing> =>
  (draft.id ? afterEarlierWritesOf(draft, () => written.then(() => onDayNow(write, draft, (now) => saveShown(write, now, scope)))) : createInTurn(draft, () => written.then(() => saveShown(write, draft, scope)))).catch((e: unknown) => {
    write.touch(draft.originalCalendarId ?? draft.calendarId);
    throw e;
  });

/** The form's save: the event, then its changed mark goes to the other copies of the meeting. A copy that could not be
 *  marked does not undo the save: it is returned, not thrown. A new series started by "This and following" is
 *  no longer the meeting of the other copies, so they are left alone */
// Stryker disable next-line StringLiteral: only "following" changes what a save does, every other scope saves one event
export const saveEditedEvent = (draft: EventDraft, scope: Scope = "this"): Promise<SaveOutcome | undefined> =>
  keptSave(draft, scope, (written) => inOneMessage(api, async (write) => {
    const saved = await saveAndTell(write, draft, scope, written);
    const notMarked = saved.newSeries ? undefined : await markCopies(write.send, draft, scope);
    const outcome = { ...saved, ...(notMarked ? { notMarked } : {}) };
    return Object.keys(outcome).length ? outcome : undefined;
  }), (outcome) => outcome?.notMarked !== undefined);

const shownAs = (draft: EventDraft) => ({
  title: draft.title.trim(),
  from: fromOf(undefined, draft.allDay ? fromDateKey(draft.startDate) : draftInstant(draft, "start"), undefined, draft.allDay),
  calendarId: draft.calendarId,
  eventId: draft.id ?? draft.creation?.id,
});

/** "This and following" is not kept: of its many steps one line would tell nothing */
const keptSave = <T>(draft: EventDraft, scope: Scope, save: (written: Promise<void>) => Promise<T>, isRefused?: (result: T) => boolean): Promise<T> =>
  (draft.recurringEventId && scope === "following" ? save(Promise.resolve()) : kept(shownAs(draft), save, isRefused));

const saveShown = async (write: Write, draft: EventDraft, scope: Scope): Promise<SavedFollowing> => {
  const { send } = write;
  await unlessPutBack(write, draft);
  if (draft.recurringEventId && scope === "following") return sendsNothing(draft, scope) ? {} : saveFollowing(write, draft);
  await giveAnswersBack(send, draft.originalCalendarId ?? draft.calendarId, draft, [], {});
  let body = eventBody(draft);
  if (!draft.id) {
    await createFromDraft(write, draft, draft.calendarId, body, saveQuery(draft)).catch((e: unknown) => {
      const error = toAppError(e);
      // refused now, an earlier try may still have made it; an id alone was given by a small window
      const isTriedBefore = draft.creation?.calendarId === draft.calendarId && draft.creation.tried.length > 0;
      throw isTriedBefore || mayBeMade(error) ? withProgress(e, { ...error.draft }, t.errors.mayBeAdded(reasonOf(error))) : e;
    });
    return {};
  }
  // "This and following" was tried first: without its answer the new series may be there, next to the whole old one
  if (draft.creation && !draft.splitSeries) await removeCreated(send, draft.creation, notify(draft));
  let calendarId = await currentCalendar(draft);
  // no other calendar was chosen in this form: an event an earlier save moved stays where that put it
  const stays = !draft.movingTo && draft.calendarId === (draft.originalCalendarId ?? draft.calendarId);
  let baseline = stays || calendarId === draft.originalCalendarId ? draft.baseline : baselineAfterMove(draft.baseline, false);
  let reminders: Pick<EventDraft, "reminders" | "emailReminders"> = {};
  if (calendarId !== draft.calendarId && !stays) {
    const from = splitRef(calendarId);
    const to = splitRef(draft.calendarId);
    // Google moves an event only between calendars of one account; the form doesn't offer others
    if (from.account !== to.account) throw { kind: "other", message: t.errors.otherAccount };
    const originalCalendarId = calendarId;
    const before = await send<RawEvent>(calendarId, "POST", `${one(draft.id)}/move`, { destination: to.googleId }).catch((e: unknown) => {
      const mayBeMoved = answerLost(toAppError(e));
      if (mayBeMoved) noteMove(originalCalendarId, draft.id as string, draft.calendarId);
      throw withProgress(e, { originalCalendarId, movingTo: mayBeMoved ? draft.calendarId : undefined, baseline });
    });
    noteMove(originalCalendarId, draft.id, draft.calendarId);
    calendarId = draft.calendarId;
    // as they were in Google at the move: they may have been changed there since the form was opened
    if (before.reminders) {
      const now = withRemindersOf({ ...draft, baseline }, before);
      reminders = { reminders: now.reminders, emailReminders: now.emailReminders };
      body = eventBody(now);
    }
    baseline = baselineAfterMove(baseline, true);
  }
  const changed = changedFields(body, baseline);
  // nothing changed: no request, so guests don't get an empty update
  if (!Object.keys(changed).length) return {};
  const day = await dayAlive(openedDayNow(draft));
  const id = day?.id ?? draft.id;
  const sendChanged = async () => {
    const read = () => (draft.recurringEventId ? dayAlive(getEvent(calendarId, id).then((now) => unlessCancelled(write, calendarId, now))) : getEvent(calendarId, id));
    // read here: a failed read is no lost save
    const known = changed.attendees || isUnanswered(id) ? await read() : undefined;
    const attendees = known?.attendees;
    const now = guestsNowIn(draft, keptInGoogle(draft, changed, attendees), attendees);
    const patch = day ? notInGoogle({ ...day, attendees }, now) : now;
    if (!Object.keys(patch).length) return;
    const sent = changeOnce(write, { calendarId, id, queryOf: (sent) => saveQuery(draft, notifyOfChange(draft, sent)), body: patch, known }).catch((e: unknown) => {
      const unanswered = Object.fromEntries(Object.entries(changed).map(([field, value]) => [field, JSON.stringify(value)]));
      throw answerLost(toAppError(e)) ? withProgress(e, { unanswered }) : e;
    });
    await (draft.recurringEventId ? changeDay(calendarId, id, sent) : sent);
  };
  await sendChanged().catch((e: unknown) => {
    throw stays ? e : withProgress(e, { ...toAppError(e).draft, originalCalendarId: calendarId, movingTo: undefined, baseline, ...reminders });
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
