// Deletes an event, or a day of a series with or without the following ones, in every copy of the meeting.
import { t } from "@/shared/i18n";
import { addDays } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { isRemoved } from "./active-account";
import { toAppError, triedAgainLater } from "./bridge";
import { fromOf, inOneMessage, type Write } from "./changes";
import type { Send } from "./create-once";
import { alreadyGone, api, currentCalendar, deletedBefore, notifyOfChange, one } from "./event-requests";
import { draftInstant, type FullEvent, instant, organizesIt } from "./google-events";
import { copyDraft, deletedCopies } from "./meeting-copies";
import { eventKey, splitRef } from "./ref";
import { noOccurrenceFrom, sameLines, seriesZone, splitPoint, trimBefore } from "./series/plan";
import { lastFromGoogle, openedDayNow, seriesIfSeen } from "./series/read";
import type { AppError, EventDraft, EventTime, Scope } from "./types";
import { afterEarlierWritesOf, cutInQueue, splitInQueue } from "./write-queue";

const deleteEvent = (send: Send, calendarId: string, eventId: string, query?: Record<string, string>): Promise<undefined> =>
  send(calendarId, "DELETE", one(eventId), query).then(() => undefined);

/** isOwn: the account organizes the meeting; undefined when only Google can tell */
type DeletedCopy = { draft: EventDraft; isOwn: boolean | undefined; account?: string };

/** The event as Google has it; undefined: it is gone, or this account does not see it. An empty answer tells neither: the
 *  deletion stays in the log and is tried again */
const eventIfSeen = async (calendarId: string, id: string): Promise<FullEvent | undefined> => {
  const event: FullEvent | null | undefined = await seriesIfSeen(calendarId, id);
  if (event !== undefined && !event?.id) {
    logError("Google did not tell what the event to delete is");
    throw { kind: "other", internal: true, message: t.errors.network } satisfies AppError;
  }
  return event;
};

/** The guests the meeting has by then get the email, the ones the app has not seen too, and no one when there are none
 *  https://developers.google.com/workspace/calendar/api/v3/reference/events/delete (sendUpdates)
 *  @param inGoogle the event or the series, if Google gives it: it does not tell the organizer of a day it has cancelled */
const toGuests = async (calendarId: string, draft: EventDraft, isOwn: boolean | undefined, inGoogle?: FullEvent): Promise<Record<string, string> | undefined> => {
  const event = isOwn === undefined ? (inGoogle ?? (await eventIfSeen(calendarId, draft.id as string))) : undefined;
  return (isOwn ?? (event && organizesIt(event))) ? { sendUpdates: "all" } : undefined;
};

/** Delete an occurrence: only it or it and all following (from the first: the whole series).
 *  A meeting of several accounts is deleted in every copy in their own calendars, so no copy shows it again: the
 *  organizer's copy cancels it for everyone and emails its guests, an invited copy leaves that calendar. An event or
 *  copy Google has already removed, or a copy in an account signed out meanwhile, counts as deleted, so a retry whose
 *  first answer was lost ends well and still reaches the rest; a copy that fails does not stop the others. Of several
 *  failures the one worth trying again comes back, so the deletion stays in the log */
export type DeleteResult = { seriesChanged?: true; joined?: true };

const onTheirWay = new Map<string, Promise<DeleteResult | undefined>>();

/** A deletion asked for again before Google answered waits for it, and goes only if that one failed
 *  @returns joined: Google has it from the one before, which tells what was done */
export const deleteOccurrence = (draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> => {
  const events = [draft, ...deletedCopies(draft)].map(({ calendarId, id }) => eventKey(calendarId, id as string));
  const key = JSON.stringify([scope, ...events]);
  const first = onTheirWay.get(key);
  if (first) return first.then(() => ({ joined: true }), () => deleteOccurrence(draft, scope));
  const sent = inOneMessage(api, (write) => deleteEverywhere(write, draft, scope)).finally(() => onTheirWay.delete(key));
  onTheirWay.set(key, sent);
  return sent;
};

const deleteEverywhere = async (write: Write, draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> => {
  const copies = deletedCopies(draft);
  const targets: DeletedCopy[] = [
    { draft, isOwn: notifyOfChange(draft) !== undefined },
    ...copies.map((c) => ({
      draft: copyDraft(draft, c),
      isOwn: c.notifiesGuests,
      account: splitRef(c.calendarId).account,
    })),
  ];
  const attempts = targets.map((c) => deleteCopy(write, c, scope));
  const settled = await Promise.allSettled(attempts);
  const failed = targets.flatMap(({ account, draft }, i) => {
    const result = settled[i];
    if (result.status === "fulfilled") return [];
    const error = toAppError(result.reason);
    if (account && alreadyGone(error)) {
      write.goes({ calendarId: draft.calendarId, id: draft.id as string });
      return [];
    }
    if (account ? isRemoved(account) : deletedBefore(error)) return [];
    return [{ calendarId: draft.originalCalendarId ?? draft.calendarId, error: account ? { ...error, account } : error }];
  });
  const errors = failed.map(({ error }) => error);
  const thrown = errors.find(triedAgainLater) ?? errors[0];
  for (const e of errors) if (e !== thrown && e.kind === "other") logError("delete of a meeting copy failed", e);
  if (thrown) throw copies.length ? { ...thrown, notDeletedIn: failed.map(({ calendarId }) => calendarId) } : thrown;
  return attempts[0].catch(() => undefined);
};

/** The deletion removed the event itself and failed for good only in a copy of the meeting: it will not be tried
 *  again. deleteOccurrence throws the event's own error before a copy's unless the copy's will be tried again */
export const onlyCopiesFailed = (e: AppError): boolean => Boolean(e.account) && !triedAgainLater(e);

const deleteCopy = (write: Write, copy: DeletedCopy, scope: Scope): Promise<DeleteResult | undefined> =>
  afterEarlierWritesOf(copy.draft, () => deleteNow(write, copy, scope));

const isCancelled = (e: FullEvent): boolean => e.status === "cancelled";

/** A single event made a series since it was deleted here, or a series made a single event, is another one, and stays. Of an
 *  event deleted in Google before, its id alone may be told, or all it had */
const refuseAnotherKind = (draft: EventDraft, inGoogle: FullEvent): void => {
  const isSeries = Boolean(inGoogle.recurrence?.length);
  if (isCancelled(inGoogle) || isSeries === Boolean(draft.recurringEventId)) return;
  throw { kind: "series_changed", message: t.errors[isSeries ? "deleteDroppedAsSeries" : "deleteDroppedAsSingle"](draft.title), otherKind: true } satisfies AppError;
};

const deleteNow = async (write: Write, { draft, isOwn }: DeletedCopy, scope: Scope): Promise<DeleteResult | undefined> => {
  const calendarId = await currentCalendar(draft);
  const [id, seriesId] = [draft.id as string, draft.recurringEventId];
  try {
    const inGoogle = await eventIfSeen(calendarId, seriesId ?? id);
    if (inGoogle) refuseAnotherKind(draft, inGoogle);
    if (!seriesId) return await deleteEvent(write.send, calendarId, id, await toGuests(calendarId, draft, isOwn, inGoogle));
    const result = await deleteInSeries(write.send, calendarId, inGoogle, { draft, isOwn }, scope);
    // told also when Google had nothing left to delete, or has the day by another id now
    write.goes(scope === "following"
      ? { calendarId, series: seriesId, from: fromOf(draft.originalStart, draftInstant(draft, "start"), draft.timeZone) }
      : { calendarId, id });
    return result;
  } finally {
    // Google was asked what the event is now, and it may be another one than on screen
    write.touch(calendarId);
  }
};

const cutElsewhere = (draft: EventDraft, scope: Scope, splitHere: boolean): AppError => ({
  kind: "series_changed",
  message: (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit)(draft.title),
  ...(splitHere ? { splitHere: true } : {}),
});

const ownTrimEnd = (master: FullEvent, at: Date): Date =>
  (master.start as EventTime).date ? addDays(at, -1) : new Date(at.getTime() - 1000);

const changedSinceChosen = (draft: EventDraft, master: FullEvent): DeleteResult | undefined =>
  draft.originalRecurrence && !sameLines(draft.originalRecurrence, master.recurrence ?? []) ? { seriesChanged: true } : undefined;

const deleteInSeries = async (
  send: Send, calendarId: string, master: FullEvent | undefined, { draft, isOwn }: DeletedCopy, scope: Scope,
): Promise<DeleteResult | undefined> => {
  const query = await toGuests(calendarId, draft, isOwn, master);
  if (!master) return deleteEvent(send, calendarId, draft.id as string, query);
  const zone = seriesZone(draft, master);
  const by = (queue: Map<string, number>) => (at: Date) => (queue.get(eventKey(calendarId, master.id)) ?? Infinity) <= at.getTime();
  const cutHereBy = by(cutInQueue);
  const splitHereBy = by(splitInQueue);
  if (scope === "this") {
    const day = await openedDayNow(draft);
    const at = instant(day?.originalStartTime ?? draft.originalStart, zone);
    if (!isCancelled(master) && at && !Number.isNaN(at.getTime()) && noOccurrenceFrom(master, at, zone, await lastFromGoogle(calendarId, master, zone))) {
      if (cutHereBy(at)) return;
      throw cutElsewhere(draft, scope, splitHereBy(at));
    }
    return deleteEvent(send, calendarId, day?.id ?? (draft.id as string), query);
  }
  if (isCancelled(master)) return;
  const split = splitPoint(draft, master, zone);
  if (!split) return deleteEvent(send, calendarId, master.id, query).then(() => changedSinceChosen(draft, master));
  const last = await lastFromGoogle(calendarId, master, zone);
  if (noOccurrenceFrom(master, ownTrimEnd(master, split), zone, last)) {
    if (cutHereBy(split)) return;
    throw cutElsewhere(draft, scope, splitHereBy(split));
  }
  const recurrence = trimBefore(master, split, zone, last);
  if (JSON.stringify(recurrence) === JSON.stringify(master.recurrence)) return;
  await send(calendarId, "PATCH", one(master.id), query, { recurrence });
  cutInQueue.set(eventKey(calendarId, master.id), split.getTime());
  return changedSinceChosen(draft, master);
};
