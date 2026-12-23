// What a write told, as the models get it
import type { WrittenEvent } from "./event-requests";
import type { EventsChanged, Moment } from "./changes";

/** a time in one window, or in another one; the count goes with the clock unless it is given */
export const moment = (wall: number, run = "main", n = wall): Moment => ({ run, n, wall });

export const written = (event: WrittenEvent): EventsChanged => ({
  goes: [], comes: [{ ...event, sent: [], began: moment(Date.now()), at: moment(Date.now()) }], touched: [],
});

export const deleted = (...events: { calendarId: string; id: string }[]): EventsChanged => ({
  goes: events.map((e) => ({ ...e, at: moment(Date.now()) })), comes: [], touched: [],
});
