// Korean quick add on phrases built from parts (quick-grid.test-utils.ts), with spaces and without
import { describe, it } from "vitest";
import { expectGridRead, type DayPart, type Grid, type Hours, type LengthPart, type Part, type Phrase, type TimePart, type TitlePart } from "./quick-grid.test-utils";

const date = (year: number, month: number, day: number) => new Date(year, month - 1, day);
const day = (text: string, on?: Date, last?: Date): DayPart => ({ kind: "day", text, date: on, last });
/** 1530 is half past three; an end smaller than the start is on the next day */
const minutes = (clock: number) => Math.floor(clock / 100) * 60 + (clock % 100);
const time = (text: string, from?: number, to?: number): TimePart => ({
  kind: "time", text, hours: from === undefined ? undefined : { from: minutes(from), to: to === undefined ? undefined : minutes(to) },
});
const bare = (text: string, from: number, to?: number): TimePart => ({ ...time(text, from, to), bare: true });
const length = (text: string, long?: number): LengthPart => ({ kind: "length", text, minutes: long });
const title = (text: string, hint?: string): TitlePart => ({ kind: "title", text, hint });

const DAYS = [
  day(""),
  day("오늘", date(2026, 11, 4)), day("내일", date(2026, 11, 5)), day("모레", date(2026, 11, 6)), day("글피", date(2026, 11, 7)),
  day("내일 모레", date(2026, 11, 6)), day("낼 모레", date(2026, 11, 6)),
  day("금요일", date(2026, 11, 6)), day("금욜", date(2026, 11, 6)), day("금요일에", date(2026, 11, 6)), day("이번 금요일", date(2026, 11, 6)),
  day("이번 주 금요일", date(2026, 11, 6)), day("다음 주 금요일", date(2026, 11, 13)), day("다다음 주 월요일", date(2026, 11, 16)),
  day("25일", date(2026, 11, 25)), day("25일 수요일", date(2026, 11, 25)), day("12월 24일", date(2026, 12, 24)), day("12월 24일(목)", date(2026, 12, 24)),
  day("12/24", date(2026, 12, 24)), day("2026-12-24", date(2026, 12, 24)),
  day("이번 달 25일", date(2026, 11, 25)), day("다음 달 5일", date(2026, 12, 5)), day("다다음 달 5일", date(2027, 1, 5)),
  day("올해 12월 5일", date(2026, 12, 5)), day("내년 1월 5일", date(2027, 1, 5)), day("내년 12월 5일", date(2027, 12, 5)), day("2027년 3월 5일", date(2027, 3, 5)),
  day("3일 뒤", date(2026, 11, 7)), day("일주일 후", date(2026, 11, 11)), day("두 달 뒤", date(2027, 1, 4)),
  day("금요일부터 일요일까지", date(2026, 11, 6), date(2026, 11, 8)), day("12월 24일~26일", date(2026, 12, 24), date(2026, 12, 26)),
];

const TIMES = [
  time(""),
  time("오후 3시", 1500), time("오후 3시에", 1500), time("오후 3시쯤", 1500), time("오후 3시 정각", 1500), time("오후 3시 반", 1530),
  time("오후 3시 5분", 1505), time("오후 3시 30분", 1530), time("오후 3:30", 1530), time("15:30", 1530), time("15시", 1500), time("3pm", 1500),
  time("오후 세 시", 1500), time("오후 세 시 반", 1530), time("오후 세 시 삼십 분", 1530), time("오후 열두 시 십오 분", 1215),
  bare("3시", 300), bare("7시", 700), bare("7시 반", 730), bare("일곱 시", 700), time("10시", 1000), time("10시 반", 1030), time("열한 시", 1100),
  time("새벽 2시", 200), time("아침 8시", 800), time("오전 9시", 900), time("낮 2시", 1400), time("저녁 7시", 1900), time("밤 9시", 2100),
  time("정오", 1200), time("자정", 2400), time("밤 12시", 2400),
  time("오후 2시~4시", 1400, 1600), time("오후 2~4시", 1400, 1600), time("오후 2시부터 4시까지", 1400, 1600), time("오전 10시부터 오후 2시까지", 1000, 1400),
  time("오후 2시 반~4시", 1400 + 30, 1600), time("14:00~15:30", 1400, 1530), time("10시~12시", 1000, 1200), time("오후 두 시부터 네 시까지", 1400, 1600),
  time("밤 11시~새벽 1시", 2300, 2500), time("정오부터 2시까지", 1200, 1400), bare("7시~9시", 700, 900),
];

const LENGTHS = [
  length(""),
  length("30분", 30), length("90분", 90), length("1시간", 60), length("2시간", 120), length("1.5시간", 90), length("1시간 반", 90), length("1시간 30분", 90),
  length("한 시간", 60), length("두 시간 반", 150), length("한 시간 삼십 분", 90), length("1시간 동안", 60), length("50분간", 50),
];

/** the first syllables are those of units and particles: 반, 분, 시, 일, 월, 주, 전, 후, 뒤, 간, 에, 도, 은, 의, 로 */
const TITLES = [
  title("회의"), title("병원 예약"), title("영어 수업"), title("저녁식사", "evening"), title("저녁 약속", "evening"), title("점심 약속", "noon"), title("아침 운동"),
  title("반납"), title("반도체 설명회"), title("반지 찾기"), title("반품 접수"), title("반상회"), title("반장 회의"), title("반려견 산책"),
  title("분기 보고"), title("시장 조사"), title("시험"), title("일본어 수업"), title("월간 보고"), title("주간 회의"), title("전시회"), title("전화 상담"),
  title("후원 행사"), title("뒤풀이"), title("간담회"), title("간식 준비"), title("에어컨 수리"), title("도시락 준비"), title("은행 방문"), title("의사 상담"), title("로비 청소"),
  title("김 부장과 미팅"), title("3분기 실적 발표"), title("A팀 회의"),
];

const GRID: Grid = {
  lang: "ko",
  // Wednesday, 4 November 2026, 18:00
  now: new Date(2026, 10, 4, 18, 0),
  days: DAYS,
  times: TIMES,
  lengths: LENGTHS,
  titles: TITLES,
  orders: [
    ["day", "time", "length", "title"],
    ["day", "time", "title", "length"],
    ["title", "day", "time", "length"],
    ["day", "title", "time", "length"],
    ["time", "day", "title", "length"],
    ["title", "time", "day", "length"],
  ],
  glued: [false, true],
  compact: (part: Part) => (part.kind === "title" ? part.text : part.text.replaceAll(" ", "")),
  // without spaces a phrase goes in the usual order: the day, the hour, the length, the title
  sticks: (left, right) => {
    const both = `${left.text}|${right.text}`;
    if (left.kind === "title" || (left.kind === "time" && right.kind === "day")) return false;
    // «25일» next to a word or a length may count days, «후반» is the second half, and two numbers or two Latin words are one
    return !/\d\||[a-z]\|[a-z]|후\|반/i.test(both) && !(/^\d+일$/.test(left.text) && right.kind !== "time");
  },
  // «3시 30분» is half past three
  fits: (left, right) => !(left.kind === "time" && /시$/.test(left.text) && right.kind === "length" && /^[1-5]\d분$/.test(right.text)),
  // «7시 저녁식사» is at seven in the evening, «10시 저녁 약속» leaves the hour alone
  hoursOf: ({ time: { hours, bare: unsaid }, title: { hint } }: Phrase): Hours | undefined => {
    if (!hours || !unsaid || !hint || (hint === "noon" && hours.from >= minutes(700))) return hours;
    const half = 12 * 60;
    return { from: hours.from + half, to: hours.to && hours.to + half };
  },
};

describe("Korean phrases built from parts", () => {
  it("are read as their parts say", () => {
    expectGridRead(GRID, { count: 3000, seed: 1 });
  }, 600_000);
});
