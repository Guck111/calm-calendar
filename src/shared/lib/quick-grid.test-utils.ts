// Phrases for the tests of quick add, built from parts whose meaning is known beforehand: the answer comes from the parts,
// never from the parser. A language gives its words and says which of them do not stand next to each other.
import { expect } from "vitest";
import { addDays, addMinutes, daysBetween, startOfDay } from "./date";
import { parseQuick } from "./quick";
import type { Lang } from "@/shared/i18n";

/** minutes from the midnight that begins the day; an end after the next midnight is over 24 hours */
export type Hours = { from: number; to?: number };
export type DayPart = { kind: "day"; text: string; date?: Date; last?: Date };
export type TimePart = { kind: "time"; text: string; hours?: Hours; /** no word says which half of the day it is */ bare?: boolean };
export type LengthPart = { kind: "length"; text: string; minutes?: number };
export type TitlePart = { kind: "title"; text: string; /** what it says about a bare hour, as "dinner" does */ hint?: string };
export type Part = DayPart | TimePart | LengthPart | TitlePart;
export type Phrase = { day: DayPart; time: TimePart; length: LengthPart; title: TitlePart; order: Part["kind"][]; glued: boolean };

export type Grid = {
  lang: Lang;
  now: Date;
  days: DayPart[];
  times: TimePart[];
  lengths: LengthPart[];
  titles: TitlePart[];
  orders: Part["kind"][][];
  /** the ways to write the phrase: false with spaces, true without them where the language allows it */
  glued: boolean[];
  /** the same part without its own spaces */
  compact?: (part: Part) => string;
  /** may the two stand together without a space */
  sticks?: (left: Part, right: Part) => boolean;
  /** false: nobody could say what the two mean side by side, as «3시» and «30분» */
  fits?: (left: Part, right: Part, phrase: Phrase) => boolean;
  /** the hours of this phrase, when another part says more about them */
  hoursOf?: (phrase: Phrase) => Hours | undefined;
};

type Answer = { title: string; start: Date; end: Date; allDay: boolean };

const partsOf = (phrase: Phrase): Part[] => phrase.order.map((kind) => phrase[kind]).filter((part) => part.text);

export const textOf = (grid: Grid, phrase: Phrase): string => {
  const parts = partsOf(phrase);
  const written = (part: Part) => (phrase.glued && grid.compact ? grid.compact(part) : part.text);
  return parts.map((part, i) => (i > 0 && !(phrase.glued && grid.sticks?.(parts[i - 1], part)) ? " " : "") + written(part)).join("");
};

/** What the phrase means: without a day the hour is the nearest one, without an hour the event takes the whole day,
 *  and without a length an hour */
export const answerOf = (grid: Grid, phrase: Phrase): Answer => {
  const { day, title } = phrase;
  const hours = grid.hoursOf?.(phrase) ?? phrase.time.hours;
  const today = startOfDay(grid.now);
  const at = (date: Date, minutes: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate(), 0, minutes);
  if (!hours) {
    const date = day.date ?? today;
    return { title: title.text, start: date, end: addDays(day.last ?? date, 1), allDay: true };
  }
  const passed = !day.date && at(today, hours.from) < grid.now;
  const start = at(day.date ?? addDays(today, passed ? 1 : 0), hours.from);
  const end = hours.to === undefined ? addMinutes(start, phrase.length.minutes ?? 60) : addMinutes(start, hours.to - hours.from);
  return { title: title.text, start, end: day.last && day.date ? addDays(end, daysBetween(day.date, day.last)) : end, allDay: false };
};

const isPhrase = (grid: Grid, phrase: Phrase): boolean => {
  const { time, length, day } = phrase;
  // a length says something only about an hour without an end
  if (length.text && (!time.hours || time.hours.to !== undefined)) return false;
  if (!day.text && !time.text) return false;
  const parts = partsOf(phrase);
  return parts.every((part, i) => i === 0 || (grid.fits?.(parts[i - 1], part, phrase) ?? true));
};

export const sizeOf = (g: Grid): number => [g.days, g.times, g.lengths, g.titles, g.orders, g.glued].reduce((n, list) => n * list.length, 1);

/** The phrase with this number, null when these parts make none */
export const phraseAt = (grid: Grid, index: number): Phrase | null => {
  let rest = index;
  const pick = <T>(list: T[]): T => {
    const picked = list[rest % list.length];
    rest = Math.floor(rest / list.length);
    return picked;
  };
  const phrase = {
    day: pick(grid.days), time: pick(grid.times), length: pick(grid.lengths), title: pick(grid.titles), order: pick(grid.orders), glued: pick(grid.glued),
  };
  return isPhrase(grid, phrase) ? phrase : null;
};

/** mulberry32: the same phrases on every run */
const randomOf = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

function* sampleOf(grid: Grid, count: number, seed: number): Generator<Phrase> {
  const random = randomOf(seed);
  const size = sizeOf(grid);
  for (let found = 0; found < count; ) {
    const phrase = phraseAt(grid, Math.floor(random() * size));
    if (!phrase) continue;
    found++;
    yield phrase;
  }
}

function* allOf(grid: Grid): Generator<Phrase> {
  for (let i = 0; i < sizeOf(grid); i++) {
    const phrase = phraseAt(grid, i);
    if (phrase) yield phrase;
  }
}

const told = ({ title, start, end, allDay }: Answer): string => {
  const when = (d: Date) => (Number.isNaN(d.getTime()) ? "no date" : `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, "0")}`);
  return `${allDay ? "all day " : ""}${when(start)} – ${when(end)} «${title}»`;
};

export type Wrong = { phrase: Phrase; text: string; expected: string; read: string };

export const checkPhrases = (grid: Grid, phrases: Iterable<Phrase>): { total: number; wrong: Wrong[] } => {
  const wrong: Wrong[] = [];
  let total = 0;
  for (const phrase of phrases) {
    total++;
    const text = textOf(grid, phrase);
    const [expected, read] = [told(answerOf(grid, phrase)), told(parseQuick(text, grid.now, [], grid.lang))];
    if (expected !== read) wrong.push({ phrase, text, expected, read });
  }
  return { total, wrong };
};

/** Unit tests read a sample; `npm run test:quick-grid` reads every phrase and says how many are right */
export const expectGridRead = (grid: Grid, { count, seed }: { count: number; seed: number }): void => {
  const full = import.meta.env.VITE_QUICK_GRID === "full";
  const { total, wrong } = checkPhrases(grid, full ? allOf(grid) : sampleOf(grid, count, seed));
  if (full) console.log(`${grid.lang}: ${total - wrong.length} of ${total} phrases are read right (${((100 * (total - wrong.length)) / total).toFixed(2)} %)`);
  expect(wrong.slice(0, 20).map(({ text, expected, read }) => `${text}: ${read}, not ${expected}`), `${wrong.length} of ${total} phrases are read wrong`).toEqual([]);
};
