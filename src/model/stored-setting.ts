import { createEvent, createStore, sample, type Event } from "effector";
import { readJson, writeJson } from "../shared/lib/storage";

const differs = (a: unknown, b: unknown): boolean => JSON.stringify(a) !== JSON.stringify(b);

export const createStoredSetting = <T>(key: string, parse: (stored: unknown) => T) => {
  const read = (): T => parse(readJson<unknown>(key, null));
  const reread = createEvent();
  const changedHere = createEvent<T>();
  const $value = createStore<T>(read(), { updateFilter: differs }).on(reread, read);
  changedHere.watch((value) => writeJson(key, value));

  const changeOn = <P>(event: Event<P>, change: (value: T, params: P) => T): void => {
    $value.on(event, change);
    sample({ clock: event, source: $value, target: changedHere });
  };

  return { key, read, reread: () => reread(), $value, changeOn, changedHere: changedHere as Event<T> };
};
