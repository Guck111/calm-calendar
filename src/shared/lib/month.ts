// All-day events in a month row: one bar per event over the days it covers, on one line in every day.
import type { CalendarEvent } from "../api/types";
import { byStart, isAllDayLike, overlapsDay } from "./layout";

/** A piece of a bar in one day: `first` starts it in the row (the title shows), `last` ends it */
export type MonthBar = { event: CalendarEvent; first: boolean; last: boolean };

/** For each day of the row, its lines from the top; null keeps a line free so a bar above stays level */
export const weekBars = (events: CalendarEvent[], week: Date[]): (MonthBar | null)[][] => {
  const lines: (MonthBar | null)[][] = week.map(() => []);
  for (const event of events.filter(isAllDayLike).sort(byStart)) {
    const covered = week.map((day) => overlapsDay(event, day));
    const first = covered.indexOf(true);
    if (first < 0) continue;
    const last = covered.lastIndexOf(true);
    let line = 0;
    while (lines.slice(first, last + 1).some((day) => day[line])) line++;
    for (let i = first; i <= last; i++) lines[i][line] = { event, first: i === first, last: i === last };
  }
  return lines.map((day) => Array.from(day, (bar) => bar ?? null));
};
