// Korean phrases for quick add put together from parts whose meaning is known beforehand: every day × hour or range × length ×
// title × order, with spaces and without. The answer comes from the parts, never from the parser.
import { addDays, addMinutes, daysBetween, startOfDay } from "./date";
import { GRID_NOW, type GridPhrase } from "./quick-grid.test-utils";

/** minutes from the midnight that begins the day; an end after the next midnight is over 24 hours */
type Hours = { from: number; to?: number };
type DayPart = { kind: "day"; text: string; date?: Date; last?: Date };
/** bare: no word says which half of the day it is */
type TimePart = { kind: "time"; text: string; hours?: Hours; bare?: boolean };
type LengthPart = { kind: "length"; text: string; minutes?: number };
/** hint: what the title says about a bare hour, as dinner does */
type TitlePart = { kind: "title"; text: string; hint?: "evening" | "noon" };
type Part = DayPart | TimePart | LengthPart | TitlePart;
type Parts = { day: DayPart; time: TimePart; length: LengthPart; title: TitlePart; order: Part["kind"][]; glued: boolean };
const date = (year: number, month: number, day: number) => new Date(year, month - 1, day);
const day = (text: string, on?: Date, last?: Date): DayPart => ({ kind: "day", text, date: on, last });
/** 1530 is half past three; an end smaller than the start is on the next day */
const minutes = (clock: number) => Math.floor(clock / 100) * 60 + (clock % 100);
const time = (text: string, from?: number, to?: number): TimePart => ({
  kind: "time", text, hours: from === undefined ? undefined : { from: minutes(from), to: to === undefined ? undefined : minutes(to) },
});
const bare = (text: string, from: number, to?: number): TimePart => ({ ...time(text, from, to), bare: true });
const length = (text: string, long?: number): LengthPart => ({ kind: "length", text, minutes: long });
const title = (text: string, hint?: TitlePart["hint"]): TitlePart => ({ kind: "title", text, hint });

const DAYS = [
  day(""),
  day("오늘", date(2026, 11, 4)), day("내일", date(2026, 11, 5)), day("모레", date(2026, 11, 6)), day("글피", date(2026, 11, 7)),
  day("내일 모레", date(2026, 11, 6)), day("낼 모레", date(2026, 11, 6)),
  day("금요일", date(2026, 11, 6)), day("금욜", date(2026, 11, 6)), day("금요일에", date(2026, 11, 6)), day("이번 금요일", date(2026, 11, 6)),
  day("이번 주 금요일", date(2026, 11, 6)), day("다음 주 금요일", date(2026, 11, 13)), day("다다음 주 월요일", date(2026, 11, 16)),
  day("25일", date(2026, 11, 25)), day("25일 수요일", date(2026, 11, 25)), day("12월 24일", date(2026, 12, 24)), day("12월 24일(목)", date(2026, 12, 24)),
  day("12/24", date(2026, 12, 24)), day("2026-12-24", date(2026, 12, 24)),
  day("이번 달 25일", date(2026, 11, 25)), day("다음 달 5일", date(2026, 12, 5)), day("다다음 달 5일", date(2027, 1, 5)),
  day("올해 12월 5일", date(2026, 12, 5)), day("내년 12/24", date(2027, 12, 24)), day("내년 12. 24.", date(2027, 12, 24)), day("금요일로", date(2026, 11, 6)), day("내년 1월 5일", date(2027, 1, 5)), day("내년 12월 5일", date(2027, 12, 5)), day("2027년 3월 5일", date(2027, 3, 5)),
  day("3일 뒤", date(2026, 11, 7)), day("일주일 후", date(2026, 11, 11)), day("두 달 뒤", date(2027, 1, 4)),
  day("금요일부터 일요일까지", date(2026, 11, 6), date(2026, 11, 8)), day("12월 24일~26일", date(2026, 12, 24), date(2026, 12, 26)),
  day("11.20", date(2026, 11, 20)), day("금요일 쯤", date(2026, 11, 6)),
  day("다음 달 둘째 주 토요일", date(2026, 12, 12)), day("12월 첫째 주 금요일", date(2026, 12, 4)), day("내년 3월 셋째 주 수요일", date(2027, 3, 17)), day("12.24~12.26", date(2026, 12, 24), date(2026, 12, 26)), day("이번 달 마지막 주 월요일", date(2026, 11, 30)),
];

const TIMES = [
  time(""),
  time("오후 3시", 1500), time("오후 3시에", 1500), time("오후 3시쯤", 1500), time("오후 3시 정각", 1500), time("오후 3시 반", 1530),
  time("오후 3시 5분", 1505), time("오후 3시 30분", 1530), time("오후 3:30", 1530), time("15:30", 1530), time("15시", 1500), time("3pm", 1500), time("3pm 반", 1530), time("오후 3시로", 1500), time("오후 3시 반으로", 1530), time("오후 3시 30분으로", 1530), time("자정으로", 2400),
  time("오후 세 시", 1500), time("오후 세 시 반", 1530), time("오후 세 시 삼십 분", 1530), time("오후 열두 시 십오 분", 1215),
  bare("3시", 300), bare("7시", 700), bare("7시 반", 730), bare("일곱 시", 700), time("10시", 1000), time("10시 반", 1030), time("열한 시", 1100),
  time("새벽 2시", 200), time("아침 8시", 800), time("오전 9시", 900), time("낮 2시", 1400), time("저녁 7시", 1900), time("밤 9시", 2100),
  time("정오", 1200), time("자정", 2400), time("밤 12시", 2400),
  time("오후 2시~4시", 1400, 1600), time("오후 2~4시", 1400, 1600), time("오후 2시부터 4시까지", 1400, 1600), time("오전 10시부터 오후 2시까지", 1000, 1400),
  time("오후 2시 반~4시", 1400 + 30, 1600), time("14:00~15:30", 1400, 1530), time("10시~12시", 1000, 1200), time("오후 두 시부터 네 시까지", 1400, 1600),
  time("밤 11시~새벽 1시", 2300, 2500), time("정오부터 2시까지", 1200, 1400), bare("7시~9시", 700, 900),
  time("오후 3 시", 1500), time("오후 3 시에", 1500), time("15 시 30 분", 1530), time("오후 3시 쯤", 1500), time("오후 3시 정도에", 1500), time("15:30분", 1530),
  time("자정 12시", 2400), time("정오 12시", 1200), time("24시까지", 2400), time("22시부터 24시까지", 2200, 2400), time("22시~24시", 2200, 2400),
];

const LENGTHS = [
  length(""),
  length("30분", 30), length("90분", 90), length("1시간", 60), length("2시간", 120), length("1.5시간", 90), length("1시간 반", 90), length("1시간 30분", 90),
  length("한 시간", 60), length("두 시간 반", 150), length("한 시간 삼십 분", 90), length("1시간 동안", 60), length("50분간", 50), length("칠십오 분", 75), length("1시간 반으로", 90),
  length("2 시간", 120), length("40 분", 40), length("1~2시간", 120), length("30분 정도", 30),
];

/** the first syllables are those of units and particles: 반, 분, 시, 일, 월, 주, 전, 후, 뒤, 간, 에, 도, 은, 의, 로 */
const TITLES = [
  title("회의"), title("병원 예약"), title("영어 수업"), title("저녁식사", "evening"), title("저녁 약속", "evening"), title("점심 약속", "noon"), title("아침 운동"),
  title("반납"), title("반도체 설명회"), title("반지 찾기"), title("반품 접수"), title("반상회"), title("반장 회의"), title("반려견 산책"),
  title("분기 보고"), title("시장 조사"), title("시험"), title("일본어 수업"), title("월간 보고"), title("주간 회의"), title("전시회"), title("전화 상담"),
  title("후원 행사"), title("뒤풀이"), title("간담회"), title("간식 준비"), title("에어컨 수리"), title("도시락 준비"), title("은행 방문"), title("의사 상담"), title("로비 청소"),
  title("김 부장과 미팅"), title("3분기 실적 발표"),
  // half past an hour and one of these is not 반포, 반지, 반주, 반장, 반차 or 반품
  title("포도 따기"), title("지도 제작"), title("주가 확인"), title("주의 사항"), title("장소 확인"), title("장례식"), title("차트 정리"), title("품앗이"),
  title("반장선출"), title("반차휴가"), title("1/4분기 실적 발표"), title("A팀 회의"),
  // a number before a word that begins like an hour or a minute, or right after a letter
  title("JLPT N2 시험"), title("물리1 시험"), title("챕터 3 시작"), title("오징어게임2 시청"), title("EV6 시승"), title("Q3 분석"), title("데이터 2 분석"), title("2 분기 보고"),
  title("시험 2 시뮬레이션"), title("챕터3시작"), title("N2시험"), title("Q3분석"), title("A4 분량 정리"), title("정도윤 상담"), title("경주 여행"),
];

const ORDERS: Part["kind"][][] = [
  ["day", "time", "length", "title"],
  ["day", "time", "title", "length"],
  ["title", "day", "time", "length"],
  ["day", "title", "time", "length"],
  ["time", "day", "title", "length"],
  ["title", "time", "day", "length"],
];

const written = ({ day, time, length, title, order }: Parts): Part[] => {
  const parts = { day, time, length, title };
  return order.map((kind) => parts[kind]).filter((part) => part.text);
};

/** without spaces a phrase goes in the usual order: the day, the hour, the length, the title; or a title before «오후 3시» */
const sticks = (left: Part, right: Part): boolean => {
  if (left.kind === "title") return right.kind === "time" && /^(?:오전|오후|새벽|아침|저녁|낮|밤)/.test(right.text);
  if (left.kind === "time" && right.kind === "day") return false;
  // «로» may begin the word, as in 로비, and «정도» a name, as in 정도윤; «후반» is the second half; two numbers or two Latin words are one
  const unclear = /(?:^|[^으])로\||\d\||\d\.\|\d|[a-z]\|[a-z]|후\|반|\|정도/i.test(`${left.text}|${right.text}`);
  // «25일» written together with a word or a length may count days
  return !unclear && !(/^\d+일$/.test(left.text) && right.kind !== "time");
};

const textOf = (parts: Parts): string =>
  written(parts)
    .map((part, i, all) => {
      const text = parts.glued && part.kind !== "title" ? part.text.replaceAll(" ", "") : part.text;
      return i === 0 || (parts.glued && sticks(all[i - 1], part)) ? text : ` ${text}`;
    })
    .join("");

/** «7시 저녁식사» is at seven in the evening, «10시 저녁 약속» leaves the hour alone */
const hoursOf = ({ time: { hours, bare: unsaid }, title: { hint } }: Parts): Hours | undefined => {
  if (!hours || !unsaid || !hint || (hint === "noon" && hours.from >= minutes(700))) return hours;
  const half = 12 * 60;
  return { from: hours.from + half, to: hours.to === undefined ? undefined : hours.to + half };
};

/** Without a day the hour is the nearest one, without an hour the event takes the whole day, without a length an hour */
const answerOf = (parts: Parts): Omit<GridPhrase, "lang" | "phrase"> => {
  const { day: { date: on, last }, title: { text }, length: long } = parts;
  const hours = hoursOf(parts);
  const today = startOfDay(GRID_NOW);
  if (!hours) return { title: text, start: on ?? today, end: addDays(last ?? on ?? today, 1), allDay: true };
  const at = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, hours.from);
  const start = at(on ?? addDays(today, at(today) < GRID_NOW ? 1 : 0));
  const end = addMinutes(start, hours.to === undefined ? (long.minutes ?? 60) : hours.to - hours.from);
  return { title: text, start, end: on && last ? addDays(end, daysBetween(on, last)) : end, allDay: false };
};

const isPhrase = (parts: Parts): boolean => {
  const { day: { text: dayText }, time: { text: timeText, hours }, length: { text: lengthText } } = parts;
  if (!dayText && !timeText) return false;
  // a length says something only about an hour without an end
  if (lengthText && (!hours || hours.to !== undefined)) return false;
  const joined = written(parts).map(({ text }) => text).join("|");
  // «11.20» is a date only right before a time: elsewhere it is a version or a price
  if (/^\d+\.\d+$/.test(dayText) && written(parts).findIndex(({ kind }) => kind === "time") !== written(parts).findIndex(({ kind }) => kind === "day") + 1) return false;
  // «3시 30분» is half past three
  return !/시\|[1-5]\d ?분/.test(joined);
};

const SIZE = [DAYS, TIMES, LENGTHS, TITLES, ORDERS, [false, true]].reduce((n, list) => n * list.length, 1);

/** The parts with this number, null when they make no phrase */
const partsAt = (index: number): Parts | null => {
  let rest = index;
  const pick = <T>(list: T[]): T => {
    const picked = list[rest % list.length];
    rest = Math.floor(rest / list.length);
    return picked;
  };
  const parts = { day: pick(DAYS), time: pick(TIMES), length: pick(LENGTHS), title: pick(TITLES), order: pick(ORDERS), glued: pick([false, true]) };
  return isPhrase(parts) ? parts : null;
};

const phraseOf = (parts: Parts): GridPhrase => ({ lang: "ko", phrase: textOf(parts), ...answerOf(parts) });

/** Every `step`-th of about 25 million phrases
 *  @public scripts/quick-grid.mjs reads them */
export function* koreanPhrases(step = 1): Generator<GridPhrase> {
  let found = 0;
  for (let i = 0; i < SIZE; i++) {
    const parts = partsAt(i);
    if (parts && found++ % step === 0) yield phraseOf(parts);
  }
}

/** mulberry32: the same phrases on every run */
const randomOf = (seed: number) => {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/** `count` of them, the same ones for the same seed */
export function* koreanSample(count: number, seed: number): Generator<GridPhrase> {
  const random = randomOf(seed);
  for (let found = 0; found < count; ) {
    const parts = partsAt(Math.floor(random() * SIZE));
    if (!parts) continue;
    found++;
    yield phraseOf(parts);
  }
}
