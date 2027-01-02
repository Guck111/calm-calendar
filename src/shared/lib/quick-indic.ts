// Phrase parsing for Hindi and Bengali. The part of day comes before the hour, the hour word after:
// «शाम 7 बजे», «সন্ধ্যা 7টায়»; «साढ़े 7» — half past seven; a range — «7 से 9 बजे तक».
// The language provides the vocabulary (IndicVocab), the patterns are shared. All patterns and the string are normalized to NFC.
import { addDays, startOfDay } from "./date";
import {
  assemble,
  cleanTitle,
  cutter,
  endAfter,
  nextWeekday,
  re,
  takeTags,
  upcomingDate,
  validTime,
  type Cut,
  type QuickCalendar,
  type QuickResult,
  type TimeRange,
} from "./quick-core";
import { monthsOf, yearNear } from "./quick-words";

/** All fields are pieces of regular expressions without capturing groups, except where stated */
export type IndicVocab = {
  today: string;
  tomorrow: string;
  dayAfterTomorrow: string;
  /** "this evening": «8 बजे» means 20:00 */
  tonight: string;
  /** one group — the number: «3 दिन बाद» */
  inDays: string;
  inWeeks: string;
  /** 12 month names from January (English variants allowed) */
  months: string[];
  /** number suffix in a date: Bengali «৫ই নভেম্বর» */
  ordinal?: string;
  /** 7 weekdays from Monday */
  weekdays: string[];
  /** what comes after a weekday: «शुक्रवार को», «শুক্রবারে» */
  weekdaySuffix: string;
  /** what comes after a date: «6 नवंबर को» */
  dateSuffix?: string;
  /** "next" before a weekday */
  next: string;
  am: string;
  pm: string;
  /** night: 9 is 21, and 2 is 2 at night */
  night: string;
  /** hour word after the number: «बजे», «টায়» */
  hourWord: string;
  /** "half", "quarter past", "quarter to" before the number */
  half: string;
  quarterPast: string;
  quarterTo: string;
  /** "one and a half", "two and a half" instead of a number */
  oneAndHalf: string;
  twoAndHalf: string;
  /** between the start and end of a range and after the end */
  from: string;
  until: string;
  midnight: string;
  minute: string;
  hour: string;
  halfHour: string;
  /** "for" after a duration */
  forWord: string;
  prepositions: string;
};

/** what makes a number a sum, a distance or a weight */
const AMOUNT = "रुपये|रुपए|रुपया|रु|किमी|किलोमीटर|किलो|किग्रा|मीटर|लीटर|लाख|करोड़|हज़ार|हजार|টাকা|কিমি|কিলোমিটার|কিলো|কেজি|মিটার|লিটার|লাখ|কোটি|হাজার".normalize("NFC");

type Part = "am" | "pm" | "night";

export const makeIndicParser = (raw: IndicVocab) => {
  const v = Object.fromEntries(
    Object.entries(raw).map(([k, val]) => [k, Array.isArray(val) ? val.map((s) => s.normalize("NFC")) : val.normalize("NFC")]),
  ) as IndicVocab;

  const MONTHS = monthsOf(v.months);

  type DateHit = { date: Date; evening?: boolean };

  const ORD = v.ordinal ? `(?:${v.ordinal})?` : "";

  const AFTER_DATE = v.dateSuffix ? `(?:${v.dateSuffix})?` : "";

  const parseDate = (cut: Cut, now: Date): DateHit | null => {
    const today = startOfDay(now);
    if (cut.take(re(v.dayAfterTomorrow))) return { date: addDays(today, 2) };
    if (cut.take(re(v.tonight))) return { date: today, evening: true };
    if (cut.take(re(v.tomorrow))) return { date: addDays(today, 1) };
    if (cut.take(re(v.today))) return { date: today };

    const days = cut.take(re(v.inDays));
    if (days) return { date: addDays(today, Number(days[1])) };
    const weeks = cut.take(re(v.inWeeks));
    if (weeks) return { date: addDays(today, Number(weeks[1]) * 7) };

    // «5 नवंबर», «৫ই নভেম্বর 2027», «5 Nov»
    const named = cut.take(re(`(\\d{1,2})${ORD}\\s+(${MONTHS.name})(?:\\s+${yearNear(now)})?${AFTER_DATE}`));
    if (named) return { date: upcomingDate(today, MONTHS.index(named[2]), Number(named[1]), named[3] ? Number(named[3]) : null) };
    // «12/11» — in India and Bangladesh the day comes first
    const numeric = cut.take(re(`(0?[1-9]|[12]\\d|3[01])/(0?[1-9]|1[0-2])(?:/(\\d{4}))?${AFTER_DATE}`));
    if (numeric) {
      return { date: upcomingDate(today, Number(numeric[2]) - 1, Number(numeric[1]), numeric[3] ? Number(numeric[3]) : null) };
    }

    for (let i = 0; i < v.weekdays.length; i++) {
      const m = cut.take(re(`(?:(${v.next})\\s+)?(?:${v.weekdays[i]})(?:${v.weekdaySuffix})?`));
      if (m) return { date: nextWeekday(today, i, Boolean(m[1])) };
    }
    return null;
  };

  const NOT_AMOUNT = `(?!\\s*(?:\\p{Sc}|(?:${AMOUNT}|${v.hour})(?![\\p{L}\\p{M}])))`;
  const NUM = `(?:\\d{1,2}(?::\\d{2}|\\.[0-5]\\d${NOT_AMOUNT})?|${v.oneAndHalf}|${v.twoAndHalf})`;
  const NOT_DURATION = `(?!\\s*(?:${v.minute}|${v.hour})(?![\\p{L}\\p{M}]))`;
  const CLOCK = `(?:(?:${v.am}|${v.pm}|${v.night})\\s*)?(?:(?:${v.half}|${v.quarterPast}|${v.quarterTo})\\s*)?${NUM}${NOT_DURATION}(?:\\s*(?:${v.hourWord}))?`;
  const ONE = new RegExp(
    `^(?:(${v.am})|(${v.pm})|(${v.night}))?\\s*(?:(${v.half})|(${v.quarterPast})|(${v.quarterTo}))?\\s*` +
      `(?:(\\d{1,2})(?:([:.])(\\d{2}))?|(${v.oneAndHalf})|(${v.twoAndHalf}))\\s*(${v.hourWord})?$`,
    "iu",
  );

  type Clock = { h: number; m: number; part?: Part; marked: boolean };

  /** dotted: «7.30» is a time with no other mark */
  const readClock = (s: string, dotted = false): Clock | null => {
    const g = s.trim().match(ONE);
    if (!g) return null;
    const part: Part | undefined = g[1] ? "am" : g[2] ? "pm" : g[3] ? "night" : undefined;
    let h = Number(g[7] ?? 0);
    let m = Number(g[9] ?? 0);
    if (g[10]) [h, m] = [1, 30];
    if (g[11]) [h, m] = [2, 30];
    if (g[4]) m = 30;
    if (g[5]) m = 15;
    if (g[6]) [h, m] = [h - 1, 45];
    // a bare number is not a time, «99.50» may be a sum; «डेढ़» without «बजे» is more likely a duration
    const marked = Boolean(part || g[4] || g[5] || g[6] || g[8] === ":" || (g[8] && dotted) || g[12]);
    return { h, m, part, marked };
  };

  const to24 = (h: number, part: Part | undefined, evening: boolean): number => {
    if (part === "pm") return h < 12 ? h + 12 : h;
    if (part === "am") return h === 12 ? 0 : h;
    if (part === "night" || evening) {
      if (h === 12) return 0;
      return h >= 6 && h < 12 ? h + 12 : h;
    }
    return h;
  };

  const parseTime = (cut: Cut, evening: boolean): TimeRange | null => {
    if (cut.take(re(v.midnight))) return { h: 0, m: 0 };

    const pair = (m: RegExpMatchArray) => [readClock(m[1], evening), readClock(m[2], evening)] as const;
    const range = cut.takeWhere(
      re(`(${CLOCK})\\s*(?:${v.from}|-|–|—)\\s*(${CLOCK})(?:\\s*(?:${v.until}))?`),
      (m) => {
        const [a, b] = pair(m);
        return Boolean(a && b && (a.marked || b.marked));
      },
    );
    if (range) {
      const [a, b] = pair(range);
      if (a && b) {
        const h = to24(a.h, a.part ?? b.part, evening);
        const own = to24(b.h, b.part ?? a.part, evening);
        // at night the hours after midnight are known already
        const isShared = !b.part && (a.part === "am" || a.part === "pm") && b.h <= 12 && !(b.h === 0 && own === 0);
        const endH = isShared ? endAfter([h, a.m], [own, b.m]) : own;
        if (validTime(h, a.m) && validTime(endH, b.m)) return { h, m: a.m, endH, endM: b.m };
      }
    }

    const one = cut.takeWhere(re(CLOCK), (m) => Boolean(readClock(m[0])?.marked));
    if (one) {
      const c = readClock(one[0]);
      if (c) {
        const h = to24(c.h, c.part, evening);
        if (validTime(h, c.m)) return { h, m: c.m };
      }
    }
    // «this evening 7.30» is a time too, once nothing else in the phrase is; «this evening rent 9.50» is not
    const dotted = evening && cut.take(re(`(?<=^\\s*|\\s\\s)(1[0-2]|[1-9])\\.([0-5]\\d)${NOT_AMOUNT}`));
    return dotted ? { h: to24(Number(dotted[1]), undefined, evening), m: Number(dotted[2]) } : null;
  };

  const parseDuration = (cut: Cut): number | null => {
    const FOR = `(?:\\s*(?:${v.forWord}))?`;
    if (cut.take(re(`(?:${v.halfHour})${FOR}`))) return 30;
    const special = cut.take(re(`(?:(${v.oneAndHalf})|(${v.twoAndHalf}))\\s*(?:${v.hour})${FOR}`));
    if (special) return special[1] ? 90 : 150;
    const halfPast = cut.take(re(`(?:${v.half})\\s*(\\d+)\\s*(?:${v.hour})${FOR}`));
    if (halfPast) return Number(halfPast[1]) * 60 + 30;
    const d = cut.take(re(`(\\d+(?:[.,]\\d+)?)\\s*(?:(${v.minute})|(${v.hour}))${FOR}`));
    if (!d) return null;
    const n = Number(d[1].replace(",", "."));
    return Math.round(d[3] ? n * 60 : n);
  };

  return (input: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
    const cut = cutter(input);
    const tags = takeTags(cut, calendars);
    const date = parseDate(cut, now);
    const time = parseTime(cut, date?.evening ?? false);
    const duration = parseDuration(cut);
    const title = cleanTitle(cut.text, v.prepositions);
    return assemble({ title, date: date?.date ?? null, time, duration, ...tags }, now);
  };
};
