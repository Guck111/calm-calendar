// Writes of one event, or of one task, go to Google one after another.
import { nextTask } from "@/shared/lib/slices";
import { isRemoved } from "./active-account";
import { eventKey, splitRef } from "./ref";
import type { From } from "./changes";
import type { EventDraft, EventTime } from "./types";

const lastWriteByEvent = new Map<string, Promise<unknown>>();
/** id: of the event, the series it is a day of, or the task. Its calendar does not matter: an event keeps its id when it
 *  is moved to another one, and a calendar two accounts have in their lists shows it in both */
export const afterEarlierWrites = <T>(id: string, write: () => Promise<T>): Promise<T> => {
  const previous = lastWriteByEvent.get(id);
  const current = previous ? previous.then(write, write) : write();
  lastWriteByEvent.set(id, current);
  return current.finally(() => {
    if (lastWriteByEvent.get(id) !== current) return;
    lastWriteByEvent.delete(id);
  });
};

/** once the writes of an event, a series or a task asked for so far have their answers: a read that needs their result
 *  waits for them, and no later write waits for the read */
export const earlierWritesDone = async (id: string): Promise<void> => {
  await lastWriteByEvent.get(id)?.catch(() => {});
};

let created = 0;
/** a new event or task, or the guests' access to a file: nothing waits for it but the end of the app */
export const asWrite = <T>(create: () => Promise<T>): Promise<T> =>
  // Stryker disable next-line UpdateOperator: counting down gives keys as different from each other as counting up
  afterEarlierWrites(`new ${++created}`, create);

/** Once no write of this window is on its way or waits for another, the ones that failed too. The answer to a write may
 *  start the next one, as when completed tasks are deleted one by one: it is there by the next task. So is one that the end
 *  of the app itself has just let go */
export const changesSent = async (): Promise<void> => {
  do {
    await Promise.allSettled(lastWriteByEvent.values());
    await nextTask();
  } while (lastWriteByEvent.size);
};

/** A day waits with its series: "This and following" takes the days changed before it along */
export const afterEarlierWritesOf = <T>(event: Pick<EventDraft, "id" | "recurringEventId">, write: () => Promise<T>): Promise<T> =>
  afterEarlierWrites(event.recurringEventId ?? (event.id as string), write);

/** Where this run of the app moved events, by the calendar they were in. A change chosen before the answer to the move
 *  came, a deletion that waited for "Undo" too, still names the old calendar */
const movedFrom = new Map<string, string>();
export const noteMove = (from: string, id: string, to: string): void => {
  if (isRemoved(splitRef(from).account)) return;
  movedFrom.delete(eventKey(to, id));
  movedFrom.set(eventKey(from, id), to);
};
/** Where this run of the app split a series with "This and following". The old days stay on screen until Google is read,
 *  and a change of one of them is to go to the day of the new series.
 *  into: the new series; find: the day that stands there for the one planned at a time */
export type Split<Day> = { from: From; into: string; find: (original: EventTime) => Promise<Day | undefined> };
/** Where this run of the app moved a whole series to another time or rule. The ids of its days are other ones since.
 *  placeOf: where the day planned at a time is planned now; null: the series has it no more */
export type Shift = { placeOf: (original: EventTime) => EventTime | null };
/** by calendar and series, in the order they were made */
const seriesChanges = new Map<string, (Split<unknown> | Shift)[]>();
export const noteSeriesChange = <Day>(calendarId: string, series: string, change: Split<Day> | Shift): void => {
  // the answer may come after the sign-out of the account
  if (isRemoved(splitRef(calendarId).account)) return;
  seriesChanges.set(eventKey(calendarId, series), [...changesOf(calendarId, series), change]);
};
export const changesOf = <Day>(calendarId: string, series: string): (Split<Day> | Shift)[] =>
  (seriesChanges.get(eventKey(calendarId, series)) ?? []) as (Split<Day> | Shift)[];

/** Events with a change whose answer was lost: Google may have it, whatever the screen shows. By account and event. Asked for
 *  by the event alone, as the queue: a calendar two accounts share shows it in both */
const unanswered = new Set<string>();
export const noteUnanswered = (calendarId: string, id: string): void => {
  if (!isRemoved(splitRef(calendarId).account)) unanswered.add(eventKey(splitRef(calendarId).account, id));
};
let isAnyUnanswered = false;
/** The end of the app cut a change off. The event may have another id by now, as a day of a series that was split just
 *  before, so until the app quits every event counts as one with a lost answer */
export const noteCutOff = (): void => void (isAnyUnanswered = true);
export const isUnanswered = (id: string): boolean => isAnyUnanswered || [...unanswered].some((key) => splitRef(key).googleId === id);

/** the moves, changed series and lost answers of accounts no longer in the app */
export const forgetMovesOfOthers = (accounts: string[]): void => {
  for (const known of [movedFrom, seriesChanges, unanswered]) for (const key of known.keys()) if (!accounts.includes(splitRef(key).account)) known.delete(key);
};
export const movedAwayTo = (from: string, id: string): string | undefined => movedFrom.get(eventKey(from, id));
