// Deletes an event, or a day of a series with or without the following ones, in every copy of the meeting.
import { t } from "@/shared/i18n";
import { addDays } from "@/shared/lib/date";
import { logError } from "@/shared/lib/log";
import { isRemoved } from "./active-account";
import { toAppError, triedAgainLater } from "./bridge";
import { fromOf, inOneMessage, type Write } from "./changes";
import type { Send } from "./create-once";
import { alreadyGone, api, currentCalendar, deletedBefore, notify, one } from "./event-requests";
import { draftInstant, type FullEvent, instant } from "./google-events";
import { copyDraft, deletedCopies } from "./meeting-copies";
import { eventKey, splitRef } from "./ref";
import { sameLines, seriesZone, splitPoint, trimBefore } from "./series/plan";
import { lastFromGoogle, openedDayNow, seriesIfSeen } from "./series/read";
import type { AppError, EventDraft, EventTime, Scope } from "./types";
import { afterEarlierWritesOf, cutInQueue, splitInQueue } from "./write-queue";

const deleteEvent = (send: Send, calendarId: string, eventId: string, query?: Record<string, string>): Promise<undefined> =>
  send(calendarId, "DELETE", one(eventId), query).then(() => undefined);

type DeletedCopy = { draft: EventDraft; query?: Record<string, string>; account?: string };

/** Delete an occurrence: only it or it and all following (from the first: the whole series).
 *  A meeting of several accounts is deleted in every copy in their own calendars, so no copy shows it again: the
 *  organizer's copy cancels it for everyone and emails its guests, an invited copy leaves that calendar. An event or
 *  copy Google has already removed, or a copy in an account signed out meanwhile, counts as deleted, so a retry whose
 *  first answer was lost ends well and still reaches the rest; a copy that fails does not stop the others. Of several
 *  failures the one worth trying again comes back, so the deletion stays in the log */
export type DeleteResult = { seriesChanged?: true };

export const deleteOccurrence = (draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> =>
  inOneMessage(api, (write) => deleteEverywhere(write, draft, scope));

const deleteEverywhere = async (write: Write, draft: EventDraft, scope: Scope): Promise<DeleteResult | undefined> => {
  const copies = deletedCopies(draft);
  const targets: DeletedCopy[] = [
    { draft, query: notify(draft) },
    ...copies.map((c) => ({
      draft: copyDraft(draft, c),
      query: c.notifiesGuests ? { sendUpdates: "all" } : undefined,
      account: splitRef(c.calendarId).account,
    })),
  ];
  const attempts = targets.map((c) => deleteCopy(write, c.draft, scope, c.query));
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
    return [account ? { ...error, account } : error];
  });
  const thrown = failed.find(triedAgainLater) ?? failed[0];
  for (const e of failed) if (e !== thrown && e.kind === "other") logError("delete of a meeting copy failed", e);
  if (thrown) throw thrown;
  return attempts[0].catch(() => undefined);
};

/** The deletion removed the event itself and failed for good only in a copy of the meeting: it will not be tried
 *  again. deleteOccurrence throws the event's own error before a copy's unless the copy's will be tried again */
export const onlyCopiesFailed = (e: AppError): boolean => Boolean(e.account) && !triedAgainLater(e);

const deleteCopy = (write: Write, draft: EventDraft, scope: Scope, query?: Record<string, string>): Promise<DeleteResult | undefined> =>
  afterEarlierWritesOf(draft, () => deleteNow(write, draft, scope, query));

const deleteNow = async (write: Write, draft: EventDraft, scope: Scope, query?: Record<string, string>): Promise<DeleteResult | undefined> => {
  const calendarId = await currentCalendar(draft);
  const seriesId = draft.recurringEventId;
  if (!seriesId) return deleteEvent(write.send, calendarId, draft.id as string, query);
  // told also when Google had nothing left to delete, or has the day by another id now
  const deleted = scope === "following"
    ? { calendarId, series: seriesId, from: fromOf(draft.originalStart, draftInstant(draft, "start"), draft.timeZone) }
    : { calendarId, id: draft.id as string };
  try {
    const result = await deleteInSeries(write.send, calendarId, seriesId, draft, scope, query);
    write.goes(deleted);
    return result;
  } finally {
    // Google was asked what the series is now, and it may be another one than on screen
    write.touch(calendarId);
  }
};

const cutElsewhere = (draft: EventDraft, scope: Scope, splitHere: boolean): AppError => ({
  kind: "series_changed",
  message: (scope === "following" ? t.errors.deleteDroppedBySplit : t.errors.occurrenceDeleteDroppedBySplit)(draft.title),
  ...(splitHere ? { splitHere: true } : {}),
});

const noOccurrenceFrom = (master: FullEvent, at: Date, zone: string, last?: Date): boolean => {
  // Stryker disable next-line ArrayDeclaration: a series without lines is never cut: a line that is no rule differs from the cut one, so the answer is no either way
  const lines = master.recurrence ?? [];
  return lines.length > 0 && sameLines(trimBefore(master, at, zone, last), lines);
};

const ownTrimEnd = (master: FullEvent, at: Date): Date =>
  (master.start as EventTime).date ? addDays(at, -1) : new Date(at.getTime() - 1000);

const changedSinceChosen = (draft: EventDraft, master: FullEvent): DeleteResult | undefined =>
  draft.originalRecurrence && !sameLines(draft.originalRecurrence, master.recurrence ?? []) ? { seriesChanged: true } : undefined;

const deleteInSeries = async (
  send: Send, calendarId: string, seriesId: string, draft: EventDraft, scope: Scope, query?: Record<string, string>,
): Promise<DeleteResult | undefined> => {
  const master = await seriesIfSeen(calendarId, seriesId);
  if (!master) return deleteEvent(send, calendarId, draft.id as string, query);
  const zone = seriesZone(draft, master);
  const by = (queue: Map<string, number>) => (at: Date) => (queue.get(eventKey(calendarId, seriesId)) ?? Infinity) <= at.getTime();
  const cutHereBy = by(cutInQueue);
  const splitHereBy = by(splitInQueue);
  if (scope === "this") {
    const day = await openedDayNow(draft);
    const at = instant(day?.originalStartTime ?? draft.originalStart, zone);
    if (at && !Number.isNaN(at.getTime()) && noOccurrenceFrom(master, at, zone, await lastFromGoogle(calendarId, master, zone))) {
      if (cutHereBy(at)) return;
      throw cutElsewhere(draft, scope, splitHereBy(at));
    }
    return deleteEvent(send, calendarId, day?.id ?? (draft.id as string), query);
  }
  const split = splitPoint(draft, master, zone);
  if (!split) return deleteEvent(send, calendarId, master.id, query).then(() => changedSinceChosen(draft, master));
  if (!master.recurrence) return;
  const last = await lastFromGoogle(calendarId, master, zone);
  if (noOccurrenceFrom(master, ownTrimEnd(master, split), zone, last)) {
    if (cutHereBy(split)) return;
    throw cutElsewhere(draft, scope, splitHereBy(split));
  }
  const recurrence = trimBefore(master, split, zone, last);
  if (JSON.stringify(recurrence) === JSON.stringify(master.recurrence)) return;
  await send(calendarId, "PATCH", one(master.id), query, { recurrence });
  cutInQueue.set(eventKey(calendarId, seriesId), split.getTime());
  return changedSinceChosen(draft, master);
};
