// Where a dragged task lands: on a day (it gets that day) or on a time in a day column (an event is made
// from it: Google keeps no time for a task).
import type { Task } from "@/shared/api/tasks";
import type { Calendar, EventDraft } from "@/shared/api/types";
import { MINUTES_IN_DAY, addMinutes, fromDateKey, toDateKey, toTimeKey } from "./date";
import { DRAG_STEP } from "./drag";

export type Drop = { kind: "day"; day: string } | { kind: "time"; day: string; minutes: number };

/** how long the event made from a task is */
export const TASK_EVENT_MINUTES = 60;

export const sameDrop = (a: Drop | null, b: Drop | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    a.day === b.day &&
    (a.kind === "day" || a.minutes === (b as Extract<Drop, { kind: "time" }>).minutes));

/** Minutes from midnight for a pointer at y over a day column: the quarter of an hour it is in,
 *  early enough for the whole event to fit in the day */
export const minutesAt = (column: { top: number; height: number }, y: number): number => {
  const minutes = ((y - column.top) / column.height) * MINUTES_IN_DAY;
  const snapped = Math.floor(minutes / DRAG_STEP) * DRAG_STEP;
  return Math.min(Math.max(snapped, 0), MINUTES_IN_DAY - TASK_EVENT_MINUTES);
};

/** The event for a task dropped on a time: an hour with the task's title, its notes as the description */
export const eventFromTask = (task: Task, drop: Extract<Drop, { kind: "time" }>, calendarId: string): EventDraft => {
  const start = addMinutes(fromDateKey(drop.day), drop.minutes);
  const end = addMinutes(start, TASK_EVENT_MINUTES);
  return {
    calendarId,
    title: task.title,
    allDay: false,
    startDate: toDateKey(start),
    startTime: toTimeKey(start),
    endDate: toDateKey(end),
    endTime: toTimeKey(end),
    location: "",
    description: task.notes ?? "",
    recurrence: [],
  };
};

const writable = (c: Calendar) => c.accessRole === "owner" || c.accessRole === "writer";

/** The calendar of the task's account for that event: the main one, else the first that can be written to */
export const calendarForTask = (task: Task, calendars: Calendar[]): Calendar | null => {
  const own = calendars.filter((c) => c.account === task.account && writable(c) && !c.holiday && !c.feed);
  return own.find((c) => c.primary) ?? own[0] ?? null;
};
