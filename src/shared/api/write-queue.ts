// Writes of one event, or of one task, go to Google one after another.
import { eventKey, splitRef } from "./ref";
import type { From } from "./changes";
import type { EventDraft, EventTime } from "./types";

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
/** Where this run of the app split a series with "This and following". The old days stay on screen until Google is read,
 *  and a change of one of them is to go to the day of the new series.
 *  find: the day that stands there for the one planned at a time */
export type Split<Day> = { from: From; find: (original: EventTime) => Promise<Day | undefined> };
const splits = new Map<string, Split<unknown>[]>();
export const noteSplit = <Day>(calendarId: string, series: string, split: Split<Day>): void =>
  void splits.set(eventKey(calendarId, series), [...splitsOf(calendarId, series), split]);
export const splitsOf = <Day>(calendarId: string, series: string): Split<Day>[] => (splits.get(eventKey(calendarId, series)) ?? []) as Split<Day>[];

/** the moves and splits of accounts no longer in the app */
export const forgetMovesOfOthers = (accounts: string[]): void => {
  for (const known of [movedFrom, splits]) for (const key of known.keys()) if (!accounts.includes(splitRef(key).account)) known.delete(key);
};
export const movedAwayTo = (from: string, id: string): string | undefined => movedFrom.get(eventKey(from, id));
