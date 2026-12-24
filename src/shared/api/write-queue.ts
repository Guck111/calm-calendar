// Writes of one event, or of one task, go to Google one after another.
import { eventKey, splitRef } from "./ref";
import type { EventDraft } from "./types";

const lastWriteByEvent = new Map<string, Promise<unknown>>();
/** by calendar and series: where this app's own deletion cut a series, known to the writes queued behind it */
export const cutInQueue = new Map<string, number>();
/** by calendar and series: where this app's own "this and following" save split a series, known to the deletions queued behind it */
export const splitInQueue = new Map<string, number>();
/** id: of the event, the series it is a day of, or the task. Its calendar does not matter: an event keeps its id when it
 *  is moved to another one, and a calendar two accounts have in their lists shows it in both */
export const afterEarlierWrites = <T>(id: string, write: () => Promise<T>): Promise<T> => {
  const previous = lastWriteByEvent.get(id);
  const current = previous ? previous.then(write, write) : write();
  lastWriteByEvent.set(id, current);
  return current.finally(() => {
    if (lastWriteByEvent.get(id) !== current) return;
    lastWriteByEvent.delete(id);
    for (const places of [cutInQueue, splitInQueue]) for (const key of places.keys()) if (key.endsWith(eventKey("", id))) places.delete(key);
  });
};

/** A day waits with its series: "This and following" takes the days changed before it along */
export const afterEarlierWritesOf = <T>(event: Pick<EventDraft, "id" | "recurringEventId">, write: () => Promise<T>): Promise<T> =>
  afterEarlierWrites(event.recurringEventId ?? (event.id as string), write);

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
