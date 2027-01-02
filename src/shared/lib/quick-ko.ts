// Korean quick add: "내일 오후 7시 영어 수업 50분 #개인 @강남역".
// Words are written with or without spaces («다음 주»/«다음주», «10시 반»/«10시반»), and particles stick to what they
// follow («7시에», «24일부터»), so a boundary is asked for only where a piece could be a part of another word:
// «한 시간», «10시 반장», «3분기», «오늘의집» stay in the title.
import { addDays, addMinutes, addMonths, daysBetween, isSameDay, minutesOfDay, startOfDay } from "./date";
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

/** no letter before, but «부터», «까지» and «에서» may stick to what comes next: «월요일부터수요일까지»; no letter after */
const START = "(?:(?<!\\p{L})|(?<=부터|까지|에서|으로))";
const END = "(?!\\p{L})";
/** «7시에어컨수리»: the word begins with the particle; «7시에서류제출»: «에» and «서류» */
const TO_AT = "(?!에어컨|에어로빅|에너지|에세이|에센스|에스컬|에스프레소|에이전|에티켓|에피소드|에버랜드)에";
/** particles after a date or a time; the ones that also begin words need the word to end */
const TAIL = `(?:에는|엔${END}|에서${END}|${TO_AT}|(?:부터|까지)(?:는${END})?|(?:쯤| 쯤(?=(?:에는?|엔)?${END}))(?:(?:에는|엔|에)${END})?|으로|(?:은|는|의|마다|에도|도|만|로)${END})?`;
const WORD_TAIL = `(?:(?:에는|엔|에도|에|부터|까지는|까지|쯤|은|는|의|마다|도|만|으?로)${END})?`;
const TO = "(?:[~–—-]|부터|에서)";
const RANGE_WORD = rx(TO);
/** «오늘의집», «30분의 시간», but «내일의사 상담» is a doctor */
const OF = "의(?!사(?!\\p{L}))";

/** a word of one syllable after a number, apart from it, is a whole word: «3일 전에», but «26일 전략회의» */
const WHOLE_WORD = `(?:에|에서|까지|부터|의|은|는|마다|씩|쯤|도|만|로)*${END}`;
/** «시» and «분» right after a number, or apart from it if no word goes on: «3 시에», but «N2 시험», «챕터 3 시작» and
 *  «Q3 분석»; more: what else may stick to the unit */
const unitOf = (unit: string, more: string): string =>
  `(?:${unit}| ${unit}(?=(?:${more})?(?:부터|까지|(?:에는?|에서|엔|의|은|는|마다|쯤|으?로)?${END})))`;
const HOUR_UNIT = unitOf("시", "정각|경|반");
const MINUTE_UNIT = unitOf("분", "간|동안|짜리|정도|[전후뒤]");
/** «N2», «Q3»: a number of a name, not of a clock */
const NOT_NAMED = "(?<!\\p{Script=Latin})";
/** «PT50분», «SAP2시간 교육»: right after a Latin word a length has to end as one, «Q3분석» does not */
const LENGTH_NOT_NAMED = `(?:${NOT_NAMED}|(?=[\\d.]+(?:시간|분|mins?)(?:반|간|동안|짜리|정도|으로)?${END}))`;
/** «3시 정도에», «30분 정도», «3일 정도», but «정도전» and «정도윤» are names; without a space only the first of them is told apart */
const ABOUT = `(?: 정도(?=(?:에는?|엔|의|로|만|는|부터|까지)?${END})|정도(?!전(?:${END}|[이은의과])))`;
/** «3일 후», «30분후전화»: from now on; «후원» and «뒤풀이» are words */
const AFTERWARDS = `(?: ?[후뒤]${WORD_TAIL}${END}|(?:후(?!원|속|배|쿠|기|보|식|반|임|추)|뒤(?!풀|축|편|집))(?:에는|${TO_AT})?)`;
/** counting words that begin other words: «전시회», «전기세», «간담회», «간식» */
const AGO = "전(?!시|화|주|체|국|략|문|기|자|세|통|달)";
const DURING = "간(?!담회|식(?!사|당|비))";
/** «3일 전», «30분후»: before or after a length; «26일전시회» is an exhibition */
const BEFORE_AFTER = `(?:${AGO}|후(?!쿠|원|배|속)|뒤(?!풀)| [전후뒤]${WHOLE_WORD})`;

// numbers in words: native ones count hours, days and months, Chinese ones count minutes
/** «열한» before «열»: the shorter one would win over the longer */
const longestFirst = (words: string[]): string => [...words].sort((a, b) => b.length - a.length).join("|");
const NATIVE = ["한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉", "열", "열한", "열두"];
const NATIVE_NUMBER = longestFirst(NATIVE);
const SINO = "일이삼사오육칠팔구";
const SINO_TENS = `[이삼사오]?십[${SINO}]?`;
/** a length may be longer than the minutes of a clock: «구십 분» */
const SINO_LONG = `[이삼사오육칠팔구]?십[${SINO}]?`;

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

const PARTS = "오전|오후|새벽|아침|낮|저녁|밤";
/** «4시간» is a length, «4시간담회» a meeting at four */
const OCLOCK = `${HOUR_UNIT}(?!${DURING})`;
/** a time begins here, so what stands before it is a day: «25일밤9시», «25일세시» */
const TIME_AHEAD = `(?:${PARTS})에? ?(?:\\d|(?:${NATIVE_NUMBER}) ?시)|\\d{1,2}(?::\\d|(?: ?[~–—-] ?\\d{1,2})?${OCLOCK})|(?:${NATIVE_NUMBER})${OCLOCK}|정오|자정`;

// ---- dates

const DAYS = "월화수목금토일";
const DAYS_IN_WORDS: Record<string, number> = { 하루: 1, 이틀: 2, 사흘: 3, 나흘: 4, 열흘: 10, 일주일: 7 };
const RELATIVE: Record<string, number> = { 오늘: 0, 금일: 0, 내일: 1, 명일: 1, 모레: 2, 내일모레: 2, 글피: 3 };
/** «내일 모레» is one word too, the day after tomorrow */
const RELATIVE_WORDS = longestFirst(Object.keys(RELATIVE)).replace("내일모레", "내일 ?모레");
const YEARS: Record<string, number> = { 올해: 0, 금년: 0, 내년: 1, 명년: 1, 내후년: 2 };
const YEAR_WORDS = longestFirst(Object.keys(YEARS));
const yearSaid = (named: string | undefined, today: Date): number | null => (named ? today.getFullYear() + YEARS[named] : null);
/** «오늘의집», «내일배움카드»: names that begin with a day */
const NOT_RELATIVE = `(?!${OF}\\p{L}|날|배움|채움)`;
/** «3일 동안», «2일차», «1일권», «3일 후»: days counted, not a day of the month */
const NOT_COUNTED =
  `(?! ?(?:간격|동안|연속(?!극)|이내|만에|내내|안에|걸[리려릴린])|${BEFORE_AFTER}` +
  `|${ABOUT}|${DURING}|차(?!박|량|트)|째|치(?!과|료|킨|매)|권(?!투|한|리|총|고)| [간차째치권]${WHOLE_WORD})`;
/** «1박 2일», «주 5일»: also counted, but «숙박 28일», «광주 28일» and «다음 주 5일» are not */
const COUNTED_BEFORE = "[\\d한두세네] ?박 ?|(?<!\\p{L}|(?:다음|이번|담) )주 ?";
/** «목요일», «목욜», «목요일날» */
const WEEKDAY = `[${DAYS}](?:요일|욜)(?:날(?!씨))?`;
/** «12월 24일 (목)», «12월 24일 목요일»: the weekday of a date; two weekdays in a row are two days */
const WEEKDAY_NOTE = `(?: ?\\([${DAYS}](?:요일|욜)?\\)|(?<!요일|욜|날) ?${WEEKDAY})?`;
/** «목요일 12월 24일» */
const WEEKDAY_LEAD = `(?:${START}${WEEKDAY} ?(?=\\d))?`;

/** from — the day to look for the nearest one: today, or the first day of a range; «내일» and «다음 주» count from today */
type DateRule = { body: string; read: (m: RegExpMatchArray, from: Date, today: Date) => Date };

/** the nearest day of the month with this number, «31일» skips the months without it; of the next three such days
 *  «4일 금요일» is the one on a Friday, if there is any */
const nearestDay = (from: Date, day: number, weekday?: string): Date => {
  const months = [0, 1, 2, 3].map((ahead) => new Date(from.getFullYear(), from.getMonth() + ahead, day));
  const days = months.filter((date) => date.getDate() === day && date >= from);
  return days.find((date) => DAYS[mondayIndex(date)] === weekday) ?? days[0];
};

const afterUnits = (from: Date, n: number, unit: string): Date => {
  if (unit === "일") return addDays(from, n);
  return unit.startsWith("주") ? addDays(from, n * 7) : addMonths(from, n);
};

/** «25일», «25일날», «25일자» */
const DAY_SIGN = `일(?:날(?!씨|짜)|자(?=(?:로|의)?${END}))?`;
const DAY_NUMBER = `(3[01]|[12]\\d|0?[1-9]) ?${DAY_SIGN}`;
const DAY_OF_MONTH = `(?<![\\d월/.]|${COUNTED_BEFORE})${DAY_NUMBER}`;
const DAY_ENDS = `${NOT_COUNTED}(?=부터|까지|${TAIL}${END}|(?:오전|오후)|(?:${TIME_AHEAD}))`;

/** «27일»: a day of the month alone. It may also count days, so any other date in the phrase wins over it */
const DAY_ALONE: DateRule = { body: `${DAY_OF_MONTH}${DAY_ENDS}`, read: (m, from) => nearestDay(from, Number(m[1])) };

/** the same where the phrase leaves no doubt, the last day of a range or a day before its hour: «24일~26일휴가» */
const DAY_IN_RANGE: DateRule = { body: `${DAY_OF_MONTH}${NOT_COUNTED}`, read: DAY_ALONE.read };

/** «오전 7시 10.25 km 러닝», «오후 9시 1.25 배속 시청»: what a number with a dot measures */
const MEASURE = `(?:버전|배속?|점|도|킬로|리터|퍼센트|달러|유로|만|억|[km]?m|cm|k?g|m?l|[GMT]B)(?:으?로|의|을|를|이|가)?${END}`;
/** «11.20 오후 2시», «오후 6시 12.31 송년회»: away from a time a version or a price, so any other date in the phrase wins
 *  ($: see WEEK_AND_LETTER) */
const DOTTED: DateRule = {
  body: `(?<![\\d/.]|\\p{Script=Latin}|버전 ?)(1[0-2]|0?[1-9])\\.(3[01]|[12]\\d|0?[1-9])(?!\\d)(?=$| ?(?:${TIME_AHEAD})|(?<=(?:시|분|:\\d\\d) \\d{1,2}\\.\\d\\d) (?!${MEASURE}))`,
  read: (m, from) => upcomingDate(from, Number(m[1]) - 1, Number(m[2]), null),
};

/** «월요일 4일»: like «4일 월요일», surely a date */
const DAY_AFTER_WEEKDAY: DateRule = {
  body: `${START}([${DAYS}])(?:요일|욜)날? ?${DAY_NUMBER}${DAY_ENDS}`,
  read: (m, from) => nearestDay(from, Number(m[2]), m[1]),
};

/** «설탕 1/2 컵» is half a cup */
const PART_OF_MEASURE =
  // «1/4분기» is the first quarter of a year, «1/2 연차 내일» half a day off
  "[1-4]/4 ?분기|" +
  `1/2 ?연차(?=.{0,40}(?:${RELATIVE_WORDS}|${WEEKDAY}|\\d ?일))|` +
  "(?:1/[2-9]|2/[35]|3/[458]) ?(?:컵|큰술|작은술|스푼|티스푼|숟가락|인분|공기|봉지|조각|분량|개|잔|모|통|쪽|병|판|단|줌|근|박스|kg|g|ml|l|L)" +
  `(?:을|를|만|씩|은|는|의|로|이|가|과|와)?${END}`;
/** «다음주 금 3시»: one letter names a day only between its week and a time, «다음 주 일 많음» is a lot of work.
 *  A piece cut out of the phrase ends right after it; the phrase itself never does, it has a space around it */
const WEEK_AND_LETTER = `${START}(?:(?:다음|담|이번) ?주|차주|내주|금주) ?[${DAYS}]`;

const monthsAhead = (month: string): number => {
  if (/이번|금월/u.test(month)) return 0;
  return month.startsWith("다다음") ? 2 : 1;
};

/** «둘째 주 토요일»: the second Saturday of the month; the fifth one may be missing */
const weekdayOfMonth = (first: Date, week: string, letter: string): Date => {
  const days = [0, 7, 14, 21, 28].map((ahead) => addDays(nextWeekday(first, DAYS.indexOf(letter)), ahead)).filter((date) => date.getMonth() === first.getMonth());
  if (week === "마지막") return days[days.length - 1];
  return days["첫둘셋넷다".indexOf(week[0])] ?? new Date(NaN);
};

/** Each other kind of a date: its pattern and how to read it, the longer ones before their own beginnings */
const DATES: DateRule[] = [
  {
    body: `(?:${START}(이번 ?달|금월|다음 ?달|담 ?달|내달|익월|다다음 ?달)|(?:(?<!\\d)(\\d{4}) ?년 ?|${START}(${YEAR_WORDS}) ?)?(?<!\\d)(1[0-2]|0?[1-9]) ?월) ?(첫째?|둘째|셋째|넷째|다섯째|마지막) ?(?:주 ?)?([${DAYS}])(?:요일|욜)`,
    read: ([, monthSaid, digits, named, month, week, letter], from, today) => {
      if (monthSaid) return weekdayOfMonth(new Date(today.getFullYear(), today.getMonth() + monthsAhead(monthSaid), 1), week, letter);
      const inYear = (year: number) => weekdayOfMonth(new Date(year, Number(month) - 1, 1), week, letter);
      const year = yearSaid(named, today) ?? (Number(digits) || null);
      if (year !== null) return inYear(year);
      const date = inYear(from.getFullYear());
      return date < from ? inYear(from.getFullYear() + 1) : date;
    },
  },
  {
    body: `(?<!\\d)(?:(\\d{4}) ?년 ?|${START}(${YEAR_WORDS}) ?)?(\\d{1,2}) ?월 ?(\\d{1,2}) ?${DAY_SIGN}`,
    read: ([, year, named, month, day], from, today) => upcomingDate(from, Number(month) - 1, Number(day), yearSaid(named, today) ?? (Number(year) || null)),
  },
  {
    body: "(?<!\\d)(\\d{4})(?:-|/|\\. ?)(\\d{1,2})(?:-|/|\\. ?)(\\d{1,2})(?![\\d:])\\.?",
    read: (m, from) => upcomingDate(from, Number(m[2]) - 1, Number(m[3]), Number(m[1])),
  },
  {
    // «12.24» alone may be a version or a price: a date only with its weekday, «12.24(목)»
    body: `(?:${START}(${YEAR_WORDS}) ?)?(?<![\\d/.])(?!${PART_OF_MEASURE})(1[0-2]|0?[1-9])(?:/|\\.(?=\\d+\\.? ?(?:\\([${DAYS}]|${WEEKDAY})))(3[01]|[12]\\d|0?[1-9])(?![\\d/:])\\.?`,
    read: ([, named, month, day], from, today) => upcomingDate(from, Number(month) - 1, Number(day), yearSaid(named, today)),
  },
  {
    // «내년 12. 25.»: with its year surely a date, whatever comes next; «올해 1.2억 예산» has no dot at the end
    body: `${START}(${YEAR_WORDS}) ?(1[0-2]|0?[1-9])\\. ?(3[01]|[12]\\d|0?[1-9])\\.(?!\\d)`,
    read: ([, named, month, day], from, today) => upcomingDate(from, Number(month) - 1, Number(day), yearSaid(named, today)),
  },
  {
    // «12. 25.», the short date of Windows in Korean; «12.25.» only before a time ($: see WEEK_AND_LETTER)
    body: `(?<![\\d/.]|\\. )(1[0-2]|0?[1-9])\\.(?: (?=\\d+\\.(?! ?\\d{1,2}\\.))|(?=\\d+\\.(?:$| ?(?:${TIME_AHEAD}))))(3[01]|[12]\\d|0?[1-9])\\.`,
    read: (m, from) => upcomingDate(from, Number(m[1]) - 1, Number(m[2]), null),
  },
  {
    body: `${START}(이번 ?달|금월|다음 ?달|담 ?달|내달|익월|다다음 ?달) ?(\\d{1,2}) ?${DAY_SIGN}`,
    read: (m, _from, today) => {
      const month = new Date(today.getFullYear(), today.getMonth() + monthsAhead(m[1]), 1);
      return upcomingDate(today, month.getMonth(), Number(m[2]), month.getFullYear());
    },
  },
  {
    body: `${START}(${Object.keys(DAYS_IN_WORDS).join("|")})${AFTERWARDS}`,
    read: (m, _from, today) => addDays(today, DAYS_IN_WORDS[m[1]]),
  },
  {
    body: `(?<![\\d\\p{L}~–—-])(\\d{1,3}|${NATIVE_NUMBER}) ?(일|주일?|달|개월)${AFTERWARDS}`,
    read: (m, _from, today) => afterUnits(today, numberOf(m[1]), m[2]),
  },
  // «4일 월요일», «4일(월)»: with its weekday it is surely a date
  { body: `${DAY_OF_MONTH}(?= ?\\(?([${DAYS}])(?:요일|욜|\\)))`, read: (m, from) => nearestDay(from, Number(m[1]), m[2]) },
  DAY_AFTER_WEEKDAY,
  {
    body: `${START}(${RELATIVE_WORDS})${NOT_RELATIVE}`,
    read: (m, _from, today) => addDays(today, RELATIVE[m[1].replace(" ", "")]),
  },
  {
    body: `(?:${START}|(?<=매주))(?:(?:(다다음|다음|담|이번) ?주|(차주|내주)|(금주)) ?|(다음)(?: |(?=[${DAYS}](?:요일|욜)))|이번 ?(?=[${DAYS}](?:요일|욜)))?([${DAYS}])(?:(?:요일|욜)(?:날(?!씨))?|(?<=${WEEK_AND_LETTER})(?=$| ?(?:${TIME_AHEAD})))`,
    read: (m, from, today) => {
      const [, week, nextWeek, , next, letter] = m;
      const index = DAYS.indexOf(letter);
      if (!nextWeek && (!week || week === "이번")) return nextWeekday(from, index, Boolean(next));
      // «다음 주 금요일»: Friday of the next week, not the nearest one
      return addDays(today, (week === "다다음" ? 14 : 7) - mondayIndex(today) + index);
    },
  },
];

const bodiesOf = (rules: DateRule[]): string => `(?:${rules.map((d) => d.body.replace(/(?<!\\)\((?!\?)/g, "(?:")).join("|")})`;
const pieceOf = (rules: DateRule[]): string => `${WEEKDAY_LEAD}${bodiesOf(rules)}${WEEKDAY_NOTE}`;
const SURE_DATE = pieceOf(DATES);
const ANY_DATE = pieceOf([...DATES, DAY_ALONE, DOTTED]);
const DATE_IN_RANGE = pieceOf([...DATES, DAY_IN_RANGE, DOTTED]);
const DATE_RANGE = rx(`(${ANY_DATE}) ?${TO} ?(${DATE_IN_RANGE})${TAIL}`);
const SURE = rx(SURE_DATE);
const ONE_DATE = rx(`${SURE_DATE}${TAIL}`);
/** a date without a weekday next to it */
const DATE_ITSELF = rx(`${bodiesOf([...DATES.filter((d) => d !== DAY_AFTER_WEEKDAY), DAY_ALONE])}${TAIL}`);
const ONE_DAY = rx(`${pieceOf([DAY_ALONE, DOTTED])}${TAIL}`);
const DATE_READERS = [...DATES, DAY_IN_RANGE, DOTTED].map((d) => ({ pattern: rx(d.body), read: d.read }));

const WEEKDAYS_IN_PIECE = new RegExp(`([${DAYS}])(?:요일|욜|\\))`, "gu");

/** The date of a piece that one of the patterns has found */
const readDate = (piece: string, from: Date, today: Date): Date => {
  for (const { pattern, read } of DATE_READERS) {
    const m = piece.match(pattern);
    if (m) return read(m, from, today);
  }
  return new Date(NaN);
};

/** «내일 월요일» on a Thursday: that weekday is not of this date */
const weekdaysFit = (piece: string, date: Date): boolean =>
  [...piece.matchAll(WEEKDAYS_IN_PIECE)].every((m) => DAYS.indexOf(m[1]) === mondayIndex(date));

type DateHit = { date: Date; last?: Date };

const parseDate = (cut: Cut, now: Date): DateHit | null => {
  const today = startOfDay(now);
  const read = (m: RegExpMatchArray) => {
    const date = readDate(m[1], today, today);
    return { date, last: readDate(m[2], date, today) };
  };
  const inOrder = (m: RegExpMatchArray) => {
    const { date, last } = read(m);
    // «내일부터 3일 휴가» is three days off, not a month until the third
    const mayCount = /부터 ?\d{1,2} ?일$/u.test(m[0]);
    return last >= date && !(mayCount && last.getMonth() !== date.getMonth());
  };
  const range = cut.takeWhere(DATE_RANGE, (m) => SURE.test(m[0]) && inOrder(m));
  if (range) return read(range);
  const sure = cut.text.match(ONE_DATE);
  if (sure) {
    const date = readDate(sure[0], today, today);
    // a weekday of another date stays in the title
    if (weekdaysFit(sure[0], date)) cut.take(ONE_DATE);
    else cut.takeWhere(DATE_ITSELF, (m) => isSameDay(readDate(m[0], today, today), date));
    return { date };
  }
  const days = cut.takeWhere(DATE_RANGE, inOrder);
  if (days) return read(days);
  const one = cut.take(ONE_DAY);
  return one && { date: readDate(one[0], today, today) };
};

// ---- times

/** «저녁 7시», «저녁에 7시» */
const PART = `(?:${PARTS})에? ?`;
/** The same where it may stick to a title: «치과오후3시», «회식밤9시», but «군밤 3시» are chestnuts */
const partAfter = (start: string): string => `(?:${start}${PART}|(?:오전|오후|새벽|아침|저녁)에? ?|[낮밤](?=\\d))`;
/** «이분» is a person, not two minutes; «3분기» is a quarter, but «30분기획» begins with the minutes */
const MINUTES =
  `(?:[0-5]\\d${MINUTE_UNIT}|(?:\\d|${SINO_TENS}|[일삼사오육칠팔구](?=분))${MINUTE_UNIT}(?!기|${OF}))` +
  `(?! ?${DURING}| ?동안| ?짜리|${AGO}| 전${WHOLE_WORD})`;
/** words that begin like «half», for a phrase without spaces: «3시반납» is at three, «3시반회의» at half past */
const HALF_WORDS =
  "상회|찬(?!송|양|성|반|조)|납(?!품|부|기|골|세|입)|도체|려|신욕|값|장(?:모임|회의|선거|선출|님|들|단)|차(?:신청|사용|쓰기|휴가|결재)|품(?:접수|신청|처리)" +
  `|장(?:이|은|의|과|에게|한테|께)${END}` +
  // one more syllable makes another word of these: 지도, 주가, 포도, 장소, 차트
  `|(?:장|차|품|지|포|환|성|응|입|출|죽|주)(?:${END}|(?:을|를|에)${END})`;
/** «10시반», «10시 반», but «10시 반장» is ten o'clock and a word */
const HALF = `(?:반(?!${HALF_WORDS})| 반(?=${TAIL}${END}))`;
const AFTER_HOUR = `(?: ?(?:${MINUTES})|(?<=시)[0-5]\\d(?![\\d\\p{L}])|${HALF})?`;
/** «한시적», «두시민»: words the hour is a part of */
const NOT_HOUR = `(?!민|장(?!보기|소|례)|적|즌|름|라도|바삐|도(?!착|시락)|절|선(?!약|물|배|생)|대(?:의|를|가|에|와|는|적|${END})|스템|어머니|누이|풍속|리즈)`;
/** no word goes on from the hour */
const HOUR_OVER = `(?=${END}|반|정각|쯤|경|에|엔|부터|까지|${MINUTES})`;
/** «두 시장 조사», «한 시민»: an hour in words must end as an hour, unless it is written as one word, «세시회의» */
const HOUR_ENDS = `(?:${HOUR_OVER}|(?<=\\p{L}시)(?<!${START}(?:${NATIVE_NUMBER}) 시)${NOT_HOUR})`;
/** «7시회의», «회의 7시회의»; right after a title the hour ends as one: «치과3시반», «PT3시», but «챕터3시작» and «N2시험» */
const HOUR_IN_DIGITS =
  `(?<![\\d:.])(?:(?<=[^\\p{L}]|부터|까지|에서|으로|점심)\\d{1,2}${OCLOCK}(?!즌|리즈|세끼)|\\d{1,2}시(?=${AFTER_HOUR}(?:정각|경|정도)?${TAIL}(?:${END}|(?<=부터|까지))))`;
/** An hour; start: what stands before a part of the day or an hour in words, ends: what follows an hour in words */
const clockOf = (start: string, ends: string): string => {
  const part = partAfter(start);
  return (
    `(?:${part}?(?<![\\d:])\\d{1,2}:\\d{2}(?![\\d:])` +
    `|(?:${part}\\d{1,2}${OCLOCK}(?!즌|리즈|세끼)` +
    `|${start ? HOUR_IN_DIGITS : `\\d{1,2}${OCLOCK}(?!즌|리즈|세끼)`}` +
    `|${part}(?:${NATIVE_NUMBER})${OCLOCK}` +
    `|${start}(?:${NATIVE_NUMBER})${OCLOCK}${ends})${AFTER_HOUR})`
  );
};
const NOON_OR_MIDNIGHT = "(?:정오|자정)(?!표)";
const CLOCK = clockOf(START, HOUR_ENDS);
/** the end of a range, sure to be an hour: «두시~네시회의» */
const LAST_CLOCK = `(?:${clockOf(START, NOT_HOUR)}|${START}${NOON_OR_MIDNIGHT})`;
/** right after its day: «26일오후5시» */
const CLOCK_OF_DAY = `(?:${clockOf("", HOUR_ENDS)}|${NOON_OR_MIDNIGHT})`;
/** «2~4시»: the first hour takes its word from the second */
const BARE_START = `(?:${partAfter(START)}|${NOT_NAMED})(?<![\\d:./])\\d{1,2}(?= ?[~–—-] ?(?:\\d{1,2} ?시|(?:${PART})\\d{1,2}(?: ?시|:\\d)))`;
const TIME_TAIL = `(?: ?정각)?(?:쯤|경(?=에|부터|까지|\\P{L})| 경(?=에?${END})|${ABOUT})?${TAIL}`;

const ONE_TIME = rx(`(${CLOCK})${TIME_TAIL}`);
const TIME_RANGE = rx(`(${CLOCK}|${BARE_START}|${START}${NOON_OR_MIDNIGHT}) ?${TO} ?(${LAST_CLOCK})${TIME_TAIL}`);
const NOON = rx(`(${START}${NOON_OR_MIDNIGHT})${TIME_TAIL}`);
const READ_CLOCK = whole(
  `(?:(${PARTS})에? ?)?(?:(\\d{1,2}):(\\d{2})|(\\d{1,2}|${NATIVE_NUMBER})(?: ?시(?: ?(\\d{1,2}|${SINO_TENS}|[${SINO}]) ?분?| ?(반))?)?)`,
);

type Clock = { h: number; m: number; part?: string; colon: boolean };

/** What a part of the day said apart means for an hour: «내일 10시 회의 후 저녁» is a meeting in the morning,
 *  «09:30» is in 24 hours */
const nearFor = (hour: string, near: string | undefined): string | undefined =>
  hour.startsWith("0") || ((near === "오후" || near === "저녁") && numberOf(hour) > 8) ? undefined : near;

const IN_HOURS: Record<string, string | undefined> = { 정오: "낮 12시", 자정: "밤 12시" };

const readClock = (piece: string, near?: string): Clock | null => {
  // Stryker disable next-line ArrayDeclaration: a piece one of the patterns has found always reads
  const [, part, digits, digitMinutes, hour, minutes, half] = (IN_HOURS[piece] ?? piece).match(READ_CLOCK) ?? [];
  const m = half ? "30" : (digitMinutes ?? minutes);
  const clock = { h: numberOf(digits ?? hour), m: m ? numberOf(m) : 0, part: part ?? nearFor(digits ?? hour, near), colon: digits !== undefined };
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

/** The end of a range without its own part of the day comes after the start: «오전 10시~12시» ends at noon,
 *  «오전 10시~2시» and «10시~2시» at 14:00 */
const endHour = (start: number, a: Clock, b: Clock): number => {
  if (b.part || (b.colon && !a.part)) return hourOf(b.h, b.part);
  const later = [hourOf(b.h, a.part), b.h, b.h + 12].find((h) => b.h <= 12 && h * 60 + b.m > start * 60 + a.m);
  return later ?? b.h;
};

/** «2-4pm», «2~오후 4시»: a first hour without «시» is in the half of the day of the last one, if that puts it before;
 *  «11-1pm» and «9~오후 6시» begin in the morning */
const withHalfOf = (from: string, to: string): string => {
  const [first, last] = [from, to].map((piece) => Number(/\d+/.exec(piece)) % 12);
  const half = /^[1-9][\d:]*$/.test(from) && first < last ? /오전|오후/.exec(to) : null;
  return half ? `${half[0]} ${from}` : from;
};

const rangeOf = (from: string, to: string, near: string | undefined): Hit | null => {
  // «9:30~오후 10시» begins in the morning: with minutes the first time is written in full
  const a = readClock(from.includes(":") ? from : withHalfOf(from, to), near);
  const b = readClock(to);
  if (!a || !b) return null;
  const h = hourOf(a.h, a.part);
  return { h, m: a.m, endH: endHour(h, a, b) % 24, endM: b.m };
};

const timeOf = (piece: string, near: string | undefined): Hit | null => {
  const c = readClock(piece, near);
  return c && { h: hourOf(c.h, c.part), m: c.m };
};

/** a time that nothing else can be: with a part of the day or a colon */
const CLEAR_TIME = rx(`(?:${PARTS})에? ?(?:\\d{1,2}|${NATIVE_NUMBER})${OCLOCK}|\\d:\\d\\d`);
/** «세시봉 공연 저녁 8시», «한시현 면접 오후 3시»: next to a clear time an hour in words that a word goes on from is a name */
const TIME_NOT_IN_NAME = rx(`(${clockOf(START, HOUR_OVER)})${TIME_TAIL}`);

const parseTime = (cut: Cut, near: string | undefined): Hit | null => {
  const range = cut.takeWhere(TIME_RANGE, (m) => rangeOf(m[1], m[2], near) !== null);
  if (range) return rangeOf(range[1], range[2], near);
  const one = cut.takeWhere(CLEAR_TIME.test(cut.text) ? TIME_NOT_IN_NAME : ONE_TIME, (m) => timeOf(m[1], near) !== null);
  if (one) return timeOf(one[1], near);
  const named = cut.take(NOON);
  return named && timeOf(named[1], near);
};

// ---- lengths

const HOURS_LONG =
  `(?:(?:${LENGTH_NOT_NAMED}(?<![\\d.])\\d{1,3}(?:\\.\\d{1,2})?|${START}(?:${NATIVE_NUMBER}|반)) ?시간(?!표|대|제|외|담회|식(?!사|당|비))` +
  `|(?<![\\d.])\\d{1,2}(?:\\.\\d{1,2})? ?h(?:(?:ou)?rs?)?(?![A-Za-z]))`;
/** «손님 4분» are four guests */
const GUESTS = "(?:손님|고객|고객님|어르신|선생님|참석자|참가자|지원자|게스트|하객|일행|부모님)";
const MINUTES_LONG = `(?:${LENGTH_NOT_NAMED}(?<![\\d.])(?!(?<=${GUESTS} ?)\\d ?분)\\d{1,3}(?:${MINUTE_UNIT}(?!기|${OF})| ?mins?(?![A-Za-z]))|(?:${START}|(?<=시))${SINO_LONG}${MINUTE_UNIT}(?!기|${OF}))`;
const SPAN = `(?:${HOURS_LONG}(?: ?(?:\\d{1,2}|${SINO_TENS})${MINUTE_UNIT}(?!기|${OF})| ?\\d{1,2} ?mins?(?![A-Za-z])|${HALF})?|${MINUTES_LONG})`;
const READ_SPAN = whole(`(?:(\\S+?) ?(?:시간|h(?:(?:ou)?rs?)?))?(?: ?(\\S+?) ?(?:분|mins?)| ?(반))?`);
/** «1~2시간»: the longer one, so that the event has enough time */
const LENGTH = rx(`(?:(?<![\\d.:~–—-])\\d{1,3}(?:\\.\\d)? ?[~–—-] ?(?=\\d))?(${SPAN})(?:${DURING}| 간${WHOLE_WORD}| ?동안| ?짜리|${ABOUT}|으로)?(?!${BEFORE_AFTER})`);
const LATER = rx(`(${SPAN})${AFTERWARDS}`);

const minutesOf = (piece: string): number => {
  // Stryker disable next-line ArrayDeclaration: a piece one of the patterns has found always reads
  const [, hours, minutes, half] = piece.match(READ_SPAN) ?? [];
  if (hours === "반") return 30;
  return (hours ? Math.round(numberOf(hours) * 60) : 0) + (minutes ? numberOf(minutes) : 0) + (half ? 30 : 0);
};

// ---- the phrase

/** «12월 24~26일», «28~30일», «12/24~26»: the first or the last day takes what it lacks from the other */
const BARE_FIRST_DAY = new RegExp(`((?:월 ?|(?<![\\d월/.:-]))\\d{1,2}) ?[~–—-] ?(?=\\d{1,2} ?일${NOT_COUNTED})`, "u");
/** «12.24~12.26», «12.24~26»: two days, as with slashes; «3.5~7.2» are measures */
const DOTTED_DAYS = new RegExp(
  `(?<![\\d./]|\\p{Script=Latin}|버전 ?)(1[0-2]|0?[1-9])\\.(3[01]|[12]\\d) ?[~–—-] ?(?:(1[0-2]|0?[1-9])\\.)?(3[01]|[12]\\d)(?![\\d:/.])일?(?=${TAIL}${END})`,
  "gu",
);
const DAYS_AFTER_SLASH = new RegExp(`(?<![\\d/])(\\d{1,2})/(\\d{1,2}) ?[~–—-] ?(\\d{1,2})일?(?![\\d:/.]|${HOUR_UNIT})`, "gu");
const fullRanges = (text: string): string =>
  text
    .replace(BARE_FIRST_DAY, "$1일~")
    .replace(DOTTED_DAYS, (all, month: string, first: string, lastMonth: string | undefined, last: string) =>
      // «내일 가격 1.10~1.20 협의»: any other date in the phrase wins
      SURE.test(text) ? all : `${month}/${first}~${lastMonth ? `${lastMonth}/` : ""}${last}`,
    )
    .replace(DAYS_AFTER_SLASH, (all, month: string, first: string, last: string) =>
      Number(last) >= Number(first) ? `${month}/${first}~${month}/${last}` : all,
    );

const cleanTitle = (text: string): string =>
  text
    .replace(/\( *\)/g, "")
    .split(" ")
    .filter((part) => part && !/^(?:에|에서|부터|까지)$/u.test(part))
    .join(" ")
    // «회의, 내일, 강남» leaves two commas, «내일, 3시, 회의» leaves them at the start
    .replace(/,(?: ,)+/gu, ",")
    .replace(/^[,~·–—-]+ /u, "")
    .replace(/(?: ?,| [~·–—-]+)$/u, "");

/** «토요일(26일)», «토요일(12/26)» */
const DATE_NOTE = new RegExp(`(${WEEKDAY}) ?\\((\\d{1,2}(?:/\\d{1,2}| ?일| ?월 ?\\d{1,2} ?일))\\)`, "gu");
const SHORT_TOMORROW = new RegExp(`${START}낼(?= ?모레| ?(?:${PARTS}|점심|\\d))`, "gu");
/** the end of a range or a deadline */
const MIDNIGHT_IN_DIGITS = new RegExp(`(?<=[~–—] ?|시 ?- ?|부터 ?|에서 ?)24${OCLOCK}|(?<!\\d)24 ?시(?=까지)`, "gu");
/** Short and English forms in full: «7pm», «PM 7시», «AM 9:30» → «오후 7시», «오후 7시», «오전 9:30»; «낼 3시» → «내일 3시»,
 *  but «낼 돈» is money to pay */
const inFull = (text: string): string =>
  text
    // «자정 12시» is one time; «24시» ends a day, but «24시 카페» is open all day
    .replace(/자정(?= ?(?:12|0)(?: ?시|:\d))/gu, "밤")
    .replace(/정오(?= ?12(?: ?시|:\d))/gu, "낮")
    .replace(MIDNIGHT_IN_DIGITS, "자정")
    .replace(/(?<=(?<!\d)\d{1,2}:\d{2})분(?!기)(?=(\d?))/gu, (_all, next: string) => (next ? " " : ""))
    .replace(SHORT_TOMORROW, "내일")
    .replace(DATE_NOTE, "$1 $2")
    .replace(/(?:(?<!\d)(\d{1,2}:\d{2}) ?([~–—-]) ?)?(?<![\d:/.]|\d-\d{1,2}-)(2[0-3]|[01]?\d)(:\d{2})? ?([ap])m(?![a-z])(?:(?=( ?)(?:\d|[일이삼사오육칠팔구]?십))|)/giu, (_all, from: string | undefined, dash: string, hour: string, minutes: string | undefined, half: string, numberNext: string | undefined) => {
      // «3pm 30분» is half an hour from three, not half past three
      const oclock = numberNext === undefined ? "시" : ":00";
      const to = `${half.toLowerCase() === "a" ? "오전" : "오후"} ${hour}${minutes ?? oclock}${numberNext === "" ? " " : ""}`;
      return from ? `${withHalfOf(from, to)}${dash}${to}` : to;
    },
    )
    .replace(/(?<![a-z])([ap])m ?(?=\d{1,2}(?::\d| ?시))/giu, (_all, half: string) => (half.toLowerCase() === "a" ? "오전 " : "오후 "));

/** «7시저녁식사», «7시반에저녁식사», «1시간저녁식사» */
const AFTER_TIME = `(?<=(?:\\d|${NATIVE_NUMBER}|${SINO_TENS}|반) ?(?:시|시간|분)(?: ?(?:반|동안|간|정각))?(?:쯤|정도)?(?:에|까지|부터)?)`;
/** A part of the day that does not stand before its hour: «오늘 저녁 회식 8시», «1시 점심», «7시 저녁모임» */
const APART = new RegExp(`(?:${START}|${AFTER_TIME})(?:점심|(?:오전|오후|새벽|아침|저녁|(?:낮|밤)(?=에?${END}))(?!에? ?(?:\\d|(?:${NATIVE_NUMBER}) ?시)))`, "gu");
const MORNING = ["오전", "새벽", "아침"];

/** The one part of the day said apart; two of them say nothing about the hour, and a morning leaves it as it is */
const nearPart = (text: string): string | undefined => {
  const parts = new Set([...text.matchAll(APART)].map((m) => m[0]));
  const [only] = parts;
  return parts.size === 1 && !MORNING.includes(only) ? only : undefined;
};

/** What a phrase says about when; length — in minutes, when the phrase gives the end */
type When = DateHit & { time: Hit; length?: number; isFromNow?: boolean };

/** «30분 후», «두 시간 뒤»: from this minute on */
const parseLater = (cut: Cut, now: Date): When | null => {
  const later = cut.take(LATER);
  if (!later) return null;
  const at = addMinutes(now, minutesOf(later[1]));
  return { date: startOfDay(at), time: { h: at.getHours(), m: at.getMinutes() }, isFromNow: true };
};

/** The start of a range that may lack its day: «내일 오후 3시부터», «정오부터». Without a day «에서» may also be a move:
 *  «회의를 3시에서 금요일 오후 5시로 변경» */
const FROM_TIME = `(?:(${DATE_IN_RANGE}) ?(${CLOCK_OF_DAY}) ?${TO}|(${CLOCK}|${START}${NOON_OR_MIDNIGHT}) ?(?:[~–—-]|부터))`;

/** Without its day a time is the nearest one: today, or tomorrow once it has passed */
const startOf = ([, day, timeOfDay, timeAlone]: RegExpMatchArray, now: Date): { date: Date; time: Hit } | null => {
  const today = startOfDay(now);
  const time = timeOf(timeOfDay ?? timeAlone, undefined);
  if (!time) return null;
  const passed = time.h * 60 + time.m < minutesOfDay(now);
  return { date: day ? readDate(day, today, today) : addDays(today, passed ? 1 : 0), time };
};

const DAY_AND_TIME = `(${DATE_IN_RANGE}) ?(${CLOCK_OF_DAY})`;
const FROM_TO = rx(`${FROM_TIME} ?${DAY_AND_TIME}${TIME_TAIL}`);

/** «28일 오후 3시부터 30일 오후 5시까지», «9시부터 금요일 오후 6시까지»: a time at both ends */
const parseFromTo = (cut: Cut, now: Date): When | null => {
  // Stryker disable next-line ConditionalExpression: a phrase without a range is only read sooner
  if (!RANGE_WORD.test(cut.text)) return null;
  const today = startOfDay(now);
  const read = (m: RegExpMatchArray): When | null => {
    const start = startOf(m, now);
    const until = timeOf(m[5], undefined);
    if (!start || !until) return null;
    const { date, time } = start;
    const last = readDate(m[4], date, today);
    const at = (day: Date, { h, m: minutes }: Hit) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, minutes);
    const length = (at(last, until).getTime() - at(date, time).getTime()) / 60_000;
    return length > 0 ? { date, time, length } : null;
  };
  const found = cut.takeWhere(FROM_TO, (m) => read(m) !== null);
  return found && read(found);
};

const TIME_TO_DAY = rx(`${FROM_TIME} ?(${ANY_DATE})까지(?:는${END})?`);

/** «오후 3시부터 금요일까지»: a time at the first day only, at each of the days as in «내일부터 금요일까지 오후 3시» */
const parseTimeToDay = (cut: Cut, now: Date): When | null => {
  // Stryker disable next-line ConditionalExpression,StringLiteral: a phrase without a last day is only read sooner
  if (!cut.text.includes("까지")) return null;
  const read = (m: RegExpMatchArray): When | null => {
    const start = startOf(m, now);
    const last = start && readDate(m[4], start.date, startOfDay(now));
    return last && last >= start.date ? { ...start, last } : null;
  };
  const found = cut.takeWhere(TIME_TO_DAY, (m) => read(m) !== null);
  return found && read(found);
};

export const parseQuickKo = (input: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  // one space everywhere: the patterns ask for at most one, and a long run of them costs nothing
  const text = fullRanges(inFull(input.replace(/\s+/gu, " ")));
  const cut = cutter(text);
  const tags = takeTags(cut, calendars);
  const when = parseLater(cut, now) ?? parseFromTo(cut, now) ?? parseTimeToDay(cut, now);
  const days: DateHit | null = when ?? parseDate(cut, now);
  const time = when?.time ?? parseTime(cut, nearPart(cut.text));
  // «3분 스피치 준비» without a time is a title
  const length = time && when?.length === undefined ? cut.take(LENGTH) : null;
  const afterMidnight = time !== null && time.h >= 24;
  const assembled = assemble(
    {
      title: cleanTitle(cut.text),
      date: days && addDays(days.date, afterMidnight ? 1 : 0),
      time: time && { ...time, h: time.h % 24 },
      duration: when?.length ?? (length && minutesOf(length[1])),
      ...tags,
    },
    now,
  );
  const result = { ...assembled, isFromNow: when?.isFromNow };
  // «12월 24일부터 26일까지» ends with the 26th; with a time, at that time of the 26th
  return days?.last ? { ...result, end: addDays(result.end, daysBetween(days.date, days.last)) } : result;
};
