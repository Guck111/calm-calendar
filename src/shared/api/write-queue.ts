// Writes of one event go to Google one after another.
import { eventKey } from "./ref";

const lastWriteByEvent = new Map<string, Promise<unknown>>();
/** where this app's own deletion cut a series, known to the writes queued behind it */
export const cutInQueue = new Map<string, number>();
/** where this app's own "this and following" save split a series, known to the deletions queued behind it */
export const splitInQueue = new Map<string, number>();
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
