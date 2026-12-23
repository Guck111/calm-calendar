// What a write told, as the models get it
import type { WrittenEvent } from "./calendar";
import type { EventsChanged } from "./changes";

export const written = (event: WrittenEvent): EventsChanged => ({
  goes: [], comes: [{ ...event, sent: [], began: Date.now(), at: Date.now() }], touched: [],
});

export const deleted = (...events: { calendarId: string; id: string }[]): EventsChanged => ({
  goes: events.map((e) => ({ ...e, at: Date.now() })), comes: [], touched: [],
});
