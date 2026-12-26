// English quick add: "tomorrow 7pm English class 50 min #personal @Office".
// Same flow as the Russian parser (quick.ts): recognised parts are cut out, the rest is the title.
import { addDays, startOfDay } from "./date";
import {
  GAP,
  L,
  NOT_SMALL_NUMBER,
  assemble,
  cleanTitle,
  cutter,
  nextWeekday,
  re,
  shortDot,
  takeTags,
  upcomingDate,
  validTime,
  type Cut,
  type QuickCalendar,
  type QuickResult,
  type TimeRange,
} from "./quick-core";
import { HOUR, NOT_AMOUNT, hourAfterDay, joinsRange, looseNumber, monthsOf, outsideTags, takeFirst, weekdayWithDate, yearNear } from "./quick-words";

const MONTHS = monthsOf([
  "january",
  "february|febuary",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
]);
const MONTH = `(${MONTHS.name})\\.?`;
/** Monday first */
export const WEEKDAYS = [
  "mon(?:day)?",
  "tue(?:s(?:day)?)?",
  "wed(?:nesday)?",
  "thu(?:r(?:s(?:day)?)?)?",
  "fri(?:day)?",
  "sat(?:urday)?",
  "sun(?:day)?",
];
const TO = "\\s*(?:-|–|—|to|until|till)\\s*";
const UNITS = "m|mins?|minutes?|h|hrs?|hours?";
const ORDINAL = "(?:st|nd|rd|th)?";
const DAY_BEFORE = new RegExp(`(?<![\\d:.,\\p{Sc}-])(?:0?[1-9]|[12]\\d|3[01])${ORDINAL}\\s+(?:of\\s+)?$`, "iu");
/** "5th of November": no number of a word before it */
const SURE_DAY = "\\d{1,2}(?:(?:st|nd|rd|th)\\s+(?:of\\s+)?|\\s+of\\s+)";
/** what a date like "5 Nov" stands after: nothing, a comma, a calendar or the place it was cut out of, a weekday, a time, a length. After a word, "Room 5 Nov 6", the number is the word's */
const BEFORE_DATE = `(?:^|,|\\s\\s|${GAP}|[#@]\\S+|${L}(?:on|noon|midnight|${WEEKDAYS.join("|")})\\.?|\\d[:.]\\d{2}|\\d\\s*[ap]\\.?m\\.?|${L}(?:at|to|until|till)\\s+\\d{1,2}|\\d\\s*[-–—]\\s*\\d{1,2}|(?:\\d\\s*|${L})(?:${UNITS})\\.?)\\s*`;
const [SURE_DAY_BEFORE, DATE_AFTER] = [SURE_DAY, BEFORE_DATE].map((before) => new RegExp(`(?:${before})$`, "iu"));
/** "at 7 Nov 6": the seven is an hour */
const HOUR_BEFORE = new RegExp(`(?:${L}(?:at|from|to|until|till)\\s+|[-–—]\\s*)$`, "iu");
/** "6 Nov 7 p.m.": the seven is not a day either */
const NO_DAY_AFTER = new RegExp(`^(?:\\s*[ap]\\.?m|${TO}\\d|\\s*(?:${UNITS})(?!\\p{L}))`, "iu");

/** "5 Nov 18:00" and "5 Nov 18" are the fifth: the number after the month is not the day */
const isDayFirst = (before: string, after: string): boolean => {
  const lead = before.replace(DAY_BEFORE, "");
  if (lead === before || HOUR_BEFORE.test(lead)) return false;
  return SURE_DAY_BEFORE.test(before) || DATE_AFTER.test(lead) || NO_DAY_AFTER.test(after);
};

type DateHit = { date: Date; evening?: boolean };

const parseDate = (cut: Cut, now: Date): DateHit | null => {
  const today = startOfDay(now);
  const YEAR = `(?:,?\\s+${yearNear(now)})?`;

  if (cut.take(re("(?:the\\s+)?day\\s+after\\s+tomorrow"))) return { date: addDays(today, 2) };
  if (cut.take(re("tomorrow|tmrw"))) return { date: addDays(today, 1) };
  if (cut.take(re("tonight"))) return { date: today, evening: true };
  if (cut.take(re("today"))) return { date: today };

  const after = cut.take(re("in\\s+(\\d+)\\s+(days?|weeks?)"));
  if (after) {
    const n = Number(after[1]);
    return { date: addDays(today, after[2].toLowerCase().startsWith("week") ? n * 7 : n) };
  }

  // "Nov 5", "November 5th, 2027"
  const monthFirst = cut.takeWhere(re(`(?:(?<!-)on\\s+)?${MONTH}\\s+(\\d{1,2})${ORDINAL}${YEAR}`), (m) => {
    const [phrase, at] = [m.input as string, m.index as number];
    return /on\s/iu.test(m[0]) || !isDayFirst(phrase.slice(0, at), phrase.slice(at + m[0].length));
  });
  if (monthFirst) {
    const year = monthFirst[3] ? Number(monthFirst[3]) : null;
    return { date: upcomingDate(today, MONTHS.index(monthFirst[1]), Number(monthFirst[2]), year) };
  }
  // "5 Nov", "5th of November"
  const dayFirst = cut.take(re(`(?:(?<!-)on\\s+)?(\\d{1,2})${ORDINAL}\\s+(?:of\\s+)?${MONTH}${YEAR}`));
  if (dayFirst) {
    const year = dayFirst[3] ? Number(dayFirst[3]) : null;
    return { date: upcomingDate(today, MONTHS.index(dayFirst[2]), Number(dayFirst[1]), year) };
  }

  // "fri", "on Friday" — the nearest one, today included; "next friday" skips today
  for (let i = 0; i < WEEKDAYS.length; i++) {
    const m = cut.take(re(`(?:(on|next)\\s+)?(?:${WEEKDAYS[i]})`));
    if (m) return { date: nextWeekday(today, i, m[1]?.toLowerCase() === "next") };
  }
  return null;
};

const PART = "([ap])\\.?m\\.?";
const CLOCK = "(\\d{1,2})(?::(\\d{2}))?";
const DOT_CLOCK = "(\\d{1,2})(?:[:.]([0-5]\\d))?";
const SURE_END = `\\d{1,2}(?::\\d{2}|(?:\\.\\d{2})?\\s*[ap]\\.?m)`;
const DASH = joinsRange("(?!)", SURE_END);
const JOINS = joinsRange("to|until|till", SURE_END);
/** Minutes after a dot make a time after "from", with a dash and before am or pm: "pay 10.50 to Ola" is a sum */
const RANGES = [
  `(?:from\\s+)?${DOT_CLOCK}\\s*(?:${PART})?${JOINS}${DOT_CLOCK}\\s*(?:${PART})`,
  `${DOT_CLOCK}\\s*(?:${PART})${JOINS}${DOT_CLOCK}\\s*(?:${PART})?`,
  `from\\s+${DOT_CLOCK}\\s*(?:${PART})?${JOINS}${DOT_CLOCK}\\s*(?:${PART})?`,
  `${DOT_CLOCK}\\s*(?:${PART})?${DASH}${DOT_CLOCK}\\s*(?:${PART})?`,
  `${CLOCK}\\s*(?:${PART})?${JOINS}${CLOCK}\\s*(?:${PART})?`,
].map(re);
const EXACT = ["(?:at\\s+)?(\\d{1,2}):(\\d{2})", "at\\s+(\\d{1,2})\\.([0-5]\\d)"].map(re);

/** 12-hour clock to 24: 12am is midnight, 12pm is noon */
const to24 = (h: number, part?: string): number => {
  if (!part) return h;
  const pm = part.toLowerCase() === "p";
  if (h === 12) return pm ? 12 : 0;
  return pm ? h + 12 : h;
};

const parseTime = (cut: Cut, evening: boolean, end: string): TimeRange | null => {
  if (cut.take(re("(?:at\\s+)?noon"))) return { h: 12, m: 0 };
  if (cut.take(re("(?:at\\s+)?midnight"))) return { h: 0, m: 0 };

  // "7-9pm", "from 2 to 3:30pm", "19:00-20:30", "11am-1pm"
  const range = takeFirst(cut, RANGES);
  if (range) {
    const [startH, m, endH, em] = [1, 2, 4, 5].map((i) => Number(range[i] ?? 0));
    const endPart = range[6];
    // "7-9pm": the start takes the end's am/pm, unless that would not put it before the end ("11-1pm", "6-6pm")
    const isLater = startH * 60 + m >= endH * 60 + em;
    const h = to24(startH, range[3] ?? (endPart?.toLowerCase() === "p" && isLater ? undefined : endPart));
    const eh = to24(endH, endPart);
    if (validTime(h, m) && validTime(eh, em)) return { h, m, endH: eh, endM: em };
  }

  // "7pm", "at 7:30 pm"
  const withPart = cut.take(re(`(?:at\\s+)?${DOT_CLOCK}\\s*${PART}`));
  if (withPart) {
    const h = to24(Number(withPart[1]), withPart[3]);
    const m = Number(withPart[2] ?? 0);
    if (validTime(h, m)) return { h, m };
  }

  // "19:00", "at 7:30", "at 7.30"; "tonight at 8" means 20:00
  const evening24 = (h: number) => (evening && h < 12 ? h + 12 : h);
  const exact = takeFirst(cut, EXACT);
  if (exact) {
    const h = evening24(Number(exact[1]));
    const m = Number(exact[2]);
    if (validTime(h, m)) return { h, m };
  }
  const short = cut.take(re(`at\\s+(\\d{1,2})${end}(?!\\s*(?:m|mins?|minutes?|h|hrs?|hours?|days?|weeks?)(?![\\p{L}]))`));
  if (short) {
    const h = evening24(Number(short[1]));
    if (validTime(h, 0)) return { h, m: 0 };
  }
  return null;
};

const parseDuration = (cut: Cut): number | null => {
  if (cut.take(re("(?:for\\s+)?half\\s+an?\\s+hour"))) return 30;
  const d = cut.take(re("(?:for\\s+)?(\\d+(?:[.,]\\d+)?)\\s*(m|mins?|minutes?|h|hrs?|hours?)"));
  if (!d) return null;
  const n = Number(d[1].replace(",", "."));
  return Math.round(d[2].toLowerCase().startsWith("h") ? n * 60 : n);
};

// "fri 18 cinema", "tomorrow 9 gym": a number right after a day is an hour
const DAY_WORDS = [
  "today",
  "tonight",
  "tomorrow",
  "tmrw",
  // not the day of a date: "Fri 6 Nov"
  ...WEEKDAYS.map((w) => `(?:(?:on|next)\\s+)?(?:${w})${shortDot(5)}(?!\\s+\\d{1,2}\\s+${MONTHS.name})`),
  // before "Nov 6 10", so that "Room 5 Nov 6" does not become the fifth
  `(?:(?<!-)on\\s+)?(?:(?<=${BEFORE_DATE})\\d{1,2}\\s+|${SURE_DAY})${MONTHS.name}${MONTHS.dot}${NOT_SMALL_NUMBER}`,
  `(?:(?<!-)on\\s+)?(?<!${BEFORE_DATE}\\d{1,2}\\s+|${SURE_DAY})${MONTHS.name}\\.?\\s+\\d{1,2}${ORDINAL}`,
].join("|");
const BARE_HOUR = new RegExp(
  `${L}(${DAY_WORDS})\\s+${HOUR}${NOT_AMOUNT}(?!\\s*(?:[ap]\\.?m|m|mins?|minutes?|h|hrs?|hours?|days?|weeks?|st|nd|rd|th|of)(?![\\p{L}]))`,
  "iu",
);

const LOOSE = re(`${looseNumber("from|at")}\\s*$`);

/** end: what must not follow an hour */
const read = (phrase: string, end: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  const cut = cutter(phrase, LOOSE);
  const tags = takeTags(cut, calendars);
  const date = parseDate(cut, now);
  const time = parseTime(cut, date?.evening ?? false, end);
  const duration = parseDuration(cut);
  const title = cleanTitle(cut.text, "at|on|from|for|in|to|by");
  return assemble({ title, date: date?.date ?? null, time, duration, ...tags }, now);
};

/** "monday 9 at 5 High Park Road": the number after "at" is of a house. Not "at 7 at St Mary's", "at 8 pm Street party", and
 *  not the words that are more than streets: "at 7 tennis court" */
const NO_STREET = "(?!\\d*(?: (?!(?:[ap]m|at|in|on|for|with|the|near|by|to|and) )[\\p{L}'’]+){1,3} (?:street|avenue|ave|road|rd|lane|boulevard|blvd|square|st(?=\\.|\\s*(?:[,#@]|$)))(?!\\p{L}))";

/** parseText has left one space between two words */
const WITH_DATE = {
  weekdays: WEEKDAYS, before: "on", next: "next", number: "(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?", hour: `at (?:\\d${NO_STREET}|noon|midnight)`,
  // «on»: after «1 on 1» the month would take that number for its day
  asDate: (day: Date) => `on ${day.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" })}`,
};

export const parseQuickEn = (input: string, now: Date, calendars: QuickCalendar[], sure?: boolean): QuickResult => {
  const parse = (text: string, isSure?: boolean) => hourAfterDay((phrase, end) => read(phrase, end, now, calendars), text, BARE_HOUR, "at", isSure);
  return parse(outsideTags(input, (phrase) => weekdayWithDate(phrase, now, WITH_DATE, (text) => parse(text, true), (text) => parseDate(cutter(text, LOOSE), now) !== null)), sure);
};
