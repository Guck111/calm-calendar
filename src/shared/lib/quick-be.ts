// Belarusian phrase parsing: «заўтра а 19:00 англійская 50 хв #асабістае @Мінск».
// Built like the Russian one (quick-ru.ts): recognized pieces are cut out, the rest is the title.
import { addDays, startOfDay } from "./date";
import {
  L,
  R,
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
import { HOUR, NOT_AMOUNT, hourAfterDay, joinsRange, looseNumber, monthsOf, yearNear } from "./quick-words";

const MONTHS = monthsOf([
  "студзеня/5|студзень/5",
  "лютага|люты",
  "сакавіка|сакавік",
  "красавіка/4|красавік/4",
  "мая|май",
  "чэрвеня/4|чэрвень/4",
  "ліпеня|ліпень",
  "жніўня/2|жнівень/2",
  "верасня|верасьня|верасень",
  "кастрычніка/4|кастрычнік/4",
  "лістапада/4|лістападу/4",
  "снежня/4|сьнежня/5|снежань/4",
]);
/** from Monday */
const WEEKDAYS = [
  "пн|пан(?:ядзел(?:ак|ка))?",
  "аў|аўт(?:ор(?:ак|ка))?",
  "ср|серад[аыу]?",
  "чц|чт|чацв(?:ер(?:га)?)?",
  "пт|пятн(?:іц[аыу])?|пятніц[аыу]",
  "сб|суб(?:от[аыу])?",
  "нд|нядз(?:ел[яюі])?",
];

/** «у» after a vowel is written as «ў» */
const IN = "[уўв]";

const toHour = (h: number, part?: string): number => {
  if (!part) return h;
  const p = part.toLowerCase();
  if ((p.startsWith("веч") || p.startsWith("дня")) && h < 12) return h + 12;
  if (p.startsWith("ноч") && h === 12) return 0;
  if (p.startsWith("ноч") && h >= 8 && h < 12) return h + 12;
  return h;
};

/** Day of month without a month: in this month, and if it has passed — in the next one */
const monthDay = (today: Date, day: number): Date | null => {
  for (const shift of [0, 1, 2]) {
    const d = new Date(today.getFullYear(), today.getMonth() + shift, day);
    if (d.getDate() === day && d >= today) return d;
  }
  return null;
};

const parseDate = (cut: Cut, now: Date): Date | null => {
  const today = startOfDay(now);

  if (cut.take(re("паслязаўтра"))) return addDays(today, 2);
  if (cut.take(re("заўтра"))) return addDays(today, 1);
  if (cut.take(re("сёння"))) return today;

  const after = cut.take(re("праз\\s+(\\d+)\\s+(дн(?:і|яў)|дзень|дзён|тыд(?:зень|ні|няў))"));
  if (after) {
    const n = Number(after[1]);
    return addDays(today, after[2].toLowerCase().startsWith("тыд") ? n * 7 : n);
  }

  // «5 лістапада», «5 ліст»
  const named = cut.take(re(`(\\d{1,2})\\s+(${MONTHS.name})(?:${MONTHS.dot}\\s+${yearNear(now)}(?:\\s*(?:года|год|г)(?!\\p{L}))?)?`));
  if (named) {
    return upcomingDate(today, MONTHS.index(named[2]), Number(named[1]), named[3] ? Number(named[3]) : null);
  }

  // «05.11», «5.11.2026»; «а 10.30» is a time
  const dotted = cut.take(re(`(?<!${L}(?:а|${IN})\\s)(0?[1-9]|[12]\\d|3[01])\\.(0?[1-9]|1[0-2])(?:\\.(\\d{4}|\\d{2}(?!:))(?:\\s*(?:года|год|г)(?!\\p{L}))?)?`));
  if (dotted) {
    return upcomingDate(today, Number(dotted[2]) - 1, Number(dotted[1]), dotted[3] ? Number(dotted[3].padStart(4, "20")) : null);
  }

  // «14-га», «14 чысла», «…, 14» at the end
  const day = cut.take(re("(\\d{1,2})(?:-?га|\\s+чысла)")) ?? cut.take(/,\s*(\d{1,2})\s*$/u);
  if (day) {
    const d = monthDay(today, Number(day[1]));
    if (d) return d;
  }

  // «пт», «у пятніцу» — the nearest such day, including today
  for (let i = 0; i < WEEKDAYS.length; i++) {
    if (cut.take(re(`(?:${IN}\\s+)?(?:${WEEKDAYS[i]})`))) return nextWeekday(today, i);
  }
  return null;
};

const PART = "(раніцы|дня|вечара|ночы)";
const CLOCK = "(\\d{1,2})(?:[:.](\\d{2}))?";

const parseTime = (cut: Cut, end: string): TimeRange | null => {
  // «з 19 да 21», «19:00-20:30»
  const range = cut.take(re(`(?:(?:з|ад)\\s+)?${CLOCK}(?:\\s*${PART})?${joinsRange("да", "\\\\d{1,2}[:.]\\\\d{2}")}${CLOCK}(?:\\s*${PART})?`));
  if (range) {
    const endH = toHour(Number(range[4]), range[6]);
    // «с 2 до 4 дня» is all in the afternoon, «с 9 до 6 вечера» begins in the morning
    const sharesPart = range[6]?.toLowerCase().startsWith("ноч") || toHour(Number(range[1]), range[6]) <= endH;
    const h = toHour(Number(range[1]), range[3] ?? (sharesPart ? range[6] : undefined));
    const m = Number(range[2] ?? 0);
    const endM = Number(range[5] ?? 0);
    if (validTime(h, m) && validTime(endH, endM)) return { h, m, endH, endM };
  }
  // «19:00», «а 19.30»
  const exact = cut.take(re(`(?:(?:а|${IN})\\s+)?(\\d{1,2})[:.](\\d{2})(?:\\s*${PART})?`));
  if (exact) {
    const h = toHour(Number(exact[1]), exact[3]);
    const m = Number(exact[2]);
    if (validTime(h, m)) return { h, m };
  }
  // «а 7 вечара», «у 19»
  const short = cut.take(re(`(?:а|${IN})\\s+(\\d{1,2})(?:\\s*${PART}|${end})(?!\\s*(?:хв(?:ілін[аыу]?)?|гадз(?:ін[аыу]?)?|г)${R})`))
    // «7 вечара» without a preposition: from five on it is no number of evenings, that would be «5 вечароў»
    ?? cut.take(re(`(?:(?:а|${IN}|з|ад|да|пасля)\\s+)?([5-9]|1[0-2])\\s*${PART}`));
  if (short) {
    const h = toHour(Number(short[1]), short[2]);
    if (validTime(h, 0)) return { h, m: 0 };
  }
  return null;
};

const parseDuration = (cut: Cut): number | null => {
  if (cut.take(re("(?:на\\s+)?паўгадзіны"))) return 30;
  const d = cut.take(re("(?:на\\s+)?(\\d+(?:[.,]\\d+)?)\\s*(хв(?:ілін[аыу]?)?|м|гадз(?:ін[аыу]?)?|г)"));
  if (!d) return null;
  const n = Number(d[1].replace(",", "."));
  return Math.round(d[2].toLowerCase().startsWith("г") ? n * 60 : n);
};

// «пт 18 кіно», «заўтра 9 зарадка»: a number right after the day is the hour
const DAY_WORDS = [
  "сёння",
  "заўтра",
  "паслязаўтра",
  // not before a date: «пт 6 лістапада»
  ...WEEKDAYS.map((w) => `(?:${IN}\\s+)?(?:${w})${shortDot()}(?!\\s+\\d{1,2}\\s+${MONTHS.name})`),
  `\\d{1,2}\\s+${MONTHS.name}${MONTHS.dot}`,
  "\\d{1,2}\\.\\d{1,2}(?:\\.(?:\\d{4}|\\d{2}))?",
].join("|");
const BARE_HOUR = new RegExp(
  `${L}(${DAY_WORDS})\\s+${HOUR}${NOT_AMOUNT}(?!\\s*(?:хв(?:ілін[аыу]?)?|м|г|гадз(?:ін[аыу]?)?|дн(?:і|яў)|дзень|дзён|тыд(?:зень|ні|няў))${R})`,
  "iu",
);

const LOOSE = re(`${looseNumber(`з|ад|а|${IN}`)}\\s*$`);

/** end: what must not follow an hour */
const read = (phrase: string, end: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  const cut = cutter(phrase, LOOSE);
  const tags = takeTags(cut, calendars);
  const date = parseDate(cut, now);
  const time = parseTime(cut, end);
  const duration = parseDuration(cut);
  return assemble({ title: cleanTitle(cut.text, "у|ў|в|а|з|ад|на|да"), date, time, duration, ...tags }, now);
};

export const parseQuickBe = (input: string, now: Date, calendars: QuickCalendar[]): QuickResult =>
  hourAfterDay((phrase, end) => read(phrase, end, now, calendars), input, BARE_HOUR, "а");
