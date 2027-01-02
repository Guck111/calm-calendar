// A day of the month right before an hour: "Friday 13 at 8", when that Friday is the 13th, and «dia 9 às 14h». It is given to
// the parser as a date, when the phrase has no other day and no number that nothing explains. In French and Portuguese
// «sexta 13 às 18h» may be a range, so there only a word of a date makes a number a day.
import type { Lang } from "@/shared/i18n";
import { addDays, startOfDay } from "./date";
import { WEEKDAYS as BE_WEEKDAYS } from "./quick-be";
import { mondayIndex, re, type QuickResult } from "./quick-core";
import { DE_WEEKDAYS } from "./quick-de";
import { WEEKDAYS as EN_WEEKDAYS } from "./quick-en";
import { ES_DATE_WORD, ES_WEEKDAYS } from "./quick-es";
import { FR_WEEKDAYS } from "./quick-fr";
import { PT_DATE_WORD, PT_WEEKDAYS } from "./quick-pt";
import { WEEKDAYS as RU_WEEKDAYS } from "./quick-ru";
import { WEEKDAYS as UK_WEEKDAYS } from "./quick-uk";
import { tagsOf, withoutTags } from "./quick-whole";
import { NOT_AMOUNT } from "./quick-words";

/** Pieces of regular expressions */
type DatedWords = {
  /** from Monday */
  weekdays: string[];
  /** before a weekday */
  on: string;
  /** the number, its group is the day */
  number?: string;
  /** what makes a number a day with no weekday */
  dateWord?: string;
  /** a number right after a weekday may begin a range: it is a day only after the word of a date */
  hasRanges?: boolean;
  at: string;
  /** the date as the parser of the language reads it */
  written: (day: number, month: number) => string;
};

/** In Ukrainian and Belarusian */
const IN = "[уўв]";
const NUMBER = "(\\d{1,2})";
/** «cada dia», «segundo día» */
const OTHER_DAY = "(?<!(?:cada|segundo)\\s+)";
/** «férias dia 9 a 14» is to the 14th: with no «s» the hour has a mark of its own, «a 14h», «a 14:30», «à 1 da tarde» */
const PT_AT = "[àa]s|[àa](?=\\s+\\d{1,2}(?:\\s*h(?:r?s|oras?)?(?!\\p{L})|[:.]\\d|\\s+da\\s+(?:manh[ãa]|tarde|noite)))";
const slashed = (day: number, month: number) => `${day}/${month}`;
const dotted = (day: number, month: number) => `${day}.${month}`;

const WORDS: Partial<Record<Lang, DatedWords>> = {
  en: {
    weekdays: EN_WEEKDAYS,
    on: "(?:on|this|next)",
    number: `(?:the\\s+)?${NUMBER}(?:st|nd|rd|th)?`,
    at: "at",
    written: (day, month) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][month - 1]} ${day}`,
  },
  ru: { weekdays: RU_WEEKDAYS, on: "во?", at: "в", written: dotted },
  uk: { weekdays: UK_WEEKDAYS, on: IN, at: "об?", written: dotted },
  be: { weekdays: BE_WEEKDAYS, on: IN, at: "а", written: dotted },
  de: { weekdays: DE_WEEKDAYS, on: "(?:am|diesen|kommenden|(?:am\\s+)?n[äa]chste[nrms]?)", number: `(?:den\\s+)?${NUMBER}\\.?`, at: "um|gegen", written: (day, month) => `${day}.${month}.` },
  es: { weekdays: ES_WEEKDAYS, on: "(?:el|este|(?:el\\s+)?pr[óo]xim[oa])", dateWord: `${OTHER_DAY}(?:${ES_DATE_WORD})`, at: "a\\s+las?", written: slashed },
  fr: { weekdays: FR_WEEKDAYS, on: "(?:le|ce)", dateWord: "(?<!-)le", hasRanges: true, at: "à", written: slashed },
  pt: { weekdays: PT_WEEKDAYS, on: "(?:n[ao]|nest[ae]|est[ae]|(?:n[ao]\\s+)?pr[óo]xim[oa])", dateWord: `${OTHER_DAY}(?:${PT_DATE_WORD})`, hasRanges: true, at: PT_AT, written: slashed },
};

/** The next five such weekdays: nobody says "Friday 13" of a Friday further away */
const WEEKDAY_DAYS = 7 * 5;
const MONTH_DAYS = 62;

/** "next Friday 13" said on Friday the 13th is another day */
const NEXT = /next|n[äa]chst|pr[óo]xim/iu;

const dayAhead = (now: Date, number: number, weekday?: number): Date | undefined =>
  Array.from({ length: weekday === undefined ? MONTH_DAYS : WEEKDAY_DAYS }, (_, i) => addDays(startOfDay(now), i)).find(
    (day) => day.getDate() === number && (weekday === undefined || mondayIndex(day) === weekday),
  );

type Found = { from: number; to: number; date: Date };

const datesIn = (text: string, { weekdays, on, number = NUMBER, dateWord, hasRanges, at }: DatedWords, now: Date): Found[] => {
  const between = dateWord ? `(?:(?:${dateWord})\\s+)${hasRanges ? "" : "?"}` : "";
  const find = (words: string, weekday?: number): Found[] =>
    [...text.matchAll(new RegExp(re(`${words}${number}(?=,?\\s+(?:${at})\\s+\\d{1,2}(?:[:.,]\\d{1,2})?(?!\\d|[:.,]\\d)${NOT_AMOUNT})`).source, "giu"))].flatMap((match) => {
      const date = dayAhead(NEXT.test(match[0]) ? addDays(now, 1) : now, Number(match[1]), weekday);
      return date ? [{ from: match.index, to: match.index + match[0].length, date }] : [];
    });
  const named = weekdays.flatMap((day, i) => find(`(?:${on}\\s+)?(?:${day})\\.?,?\\s+${between}`, i));
  const alone = dateWord ? find(`(?:${dateWord})\\s+`) : [];
  // «sexta dia 13» is one day and not two
  return [...named, ...alone.filter(({ to }) => !named.some((one) => one.to === to))];
};

/** The event of a phrase with exactly one such day; null: it has none, or another day or number beside it */
export const readDated = (phrase: string, lang: Lang, now: Date, read: (phrase: string) => QuickResult): QuickResult | null => {
  const words = WORDS[lang];
  if (!words) return null;
  const [one, ...others] = datesIn(withoutTags(phrase), words, now);
  if (!one || others.length) return null;

  const written = words.written(one.date.getDate(), one.date.getMonth() + 1);
  const result = read(`${phrase.slice(0, one.from)}${written}${tagsOf(phrase.slice(one.from, one.to))}${phrase.slice(one.to)}`);
  if (result.allDay || result.start < now || /\d/u.test(result.title)) return null;
  // a weekday left in the title is a second day
  return read(result.title).title === result.title ? result : null;
};
