// Changes the end of the app cut off before Google answered (src/shared/api/kept-changes.ts). Whether they have arrived
// cannot be told for certain, so the person is told of each and makes it again or not. The app itself compares and sends
// nothing.
import { createEffect, createEvent, createStore, sample } from "effector";
import { type KeptChange, pendingOf } from "@/shared/api/kept-changes";
import { writeMine } from "@/shared/api/mine";
import { eventKey, splitRef } from "@/shared/api/ref";
import { noteCutOff } from "@/shared/api/write-queue";
import { type Check, fields, isString, isText, maybe, oneOf } from "@/shared/lib/checks";
import { logError } from "@/shared/lib/log";
import { isFromHere, isMoment } from "./deletion";
import { accountsLeft, erasedAgain, isOldLine, lineClosed, readMineFx } from "./deletions";

const isKeptChange: Check<KeptChange> = fields({
  id: isText, kind: oneOf("change"), title: isString, from: isFromHere, calendarId: isText, eventId: maybe(isText), toldAt: maybe(isMoment),
});

/** leaves: it only has to be erased */
type Found = { change: KeptChange; leaves?: true };

const foundAny = readMineFx.doneData.map(({ changes }) => changes).filter({ fn: (changes) => changes.length > 0 });
foundAny.watch(noteCutOff);
export const cutOffFound = foundAny.map((changes) => changes.filter(isKeptChange));
const eraseFx = createEffect((ids: string[]) => writeMine([], ids));
/** The lines that were there while the person used the window. The days a line stays are counted from then: it may have been
 *  cut off long before the next start */
export const linesSeen = createEvent();
const noteSeenFx = createEffect((changes: KeptChange[]) => writeMine(changes, []));

/** Several changes of one event are one line. In another calendar an event of the same id may stand at another time */
const eventOf = ({ id, calendarId, eventId }: KeptChange): string => eventKey(calendarId, eventId ?? id);
const isOld = ({ change, leaves }: Found): boolean => !leaves && isOldLine(change.toldAt ?? Infinity);
const leavesIf = (isOver: (one: Found) => boolean) => (found: Found[]): Found[] =>
  (found.some(isOver) ? found.map((one) => (isOver(one) ? { ...one, leaves: true } : one)) : found);
const $found = createStore<Found[]>([])
  .on(cutOffFound, (_, changes) => changes.map((change) => ({ change })))
  .on(lineClosed, (found, id) => {
    const [closed] = found.flatMap(({ change }) => (change.id === id ? [eventOf(change)] : []));
    return leavesIf(({ change }) => eventOf(change) === closed)(found);
  })
  .on(accountsLeft, (found, hasLeft) => leavesIf(({ change }) => hasLeft(splitRef(change.calendarId).account))(found))
  .on(erasedAgain, leavesIf(isOld))
  // also when the disk refuses: the days then begin anew at the next start, and not each key writes again
  .on(noteSeenFx, (found, seen) => found.map((one) => ({ ...one, change: seen.find(({ id }) => id === one.change.id) ?? one.change })))
  .on(eraseFx.done, (found, { params: ids }) => found.filter(({ change }) => !ids.includes(change.id)));
/** the person is told of these: of each event the last change, by the words it was asked for with */
export const $cutOff = $found.map((found) => [...new Map(found.flatMap(({ change, leaves }) => (leaves ? [] : [[eventOf(change), change] as const]))).values()]);

sample({
  clock: linesSeen,
  source: $found,
  fn: (found) => found.flatMap(({ change, leaves }) => (leaves || change.toldAt !== undefined ? [] : [{ ...change, toldAt: Date.now() }])),
  target: noteSeenFx,
});

const $toErase = $found.map((found) => found.filter(({ leaves }) => leaves).map(({ change }) => change.id));
// what the disk refused is erased later, with the deletions
sample({ clock: [lineClosed, accountsLeft, erasedAgain], source: $toErase, filter: (ids) => ids.length > 0, target: eraseFx });

// a change still on its way too: with the sign-out nothing of the account stays
sample({ clock: accountsLeft.map(pendingOf).filter({ fn: (ids) => ids.length > 0 }), target: eraseFx });

/** nobody can read them */
const damaged = foundAny
  .map((changes) => changes.filter((change) => !isKeptChange(change)).map((change) => String((change as Partial<KeptChange>).id)))
  .filter({ fn: (ids) => ids.length > 0 });
damaged.watch(() => logError("a change kept on the disk is damaged"));
sample({ clock: damaged, target: eraseFx });
