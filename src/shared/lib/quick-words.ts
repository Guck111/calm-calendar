// What the quick add parsers of all languages share about words and numbers. A word is a month, or a number an hour, only
// as a whole: «маркетинг» is not March, and the 30 of «10:30» is not a day.
import { addDays, isSameDay, startOfDay } from "./date";
import { GAP, L, NOT_SMALL_NUMBER, R, nextWeekday, type Cut } from "./quick-core";

const WORD_END = "(?![\\p{L}\\p{M}])";

/** «ноября» and every beginning of it from `letters` letters on: «ноя», «нояб» */
const shortened = (name: string, letters: number): string => {
  const all = Array.from(name.matchAll(/\[[^\]]*\]|./gu), ([letter]) => letter);
  return all.slice(0, letters).join("") + all.slice(letters).reduceRight((rest, letter) => `(?:${letter}${rest})?`, "");
};

export type Months = {
  /** a month, whole or shortened */
  name: string;
  /** the dot of a shortened month: after a whole one it ends a sentence («5 ноября. 18 человек») */
  dot: string;
  /** how a longer word may begin too: «jantar», «маркетинг» */
  start: string;
  index: (word: string) => number;
};

/** 12 months from January, each with the forms of its name: «марта|март». A name can be shortened to `letters` letters,
 *  or to as many as it says after a slash: «juin/4» */
export const monthsOf = (names: string[], letters = 3): Months => {
  const forms = names.map((month) => month.split("|").map((form) => form.split("/")));
  const patterns = forms.map((month) => month.map(([name, own]) => shortened(name, own ? Number(own) : letters)).join("|"));
  const whole = forms.flat().map(([name]) => name).join("|");
  return {
    name: `(?:${patterns.join("|")})${WORD_END}`,
    dot: `(?:(?<!${L}(?:${whole}))\\.${NOT_SMALL_NUMBER})?`,
    start: `(?:${patterns.join("|")})`,
    index: (word) => patterns.findIndex((p) => new RegExp(`^(?:${p})$`, "iu").test(word)),
  };
};

const YEARS_AROUND = 10;

/** A year near this one. Another number after a date is not its year: «5 ноября 1500 руб» */
export const yearNear = (now: Date): string =>
  `(${Array.from({ length: 2 * YEARS_AROUND + 1 }, (_, i) => now.getFullYear() - YEARS_AROUND + i).join("|")})(?!\\d)`;

/** The hour right after a day: «fri 18 cinema». Not a number the clock does not have, nor an amount: «fri 5% off» */
export const HOUR = "([01]?\\d|2[0-3])(?![\\d:.,/ºª]|\\p{L})";
export const NOT_AMOUNT = `(?!\\s*(?:[%‰€$£₽₴₹৳°]|(?:km|kg|cm|mm|miles?|lbs?|км|кг|см|мм|шт|чел|руб|грн|كم|كغ)${WORD_END}))`;

/** «fri 18 dinner at 5 Elm Street»: beside a number after the day, «at 5» is an hour only with no word after it */
export const NO_WORD_AFTER = "(?!\\s+\\p{L})";

/** «at 9 check-in at Fri 6» is at 9: the hour stands before the day. After a day with a dot it may stand anywhere, as up to
 *  0.20.8: «Fri. 13 at 8 dinner» is at 8, but «fri 18 dinner at 5 Elm Street» at 18. `day`: a day with the number after it */
export const hasOwnHour = (phrase: string, day: RegExpExecArray | null, hour: RegExp): boolean =>
  day !== null && hour.test(day[1].endsWith(".") ? phrase : phrase.slice(0, day.index));

/** A number right after a day is an hour only in a phrase with no other time: «19:00 fri 5 friends» has one. `bare` puts
 *  the word before an hour in: «fri 18 cinema» → «fri at 18 cinema». sure: only an hour that says it is one counts */
export const hourAfterDay = <T extends { allDay: boolean }>(read: (phrase: string, end: string) => T, phrase: string, bare: RegExp, at: string, sure?: boolean): T => {
  const hour = new RegExp(`${L}${at}\\s+\\d{1,2}(?!\\d)`, "iu");
  const found = read(phrase, hasOwnHour(phrase, bare.exec(phrase), hour) ? "" : NO_WORD_AFTER);
  if (!found.allDay || (sure && bare.test(phrase))) return found;
  return read(phrase.replace(bare, `$1 ${at} $2`), "");
};

const WEEKS_AHEAD = 5;

/** the phrase as the parser itself reads it */
type Read = (phrase: string) => { start: Date; allDay: boolean };

type WeekdayWithDate = {
  weekdays: string[];
  /** words before a weekday */
  before?: string;
  /** the ones that mean not today */
  next?: string;
  /** the number with its own words and marks */
  number: string;
  /** an hour with its word, right after them */
  hour: string;
  asDate: (day: Date) => string;
};

/** "Friday 13 at 8", «Dienstag 10 um 15 Uhr», «cita 15h martes 10»: the number after a weekday is its day of the month, when that
 *  weekday falls on it one of the next five times, no other day is said before it, the number stands right before an hour or ends its part of the phrase, and
 *  the phrase with that date has an hour for the parser. The two are written as one date. "fri 6 friends at 7" and "fri 18 cinema" have no such number */
// Stryker disable next-line StringLiteral: no word is looked for either way
export const weekdayWithDate = (phrase: string, now: Date, { weekdays, before = "(?!)", next = "(?!)", number, hour, asDate }: WeekdayWithDate, read: Read, hasDay: (phrase: string) => boolean): string => {
  const today = startOfDay(now);
  return weekdays.reduce((text, weekday, i) => {
    const dated = new RegExp(`${L}(?:(?:${before})\\s+)*(?:(${next})\\s+)?(?:${weekday})\\.?\\s+${number}(?=\\s+${hour}|\\s*,|(?:\\s+[#@]\\S+)*\\s*$)${R}`, "iu");
    return text.replace(dated, (said: string, isNext: string | undefined, date: string, at: number) => {
      const day = Array.from({ length: WEEKS_AHEAD }, (_, week) => addDays(nextWeekday(today, i, Boolean(isNext)), 7 * week)).find((d) => d.getDate() === Number(date));
      if (!day || hasDay(text.slice(0, at))) return said;
      const { start, allDay } = read(text.slice(0, at) + asDate(day) + text.slice(at + said.length));
      return !allDay && isSameDay(start, day) ? asDate(day) : said;
    });
  }, phrase);
};

/** Joins a range of two marked hours, «9hs às 11hs», where the first could be a length as well: from 6 to 11, and at 12 a
 *  lunch, «12hs às 14hs». «curso 3hs às 9hs» and «plantão 12hs às 19hs» are a length and a time */
export const betweenHs = (word: string): string => {
  const end = "(?:[:.]\\d{2})?\\s*hr?s";
  return `(?<=(?:0?[6-9]|1[01])\\s*hr?s\\s+)(?:${word})(?=\\s+\\d{1,2}${end})|(?<=12\\s*hr?s\\s+)(?:${word})(?=\\s+1[3-7]${end})`;
};

const TAG = /(?<=(?:^|\s)[#@])\S+/gu;
const FIRST_TAG = 0xe010;
/** Changes the phrase but for its tags: the name of a calendar or a place may have words of a time, «#grupo-3pm» */
export const outsideTags = (phrase: string, change: (phrase: string) => string): string => {
  // Stryker disable next-line ArrayDeclaration: without a tag none is asked for
  const tags = phrase.match(TAG) ?? [];
  let i = 0;
  const changed = change(phrase.replace(TAG, () => String.fromCharCode(FIRST_TAG + i++)));
  return changed.replace(/(?<=[#@])[\ue010-\uf8ff]/gu, (tag) => tags[tag.charCodeAt(0) - FIRST_TAG] ?? tag);
};

/** Digits no pattern sees, for a piece that must stay in the title as it is: characters of the private use area */
const HIDDEN_ZERO = 0xe000;
export const hideDigits = (piece: string): string => piece.replace(/\d/g, (digit) => String.fromCharCode(HIDDEN_ZERO + Number(digit)));
export const showDigits = (title: string): string => title.replace(/[\ue000-\ue009]/g, (hidden) => String(hidden.charCodeAt(0) - HIDDEN_ZERO));

/** «11 ночи» is 23, «12 ночи» 0, «2 ночи» 2 */
export const nightHour = (h: number): number => (h === 12 ? 0 : h + ([8, 9, 10, 11].includes(h) ? 12 : 0));

/** The part of the day of the end of a range, if the start has it too: «с 2 до 4 дня», «с 10 до 2 ночи», but «с 9 до 6 вечера»
 *  begins in the morning */
export const sharedPart = ([h, m]: [number, number], [endH, endM]: [number, number], part: string | undefined, toHour: (h: number, part?: string) => number): string | undefined =>
  part && (toHour(h, part) * 60 + m < endH * 60 + endM || /ноч/iu.test(part)) ? part : undefined;

/** A number with no mark of a time, up to six: a room or a table rather than an hour. Or a sum, «$20».
 *  `numbers`: where an hour always has its mark, any bare number. `prefix`: the words that make it an hour */
export const looseNumber = (prefix: string, numbers = "0?[1-6]"): string => `(?:(?<=\\p{Sc}\\s*)\\d+|(?<!(?<!\\p{L})(?:${prefix})\\s+)(?<![\\d:.,])(?:${numbers}))`;

/** Joins the ends of a range. Over the gap after a loose number only a word that means nothing else does, «call 2 tomorrow to
 *  3», or a dash before a sure time: «room 5 fri - 7 people» is no range */
export const joinsRange = (words: string, sureEnd: string, clearWords = words): string =>
  `(?:\\s*(?:-|–|—|${words})\\s*|\\s*${GAP}\\s*(?:(?:${clearWords})\\s*|[-–—]\\s*(?=${sureEnd})))`;

/** The first pattern found in the string is cut out of it */
export const takeFirst = (cut: Cut, patterns: RegExp[], accept: (m: RegExpMatchArray) => boolean = () => true) => {
  for (const pattern of patterns) {
    const found = cut.takeWhere(pattern, accept);
    if (found) return found;
  }
  return null;
};
