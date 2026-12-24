// The events of the small windows (the widget, the tray agenda, quick add). Only the main window reads them from Google
// and sends them to the others
import { addDays, monthGrid, startOfMonth, type DateRange } from "@/shared/lib/date";
import type { FromJson } from "@/shared/lib/json";
import type { Calendar, CalendarEvent } from "./types";

const LOOK_AHEAD_DAYS = 45;

/** what the list of the widget and the tray agenda look at */
export const comingDays = (today: Date): DateRange => ({ start: today, end: addDays(today, LOOK_AHEAD_DAYS) });

export const gridOf = (month: Date): DateRange => {
  const days = monthGrid(month);
  return { start: days[0], end: addDays(days[41], 1) };
};

/** the coming days with the grid of the current month: they overlap, so one request brings both */
export const schedulePeriod = (today: Date): DateRange => ({ start: gridOf(startOfMonth(today)).start, end: comingDays(today).end });

/** what a small window shows of an event */
export type ShownEvent = Pick<
  CalendarEvent,
  "key" | "id" | "calendarId" | "account" | "title" | "start" | "end" | "allDay" | "colorId" | "meeting" | "alsoIn"
>;

export const shownPart = ({ key, id, calendarId, account, title, start, end, allDay, colorId, meeting, alsoIn }: CalendarEvent): ShownEvent => ({
  key, id, calendarId, account, title, start, end, allDay, colorId, meeting, alsoIn,
});

export type SharedSchedule = {
  /** the accounts signed in for the main window */
  accounts: string[];
  /** the calendars shown; null: not read yet */
  calendars: Calendar[] | null;
  /** the events of schedulePeriod; null: not read yet */
  events: ShownEvent[] | null;
  /** the events of another month the widget is turned to */
  monthEvents: ShownEvent[];
  /** some calendars could not be read */
  failed: boolean;
  /** the age of saved data, see model/connection.ts */
  offlineSince: number | null;
  calendarsSavedAt: number | null;
  eventsSavedAt: number | null;
  monthSavedAt: number | null;
  /** Tauri may bring two messages sent at once in the other order. The numbers grow within one run of the main window;
   *  none in a browser, where nothing is sent */
  order?: { run: number; number: number };
};

/** sent before the other one */
export const sentBefore = ({ order: a }: SharedSchedule, { order: b }: SharedSchedule): boolean =>
  a !== undefined && a.run === b?.run &&
  // Stryker disable next-line EqualityOperator: no two messages have the same number
  a.number < b.number;

/** what a small window asks for; month: the first day of the month its grid shows */
export type ScheduleAsked = { month?: string };

/** a message between windows is JSON: its dates come as texts */
export const received = (sent: FromJson<SharedSchedule>): SharedSchedule => {
  const withDates = (e: FromJson<ShownEvent>): ShownEvent => ({ ...e, start: new Date(e.start), end: new Date(e.end) });
  return { ...sent, events: sent.events?.map(withDates) ?? null, monthEvents: sent.monthEvents.map(withDates) };
};
