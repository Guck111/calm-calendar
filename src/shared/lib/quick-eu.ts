// Phrase parsing for European languages with a similar structure: Spanish, French, Portuguese,
// German. The order is the same as in the Russian and English parsers: recognized pieces are cut out,
// the rest is the title. The language provides only the vocabulary (EuVocab), the patterns are shared.
import { addDays, startOfDay } from "./date";
import {
  BREAK,
  L,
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
import { HOUR, NOT_AMOUNT, NO_WORD_AFTER, hasOwnHour, hideDigits, joinsRange, looseNumber, outsideTags, showDigits, takeFirst, weekdayWithDate, yearNear, type Months } from "./quick-words";

/** All fields are pieces of regular expressions without capturing groups */
export type EuVocab = {
  today: string;
  tomorrow: string;
  dayAfterTomorrow: string;
  /** "this evening": a bare "at 8" means 20:00 */
  tonight: string;
  /** "in" before a number of days or weeks */
  inN: string;
  dayUnit: string;
  weekUnit: string;
  months: Months;
  /** link between day and month: «13 de marzo» */
  of?: string;
  /** ordinal suffix: «1er mars» */
  ordinal?: string;
  /** «13/11» or German «13.11.» (the trailing period is required, otherwise it's the time 13.11) */
  numericDate: "slash" | "dot";
  /** 7 weekdays from Monday */
  weekdays: string[];
  /** article or preposition before a weekday: «el viernes», «am Freitag» */
  on?: string;
  /** article or preposition before a date: «le 12 novembre», «no dia 14 de novembro» */
  onDate: string;
  /** an hour that shows the number before it to be a day of the month: «mardi 10 à 15h» */
  dateBeforeHour?: string;
  /** "next" before or after a weekday: «el próximo viernes», «vendredi prochain» */
  nextBefore?: string;
  nextAfter?: string;
  /** preposition before a time: «a las», «à», «às», «um» */
  at: string;
  from: string;
  to: string;
  /** the words of `to` that mean nothing but the end of a range */
  until: string;
  /** word after the hour that shows it's a time: «19h», «19 Uhr» */
  hourWord: string;
  /** the same, but only after the "at" preposition: «à 7 heures» (without «à» it's a duration) */
  hourWordAfterAt?: string;
  /** a word that writes a time as well as a length: «21h» is a time, «2h» two hours (see clockMarks). between, and:
   *  a range whose words mean nothing without each other, «entre 19h y 21h», but «salas 2 y 3». hourAlone: the ones that
   *  write a time in a phrase with no other one, «dentista 9 hs», from 7 to 12: «3 hs» is a length.
   *  people: whom a number after an hour counts, «21h 10 personas».
   *  every: what stands before the number of «cada 8 hs», which is neither and stays in the title */
  clockMark?: { word: string; between: string; and: string; hourAlone: string; every: string; people?: string };
  /** parts of the day: morning — am, afternoon and evening — pm */
  am: string;
  pm: string;
  noon: string;
  midnight: string;
  /** "for 2 hours", «pendant 2h» */
  forWord: string;
  minute: string;
  hour: string;
  halfHour: string;
  /** the numbers with no «h» that are a room or a table rather than an hour, all of them in French and Portuguese: «salle 12
   *  vendredi à 15h» is at 15:00, and so «réunion 9 vendredi à 11h» is at 11:00, not from 9 to 11 as up to 0.20.8 */
  bareNumber?: string;
  /** a length whose word also stands before an hour: «2 ساعة» */
  looseLength?: string;
  /** what to insert between a day and a bare hour: «mañana 9 gym» → «mañana a las 9 gym» */
  atText: string;
  /** prepositions that mustn't dangle at the edges of the title */
  prepositions: string;
};

const opt = (word: string | undefined) => (word ? `(?:(?:${word})\\s+)?` : "");

/** Before a range: «de 7 a 9», «a las 9-11» (also the «a las» put in after a day, «mañana 9-11») */
const rangeFrom = (v: EuVocab) => opt(`${v.from}|${v.at}`);

const CLOCK = "(\\d{1,2})(?:[:.h](\\d{2}))?";

/** «à», «a las» also stand before a single hour, so they do not join over a gap; `until` does */
const rangeJoin = (v: EuVocab) =>
  joinsRange(`\\s(?:${v.to})\\s`, `\\d{1,2}(?:[:.h]\\d{2}|\\s*(?:${v.hourWord}|${v.clockMark?.word ?? v.hourWord})(?!\\p{L}))`, `(?:${v.until})\\s`);

/** «2h» and «1h30» are lengths when the phrase has another time: «dîner 2h demain 19h» */
const SHORT = /^[1-3]\s*h(?:\d{2})?$/iu;

/** What may be a length as well: «9h», «14h», «1h30», but not «19h», «à 9h» */
const isUnsure = (text: string): boolean => /^(?:0?\d|1[0-6])\s*h(?:r?s)?$/iu.test(text) || SHORT.test(text);

/** «17h» after a time with an «h», in Spanish, French and Portuguese, is the next time and not a length of 17 hours. After a
 *  morning hour «14h» may be a flight. «vol de 14h» and «24h» are lengths */
const nextTime = (h: number) => re(`(?<!\\sde\\s+)(?:1[${h > 12 ? 3 : 7}-9]|2[0-3])\\s*h(?:r?s|\\d{2})?`);

/** Patterns for a word that writes a time as well as a length («h» in Spanish). It is a time from 13 to 23, after
 *  minutes, or in a range where one end is surely a time; otherwise «2h», «9h» and «24h» stay a length */
const clockMarks = (v: EuVocab, part: string) => {
  if (!v.clockMark) return { minutes: "", ranges: [], singles: [] };
  const { word, between, and } = v.clockMark;
  const mark = `\\s*(?:${word})`;
  const late = "(?<=(?<![\\d:.])(?:1[3-9]|2[0-3]))";
  const sure = `${CLOCK}(?:${late}|(?<=[:.]\\d{2}|(?<!\\d)(?:1[3-9]|2[0-3])h\\d{2}))`;
  // in a range the plain hour word of the language counts too: «das 9h às 11hs»
  const end = `\\s*(?:${word}|${v.hourWord})`;
  // «16h de estudio» is a length. One space: a date cut out of «21h del viernes con Ana» leaves more
  const notOf = `(?!\\s+(?:${v.of})\\s\\p{L})`;
  const at = `(?:(?:${v.at})\\s+)?(?<!\\s(?:${v.of})\\s+)`;
  const to = rangeJoin(v);
  return {
    /** «21:30 h» */
    minutes: `(?:\\s+(?:${word}))?`,
    ranges: [
      // «de 9h a 11h», «de 9 a 11h», «a las 9 a 11h», «entre 19h y 21h»
      re(`(?:${v.from}|${v.at})\\s+${CLOCK}${end}${to}${CLOCK}(?:${end})?${part}`),
      // «9hs às 11hs»: with both marks it needs no word before it
      re(`${CLOCK}${end}${to}${CLOCK}${end}${part}`),
      re(`(?:${v.from}|${v.at})\\s+${CLOCK}${to}${CLOCK}${end}${part}`),
      re(`(?:${between})\\s+${CLOCK}(?:${end})?\\s+(?:${and})\\s+${CLOCK}${end}${part}`),
      // «22h-2h»
      re(`${rangeFrom(v)}${sure}${end}${to}${CLOCK}(?:${end})?${part}`),
      // «9h-15h», «9 a 15h»
      re(`${rangeFrom(v)}${CLOCK}(?:${end})?${to}${sure}${end}${part}`),
    ],
    singles: [
      // «21 h 30»; «21h 30 min» is an hour and a length. One space: in «21h viernes 13» the day is cut out between them
      re(`${at}(\\d{1,2})${late}\\s*h\\s?(\\d{2})${part}(?!\\s*(?:${v.minute}|${v.clockMark.people ?? "(?!)"})(?!\\p{L}))`),
      // «21h», «9.30h»; «curso de 20h» is a length
      re(`${at}(\\d{1,2})(?:[:.h](\\d{2})|${late})${mark}${part}${notOf}`),
      // «9h de la noche»
      re(`(\\d{1,2})()${mark}\\s*(${v.am}|${v.pm})`),
    ],
  };
};

export const makeEuParser = (v: EuVocab): ((input: string, now: Date, calendars: QuickCalendar[], sure?: boolean) => QuickResult) => {
  const MONTH = `(${v.months.name})\\.?`;
  const OF = v.of ? `(?:\\s+(?:${v.of}))?` : "";
  const ORD = v.ordinal ? `(?:${v.ordinal})?` : "";
  // not the end of a word, «rappelle-le 14 novembre»
  const ON_DATE = `(?:(?<!-)(?:${v.onDate})\\s+)?`;
  const DAY = "(0?[1-9]|[12]\\d|3[01])";
  const MON = "(0?[1-9]|1[0-2])";
  const year = (s?: string) => (s ? (s.length === 2 ? 2000 + Number(s) : Number(s)) : null);

  // the only groups of a weekday: when either is found, today is skipped
  const NEXT_BEFORE = v.nextBefore ? `(?:(${v.nextBefore})\\s+)?` : "";
  const NEXT_AFTER = v.nextAfter ? `(?:\\.?\\s+(${v.nextAfter}))?` : "";
  const weekdayRe = (i: number) => re(`${opt(v.on)}${NEXT_BEFORE}(?:${v.weekdays[i]})${NEXT_AFTER}`);

  type DateHit = { date: Date; evening?: boolean };

  const parseDate = (cut: Cut, now: Date): DateHit | null => {
    const today = startOfDay(now);
    if (cut.take(re(v.dayAfterTomorrow))) return { date: addDays(today, 2) };
    if (cut.take(re(v.tonight))) return { date: today, evening: true };
    if (cut.take(re(v.tomorrow))) return { date: addDays(today, 1) };
    if (cut.take(re(v.today))) return { date: today };

    const after = cut.take(re(`(?:${v.inN})\\s+(\\d+)\\s+(?:(${v.dayUnit})|(${v.weekUnit}))`));
    if (after) return { date: addDays(today, Number(after[1]) * (after[3] ? 7 : 1)) };

    // «13 de marzo», «13 mars 2027», «13. März»
    const named = cut.take(re(`${ON_DATE}(\\d{1,2})${ORD}\\.?${OF}\\s+${MONTH}(?:,?${OF}\\s+${yearNear(now)})?`));
    if (named) return { date: upcomingDate(today, v.months.index(named[2]), Number(named[1]), year(named[3])) };

    const numeric = cut.take(
      v.numericDate === "slash"
        ? re(`${ON_DATE}${DAY}/${MON}(?:/(\\d{4}|\\d{2}))?`)
        : re(`${ON_DATE}${DAY}\\.${MON}\\.(\\d{4}|\\d{2})?`),
    );
    if (numeric) return { date: upcomingDate(today, Number(numeric[2]) - 1, Number(numeric[1]), year(numeric[3])) };

    // the nearest such day, including today; "next" — not today
    for (let i = 0; i < v.weekdays.length; i++) {
      const m = cut.take(weekdayRe(i));
      if (m) return { date: nextWeekday(today, i, m.slice(1).some(Boolean)) };
    }
    return null;
  };

  const AT = `(?:(?:${v.at})\\s+)?`;
  const PART = `(?:\\s*(${v.am}|${v.pm}))?`;
  const isPm = (part?: string) => Boolean(part && new RegExp(`^(?:${v.pm})$`, "iu").test(part));
  const isAm = (part?: string) => Boolean(part && new RegExp(`^(?:${v.am})$`, "iu").test(part));

  /** «7 de la tarde» is 19; «12 de la noche» stays 12, «12 du matin» is 0 */
  const withPart = (h: number, part: string | undefined, evening: boolean): number => {
    if (isPm(part) || (!part && evening)) return h < 12 ? h + 12 : h;
    if (isAm(part) && h === 12) return 0;
    return h;
  };

  const PREFIX = `${v.from}|${v.at}|${v.clockMark?.between ?? v.at}`;
  const HW = `(?:\\s*(?:${v.hourWord}))?`;
  const NOT_DURATION = `(?!\\s*(?:${v.minute}|${v.hour}|(?:${v.dayUnit})(?!\\s+\\d)|${v.weekUnit})(?![\\p{L}]))`;

  const RANGE_END = `(?:\\s*(?:${[v.hourWord, v.clockMark?.word].join("|")}))?`;
  const marks = clockMarks(v, PART);
  const RANGES = [
    ...marks.ranges,
    // «de 7 a 9 de la tarde», «19:00-20:30», «von 9 bis 11 Uhr»
    re(`${rangeFrom(v)}${CLOCK}${HW}${rangeJoin(v)}${CLOCK}${RANGE_END}${PART}`),
  ];

  /** marked — the time has an «h», so another «17h» is the next time, not a length of 17 hours.
   *  unsure — «14h» with nothing else that makes it a time: in «demain 9 vol 14h» it is a length. short — «2h». late — a Spanish «14h» or «voo de 14h», a length once «9 hs» follows a day. end — what must not
   *  follow an hour with no mark */
  const parseTime = (cut: Cut, evening: boolean, end: string): (TimeRange & { marked?: boolean; unsure?: boolean; short?: boolean; late?: boolean }) | null => {
    if (cut.take(re(`${AT}(?:${v.noon})`))) return { h: 12, m: 0 };
    if (cut.take(re(`${AT}(?:${v.midnight})`))) return { h: 0, m: 0 };

    // no hour is after 23: «salle 5 vendredi 24 à 9h»
    const range = takeFirst(cut, RANGES, (m) => Number(m[1]) < 24);
    if (range) {
      const [sh, eh] = [Number(range[1]), Number(range[3])];
      const part = range[5];
      // the part of day applies to the start too, if that doesn't push the start past the end («de 11 a 1 de la tarde»)
      const startPart = isPm(part) && sh > eh && sh !== 12 ? undefined : part;
      const h = withPart(sh, startPart, evening);
      const m = Number(range[2] ?? 0);
      const endH = withPart(eh, part, evening);
      const endM = Number(range[4] ?? 0);
      if (validTime(h, m) && validTime(endH, endM)) return { h, m, endH, endM };
    }

    // A single time. Take what comes earlier in the string: «9h sport 1h30» is 9:00 and an hour and a half.
    const singles: [RegExp, (m: RegExpMatchArray) => [number, number]][] = [
      // «19:30», «à 19h30», «um 7.30 Uhr»
      [re(`${AT}(\\d{1,2})[:.h](\\d{2})${HW}${marks.minutes}${PART}`), (m) => [withPart(Number(m[1]), m[3], evening), Number(m[2])]],
      // «19h», «19 Uhr»
      [re(`${AT}(\\d{1,2})\\s*(?:${v.hourWord})${PART}`), (m) => [withPart(Number(m[1]), m[2], evening), 0]],
      // «a las 7», «à 7 heures», «a las 7 de la tarde»
      [
        re(`(?:${v.at})\\s+(\\d{1,2})(?:\\s*(?:${v.hourWordAfterAt ?? "(?!)"})${PART}|(?:\\s*(${v.am}|${v.pm})|${end}))${NOT_DURATION}`),
        (m) => [withPart(Number(m[1]), m[2] ?? m[3], evening), 0],
      ],
      // «7 de la tarde» without a preposition
      [re(`(\\d{1,2})\\s*(${v.am}|${v.pm})`), (m) => [withPart(Number(m[1]), m[2], evening), 0]],
    ];
    const byPlace = singles
      .map(([r, read]) => ({ r, read, at: cut.indexOf(r) ?? Infinity }))
      .sort((a, b) => a.at - b.at);
    // the hour the parser has found itself comes first: «voo 14h sexta 9 hs»
    const own = singles.map(([r, read]) => ({ r: new RegExp(`(?<=${BREAK}\\s*)${r.source}`, r.flags), read }));
    const take = (accept: (text: string) => boolean) => {
      for (const { r, read } of [...own, ...byPlace]) {
        const m = cut.takeWhere(r, ([text]) => accept(text));
        if (!m) continue;
        const [h, min] = read(m);
        if (validTime(h, min)) return { h, m: min, marked: /\d\s*h/iu.test(m[0]), unsure: isUnsure(m[0]), short: SHORT.test(m[0]), late: String(m.input).slice(0, m.index).trimEnd().toLowerCase().endsWith(" de") };
      }
      return null;
    };
    const sure = take((text) => !SHORT.test(text));
    if (sure) return sure;
    // with another time in the phrase «14h» is a length («vuelo 14h mañana a las 10:00»)
    const marked = takeFirst(cut, marks.singles);
    if (!marked) return take(() => true);
    const [h, m] = [withPart(Number(marked[1]), marked[3], evening), Number(marked[2] ?? 0)];
    return validTime(h, m) ? { h, m, marked: true, unsure: isUnsure(marked[0]), late: true } : null;
  };

  /** prefixed — only with «на/pendant/für»: such durations are removed before the time, otherwise «pendant 2h» would become 02:00 */
  const parseDuration = (cut: Cut, prefixed: boolean): number | null => {
    const FOR = prefixed ? `(?:${v.forWord})\\s+` : opt(`${v.forWord}|${v.of ?? v.forWord}`);
    if (cut.take(re(`${FOR}(?:${v.halfHour})`))) return 30;
    // not «durante 2h 21 h»
    const hm = cut.take(re(`${FOR}(\\d+)\\s*h\\s*(\\d{2})(?!\\s*h)`));
    if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
    const d = cut.take(re(`${FOR}(\\d+(?:[.,]\\d+)?)\\s*(?:(${v.minute})|(${v.hour}))`));
    if (!d) return null;
    const n = Number(d[1].replace(",", "."));
    return Math.round(d[3] ? n * 60 : n);
  };

  // «mañana 9 gimnasio», «vendredi 18 ciné»: a number right after the day is the hour
  const DAY_WORDS = [
    v.today,
    v.tomorrow,
    v.dayAfterTomorrow,
    v.tonight,
    ...v.weekdays.map((w) => `${opt(v.on)}(?:${w})${shortDot()}`),
    `${ON_DATE}\\d{1,2}${ORD}\\.?${OF}\\s+${v.months.name}${v.months.dot}`,
  ].join("|");
  /** the days after which a bare number is no hour: «6/11», «en 3 días», «5 de diciembre de 2026», «el viernes que viene» */
  const LONG_DAYS = [
    "\\d{1,2}/\\d{1,2}(?:/\\d+)?",
    `(?:${v.inN})\\s+\\d+\\s+(?:${v.dayUnit}|${v.weekUnit})`,
    `${v.months.name}\\.?${OF}\\s+\\d{4}`,
    `(?:${v.weekdays.join("|")})\\.?\\s+(?:${v.nextAfter})`,
  ].join("|");
  /** the one place that takes «9 hs» for an hour with no other sign of it: right after a day, or where nothing else in the
   *  phrase is a time */
  const markedHour = (before: string) => v.clockMark && new RegExp(`(${before})(?:(?<!\\p{L})(?:${v.prepositions})\\s+)*(?<![\\p{L}\\p{M}\\d:.,/]|(?<!\\p{L})(?:${v.of}|${v.inN}|${v.forWord})\\s+)(0?[7-9]|1[0-2])(?=\\s*(?:${v.clockMark.hourAlone})(?!\\p{L}|\\s+(?:${v.of})\\s\\p{L}))`, "iu");
  const HS_AFTER_DAY = markedHour(`${L}(?:${DAY_WORDS}|${LONG_DAYS})\\s+`);
  const HS_ALONE = markedHour("");
  const BARE_HOUR = new RegExp(
    `${L}(${DAY_WORDS})\\s+${HOUR}${NOT_DURATION}${NOT_AMOUNT}(?!\\s*(?:${v.hourWord})(?!\\p{L}))${v.of ? `(?!\\s+(?:${v.of})\\s\\p{L})` : ""}(?!\\.?\\s*${v.months.name})`,
    "iu",
  );

  /** «10h vendredi 5 amis», «dentiste 9h mardi 10»: an hour before the day is the hour, the number after the day is not. But
   *  «vol 14h vendredi 9 du matin», «garde de 12h vendredi 9». After a day with a dot it is the hour too, «ven. 13 ciné 15h», as up to 0.20.8 */
  const HOUR_H = `(?:0?[4-9]|1\\d)\\s*(?:${v.hourWord})`;
  const OWN_HOUR = new RegExp(`(?<!(?<!\\p{L})(?:de|${v.forWord})\\s+|[\\d:.,])${HOUR_H}(?![\\p{L}\\d])`, "iu");
  const PART_AFTER = new RegExp(`^\\s*(?:${v.am}|${v.pm})(?!\\p{L})`, "iu");
  const AT_NUMBER = re(`(?:${v.at})\\s+\\d{1,2}`);
  /** «sexta 6 jantar», «sexta 13 jantar 14h»: a word that begins like a month keeps the number from being the hour, when it is
   *  the day of the month or another hour follows, as up to 0.20.8. «ter. 10 jantar» is at 10 */
  const LIKE_MONTH = new RegExp(`^(?:\\s*[#@]\\S+)*\\s*${v.months.start}`, "iu");
  const isDayOfMonth = ([, word, day]: RegExpExecArray, after: string, date: Date) => !word.endsWith(".") && LIKE_MONTH.test(after) && (Number(day) === date.getDate() || OWN_HOUR.test(after));

  /** the number that is the hour when the phrase has no sure time; weak: not even «9h». «mañana 9 guardia 12 hs» is at 9,
   *  «viernes 5 amigos 9 hs» is not at 5 */
  const hourOf = (phrase: string, bare: number | undefined, weak: boolean, late: boolean): RegExp | undefined => {
    if ((weak || late) && HS_AFTER_DAY?.test(phrase)) return HS_AFTER_DAY;
    if (weak && (bare ?? 0) < 7 && HS_ALONE?.test(phrase)) return HS_ALONE;
    return bare === undefined ? undefined : BARE_HOUR;
  };

  /** «cours de 2h», «curso 8 hs», «guardia 24hs», but not «das 9hs» */
  const LENGTH = `(?:(?<=(?<!\\p{L})de\\s+)|(?<!(?<!\\p{L})(?:${PREFIX})\\s+))(?<![\\d:.,])(?:0?[1-3]\\s*h(?:\\d{2})?|(?:0?\\d|1[0-2]|2[4-9]|[3-9]\\d)\\s*(?:${v.clockMark?.hourAlone ?? "(?!)"}))`;
  const LOOSE = re(`(?:${looseNumber(PREFIX, v.bareNumber)}|${LENGTH}|${v.looseLength ?? "(?!)"})\\s*$`);

  /** «cada 8 hs», «c/8 hs», «cada 30 min», «de 8 em 8 horas»: neither an hour nor a length, wherever it stands */
  const EVERY = new RegExp(`(?<!\\p{L})(?:${v.clockMark?.every ?? "(?!)"})\\d+(?=\\s*(?:${v.hour}|${v.minute})(?!\\p{L}))`, "giu");

  const read = (phrase: string, end: string, now: Date, calendars: QuickCalendar[]) => {
    const cut = cutter(phrase, LOOSE);
    const tags = takeTags(cut, calendars);
    const date = parseDate(cut, now);
    const early = parseDuration(cut, true);
    const time = parseTime(cut, date?.evening ?? false, end);
    if (time?.marked) cut.take(nextTime(time.h));
    const duration = early ?? parseDuration(cut, false);
    const title = cleanTitle(cut.text, v.prepositions);
    return { sure: time !== null && !time.unsure, weak: !time || Boolean(time.short), late: Boolean(time?.late), result: assemble({ title, date: date?.date ?? null, time, duration, ...tags }, now) };
  };

  // «garde de 12h», «dîner 2h» and «8 hs» may be lengths
  const MAYBE_LENGTH = new RegExp(`(?:${LENGTH}|(?<=(?<!\\p{L})(?:de|${v.forWord})\\s+)\\d{1,2}\\s*(?:${v.hour}|${v.hourWord}))(?![\\p{L}\\d])`, "giu");
  const parse = (phrase: string, now: Date, calendars: QuickCalendar[], sure?: boolean): QuickResult => {
    // Stryker disable next-line StringLiteral: a word in place of a length says nothing of an hour
    const input = sure ? phrase.replace(MAYBE_LENGTH, "") : phrase;
    const bare = BARE_HOUR.exec(input);
    const after = input.slice((bare?.index ?? 0) + (bare?.[0].length ?? 0));
    const first = read(input, bare && !hasOwnHour(input, bare, AT_NUMBER) ? NO_WORD_AFTER : "", now, calendars);
    if (sure || first.sure || (hasOwnHour(input, bare, OWN_HOUR) && !PART_AFTER.test(after))) return first.result;
    const number = !bare || isDayOfMonth(bare, after, first.result.start) ? undefined : Number(bare[2]);
    const hour = hourOf(input, number, first.weak, first.late);
    return hour ? read(input.replace(hour, `$1 ${BREAK} ${v.atText} $2`), "", now, calendars).result : first.result;
  };

  // «mardi 10 à 12» may be a range, so the hour after it has its word
  const asDate = (day: Date) => [day.getDate(), day.getMonth() + 1, day.getFullYear()].join(v.numericDate === "slash" ? "/" : ".");
  const WITH_DATE = v.dateBeforeHour && { weekdays: v.weekdays, before: v.on, next: v.nextBefore, number: "(\\d{1,2})\\.?", hour: v.dateBeforeHour, asDate };

  return (input, now, calendars, sure) => {
    const phrase = input.replace(EVERY, hideDigits);
    const dated = (text: string) => (WITH_DATE ? weekdayWithDate(text, now, WITH_DATE, (read) => parse(read, now, calendars, true), (before) => parseDate(cutter(before, LOOSE), now) !== null) : text);
    const result = parse(outsideTags(phrase, dated), now, calendars, sure);
    return { ...result, title: showDigits(result.title) };
  };
};
