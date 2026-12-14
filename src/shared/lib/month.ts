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

/** How many lines a day's cell holds: `whole` when nothing else is there, `beforeMore` with "N more" under them */
export type LineRoom = { whole: number; beforeMore: number };

/** Sizes in px: `free` is the height of the cell left for lines, `gap` goes before each line and before "N more" */
export const lineRoom = ({ free, line, gap, more }: { free: number; line: number; gap: number; more: number }): LineRoom => {
  const fit = (height: number) => Math.max(0, Math.floor(height / (line + gap)));
  return { whole: fit(free), beforeMore: fit(free - more - gap) };
};

/** How many lines of a day show: all of them, or as many as leave room for "N more" */
export const shownLines = (total: number, room: LineRoom): number => (total > room.whole ? room.beforeMore : total);

/** A day that overflows keeps only the empty lines above its last bar that shows: below it they would take
 *  the room of hidden events */
const withoutIdleGaps = (day: CalendarEvent[], others: number, room: LineRoom): CalendarEvent[] => {
  const shown = shownLines(day.length + others, room);
  return Array.from(day).filter((event, line) => event || day.slice(line, shown).some(Boolean));
};

/** For each day of the row, its lines from the top; null keeps a line free so a bar above stays level.
 *  `others` counts the other lines of each day (timed events, tasks): with them a bar may hide under
 *  "N more" on one day, or move up into the room of empty lines, and start again, title and all, on the
 *  next day */
export const weekBars = (events: CalendarEvent[], week: Date[], others: number[], room: LineRoom): (MonthBar | null)[][] => {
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
  const placed = taken.map((day, i) => withoutIdleGaps(day, others[i], room));
  const shown = placed.map((day, i) => shownLines(day.length + others[i], room));
  const shows = (i: number, line: number, event: CalendarEvent) => placed[i]?.[line] === event && line < shown[i];
  return placed.map((day, i) =>
    Array.from(day, (event, line) =>
      event ? { event, first: !shows(i - 1, line, event), last: !shows(i + 1, line, event) } : null,
    ),
  );
};
