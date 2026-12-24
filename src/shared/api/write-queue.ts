// Writes of one event, or of one task, go to Google one after another.
import { eventKey, splitRef } from "./ref";
import type { EventDraft } from "./types";

const lastWriteByEvent = new Map<string, Promise<unknown>>();
/** where this app's own deletion cut a series, known to the writes queued behind it */
export const cutInQueue = new Map<string, number>();
/** where this app's own "this and following" save split a series, known to the deletions queued behind it */
export const splitInQueue = new Map<string, number>();
/** calendarId, id: the event or the series it is a day of, by the calendar on screen; for a task its list and id */
export const afterEarlierWrites = <T>(calendarId: string, id: string, write: () => Promise<T>): Promise<T> => {
  const key = eventKey(calendarId, id);
  const previous = lastWriteByEvent.get(key);
  const current = previous ? previous.then(write, write) : write();
  lastWriteByEvent.set(key, current);
  return current.finally(() => {
    if (lastWriteByEvent.get(key) !== current) return;
    lastWriteByEvent.delete(key);
    cutInQueue.delete(key);
    splitInQueue.delete(key);
  });
};

/** A day waits with its series: "This and following" takes the days changed before it along */
export const afterEarlierWritesOf = <T>(event: Pick<EventDraft, "calendarId" | "originalCalendarId" | "id" | "recurringEventId">, write: () => Promise<T>): Promise<T> =>
  afterEarlierWrites(event.originalCalendarId ?? event.calendarId, event.recurringEventId ?? (event.id as string), write);

/** Where this run of the app moved events, by the calendar they were in. A change chosen before the answer to the move
 *  came, a deletion that waited for "Undo" too, still names the old calendar */
const movedFrom = new Map<string, string>();
export const noteMove = (from: string, id: string, to: string): void => {
  movedFrom.delete(eventKey(to, id));
  movedFrom.set(eventKey(from, id), to);
};
export const forgetMovesOfOthers = (accounts: string[]): void => {
  for (const [key, to] of movedFrom) if (!accounts.includes(splitRef(to).account)) movedFrom.delete(key);
};
export const movedAwayTo = (from: string, id: string): string | undefined => movedFrom.get(eventKey(from, id));
