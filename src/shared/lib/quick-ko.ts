// Korean quick add: "내일 오후 7시 영어 수업 50분 #개인 @강남역".
// Words are written with or without spaces («다음 주»/«다음주», «10시 반»/«10시반»), and particles stick to what they
// follow («7시에», «24일부터»), so a boundary is asked for only where a piece could be a part of another word:
// «한 시간», «10시 반장», «3분기», «오늘의집» stay in the title.
import { addDays, addMinutes, addMonths, daysBetween, startOfDay } from "./date";
import {
  assemble,
  cutter,
  mondayIndex,
  nextWeekday,
  takeTags,
  upcomingDate,
  type Cut,
  type QuickCalendar,
  type QuickResult,
} from "./quick-core";

const rx = (body: string) => new RegExp(body, "u");
const whole = (body: string) => rx(`^(?:${body})$`);

/** no letter before, no letter after */
const START = "(?<!\\p{L})";
const END = "(?!\\p{L})";
/** particles after a date or a time; the ones that also begin words need the word to end */
const TAIL = `(?:에는|에|부터|까지|(?:은|는|의|마다)${END})?`;
const WORD_TAIL = `(?:(?:에는|에|부터|까지|은|는|의|마다)${END})?`;
const TO = "(?:[~–—-]|부터|에서)";

// numbers in words: native ones count hours, days and months, Chinese ones count minutes
/** «열한» before «열»: the shorter one would win over the longer */
const longestFirst = (words: string[]): string => [...words].sort((a, b) => b.length - a.length).join("|");
const NATIVE = ["한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열", "열한", "열두"];
const NATIVE_NUMBER = longestFirst(NATIVE);
const SINO = "일이삼사오육칠팔구";
const SINO_TENS = `[이삼사오]?십[${SINO}]?`;

const digit = (s: string): number => SINO.indexOf(s) + 1;

/** «30», «세», «삼십오» → the number */
const numberOf = (s: string): number => {
  if (!Number.isNaN(Number(s))) return Number(s);
  const native = NATIVE.indexOf(s);
  if (native >= 0) return native + 1;
  if (!s.includes("십")) return digit(s);
  const [tens, ones] = s.split("십");
  return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
};

// ---- dates

const DAYS = "월화수목금토일";
const DAYS_IN_WORDS: Record<string, number> = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 열흘: 10, 일주일: 7 };
const RELATIVE: Record<string, number> = { 오늘: 0, 금일: 0, 내일: 1, 명일: 1, 모레: 2, 내일모레: 2, 글피: 3 };
/** «오늘의집», «내일배움카드»: names that begin with a day */
const NOT_RELATIVE = "(?!의\\p{L}|날|배움|채움)";
/** «3일 동안», «2일차», «1일권»: days counted, not a day of the month */
const NOT_COUNTED = "(?! ?(?:간|동안|연속|이내|만에|내내|전|차|째|치|권))";
/** «(목)» after a date */
const WEEKDAY_NOTE = `(?: ?\\([${DAYS}](?:요일)?\\))?`;

/** from — the day to look for the nearest one: today, or the first day of a range; «내일» and «다음 주» count from today */
type DateRule = { body: string; read: (m: RegExpMatchArray, from: Date, today: Date) => Date };

/** the nearest day of the month with this number: «31일» skips the months without it */
const nearestDay = (from: Date, day: number): Date => {
  const months = [0, 1, 2].map((ahead) => new Date(from.getFullYear(), from.getMonth() + ahead, day));
  return months.find((date) => date.getDate() === day && date >= from) ?? new Date(NaN);
};

const afterUnits = (from: Date, n: number, unit: string): Date => {
  if (unit === "일") return addDays(from, n);
  return unit.startsWith("주") ? addDays(from, n * 7) : addMonths(from, n);
};

/** Each kind of a date: its pattern and how to read it, the longer ones before their own beginnings */
const DATES: DateRule[] = [
  {
    body: "(?<!\\d)(?:(\\d{4}) ?년 ?)?(\\d{1,2}) ?월 ?(\\d{1,2}) ?일",
    read: (m, from) => upcomingDate(from, Number(m[2]) - 1, Number(m[3]), m[1] ? Number(m[1]) : null),
  },
  {
    body: "(?<!\\d)(\\d{4})(?:-|/|\\. ?)(\\d{1,2})(?:-|/|\\. ?)(\\d{1,2})(?![\\d:])\\.?",
    read: (m, from) => upcomingDate(from, Number(m[2]) - 1, Number(m[3]), Number(m[1])),
  },
  {
    // «12.24» alone may be a version or a price: a date only with its weekday, «12.24(목)»
    body: `(?<![\\d/.])(1[0-2]|0?[1-9])(?:/|\\.(?=\\d+\\.? ?\\([${DAYS}]))(3[01]|[12]\\d|0?[1-9])(?![\\d/:])\\.?`,
    read: (m, from) => upcomingDate(from, Number(m[1]) - 1, Number(m[2]), null),
  },
  {
    body: `${START}(이번|다음|담) ?달 ?(\\d{1,2}) ?일`,
    read: (m, _from, today) => {
      const month = new Date(today.getFullYear(), today.getMonth() + (m[1] === "이번" ? 0 : 1), 1);
      return upcomingDate(today, month.getMonth(), Number(m[2]), month.getFullYear());
    },
  },
  {
    body: `${START}(${Object.keys(DAYS_IN_WORDS).join("|")}) ?[후뒤]${WORD_TAIL}${END}`,
    read: (m, _from, today) => addDays(today, DAYS_IN_WORDS[m[1]]),
  },
  {
    body: `(?<![\\d\\p{L}])(\\d{1,3}|${NATIVE_NUMBER}) ?(일|주일?|달|개월) ?[후뒤]${WORD_TAIL}${END}`,
    read: (m, _from, today) => afterUnits(today, numberOf(m[1]), m[2]),
  },
  {
    body: `(?<![\\d월/.])(3[01]|[12]\\d|0?[1-9]) ?일${NOT_COUNTED}(?=${TAIL}${END}|(?:오전|오후))`,
    read: (m, from) => nearestDay(from, Number(m[1])),
  },
  {
    body: `${START}(${longestFirst(Object.keys(RELATIVE))})${NOT_RELATIVE}`,
    read: (m, _from, today) => addDays(today, RELATIVE[m[1]]),
  },
  {
    body: `(?:(?<!\\p{L})|(?<=매주))(?:(다다음|다음|담|이번) ?주 ?|(다음) )?([${DAYS}])(?:요일|욜)`,
    read: (m, from, today) => {
      const index = DAYS.indexOf(m[3]);
      if (!m[1] || m[1] === "이번") return nextWeekday(from, index, Boolean(m[2]));
      // «다음 주 금요일»: Friday of the next week, not the nearest one
      return addDays(today, (m[1] === "다다음" ? 14 : 7) - mondayIndex(today) + index);
    },
  },
];

const ANY_DATE = DATES.map((d) => d.body.replace(/(?<!\\)\((?!\?)/g, "(?:")).join("|");
const ONE_DATE = rx(`(?:${ANY_DATE})${WEEKDAY_NOTE}(?:${TAIL})`);
const DATE_RANGE = rx(`((?:${ANY_DATE})${WEEKDAY_NOTE}) ?${TO} ?((?:${ANY_DATE})${WEEKDAY_NOTE})(?:${TAIL})`);
const DATE_READERS = DATES.map((d) => ({ pattern: rx(d.body), read: d.read }));

/** The date of a piece that one of the patterns has found */
const readDate = (piece: string, from: Date, today: Date): Date => {
  for (const { pattern, read } of DATE_READERS) {
    const m = piece.match(pattern);
    if (m) return read(m, from, today);
  }
  return new Date(NaN);
};

type DateHit = { date: Date; last?: Date };

const parseDate = (cut: Cut, now: Date): DateHit | null => {
  const today = startOfDay(now);
  const read = (m: RegExpMatchArray) => {
    const date = readDate(m[1], today, today);
    return { date, last: readDate(m[2], date, today) };
  };
  const range = cut.takeWhere(DATE_RANGE, (m) => {
    const { date, last } = read(m);
    return last >= date;
  });
  if (range) return read(range);
  const one = cut.take(ONE_DATE);
  return one && { date: readDate(one[0], today, today) };
};

// ---- times

const PARTS = "오전|오후|새벽|아침|낮|저녁|밤";
/** «이분» is a person, not two minutes */
const MINUTES = `(?:\\d{1,2}|${SINO_TENS}|[일삼사오육칠팔구](?=분)) ?분(?!기|의|간| ?동안| ?짜리| ?전)`;
/** «10시반», «10시 반», but «10시 반장» is ten o'clock and a word */
const HALF = `(?:반(?!장|차|상회|찬)| 반(?=${TAIL}${END}))`;
const AFTER_HOUR = `(?: ?(?:${MINUTES})|${HALF})?`;
/** «두 시장 조사», «한 시민»: an hour in words must end as an hour */
const HOUR_ENDS = `(?=${END}|반|정각|쯤|경|에|부터|까지|${MINUTES})`;
const HOUR =
  `(?:(?:${START}(?:${PARTS}) ?)?(?<![\\d:.])\\d{1,2} ?시(?!간|즌|리즈|세끼)` +
  `|${START}(?:${PARTS}) ?(?:${NATIVE_NUMBER}) ?시(?!간)` +
  `|${START}(?:${NATIVE_NUMBER}) ?시(?!간)${HOUR_ENDS})${AFTER_HOUR}`;
const COLON = `(?:${START}(?:${PARTS}) ?)?(?<![\\d:])\\d{1,2}:\\d{2}(?![\\d:])`;
const CLOCK = `(?:${COLON}|${HOUR})`;
/** «2~4시»: the first hour takes its word from the second */
const BARE_START = `(?:${START}(?:${PARTS}) ?)?(?<![\\d:./])\\d{1,2}(?= ?[~–—-] ?\\d{1,2} ?시)`;
const TIME_TAIL = `(?: ?정각)?(?:쯤|경(?=에|부터|까지|\\P{L}))?${TAIL}`;

const ONE_TIME = rx(`(${CLOCK})${TIME_TAIL}`);
const TIME_RANGE = rx(`(${CLOCK}|${BARE_START}) ?${TO} ?(${CLOCK})${TIME_TAIL}`);
const NOON = rx(`${START}(정오|자정)(?!표)${TAIL}`);
const READ_CLOCK = whole(
  `(${PARTS})? ?(?:(\\d{1,2}):(\\d{2})|(\\d{1,2}|${NATIVE_NUMBER})(?: ?시(?: ?(\\d{1,2}|${SINO_TENS}|[${SINO}]) ?분| ?(반))?)?)`,
);

type Clock = { h: number; m: number; part?: string; colon: boolean };

const readClock = (piece: string): Clock | null => {
  // Stryker disable next-line ArrayDeclaration: a piece one of the patterns has found always reads
  const [, part, digits, digitMinutes, hour, minutes, half] = piece.match(READ_CLOCK) ?? [];
  const m = half ? "30" : (digitMinutes ?? minutes);
  const clock = { h: numberOf(digits ?? hour), m: m ? numberOf(m) : 0, part, colon: digits !== undefined };
  return clock.h <= 23 && clock.m <= 59 ? clock : null;
};

/** The hour of the day; 24 and more is after the midnight that ends the day: «밤 12시», «밤 1시» */
const hourOf = (h: number, part: string | undefined): number => {
  if (h > 12 || !part) return h;
  if (part === "밤") return h < 5 ? h + 24 : h + 12;
  if (part === "점심" || part === "낮") return h < 7 ? h + 12 : h;
  return (h % 12) + (part === "오후" || part === "저녁" ? 12 : 0);
};

type Hit = { h: number; m: number; endH?: number; endM?: number };

/** The end of a range without its own part of the day comes after the start: «오전 10시~2시», «10시~2시» end at 14:00 */
const endHour = (start: number, a: Clock, b: Clock): number => {
  if (b.part || (b.colon && !a.part)) return hourOf(b.h, b.part);
  const later = [hourOf(b.h, a.part), b.h + 12].find((h) => b.h <= 12 && h * 60 + b.m > start * 60 + a.m);
  return later ?? b.h;
};

const rangeOf = (from: string, to: string, near: string | undefined): Hit | null => {
  const a = readClock(from);
  const b = readClock(to);
  if (!a || !b) return null;
  const start = { ...a, part: a.part ?? (a.colon ? undefined : near) };
  const h = hourOf(start.h, start.part);
  return { h, m: a.m, endH: endHour(h, start, b) % 24, endM: b.m };
};

const timeOf = (piece: string, near: string | undefined): Hit | null => {
  const c = readClock(piece);
  return c && { h: hourOf(c.h, c.part ?? (c.colon ? undefined : near)), m: c.m };
};

const parseTime = (cut: Cut, near: string | undefined): Hit | null => {
  const range = cut.takeWhere(TIME_RANGE, (m) => rangeOf(m[1], m[2], near) !== null);
  if (range) return rangeOf(range[1], range[2], near);
  const one = cut.takeWhere(ONE_TIME, (m) => timeOf(m[1], near) !== null);
  if (one) return timeOf(one[1], near);
  const named = cut.take(NOON);
  return named && { h: named[1] === "정오" ? 12 : 24, m: 0 };
};

// ---- lengths

const HOURS_LONG = `(?:(?<![\\d.])\\d{1,3}(?:\\.\\d{1,2})?|${START}(?:${NATIVE_NUMBER}|반)) ?시간(?!표|대|제|외)`;
const MINUTES_LONG = `(?:(?<![\\d.])\\d{1,3}|${START}${SINO_TENS}) ?분(?!기|의)`;
const SPAN = `(?:${HOURS_LONG}(?: ?\\d{1,2} ?분(?!기|의)|${HALF})?|${MINUTES_LONG})`;
const READ_SPAN = whole(`(?:(\\S+?) ?시간)?(?: ?(\\S+?) ?분| ?(반))?`);
const LENGTH = rx(`(${SPAN})(?:간| ?동안| ?짜리)?(?! ?[전후뒤])`);
const LATER = rx(`(${SPAN}) ?[후뒤]${WORD_TAIL}${END}`);

const minutesOf = (piece: string): number => {
  // Stryker disable next-line ArrayDeclaration: a piece one of the patterns has found always reads
  const [, hours, minutes, half] = piece.match(READ_SPAN) ?? [];
  if (hours === "반") return 30;
  return (hours ? Math.round(numberOf(hours) * 60) : 0) + (minutes ? numberOf(minutes) : 0) + (half ? 30 : 0);
};

// ---- the phrase

/** «12월 24~26일», «12/24~26»: the first or the last day takes what it lacks from the other */
const fullRanges = (text: string): string =>
  text
    .replace(/(월 ?\d{1,2}) ?[~–—-] ?(?=\d{1,2} ?일)/gu, "$1일~")
    .replace(/(?<![\d/])(\d{1,2})\/(\d{1,2}) ?[~–—-] ?(\d{1,2})일?(?![\d:/.]| ?시)/gu, (all, month: string, first: string, last: string) =>
      Number(last) >= Number(first) ? `${month}/${first}~${month}/${last}` : all,
    );

const cleanTitle = (text: string): string =>
  text
    .replace(/\( *\)/g, "")
    .split(" ")
    .filter((part) => part && !/^(?:에|에서|부터|까지)$/u.test(part))
    .join(" ")
    .replace(/^[,~·–—-]+ /u, "")
    .replace(/(?:,| [~·–—-]+)$/u, "");

/** The part of the day a phrase says apart from the hour: «오늘 저녁 회식 8시», «1시 점심», «7시 저녁 식사» */
const NEAR = rx(`(?<=(?:${START}(?:오늘|내일|모레)|요일) ?)(?:저녁|밤)${END}|${START}(?:점심|저녁(?= ?(?:식사|약속|밥)))`);

/** «30분 후», «두 시간 뒤»: from this minute on */
const parseLater = (cut: Cut, now: Date): (DateHit & { time: Hit }) | null => {
  const later = cut.take(LATER);
  if (!later) return null;
  const at = addMinutes(now, minutesOf(later[1]));
  return { date: startOfDay(at), time: { h: at.getHours(), m: at.getMinutes() } };
};

export const parseQuickKo = (input: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  // one space everywhere: the patterns ask for at most one, and a long run of them costs nothing
  const text = fullRanges(input.replace(/\s+/gu, " "));
  const cut = cutter(text);
  const tags = takeTags(cut, calendars);
  const later = parseLater(cut, now);
  const days = later ?? parseDate(cut, now);
  const time = later?.time ?? parseTime(cut, text.match(NEAR)?.[0]);
  // «3분 스피치 준비» without a time is a title
  const length = time && cut.take(LENGTH);
  const afterMidnight = time !== null && time.h >= 24;
  const result = assemble(
    {
      title: cleanTitle(cut.text),
      date: days && addDays(days.date, afterMidnight ? 1 : 0),
      time: time && { ...time, h: time.h % 24 },
      duration: length && minutesOf(length[1]),
      ...tags,
    },
    now,
  );
  // «12월 24일부터 26일까지» ends with the 26th; with a time, at that time of the 26th
  return days?.last ? { ...result, end: addDays(result.end, daysBetween(days.date, days.last)) } : result;
};
