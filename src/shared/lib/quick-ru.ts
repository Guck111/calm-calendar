// Russian phrase parsing: «завтра 19:00 английский 50 мин #личное @Гдыня».
// Recognized pieces are cut out of the string, the rest becomes the title.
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
  "января|январь",
  "февраля|февраль",
  "марта|март",
  "апреля|апрель",
  "мая|май",
  "июня|июнь",
  "июля|июль",
  "августа|август",
  "сентября|сентябрь",
  "октября|октябрь",
  "ноября|ноябрь",
  "декабря|декабрь",
]);
/** from Monday */
const WEEKDAYS = [
  "пн|пон(?:едельник)?",
  "вт|втор(?:ник)?",
  "ср|сред[ау]?",
  "чт|четв(?:ерг)?",
  "пт|пятн(?:иц[ау])?|пятниц[ау]",
  "сб|суб(?:бот[ау])?",
  "вс|воскр(?:есенье)?",
];

const toHour = (h: number, part?: string): number => {
  if (!part) return h;
  const p = part.toLowerCase();
  if ((p.startsWith("веч") || p.startsWith("дня")) && h < 12) return h + 12;
  if (p.startsWith("ноч") && h === 12) return 0;
  if (p.startsWith("ноч") && h >= 8 && h < 12) return h + 12;
  return h;
};

/** Day of month without a month: in this month, and if it has passed — in the next one; «31» in November — no such day */
const monthDay = (today: Date, day: number): Date | null => {
  for (const shift of [0, 1, 2]) {
    const d = new Date(today.getFullYear(), today.getMonth() + shift, day);
    if (d.getDate() === day && d >= today) return d;
  }
  return null;
};

const parseDate = (cut: Cut, now: Date): Date | null => {
  const today = startOfDay(now);

  if (cut.take(re("послезавтра"))) return addDays(today, 2);
  if (cut.take(re("завтра"))) return addDays(today, 1);
  if (cut.take(re("сегодня"))) return today;

  const after = cut.take(re("через\\s+(\\d+)\\s+(дн(?:я|ей|ь)|недел(?:ю|и|ь))"));
  if (after) {
    const n = Number(after[1]);
    return addDays(today, after[2].toLowerCase().startsWith("нед") ? n * 7 : n);
  }

  // «5 ноября», «5 нояб»
  const named = cut.take(re(`(\\d{1,2})\\s+(${MONTHS.name})(?:${MONTHS.dot}\\s+${yearNear(now)}(?:\\s*(?:года|год|г)(?!\\p{L}))?)?`));
  if (named) {
    return upcomingDate(today, MONTHS.index(named[2]), Number(named[1]), named[3] ? Number(named[3]) : null);
  }

  // «05.11», «5.11.2026» — a date if the month is 1 to 12; «в 10.30» is a time, left alone
  const dotted = cut.take(re("(?<!(?<!\\p{L})в\\s)(0?[1-9]|[12]\\d|3[01])\\.(0?[1-9]|1[0-2])(?:\\.(\\d{4}|\\d{2}(?!:))(?:\\s*(?:года|год|г)(?!\\p{L}))?)?"));
  if (dotted) {
    return upcomingDate(today, Number(dotted[2]) - 1, Number(dotted[1]), dotted[3] ? Number(dotted[3].padStart(4, "20")) : null);
  }

  // «14-го», «14 числа», «…, 14» at the end of the string — the nearest such day of month
  const day =
    cut.take(re("(\\d{1,2})(?:-?го|\\s+числа)")) ?? cut.take(/,\s*(\d{1,2})\s*$/u);
  if (day) {
    const d = monthDay(today, Number(day[1]));
    if (d) return d;
  }

  // «пт», «в пятницу» — the nearest such day, including today
  for (let i = 0; i < WEEKDAYS.length; i++) {
    if (cut.take(re(`(?:во?\\s+)?(?:${WEEKDAYS[i]})`))) return nextWeekday(today, i);
  }
  return null;
};

const PART = "(утра|дня|вечера|ночи)";
const CLOCK = "(\\d{1,2})(?:[:.](\\d{2}))?";

const parseTime = (cut: Cut, end: string): TimeRange | null => {
  // «с 19 до 21», «19:00-20:30», «19–21»
  const range = cut.take(re(`(?:с\\s+)?${CLOCK}(?:\\s*${PART})?${joinsRange("до", "\\\\d{1,2}[:.]\\\\d{2}")}${CLOCK}(?:\\s*${PART})?`));
  if (range) {
    const endH = toHour(Number(range[4]), range[6]);
    // «с 2 до 4 дня» is all in the afternoon, «с 9 до 6 вечера» begins in the morning
    const sharesPart = range[6]?.toLowerCase().startsWith("ноч") || toHour(Number(range[1]), range[6]) <= endH;
    const h = toHour(Number(range[1]), range[3] ?? (sharesPart ? range[6] : undefined));
    const m = Number(range[2] ?? 0);
    const endM = Number(range[5] ?? 0);
    if (validTime(h, m) && validTime(endH, endM)) return { h, m, endH, endM };
  }
  // «19:00», «в 19.30», «в 7 вечера», «в 19»
  const exact = cut.take(re(`(?:в\\s+)?(\\d{1,2})[:.](\\d{2})(?:\\s*${PART})?`));
  if (exact) {
    const h = toHour(Number(exact[1]), exact[3]);
    const m = Number(exact[2]);
    if (validTime(h, m)) return { h, m };
  }
  const short = cut.take(re(`в\\s+(\\d{1,2})(?:\\s*${PART}|${end})(?!\\s*(?:мин(?:ут[аы]?)?|ч|час(?:а|ов)?)${R})`))
    // «7 вечера» without a preposition: from five on it is no number of evenings, that would be «5 вечеров»
    ?? cut.take(re(`(?:(?:в|к|с|до|после)\\s+)?([5-9]|1[0-2])\\s*${PART}`));
  if (short) {
    const h = toHour(Number(short[1]), short[2]);
    if (validTime(h, 0)) return { h, m: 0 };
  }
  return null;
};

const parseDuration = (cut: Cut): number | null => {
  if (cut.take(re("(?:на\\s+)?полчаса"))) return 30;
  const d = cut.take(re("(?:на\\s+)?(\\d+(?:[.,]\\d+)?)\\s*(мин(?:ут[аы]?)?|м|ч(?:ас(?:а|ов)?)?)"));
  if (!d) return null;
  const n = Number(d[1].replace(",", "."));
  return Math.round(d[2].toLowerCase().startsWith("ч") ? n * 60 : n);
};

// «пт 18 кино», «завтра 9 зарядка»: a number right after the day is the hour
const DAY_WORDS = [
  "сегодня",
  "завтра",
  "послезавтра",
  // not before a date: «пт 6 ноября»
  ...WEEKDAYS.map((w) => `(?:во?\\s+)?(?:${w})${shortDot()}(?!\\s+\\d{1,2}\\s+${MONTHS.name})`),
  `\\d{1,2}\\s+${MONTHS.name}${MONTHS.dot}`,
  "\\d{1,2}\\.\\d{1,2}(?:\\.(?:\\d{4}|\\d{2}))?",
].join("|");
const BARE_HOUR = new RegExp(
  `${L}(${DAY_WORDS})\\s+${HOUR}${NOT_AMOUNT}(?!\\s*(?:мин(?:ут[аы]?)?|м|ч|час(?:а|ов)?|дн(?:я|ей|ь)?|день|недел(?:ю|и|ь))${R})`,
  "iu",
);

const LOOSE = re(`${looseNumber(`с|в`)}\\s*$`);

/** end: what must not follow an hour */
const read = (phrase: string, end: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  const cut = cutter(phrase, LOOSE);
  const tags = takeTags(cut, calendars);
  const date = parseDate(cut, now);
  const time = parseTime(cut, end);
  const duration = parseDuration(cut);
  return assemble({ title: cleanTitle(cut.text, "в|во|с|на|до"), date, time, duration, ...tags }, now);
};

export const parseQuickRu = (input: string, now: Date, calendars: QuickCalendar[]): QuickResult =>
  hourAfterDay((phrase, end) => read(phrase, end, now, calendars), input, BARE_HOUR, "в");
