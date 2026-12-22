// Agenda for the tray icon window: today and tomorrow, all-day events on top.
import type { Task } from "../shared/api/tasks";
import type { ShownEvent } from "../shared/api/schedule";
import { addDays, startOfDay, toDateKey } from "../shared/lib/date";
import { overlapsDay } from "../shared/lib/layout";

export type AgendaDay = { day: Date; events: ShownEvent[]; tasks: Task[] };

const byTime = (a: ShownEvent, b: ShownEvent) =>
  Number(b.allDay) - Number(a.allDay) || a.start.getTime() - b.start.getTime() || a.title.localeCompare(b.title);

/** tasks are the open due ones: today takes the overdue ones too */
// Stryker disable next-line ArrayDeclaration: the text Stryker puts in is a task with no day
export const agendaDays = (events: ShownEvent[], now: Date, tasks: Task[] = []): AgendaDay[] => {
  const today = startOfDay(now);
  return [today, addDays(today, 1)].map((day, i) => ({
    day,
    events: events.filter((e) => overlapsDay(e, day)).sort(byTime),
    tasks: tasks.filter((x) => (i === 0 ? x.due! <= toDateKey(day) : x.due === toDateKey(day))),
  }));
};

/** past event today is shown faded, not hidden: you can see the day has already happened */
export const isPast = (e: ShownEvent, now: Date): boolean => !e.allDay && e.end <= now;
export const isNow = (e: ShownEvent, now: Date): boolean => !e.allDay && e.start <= now && now < e.end;
