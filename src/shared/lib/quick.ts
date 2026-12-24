// Parsing an event from one line: «завтра 19:00 английский 50 мин #личное @Гдыня»
// or in English "tomorrow 7pm English class 50 min #personal". The language is the UI one.
// Each language has its own parser in quick-xx.ts; the shared part is in quick-core.ts.
import { lang as uiLang, t, type Lang } from "@/shared/i18n";
import { addDays, daysBetween, formatTime, formatTimeRange, formatWeekdayDayMonth, isSameDay, toDateKey, toTimeKey } from "./date";
import { MAYBE_SPACE, SPACES, WORD_MARK, capitalizeTitle, normalizeInput, placeMarks, type QuickCalendar, type QuickResult } from "./quick-core";
import { parseQuickEn } from "./quick-en";
import { parseQuickRu } from "./quick-ru";
import { parseQuickUk } from "./quick-uk";
import { parseQuickBe } from "./quick-be";
import { parseQuickBn } from "./quick-bn";
import { parseQuickAr } from "./quick-ar";
import { parseQuickHi } from "./quick-hi";
import { parseQuickZh } from "./quick-zh";
import { parseQuickJa } from "./quick-ja";
import { parseQuickKo } from "./quick-ko";
import { parseQuickDe } from "./quick-de";
import { parseQuickPt } from "./quick-pt";
import { parseQuickFr } from "./quick-fr";
import { parseQuickEs } from "./quick-es";
import { phraseLang } from "./quick-detect";

export type { QuickCalendar, QuickResult } from "./quick-core";

type Parser = (input: string, now: Date, calendars: QuickCalendar[]) => QuickResult;

/** A new UI language won't build without its own parser */
const PARSERS: Record<Lang, Parser> = {
  en: parseQuickEn,
  ru: parseQuickRu,
  uk: parseQuickUk,
  be: parseQuickBe,
  es: parseQuickEs,
  fr: parseQuickFr,
  pt: parseQuickPt,
  de: parseQuickDe,
  ja: parseQuickJa,
  ko: parseQuickKo,
  zh: parseQuickZh,
  hi: parseQuickHi,
  ar: parseQuickAr,
  bn: parseQuickBn,
};

export const parseQuick = (
  input: string,
  now: Date,
  calendars: QuickCalendar[] = [],
  language: Lang = uiLang,
): QuickResult => {
  const phrase = placeMarks(input);
  // inside a word is possible if the phrase has spaces of its own or its language has none
  const inWord = / /.test(input) || ["ja", "zh"].includes(phraseLang(input, language));
  // with no mark between letters there is one reading
  const readings = [...new Set([phrase, phrase.split(WORD_MARK).join(inWord ? MAYBE_SPACE : " ")])].map((text) => parseText(text, now, calendars, language));
  const [joined, apart = joined] = readings;
  const [left, leftApart] = [joined, apart].map(({ title }) => title.replaceAll(" ", "").length);
  // «tomor\u200brow»: whole, the word is known and gone from the title
  const shortestWhole = Math.min(...phrase.split(/[^\p{L}\p{M}\u200b]/u).filter((word) => WORD_MARK.test(word)).map((word) => word.replaceAll("\u200b", "").length));
  if (leftApart - left >= shortestWhole) return joined;
  const sameTime = joined.start.getTime() === apart.start.getTime();
  // the mark is in the title
  return left === leftApart && sameTime && inWord ? joined : apart;
};

const parseText = (
  input: string,
  now: Date,
  calendars: QuickCalendar[],
  language: Lang,
): QuickResult => {
  // for the parsers two spaces in a row show where a piece was cut out, so the ones a person typed become one
  const text = normalizeInput(input).replace(new RegExp(SPACES, "g"), " ");
  const phraseLanguage = phraseLang(text, language);
  const parsed = PARSERS[phraseLanguage](text, now, calendars);
  const result = { ...parsed, title: capitalizeTitle(parsed.title.replaceAll(MAYBE_SPACE, " "), phraseLanguage) };
  // «в 25:30» is not dropped quietly turning the event into an all-day one: the hint asks to check the time
  return impossibleClock(text) ? { ...result, start: new Date(NaN), end: new Date(NaN) } : result;
};

/** a time written with a colon that the clock doesn't have: «25:30», «9:75» */
const impossibleClock = (text: string): boolean =>
  [...text.matchAll(/(?<!\d)(\d{1,2}):(\d{2})(?!\d)/g)].some((m) => Number(m[1]) > 23 || Number(m[2]) > 59);

export const hasValidQuickDate = (r: QuickResult): boolean => !Number.isNaN(r.start.getTime());

/** Form draft from a parsed line */
export const quickToDraft = (r: QuickResult, fallbackCalendarId: string) => {
  const validDate = hasValidQuickDate(r);
  return {
    calendarId: r.calendarId ?? fallbackCalendarId,
    title: r.title,
    allDay: r.allDay,
    startDate: validDate ? toDateKey(r.start) : "",
    startTime: validDate ? toTimeKey(r.start) : "",
    // in the form the last day of an all-day event is inclusive
    endDate: validDate ? toDateKey(r.allDay ? addDays(r.end, -1) : r.end) : "",
    endTime: validDate ? toTimeKey(r.end) : "",
    location: r.location ?? "",
    description: "",
    recurrence: [] as string[],
  };
};

/** «Чт, 5 ноября · 19:00–19:50» for the hint under the input */
export const quickWhen = (r: QuickResult): string => {
  if (!hasValidQuickDate(r)) return t.errors.checkDateTime;
  const day = formatWeekdayDayMonth(r.start);
  if (r.allDay) {
    const last = addDays(r.end, -1);
    const days = isSameDay(last, r.start) ? day : `${day}–${formatWeekdayDayMonth(last)}`;
    return `${days} · ${t.common.allDayLower}`;
  }
  const days = daysBetween(r.start, r.end);
  if (days > 1) return `${day}, ${formatTime(r.start)}–${formatWeekdayDayMonth(r.end)}, ${formatTime(r.end)}`;
  return `${day} · ${formatTimeRange(r.start, r.end)}${days ? ` ${t.quick.nextDay}` : ""}`;
};
