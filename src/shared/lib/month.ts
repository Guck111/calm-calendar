// All-day events in a month row: one bar per event over the days it covers, on one line in every day.
import type { CalendarEvent } from "../api/types";
import { locale } from "../i18n";
import { isAllDayLike, overlapsDay } from "./layout";

/** by start, the longer one first, so an earlier bar takes an upper line whether it is all-day or not */
const byStartThenLength = (a: CalendarEvent, b: CalendarEvent): number =>
  a.start.getTime() - b.start.getTime() ||
  b.end.getTime() - a.end.getTime() ||
  a.title.localeCompare(b.title, locale);

/** A piece of a bar in one day: `first` starts it where it shows in the row (the title shows), `last` ends it */
export type MonthBar = { event: CalendarEvent; first: boolean; last: boolean };

export const MAX_LINES = 4;

/** How many lines of a day show: all of them, or three and room for "N more" */
export const shownLines = (total: number): number => (total > MAX_LINES ? MAX_LINES - 1 : total);

/** For each day of the row, its lines from the top; null keeps a line free so a bar above stays level.
 *  `others` counts the other lines of each day (timed events, tasks): with them a bar may hide under
 *  "N more" on one day and start again, title and all, on the next day it shows */
export const weekBars = (events: CalendarEvent[], week: Date[], others: number[] = []): (MonthBar | null)[][] => {
  const taken: CalendarEvent[][] = week.map(() => []);
  for (const event of events.filter(isAllDayLike).sort(byStartThenLength)) {
    const covered = week.map((day) => overlapsDay(event, day));
    const first = covered.indexOf(true);
    if (first < 0) continue;
    const last = covered.lastIndexOf(true);
    let line = 0;
    while (taken.slice(first, last + 1).some((day) => day[line])) line++;
    for (let i = first; i <= last; i++) taken[i][line] = event;
  }
  const shown = taken.map((day, i) => shownLines(day.length + (others[i] ?? 0)));
  const shows = (i: number, line: number, event: CalendarEvent) => taken[i]?.[line] === event && line < shown[i];
  return taken.map((day, i) =>
    Array.from(day, (event, line) =>
      event ? { event, first: !shows(i - 1, line, event), last: !shows(i + 1, line, event) } : null,
    ),
  );
};
