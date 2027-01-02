// Phrase parsing for Japanese and Chinese: words are written without spaces, so no word boundaries;
// the part of day comes before the hour («午後7時», «下午3点»), numbers may be ideographs («三点半»).
// The language provides the vocabulary (CjkVocab), the patterns are shared.
import { addDays, startOfDay } from "./date";
import {
  GAP,
  SPACES,
  assemble,
  cutter,
  endAfter,
  mondayIndex,
  nextWeekday,
  takeTags,
  upcomingDate,
  validTime,
  type Cut,
  type QuickCalendar,
  type QuickResult,
  type TimeRange,
} from "./quick-core";

/** All fields are pieces of regular expressions; capturing groups only where stated */
export type CjkVocab = {
  today: string;
  tomorrow: string;
  dayAfterTomorrow: string;
  /** "this evening": «8時» means 20:00 */
  tonight: string;
  /** the same of tomorrow, in one word: «明晚». It is read only where a word begins, see tomorrowIn */
  tomorrowNight: string;
  /** «明早» */
  tomorrowMorning?: string;
  /** one group — the number: «3日後», «3天后» */
  inDays: string;
  inWeeks: string;
  /** day suffix in a date: «5日», «5号» */
  daySuffix: string;
  /** weekday: group 1 — "next week", group 2 — the day character */
  weekday: string;
  /** day characters from Monday, each a character class */
  weekdayChars: string[];
  /** hour word: «時», «点» */
  hour: string;
  /** parts of the day before the hour */
  am: string;
  pm: string;
  noon: string;
  /** between the start and end of a range */
  rangeSep: string;
  durMinute: string;
  durHour: string;
  /** "half an hour" */
  halfHour: string;
  /** «1時間半», «一个半小时»: the group is the number of hours */
  hourAndHalf: string;
  /** particles that don't stay in the title as a separate piece */
  particles: string;
  /** particles trimmed from the edges of title pieces: Japanese «に会議» → «会議».
   *  Not needed in Chinese: «在家办公» starts with «在» by meaning */
  edgeParticles?: string;
};

const DIGITS: Record<string, number> = {
  〇: 0, 零: 0, 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
};

/** «十二» → 12, «二十三» → 23, «两» → 2; up to 99 is enough for hours, days and months */
const kanjiNumber = (s: string): number => {
  const ten = s.indexOf("十");
  if (ten < 0) return [...s].reduce((n, ch) => n * 10 + DIGITS[ch], 0);
  const tens = ten === 0 ? 1 : DIGITS[s[ten - 1]];
  const ones = ten === s.length - 1 ? 0 : DIGITS[s[ten + 1]];
  return tens * 10 + ones;
};

// ideograph numbers are replaced with digits only before time units: «三点», «十二月», «两个小时»;
// «星期一» and «一个人» are left alone
const KANJI_NUMBER = new RegExp(
  "([〇零一二两兩三四五六七八九]?十[一二三四五六七八九]?|[〇零一二两兩三四五六七八九]{1,2})" +
    "(?=\\s*(?:点|點|時|时|分|月|日|号|號|天|周|週|年|半|个?小时|個?小時|个?钟头|個?鐘頭|个半|個半|个?星期|個?星期|个?礼拜|個?禮拜))",
  "gu",
);

export const kanjiToDigits = (s: string): string => s.replace(KANJI_NUMBER, (n) => String(kanjiNumber(n)));

/** «明晚1点» is an hour of the night, and is left as it is said */
const TOMORROW_NIGHT = 4;

export const makeCjkParser = (v: CjkVocab) => {
  const rx = (body: string) => new RegExp(body, "iu");

  /** evening: the first hour that the evening in the day makes one of the afternoon */
  type DateHit = { date: Date; evening?: number };

  const namedDay = (cut: Cut, now: Date): DateHit | null => {
    const today = startOfDay(now);
    if (cut.take(rx(v.dayAfterTomorrow))) return { date: addDays(today, 2) };
    if (cut.take(rx(v.tonight))) return { date: today, evening: 0 };
    if (cut.take(rx(v.tomorrow))) return { date: addDays(today, 1) };
    if (cut.take(rx(v.today))) return { date: today };

    const days = cut.take(rx(v.inDays));
    if (days) return { date: addDays(today, Number(days[1])) };
    const weeks = cut.take(rx(v.inWeeks));
    if (weeks) return { date: addDays(today, Number(weeks[1]) * 7) };

    // «2027年3月5日», «11月5号», «11/5» (month first)
    const full = cut.take(rx(`(?:(\\d{4})\\s*年\\s*)?(\\d{1,2})\\s*月\\s*(\\d{1,2})\\s*(?:${v.daySuffix})`));
    if (full) return { date: upcomingDate(today, Number(full[2]) - 1, Number(full[3]), full[1] ? Number(full[1]) : null) };
    const slash = cut.take(rx("(?<!\\d)(1[0-2]|0?[1-9])/(3[01]|[12]\\d|0?[1-9])(?!\\d)"));
    if (slash) return { date: upcomingDate(today, Number(slash[1]) - 1, Number(slash[2]), null) };

    // «5号», «5日»: the nearest such date — this month or next
    const dayOnly = cut.take(rx(`(?<![\\d月/])(3[01]|[12]\\d|0?[1-9])\\s*(?:${v.daySuffix})(?![間间后後以前])`));
    if (dayOnly) {
      const day = Number(dayOnly[1]);
      const thisMonth = new Date(today.getFullYear(), today.getMonth(), day);
      return { date: thisMonth < today ? new Date(today.getFullYear(), today.getMonth() + 1, day) : thisMonth };
    }

    const wd = cut.take(rx(v.weekday));
    if (wd) {
      const i = v.weekdayChars.findIndex((c) => new RegExp(`^${c}$`, "u").test(wd[2]));
      if (i >= 0) {
        // «来週の金曜日», «下周五» — Friday of next week, not the nearest one
        if (wd[1]) return { date: addDays(today, 7 - mondayIndex(today) + i) };
        return { date: nextWeekday(today, i) };
      }
    }
    return null;
  };

  /** Names and other words end in «明» too, 小明, 昆明, 说明, and nothing stands between them and «晚上7点». So «明晚» is tomorrow
   *  only after a space or a sign, when the line names no other day, and at the very start, whatever is named after it */
  const tomorrowIn = (cut: Cut, now: Date, place: string): DateHit | null => {
    const takes = (word?: string) => word && cut.take(rx(`${place}(?:${word})`));
    if (takes(v.tomorrowNight)) return { date: addDays(startOfDay(now), 1), evening: TOMORROW_NIGHT };
    return takes(v.tomorrowMorning) ? { date: addDays(startOfDay(now), 1) } : null;
  };
  const AT_START = "(?<=^\\s*)";
  const AFTER_SIGN = "(?<![\\p{L}\\p{M}\\d])";

  // hour: «午後7時半», «下午3点15分», «19:30», «7時»
  const TIME = `(?:(?:${v.am}|${v.pm})\\s*)?\\d{1,2}(?:\\s*(?:${v.hour})(?!間|间)(?:\\s*\\d{1,2}\\s*分(?!钟|鐘|間|间)|\\s*半)?|:\\d{2})`;
  const ONE = rx(
    `^(?:(${v.am})|(${v.pm}))?\\s*(\\d{1,2})(?:\\s*(?:${v.hour})(?:\\s*(\\d{1,2})\\s*分|\\s*(半))?|:(\\d{2}))$`,
  );

  /** «9時 明日 50分» is an hour and a length, not 9:50 */
  const LOOSE = rx(`\\d\\s*(?:${v.hour})\\s*$`);

  type Clock = { h: number; m: number; part?: "am" | "pm" };
  const readClock = (s: string): Clock | null => {
    const m = s.trim().match(ONE);
    if (!m) return null;
    const part = m[1] ? "am" : m[2] ? "pm" : undefined;
    return { h: Number(m[3]), m: m[5] ? 30 : Number(m[4] ?? m[6] ?? 0), part };
  };
  const to24 = (c: Clock, part: "am" | "pm" | undefined, evening: boolean): number => {
    if (part === "pm" || (!part && evening)) return c.h < 12 ? c.h + 12 : c.h;
    if (part === "am" && c.h === 12) return 0;
    return c.h;
  };

  const parseTime = (cut: Cut, eveningFrom = Infinity): TimeRange | null => {
    if (cut.take(rx(v.noon))) return { h: 12, m: 0 };

    const range = cut.take(rx(`(${TIME})\\s*${GAP}?\\s*(?:${v.rangeSep})\\s*(${TIME})`));
    if (range) {
      const a = readClock(range[1]);
      const b = readClock(range[2]);
      if (a && b) {
        const evening = a.h >= eveningFrom;
        // «午後7時から9時»: an end without a part of day uses the same part as the start
        const h = to24(a, a.part ?? b.part, evening);
        const own = to24(b, b.part ?? a.part, evening);
        // «到0点» is midnight already
        const isShared = !b.part && (a.part || evening) && b.h <= 12 && !(b.h === 0 && own === 0);
        const endH = isShared ? endAfter([h, a.m], [own, b.m]) : own;
        if (validTime(h, a.m) && validTime(endH, b.m)) return { h, m: a.m, endH, endM: b.m };
      }
    }

    const one = cut.take(rx(TIME));
    if (one) {
      const c = readClock(one[0]);
      if (c) {
        const h = to24(c, c.part, c.h >= eveningFrom);
        if (validTime(h, c.m)) return { h, m: c.m };
      }
    }
    return null;
  };

  const parseDuration = (cut: Cut): number | null => {
    // «1个半小时» before «半小时», otherwise «1个» would be left from it
    const hh = cut.take(rx(v.hourAndHalf));
    if (hh) return Number(hh[1]) * 60 + 30;
    if (cut.take(rx(v.halfHour))) return 30;
    const d = cut.take(rx(`(\\d+(?:[.,]\\d+)?)\\s*(?:(${v.durMinute})|(${v.durHour}))`));
    if (!d) return null;
    const n = Number(d[1].replace(",", "."));
    return Math.round(d[3] ? n * 60 : n);
  };

  // cutter leaves a space in place of a cut piece, so particles of title pieces are visible at the edges
  const alone = new RegExp(`^(?:${v.particles})+$`, "u");
  const edges = v.edgeParticles ? new RegExp(`^(?:${v.edgeParticles})+|(?:${v.edgeParticles})+$`, "gu") : null;
  const cleanTitle = (text: string) =>
    text
      .split(new RegExp(SPACES))
      .filter((part) => !alone.test(part))
      .map((part) => (edges ? part.replace(edges, "") : part))
      .join(" ")
      // the commas of the pieces cut out: «晚饭, 明天, 19点, 张三»
      .replace(/,[\s,]*,/g, ",")
      .replace(/^[\s,]+|[\s,]+$/g, "");

  return (input: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
    const cut = cutter(kanjiToDigits(input), LOOSE);
    const tags = takeTags(cut, calendars);
    const date = tomorrowIn(cut, now, AT_START) ?? namedDay(cut, now) ?? tomorrowIn(cut, now, AFTER_SIGN);
    const time = parseTime(cut, date?.evening);
    const duration = parseDuration(cut);
    return assemble({ title: cleanTitle(cut.text), date: date?.date ?? null, time, duration, ...tags }, now);
  };
};
