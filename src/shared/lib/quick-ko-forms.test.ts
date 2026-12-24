// The usual Korean ways to write a day, a time and a length, each with each, in every order, with spaces and without
import { describe, expect, it } from "vitest";
import { parseQuick } from "./quick";

// Wednesday, 4 November 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);
const nov = (d: number) => new Date(2026, 10, d);
const dec = (d: number) => new Date(2026, 11, d);

const DAYS: [string, Date][] = [
  ["내일", nov(5)],
  ["모레", nov(6)],
  ["금요일", nov(6)],
  ["이번 주 금요일", nov(6)],
  ["금주 금요일", nov(6)],
  ["다음 주 금요일", nov(13)],
  ["차주 금요일", nov(13)],
  ["내주 금요일", nov(13)],
  ["25일", nov(25)],
  ["25일날", nov(25)],
  ["25일 수요일", nov(25)],
  ["수요일 25일", nov(25)],
  ["25일(수)", nov(25)],
  ["이번 달 25일", nov(25)],
  ["금월 25일", nov(25)],
  ["다음 달 20일", dec(20)],
  ["내달 20일", dec(20)],
  ["익월 20일", dec(20)],
  ["12월 24일", dec(24)],
  ["12월 24일(목)", dec(24)],
  ["12월 24일 목요일", dec(24)],
  ["12/24", dec(24)],
  ["12. 24.", dec(24)],
  ["12. 24.(목)", dec(24)],
  ["2026-12-24", dec(24)],
  ["2026년 12월 24일", dec(24)],
  ["3일 후", nov(7)],
  ["일주일 뒤", nov(11)],
];
const PARTICLES = ["에", "에는", "엔", "은", "쯤", "까지", "까지는", "부터"];

/** hours and minutes of the start; of the end, if it is not an hour later */
const TIMES: [string, number, number?][] = [
  ["오후 3시", 1500],
  ["오후 3시에", 1500],
  ["오후 3시엔", 1500],
  ["오후 3시쯤", 1500],
  ["오후 3시 반", 1530],
  ["오후 3시 30분", 1530],
  ["오후 3:30", 1530],
  ["오후 세 시", 1500],
  ["오후 세 시 반", 1530],
  ["오후 열두 시", 1200],
  ["세 시", 300],
  ["열한 시 삼십 분", 1130],
  ["15시", 1500],
  ["15:30", 1530],
  ["3pm", 1500],
  ["PM 3시", 1500],
  ["저녁 7시", 1900],
  ["밤 9시", 2100],
  ["낮 2시", 1400],
  ["정오", 1200],
  ["정오에", 1200],
  ["오후 2시~4시", 1400, 1600],
  ["오후 2~4시", 1400, 1600],
  ["오후 2시부터 4시까지", 1400, 1600],
  ["오전 10시부터 오후 2시까지", 1000, 1400],
  ["오후 두 시부터 네 시까지", 1400, 1600],
  ["14:00~15:30", 1400, 1530],
  ["오후 2시~3시 30분", 1400, 1530],
  ["정오부터 2시까지", 1200, 1400],
  ["9시부터 정오까지", 900, 1200],
  ["저녁 7시부터 자정까지", 1900, 2400],
  ["10-11am", 1000, 1100],
  ["2-4pm", 1400, 1600],
  ["11-1pm", 1100, 1300],
  ["10-12pm", 1000, 1200],
  ["9~오후 6시", 900, 1800],
];
/** minutes; after a time that has no end of its own */
const LENGTHS: [string, number][] = [
  ["2시간", 120],
  ["2시간 동안", 120],
  ["1시간 반", 90],
  ["1시간 30분", 90],
  ["두 시간", 120],
  ["30분간", 30],
  ["30분 동안", 30],
  ["30min", 30],
  ["2h", 120],
];
/** the first ones begin like a counting word or a particle */
const TITLES = ["치과", "치과 예약", "전기세 납부", "전체 회의", "전화", "후원 행사", "차량 점검", "간식 준비", "권한 점검", "에어컨 수리", "회의", "지민 생일", "서울역"];

/** without spaces, but two numbers in a row keep theirs: «12/24 15시» */
const together = (text: string) => text.replace(/(?<![\d.]) | (?!\d)/g, "");
const atClock = (day: Date, clock: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(clock / 100), clock % 100);
const show = (title: string, start: Date, end: Date) => `${title} | ${start.toString().slice(4, 21)} | ${end.toString().slice(4, 21)}`;

type Expected = { title: string; start: Date; end: Date };
const wrong = (text: string, { title, start, end }: Expected): string[] => {
  const r = parseQuick(text, now, [], "ko");
  const [got, wanted] = [show(r.title, r.start, r.end), show(title, start, end)];
  return got === wanted ? [] : [`${text} → ${got}, not ${wanted}`];
};

const timed = (title: string, day: Date, [, from, to]: (typeof TIMES)[number]): Expected => {
  const start = atClock(day, from);
  return { title, start, end: to === undefined ? new Date(start.getTime() + 3_600_000) : atClock(day, to) };
};
const wholeDay = (title: string, day: Date): Expected => ({ title, start: day, end: new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1) });

/** every day with every time, every day and every time with every title; all three together would take ten seconds */
const PHRASES = DAYS.flatMap(([day, date], d) =>
  TIMES.flatMap((time, i) => TITLES.filter((_, n) => d === 0 || i === 0 || (d + i) % TITLES.length === n).map((title) => ({ day, date, time, title }))),
);

describe("the usual forms of Korean, each with each", () => {
  it.each<[string, (day: string, time: string, title: string) => string]>([
    ["a day, a time and a title", (day, time, title) => `${day} ${time} ${title}`],
    ["a title, a day and a time", (day, time, title) => `${title} ${day} ${time}`],
    ["a day, a title and a time", (day, time, title) => `${day} ${title} ${time}`],
  ])("%s", (_, inOrder) => {
    const found = PHRASES.flatMap(({ day, date, time, title }) => wrong(inOrder(day, time[0], title), timed(title, date, time)));
    expect(found).toEqual([]);
  });

  // «7시엔씨소프트»: «엔» with no space after it may begin the title
  it("the same without spaces", () => {
    const found = PHRASES.filter(({ time }) => !time[0].endsWith("엔")).flatMap(({ day, date, time, title }) => wrong(together(`${day} ${time[0]} ${title}`), timed(together(title), date, time)));
    expect(found).toEqual([]);
  });

  it("a day alone, with a particle or without", () => {
    const found = DAYS.flatMap(([day, date]) =>
      ["", ...PARTICLES].flatMap((particle) => TITLES.flatMap((title) => wrong(`${day}${particle} ${title}`, wholeDay(title, date)))),
    );
    expect(found).toEqual([]);
  });

  it("a length after the time or at the end", () => {
    const found = TIMES.filter(([, , end]) => end === undefined).flatMap((time) =>
      LENGTHS.flatMap(([length, minutes]) =>
        TITLES.flatMap((title) => {
          const { start } = timed(title, nov(5), time);
          const expected = { title, start, end: new Date(start.getTime() + minutes * 60_000) };
          return [`내일 ${time[0]} ${length} ${title}`, `내일 ${time[0]} ${title} ${length}`].flatMap((text) => wrong(text, expected));
        }),
      ),
    );
    expect(found).toEqual([]);
  });

  it("two days, with spaces and without", () => {
    const ends = ["내일", "금요일", "25일", "12월 24일", "12/24", "다음 주 금요일", "내달 20일"].map((day) => [day, new Map(DAYS).get(day)!] as const);
    const found = ends.flatMap(([from, first]) =>
      ends
        .filter(([, last]) => last > first)
        .flatMap(([to, last]) =>
          TITLES.flatMap((title) => {
            const end = wholeDay(title, last).end;
            const texts = [`${from}부터 ${to}까지 ${title}`, `${from}~${to} ${title}`, `${title} ${from}부터 ${to}까지`];
            return [
              ...texts.flatMap((text) => wrong(text, { title, start: first, end })),
              ...texts.slice(0, 2).flatMap((text) => wrong(together(text), { title: together(title), start: first, end })),
            ];
          }),
        ),
    );
    expect(found).toEqual([]);
  });
});

it("an hour right after a title is read as with a space", () => {
  const found = TIMES.filter(([time]) => /^(?:\d|오전|오후|저녁)/.test(time)).flatMap((time) =>
    TITLES.flatMap((title) => wrong(`내일 ${title}${time[0].replaceAll(" ", "")}`, timed(title, nov(5), time))),
  );
  expect(found).toEqual([]);
});

describe("Korean phrases one by one", () => {
  const at = (d: Date, h: number, m = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), h, m);
  const hour = (title: string, start: Date, minutes = 60): Expected => ({ title, start, end: new Date(start.getTime() + minutes * 60_000) });
  const CASES: [string, Expected][] = [
    ["내일 모레 오후 3시 회의", hour("회의", at(nov(6), 15))],
    ["낼 모레 회의", wholeDay("회의", nov(6))],
    ["내일은 모레 회의 준비", wholeDay("모레 회의 준비", nov(5))],
    ["오후 3시 90분 회의", hour("회의", at(nov(5), 15), 90)],
    ["10시 75분 회의", hour("회의", at(nov(5), 10), 75)],
    ["3pm 30분 회의", hour("회의", at(nov(5), 15), 30)],
    ["3pm15명 회의", hour("15명 회의", at(nov(5), 15))],
    ["한 시간 삼십 분 뒤 전화", hour("전화", at(nov(4), 19, 30))],
    ["내일7시저녁식사", hour("저녁식사", at(nov(5), 19))],
    ["내일7시반에저녁식사", hour("저녁식사", at(nov(5), 19, 30))],
    ["3시반납", hour("반납", at(nov(5), 3))],
    ["3시반회의", hour("회의", at(nov(5), 3, 30))],
    // a name after the half: 지민, not the ring 반지
    ["3시반지민생일", hour("지민생일", at(nov(5), 3, 30))],
    ["3시반응급실", hour("응급실", at(nov(5), 3, 30))],
    ["3시반지를 찾기", hour("반지를 찾기", at(nov(5), 3))],
    ["내일 3시반포도 따기", hour("포도 따기", at(nov(5), 3, 30))],
    ["내일 3시반장례식", hour("장례식", at(nov(5), 3, 30))],
    ["내일 3시반장모임", hour("반장모임", at(nov(5), 3))],
    ["3pm 반 회의", hour("회의", at(nov(5), 15, 30))],
    ["3PM 반에 회의", hour("회의", at(nov(5), 15, 30))],
    ["3pm반회의", hour("회의", at(nov(5), 15, 30))],
    ["내일 3시 반으로 변경", hour("변경", at(nov(5), 3, 30))],
    ["회의 3시 30분으로 변경", hour("회의 변경", at(nov(5), 3, 30))],
    ["회의 15:30으로 변경", hour("회의 변경", at(nov(5), 15, 30))],
    ["회의 정오로 변경", hour("회의 변경", at(nov(5), 12))],
    ["내년 12/24 파티", wholeDay("파티", new Date(2027, 11, 24))],
    ["회의, 내일, 오후 3시, 강남", hour("회의, 강남", at(nov(5), 15))],
    // chestnuts, not the night
    ["내일 7시 군밤 사기", hour("군밤 사기", at(nov(5), 7))],
    ["내일 3시반장이 발표", hour("반장이 발표", at(nov(5), 3))],
    ["내일 3시반장들 모임", hour("반장들 모임", at(nov(5), 3))],
    ["내일 3시반차결재", hour("반차결재", at(nov(5), 3))],
    ["회의를 3시에서 금요일 오후 5시로 변경", hour("회의를 오후 5시로 변경", at(nov(6), 3))],
    ["내년 12. 25. 여행", wholeDay("여행", new Date(2027, 11, 25))],
    ["내일 3시 회의 30분으로 단축", hour("회의 단축", at(nov(5), 3), 30)],
    ["3pm 삼십 분 회의", hour("회의", at(nov(5), 15), 30)],
    ["3pm 십 분 회의", hour("회의", at(nov(5), 15), 10)],
    ["회의 , 내일", wholeDay("회의", nov(5))],
    ["1/4분기 실적 발표 내일", wholeDay("1/4분기 실적 발표", nov(5))],
    ["1/4 분기 실적 발표 내일", wholeDay("1/4 분기 실적 발표", nov(5))],
    ["1/4 회의", wholeDay("회의", new Date(2027, 0, 4))],
    ["올해 1.2억 예산 회의 내일 3시", hour("올해 1.2억 예산 회의", at(nov(5), 3))],
    ["내년 2.5% 인상 검토", wholeDay("내년 2.5% 인상 검토", nov(4))],
    ["내년 2.1 버전 출시", wholeDay("내년 2.1 버전 출시", nov(4))],
    ["내년 2.1.3 버전 출시", wholeDay("내년 2.1.3 버전 출시", nov(4))],
    ["내년12.25.여행", wholeDay("여행", new Date(2027, 11, 25))],
    ["내일 3시반장에게 전화", hour("반장에게 전화", at(nov(5), 3))],
    ["내일 3시반장과 면담", hour("반장과 면담", at(nov(5), 3))],
    ["우유 , 빵 내일", wholeDay("우유 , 빵", nov(5))],
    ["오후 세 시 육십 분 회의", hour("회의", at(nov(5), 15), 60)],
    ["정오부터 금요일까지 휴가", { title: "휴가", start: at(nov(5), 12), end: at(nov(6), 13) }],
    ["자정부터 금요일까지 휴가", { title: "휴가", start: nov(5), end: at(nov(7), 1) }],
    ["9시부터 금요일 오후 6시까지 교육", { title: "교육", start: at(nov(5), 9), end: at(nov(6), 18) }],
    ["밤 9시부터 금요일 오후 6시까지 교육", { title: "교육", start: at(nov(4), 21), end: at(nov(6), 18) }],
    ["다다음 달 5일 병원", wholeDay("병원", new Date(2027, 0, 5))],
    ["내년 12월 5일 결혼식", wholeDay("결혼식", new Date(2027, 11, 5))],
    ["내후년 12월 5일 결혼식", wholeDay("결혼식", new Date(2028, 11, 5))],
    ["올해 3월 5일 기록", wholeDay("기록", new Date(2026, 2, 5))],
    ["내년 계획", wholeDay("내년 계획", nov(4))],
    ["이번 금요일 회의", wholeDay("회의", nov(6))],
    ["이번 일 많음", wholeDay("이번 일 많음", nov(4))],
    ["금요일로 변경", wholeDay("변경", nov(6))],
    ["회의 3시로 변경", hour("회의 변경", at(nov(5), 3))],
    ["3일 뒤로 연기", wholeDay("연기", nov(7))],
    ["3시로비 청소", hour("로비 청소", at(nov(5), 3))],
    ["내일의사 상담", wholeDay("의사 상담", nov(5))],
    ["오늘의사진", wholeDay("오늘의사진", nov(4))],
    ["내일, 오후 3시, 회의", hour("회의", at(nov(5), 15))],
    ["회의, 내일, 강남", wholeDay("회의, 강남", nov(5))],
    // the time of the first day stands at each of them, as in «내일부터 금요일까지 오후 3시 출장»
    ["오후 3시부터 금요일까지 출장", { title: "출장", start: at(nov(5), 15), end: at(nov(6), 16) }],
    ["밤 9시부터 금요일까지 출장", { title: "출장", start: at(nov(4), 21), end: at(nov(6), 22) }],
    ["오후 6시부터 금요일까지 출장", { title: "출장", start: at(nov(4), 18), end: at(nov(6), 19) }],
    ["오후 6시 10분부터 금요일까지 출장", { title: "출장", start: at(nov(4), 18, 10), end: at(nov(6), 19, 10) }],
    ["내일 오후 3시부터 내일까지 출장", hour("출장", at(nov(5), 15))],
    ["25시부터 금요일까지 출장", wholeDay("25시부터 출장", nov(6))],
    ["모레 오후 3시부터 25일까지는 출장", { title: "출장", start: at(nov(6), 15), end: at(nov(25), 16) }],
    ["내일 두 시~금요일까지 출장", { title: "출장", start: at(nov(5), 2), end: at(nov(6), 3) }],
    ["오후 3시부터 내일까지 출장", hour("출장", at(nov(5), 15))],
    // a day before the first one is not its end
    ["금요일 오후 3시부터 내일까지 출장", hour("내일까지 출장", at(nov(6), 15))],
    ["9시부터 금요일 회의", hour("회의", at(nov(6), 9))],
    // a number before a word that begins like an hour or a minute, or right after a letter
    ["토요일 JLPT N2 시험", wholeDay("JLPT N2 시험", nov(7))],
    ["금요일 물리1 시험 10시", hour("물리1 시험", at(nov(6), 10))],
    ["금요일 챕터 3 시작", wholeDay("챕터 3 시작", nov(6))],
    ["금요일 챕터3시작", wholeDay("챕터3시작", nov(6))],
    ["금요일 챕터 3 시도", wholeDay("챕터 3 시도", nov(6))],
    ["오징어게임2 시청 토요일 저녁 8시", hour("오징어게임2 시청", at(nov(7), 20))],
    ["내일 EV6 시승 오후 2시", hour("EV6 시승", at(nov(5), 14))],
    ["내일 오후 3시 Q3 분석", hour("Q3 분석", at(nov(5), 15))],
    ["내일 오후 3시 Q3분석", hour("Q3분석", at(nov(5), 15))],
    ["내일 7시회의", hour("회의", at(nov(5), 7))],
    ["내일 치과3시", hour("치과", at(nov(5), 3))],
    ["내일 PT3시", hour("PT", at(nov(5), 3))],
    ["내일 치과3시에", hour("치과", at(nov(5), 3))],
    ["내일 회의14시반", hour("회의", at(nov(5), 14, 30))],
    ["내일 미팅2시반~4시", hour("미팅", at(nov(5), 2, 30), 90)],
    ["내일 미팅2시부터네시까지", hour("미팅", at(nov(5), 2), 120)],
    ["내일 치과3시경", hour("치과", at(nov(5), 3))],
    ["내일 치과3시정도", hour("치과", at(nov(5), 3))],
    ["내일 치과3시정각에", hour("치과", at(nov(5), 3))],
    ["내일 치과3시반장", wholeDay("치과3시반장", nov(5))],
    // a length right after a Latin word
    ["내일 오후 7시 PT50분", hour("PT", at(nov(5), 19), 50)],
    ["내일 오후 7시 PT50min", hour("PT", at(nov(5), 19), 50)],
    ["내일 오후 7시 HIIT20분간", hour("HIIT", at(nov(5), 19), 20)],
    ["내일 오후 7시 SAP2시간 교육", hour("SAP 교육", at(nov(5), 19), 120)],
    ["내일 오후 7시 SAP1시간30분 교육", hour("SAP 교육", at(nov(5), 19), 90)],
    ["내일 오후 7시 N2시간관리", hour("N2시간관리", at(nov(5), 19))],
    ["내일점심1시약속", hour("점심 약속", at(nov(5), 13))],
    ["내일 3 시 30 분 회의", hour("회의", at(nov(5), 3, 30))],
    ["내일 3 시부터5 시까지 회의", hour("회의", at(nov(5), 3), 120)],
    ["내일 3시 20 분간 회의", hour("회의", at(nov(5), 3), 20)],
    // a date with a dot only right before a time
    ["11.20 오후 2시 면접", hour("면접", at(nov(20), 14))],
    ["회식 11.20 19:00", hour("회식", at(nov(20), 19))],
    ["11.20 2~4시 면접", hour("면접", at(nov(20), 2), 120)],
    ["11.20 14:00~11.21 15:00 출장", { title: "출장", start: at(nov(20), 14), end: at(nov(21), 15) }],
    ["11.20 정오 12시 전시회", hour("전시회", at(nov(20), 12))],
    ["12.24~12.26 부산 여행", { title: "부산 여행", start: dec(24), end: dec(27) }],
    ["12.28~1.10 부산 여행", { title: "부산 여행", start: dec(28), end: new Date(2027, 0, 11) }],
    ["12.24~26일 휴가", { title: "휴가", start: dec(24), end: dec(27) }],
    ["12.24~12.26일 휴가", { title: "휴가", start: dec(24), end: dec(27) }],
    ["12.24~26일간 휴가", wholeDay("12.24~26일간 휴가", nov(4))],
    // any other date wins
    ["내일 가격 1.10~1.20 협의", wholeDay("가격 1.10~1.20 협의", nov(5))],
    ["금요일 평점 4.10~4.25 비교 오후 3시", hour("평점 4.10~4.25 비교", at(nov(6), 15))],
    // a measure after a time
    ["오전 7시 10.25 km 러닝", hour("10.25 km 러닝", at(nov(5), 7))],
    ["오전 7시 10.25 킬로 러닝", hour("10.25 킬로 러닝", at(nov(5), 7))],
    ["오후 9시 1.25 배속 시청", hour("1.25 배속 시청", at(nov(4), 21))],
    ["오후 9시 1.25 버전 배포", hour("1.25 버전 배포", at(nov(4), 21))],
    ["오후 9시 12.24 BTS 콘서트", hour("BTS 콘서트", at(dec(24), 21))],
    ["오후 9시 12.24 배구 경기", hour("배구 경기", at(dec(24), 21))],
    ["12.24-26 부산 여행", { title: "부산 여행", start: dec(24), end: dec(27) }],
    ["12.24~12.26까지 휴가", { title: "휴가", start: dec(24), end: dec(27) }],
    ["12.24~14시 회의", hour("12.24~ 회의", at(nov(5), 14))],
    ["기온 3.5~7.2 확인", wholeDay("기온 3.5~7.2 확인", nov(4))],
    ["버전 2.10~2.12 비교", wholeDay("버전 2.10~2.12 비교", nov(4))],
    ["11.20 면접", wholeDay("11.20 면접", nov(4))],
    ["버전 2.1 오후 3시 배포", hour("버전 2.1 배포", at(nov(5), 15))],
    ["v2.1 오후 3시 배포", hour("V2.1 배포", at(nov(5), 15))],
    ["평점 4.5 3시 회의 금요일", hour("평점 4.5 회의", at(nov(6), 3))],
    // a part of the day that sticks to the title
    ["내일 치과오후3시", hour("치과", at(nov(5), 15))],
    ["금요일회식저녁7시", hour("회식", at(nov(6), 19))],
    ["금요일회식밤9시", hour("회식", at(nov(6), 21))],
    ["내일치과오후세시", hour("치과", at(nov(5), 15))],
    ["내일 자정 12시 배포", hour("배포", nov(6))],
    ["내일 자정 12시 30분 배포", hour("배포", at(nov(6), 0, 30))],
    ["내일 자정 12:30 배포", hour("배포", at(nov(6), 0, 30))],
    ["내일 정오 12:00 식사", hour("식사", at(nov(5), 12))],
    ["내일 3 시반 회의", hour("회의", at(nov(5), 3, 30))],
    ["내일 3 시경에 회의", hour("회의", at(nov(5), 3))],
    ["내일 정오 12시 식사", hour("식사", at(nov(5), 12))],
    // a weekday of a week of a month
    ["다음 달 둘째 주 토요일 결혼식", wholeDay("결혼식", dec(12))],
    ["다음달둘째주토요일 결혼식", wholeDay("결혼식", dec(12))],
    ["12월 셋째 금요일 송년회", wholeDay("송년회", dec(18))],
    ["12월 첫 주 화요일 회의", wholeDay("회의", dec(1))],
    ["이번 달 마지막 주 금요일 회식", wholeDay("회식", nov(27))],
    ["1월 넷째 주 월요일 회의", wholeDay("회의", new Date(2027, 0, 25))],
    ["11월 첫째 주 월요일 회의", wholeDay("회의", new Date(2027, 10, 1))],
    ["11월 첫째 주 수요일 회의", wholeDay("회의", nov(4))],
    ["다음 달 다섯째 주 목요일 회의", wholeDay("회의", dec(31))],
    ["내년 12월 첫째 주 금요일 송년회", wholeDay("송년회", new Date(2027, 11, 3))],
    ["2027년 12월 둘째 주 토요일 송년회", wholeDay("송년회", new Date(2027, 11, 11))],
    ["올해 12월 첫째 주 금요일 송년회", wholeDay("송년회", dec(4))],
    ["내년 1월 넷째 주 월요일 회의", wholeDay("회의", new Date(2027, 0, 25))],
    ["올해 3월 첫째 주 월요일 기록", wholeDay("기록", new Date(2026, 2, 2))],
    ["다음 달 둘째 주 계획", wholeDay("다음 달 둘째 주 계획", nov(4))],
    // nothing of the time is left in the title
    ["내일 7:30분 요가", hour("요가", at(nov(5), 7, 30))],
    ["내일 7:30분에 요가", hour("요가", at(nov(5), 7, 30))],
    ["내일 7:30분 40분 요가", hour("요가", at(nov(5), 7, 30), 40)],
    ["내일 3시 쯤 회의", hour("회의", at(nov(5), 3))],
    ["내일 3시 쯤에 회의", hour("회의", at(nov(5), 3))],
    ["내일 3시 경 회의", hour("회의", at(nov(5), 3))],
    ["내일 3시 경주 여행", hour("경주 여행", at(nov(5), 3))],
    ["내일 3시 정도에 회의", hour("회의", at(nov(5), 3))],
    ["내일7시정도에저녁식사", hour("저녁식사", at(nov(5), 19))],
    ["내일7시반30분정도저녁식사", hour("저녁식사", at(nov(5), 19, 30), 30)],
    ["내일 3시 정도전 특강", hour("정도전 특강", at(nov(5), 3))],
    ["내일 3시 정도전시회", hour("정도전시회", at(nov(5), 3))],
    ["내일 오후 3시 정도윤 상담", hour("정도윤 상담", at(nov(5), 15))],
    ["내일 오후 3시 30분 정도원 통화", hour("정도원 통화", at(nov(5), 15, 30))],
    ["25일 정도윤 상담", wholeDay("정도윤 상담", nov(25))],
    ["내일 3시 30분 정도의 회의", hour("회의", at(nov(5), 3, 30))],
    ["내일 3시 1~2시간 공부", hour("공부", at(nov(5), 3), 120)],
    ["내일 3시 회의 10-20분", hour("회의", at(nov(5), 3), 20)],
    ["1~2시간 공부 내일", wholeDay("1~2시간 공부", nov(5))],
    // midnight as an end or a deadline
    ["금요일 24시까지 과제", hour("과제", nov(7))],
    ["금요일 22시~24시 근무", hour("근무", at(nov(6), 22), 120)],
    ["금요일 22시부터 24시까지 근무", hour("근무", at(nov(6), 22), 120)],
    ["금요일 24시 마감", wholeDay("24시 마감", nov(6))],
    ["2026-12-24 시험", wholeDay("시험", dec(24))],
    ["2026-12-24시험", wholeDay("시험", dec(24))],
    ["휴가 12/20~24 시작", { title: "휴가 시작", start: dec(20), end: dec(25) }],
    ["11월 5일자 신문", wholeDay("신문", nov(5))],
    ["11월 5일자정 배포", hour("배포", nov(6))],
    ["1/2 연차 내일", wholeDay("1/2 연차", nov(5))],
    ["1/2 연차", wholeDay("연차", new Date(2027, 0, 2))],
    ["12/5 7pm", hour("", at(dec(5), 19))],
    // the hour of a name next to a clear time
    ["내일 세시봉 공연 저녁 8시", hour("세시봉 공연", at(nov(5), 20))],
    ["금요일 한시현 면접 15:00", hour("한시현 면접", at(nov(6), 15))],
    ["밤 10개 사기 내일 세시회의", hour("밤 10개 사기 회의", at(nov(5), 3))],
    ["내일 세시회의", hour("회의", at(nov(5), 3))],
    ["내일 세시회의 저녁 준비", hour("회의 저녁 준비", at(nov(5), 15))],
  ];

  it.each(CASES)("%s", (text, expected) => {
    expect(wrong(text, expected)).toEqual([]);
  });
});
