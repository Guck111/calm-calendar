import { describe, expect, it } from "vitest";
import type { CalendarEvent } from "@/shared/api/types";
import { addCalendarDays } from "./date";
import { lineRoom, shownLines, weekBars, type MonthBar } from "./month";

const ev = (id: string, start: Date, end: Date, allDay = true): CalendarEvent => ({
  key: id,
  id,
  calendarId: "c",
  account: "",
  title: id,
  start,
  end,
  allDay,
  recurring: false,
});

const nov = (day: number, h = 0) => new Date(2026, 10, day, h);
/** all-day from the first day to the last one, inclusive */
const days = (id: string, first: number, last: number) => ev(id, nov(first), nov(last + 1));
const row = (first: number) => Array.from({ length: 7 }, (_, i) => addCalendarDays(nov(first), i));
// Monday the 9th to Sunday the 15th
const week = row(9);

const show = (line: MonthBar | null) => (line ? `${line.event.id}${line.first ? "[" : "-"}${line.last ? "]" : "-"}` : "_");
const NONE = week.map(() => 0);
const FOUR = { whole: 4, beforeMore: 3 };
const lines = (events: CalendarEvent[], days = week, others = NONE, room = FOUR) =>
  weekBars(events, days, others, room).map((d) => d.map(show));

describe("bars of all-day events in a month row", () => {
  it("a one-day event is a whole bar on its day only", () => {
    expect(lines([days("a", 11, 11)])).toEqual([[], [], ["a[]"], [], [], [], []]);
  });

  it("a bar over several days starts, goes on and ends", () => {
    expect(lines([days("a", 10, 12)])).toEqual([[], ["a[-"], ["a--"], ["a-]"], [], [], []]);
  });

  it("a bar that crosses week rows ends at the row's end and starts again at the next row's start", () => {
    const trip = days("trip", 13, 17);
    expect(lines([trip])).toEqual([[], [], [], [], ["trip[-"], ["trip--"], ["trip-]"]]);
    expect(lines([trip], row(16))).toEqual([["trip[-"], ["trip-]"], [], [], [], [], []]);
  });

  it("a bar keeps one line over its days: a later event takes a free line and leaves a gap below", () => {
    const long = days("long", 10, 12);
    const one = days("one", 11, 11);
    const next = days("next", 12, 13);
    expect(lines([one, next, long])).toEqual([
      [],
      ["long[-"],
      ["long--", "one[]"],
      ["long-]", "next[-"],
      ["_", "next-]"],
      [],
      [],
    ]);
  });

  it("the earlier start takes the upper line, with the same start the longer one", () => {
    const short = days("short", 10, 10);
    const long = days("long", 10, 11);
    const earlier = days("earlier", 2, 10);
    expect(lines([short, long, earlier])[1]).toEqual(["earlier-]", "long[-", "short[]"]);
    // the same days: by title
    expect(lines([days("b", 10, 10), days("a", 10, 10)])[1]).toEqual(["a[]", "b[]"]);
  });

  it("lines go by start, an all-day event has no head start over a long timed one", () => {
    const monday = days("monday", 9, 9);
    const wednesday = days("wednesday", 11, 11);
    const first = ev("first", nov(9, 20), nov(10, 21), false);
    const second = ev("second", nov(10, 20), nov(11, 21), false);
    expect(lines([wednesday, second, monday, first]).slice(0, 3)).toEqual([
      ["monday[]", "first[-"],
      ["second[-", "first-]"],
      ["second-]", "wednesday[]"],
    ]);
  });

  it("a bar hidden under 'N more' on a day starts again, with its title, on the next day it shows", () => {
    // a, b and c start the Sunday before, so they take the upper lines
    const four = ["a", "b", "c"].map((id) => days(id, 8, 9)).concat(days("d", 9, 11));
    // Monday has a timed event too: five lines, so three show and "2 more"; the bar d is on the fourth line
    const row = lines(four, week, [1, 0, 0, 0, 0, 0, 0]);
    expect(row[0]).toEqual(["a[]", "b[]", "c[]", "d[-"]);
    expect(row[1]).toEqual(["_", "_", "_", "d[-"]);
    expect(row[2]).toEqual(["_", "_", "_", "d-]"]);
    // with as many timed events on Wednesday, the bar hides there too and ends on Tuesday
    expect(lines(four, week, [1, 0, 1, 0, 0, 0, 0])[1]).toEqual(["_", "_", "_", "d[]"]);
  });

  it("the other lines of a day add to its bars: a bar on the third line still shows", () => {
    const row = lines([days("a", 8, 9), days("b", 8, 9), days("d", 9, 10)], week, [2, 0, 0, 0, 0, 0, 0]);
    expect(row[1]).toEqual(["_", "_", "d-]"]);
  });

  it("as many lines show as the cell holds; one more leaves room for 'N more'", () => {
    const shown = (room: { whole: number; beforeMore: number }) => [0, 1, 2, 4, 5, 6].map((total) => shownLines(total, room));
    expect(shown(FOUR)).toEqual([0, 1, 2, 4, 3, 3]);
    expect(shown({ whole: 2, beforeMore: 2 })).toEqual([0, 1, 2, 2, 2, 2]);
    expect(shown({ whole: 1, beforeMore: 0 })).toEqual([0, 1, 0, 0, 0, 0]);
  });

  it("the cell holds whole lines only, each with the gap before it", () => {
    const room = (free: number) => lineRoom({ free, line: 20, gap: 2, more: 16 });
    expect(room(88)).toEqual({ whole: 4, beforeMore: 3 });
    expect(room(87)).toEqual({ whole: 3, beforeMore: 3 });
    expect(room(84)).toEqual({ whole: 3, beforeMore: 3 });
    expect(room(83)).toEqual({ whole: 3, beforeMore: 2 });
    expect(room(30)).toEqual({ whole: 1, beforeMore: 0 });
    expect(room(10)).toEqual({ whole: 0, beforeMore: 0 });
  });

  it("a day that overflows gives up all its empty lines, so a bar starts again higher", () => {
    // Saturday has room for three lines: the empty one, the visit, and two more events would be four
    const trip = days("trip", 12, 13);
    const visit = days("visit", 13, 14);
    const room = { whole: 3, beforeMore: 2 };
    expect(lines([trip, visit], week, [0, 0, 0, 0, 0, 2, 0], room).slice(3, 6)).toEqual([
      ["trip[-"],
      ["trip-]", "visit[]"],
      ["visit[]"],
    ]);
    // one event fewer fits together with the empty line, and the bar stays level
    expect(lines([trip, visit], week, [0, 0, 0, 0, 0, 1, 0], room).slice(4, 6)).toEqual([
      ["trip-]", "visit[-"],
      ["_", "visit-]"],
    ]);
  });

  it("a day that overflows gives up the empty lines with no bar under them that shows", () => {
    // a, b and c end on Tuesday, d goes on under them to Wednesday, where a timed event makes the fifth line
    const four = ["a", "b", "c"].map((id) => days(id, 9, 10)).concat(days("d", 10, 11));
    const row = lines(four, week, [0, 0, 1, 0, 0, 0, 0]);
    expect(row[1]).toEqual(["a-]", "b-]", "c-]", "d[]"]);
    expect(row[2]).toEqual(["d[]"]);
  });

  it("a day that overflows even so shows its events in every line it has", () => {
    const bars = [days("a", 9, 9), days("b", 9, 9), days("long", 8, 9), days("e", 9, 10)];
    expect(lines(bars, week, [0, 5, 0, 0, 0, 0, 0]).slice(0, 2)).toEqual([["long[]", "e[]", "a[]", "b[]"], ["e[]"]]);
  });

  it("a timed event of a day or longer is a bar over the days it touches; a shorter one is not", () => {
    const flight = ev("flight", nov(10, 20), nov(11, 21), false);
    const meeting = ev("meeting", nov(12, 9), nov(12, 10), false);
    expect(lines([flight, meeting])).toEqual([[], ["flight[-"], ["flight-]"], [], [], [], []]);
  });

  it("an all-day event ends before the day its end falls on", () => {
    expect(lines([ev("a", nov(10), nov(11))])).toEqual([[], ["a[]"], [], [], [], [], []]);
  });

  it("a row that starts on Sunday starts the bar again on Sunday", () => {
    // Sunday the 8th to Saturday the 14th, then Sunday the 15th on
    const weekend = days("weekend", 14, 16);
    expect(lines([weekend], row(8))[6]).toEqual(["weekend[]"]);
    expect(lines([weekend], row(15)).slice(0, 2)).toEqual([["weekend[-"], ["weekend-]"]]);
  });
});
