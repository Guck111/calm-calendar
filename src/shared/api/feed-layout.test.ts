// A subscription is laid out ahead of time and in portions: what is shown is the same as laid out on the spot
// @ts-expect-error type error without @types/node package
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addDays, type DateRange } from "@/shared/lib/date";
import { layOut, type Occurrence, toEvents } from "@/shared/lib/ics/expand";
import { type IcsCalendar, parseIcs } from "@/shared/lib/ics/parse";
import { nextTask } from "@/shared/lib/slices";
import { feedLayout } from "./feed-layout";

const NOW = new Date(2026, 10, 4, 12);
const vevent = (uid: string, ...lines: string[]) => ["BEGIN:VEVENT", `UID:${uid}`, ...lines, "END:VEVENT"].join("\r\n");
const calendar = (...events: string[]) => parseIcs(["BEGIN:VCALENDAR", ...events, "END:VCALENDAR"].join("\r\n"));
const days = (from: number, length = 7): DateRange => ({ start: addDays(new Date(2026, 10, 4), from), end: addDays(new Date(2026, 10, 4), from + length) });

const shown = (occurrences: Occurrence[] | null | undefined) => toEvents("cal", "ics", occurrences ?? []).map((e) => `${e.id} ${e.start.toISOString()} ${e.end.toISOString()}`);
const atOnce = (cal: IcsCalendar, range: DateRange): string[] => {
  const work = layOut(cal, range);
  let step = work.next();
  while (!step.done) step = work.next();
  return shown(step.value);
};
/** how many times the calendar is laid out */
const counted = (cal: IcsCalendar) => {
  const laid = { times: 0 };
  const { events } = cal;
  const own = { get events() { laid.times += 0.5; return events; } };
  return { laid, cal: own };
};
const always = () => true;
/** time for the work laid aside: a portion is a task */
const settle = async (tasks = 10) => { for (let i = 0; i < tasks; i++) await nextTask(); };

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  // a computer so quick that any work is one portion: the tests do not wait for a slow one
  vi.spyOn(performance, "now").mockReturnValue(0);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const COURSE = calendar(
  vevent("weekly", "DTSTART;TZID=Europe/Berlin:20240101T090000", "DTEND;TZID=Europe/Berlin:20240101T100000", "RRULE:FREQ=WEEKLY", "EXDATE;TZID=Europe/Berlin:20261109T090000"),
  vevent("daily", "DTSTART:20250101T233000", "DURATION:PT2H", "RRULE:FREQ=DAILY;COUNT=1200"),
  vevent("birthday", "DTSTART;VALUE=DATE:19801110", "RRULE:FREQ=YEARLY"),
  vevent("long", "DTSTART;VALUE=DATE:20250901", "DTEND;VALUE=DATE:20271201"),
  vevent("period", "DTSTART:20260901T090000Z", "DTEND:20260901T100000Z", "RDATE;VALUE=PERIOD:20271020T090000Z/P20D,20251025T090000Z/P20D"),
  vevent("weekly", "RECURRENCE-ID;TZID=Europe/Berlin:20261116T090000", "DTSTART;TZID=America/New_York:20261118T090000", "DURATION:PT1H"),
);

describe("a subscription laid out ahead of time", () => {
  it("turning the weeks takes what is ready", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    await occurrencesIn(days(0));
    await settle();
    // the first week alone, then the year around it
    expect(laid.times).toBe(2);
    for (let week = -40; week <= 40; week++) expect(shown(await occurrencesIn(days(7 * week)))).toEqual(atOnce(COURSE, days(7 * week)));
    expect(laid.times).toBe(2);
  });

  it("shows the same as laid out on the spot around both edges of the year, for a day, a week, six weeks, and far away", async () => {
    const { occurrencesIn } = feedLayout(COURSE, always);
    for (const length of [1, 7, 42]) {
      for (const from of [-400, -372, -366, -365, -364, -340, 0, 320, 358, 364, 365, 366, 400, 1100, -900]) {
        expect(shown(await occurrencesIn(days(from, length)))).toEqual(atOnce(COURSE, days(from, length)));
        await settle();
        expect(shown(await occurrencesIn(days(from, length)))).toEqual(atOnce(COURSE, days(from, length)));
      }
    }
  });

  it("a range wider than the year each way is laid out whole", async () => {
    expect(shown(await feedLayout(COURSE, always).occurrencesIn(days(-800, 1600)))).toEqual(atOnce(COURSE, days(-800, 1600)));
  });

  it("the days past the edge are ready before they are asked for", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    await occurrencesIn(days(0));
    await settle();
    await occurrencesIn(days(310));
    await settle();
    expect(laid.times).toBe(2);
    await occurrencesIn(days(330));
    await settle();
    expect(laid.times).toBe(3);
    await occurrencesIn(days(400));
    await occurrencesIn(days(600));
    await settle();
    expect(laid.times).toBe(3);
  });

  it("the very days laid out are ready too", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    await occurrencesIn(days(0));
    await settle();
    const all = { start: addDays(NOW, -365), end: addDays(NOW, 365) };
    expect(shown(await occurrencesIn(all))).toEqual(atOnce(COURSE, all));
    expect(laid.times).toBe(2);
  });

  it("the days around now stay ready while the screen is years away", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    await occurrencesIn(days(0));
    await occurrencesIn(days(2000));
    await settle();
    expect(laid.times).toBe(4);
    for (let i = 0; i < 5; i++) {
      await occurrencesIn(days(i));
      await occurrencesIn(days(2000 + 7 * i));
    }
    await settle();
    expect(laid.times).toBe(4);
  });

  it("an app that runs for a year goes on with the time", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    for (let day = 0; day <= 800; day += 10) {
      vi.setSystemTime(addDays(NOW, day));
      expect(shown(await occurrencesIn(days(day)))).toEqual(atOnce(COURSE, days(day)));
      await settle();
    }
    // the first week alone, the year around it, and a new one in time, about once a year
    expect(laid.times).toBe(4);
  });

  it("another time zone of the computer moves the events without one", async () => {
    const before = process.env.TZ;
    try {
      process.env.TZ = "Asia/Tokyo";
      const { occurrencesIn } = feedLayout(COURSE, always);
      await occurrencesIn(days(0));
      await settle();
      process.env.TZ = "America/New_York";
      expect(shown(await occurrencesIn(days(0)))).toEqual(atOnce(COURSE, days(0)));
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });

  it("two that ask at once are both answered, and the year is laid out once", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    const [a, b] = await Promise.all([occurrencesIn(days(0)), occurrencesIn(days(7))]);
    expect([shown(a), shown(b)]).toEqual([atOnce(COURSE, days(0)), atOnce(COURSE, days(7))]);
    await settle();
    expect(laid.times).toBe(3);
  });

  it("a calendar with too many events for two years is laid out for fewer days, and loses none", async () => {
    const many = calendar(...Array.from({ length: 10 }, (_, i) => vevent(`s${i}`, "DTSTART:20200101T090000Z", "RRULE:FREQ=DAILY")));
    const { cal, laid } = counted(many);
    const { occurrencesIn } = feedLayout(cal, always, 5_000);
    expect(await occurrencesIn(days(0))).toHaveLength(70);
    await settle();
    // the week, two years until they are too many, two months
    expect(laid.times).toBe(3);
    expect(await occurrencesIn(days(3))).toHaveLength(70);
    await settle();
    expect(laid.times).toBe(3);
    expect(await occurrencesIn(days(500))).toHaveLength(70);
  });
});

it("a calendar with too many events to lay out ahead shows them all", async () => {
  const { cal, laid } = counted(COURSE);
  const { occurrencesIn } = feedLayout(cal, always, 3);
  for (const from of [0, 7, 7]) {
    expect(shown(await occurrencesIn(days(from)))).toEqual(atOnce(COURSE, days(from)));
    await settle();
  }
  // the first week, a year and a month until they are too many; then a week each time
  expect(laid.times).toBe(5);
});

it("a calendar that takes more steps than there are is not laid out ahead: fewer days show more of its events", async () => {
  // followed from so far back that the repeats end before the shown days are over
  const { cal } = counted(calendar(vevent("long", "DTSTART:20000101T090000Z", "DURATION:P4995D", "RRULE:FREQ=DAILY")));
  const { occurrencesIn } = feedLayout(cal, always);
  for (const from of [0, 0, 1]) {
    expect(shown(await occurrencesIn(days(from)))).toEqual(atOnce(cal, days(from)));
    await settle();
  }
});

it("what is laid out ahead is whole, or is not kept: with every number of steps", () => {
  const cal = calendar(vevent("a", "DTSTART:20261104T090000Z", "RRULE:FREQ=DAILY;COUNT=4"), vevent("b", "DTSTART:20261001T090000Z", "RRULE:FREQ=WEEKLY;COUNT=6"));
  const range = days(-3, 14);
  const laid = (left: number, most?: number) => {
    const work = layOut(cal, range, { steps: { left }, most });
    let step = work.next();
    while (!step.done) step = work.next();
    return step.value;
  };
  const whole = laid(1_000)?.length;
  const results = Array.from({ length: 40 }, (_, left) => ({ shown: laid(left)?.length, ahead: laid(left, 1_000)?.length }));
  expect(results.filter(({ ahead }) => ahead !== undefined && ahead !== whole)).toEqual([]);
  // no step more than the whole takes is asked for
  expect(results.findIndex(({ ahead }) => ahead === whole)).toBe(results.findIndex(({ shown }) => shown === whole));
});

it("a calendar with exactly as many events as are laid out ahead is ready for the next days", async () => {
  const { cal, laid } = counted(calendar(...["a", "b", "c"].map((uid) => vevent(uid, "DTSTART:20261104T090000Z"))));
  const { occurrencesIn } = feedLayout(cal, always, 3);
  await occurrencesIn(days(0));
  await settle();
  const before = laid.times;
  await occurrencesIn(days(7));
  expect(laid.times).toBe(before);
});

describe("the work in portions", () => {
  it.each([
    ["a series", calendar(vevent("1", "DTSTART;TZID=Europe/Berlin:20260101T090000", "RRULE:FREQ=DAILY")), 365],
    ["many dates", calendar(vevent("1", "DTSTART:20250101T090000Z", `RDATE;TZID=Europe/Berlin:${Array.from({ length: 300 }, (_, i) => `2026${String(1 + Math.floor(i / 28)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}T090000`).join()}`)), 300],
    ["dates taken out", calendar(vevent("1", "DTSTART:20260101T090000Z", `EXDATE;TZID=Europe/Berlin:${Array.from({ length: 300 }, (_, i) => `2026${String(1 + Math.floor(i / 28)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}T090000`).join()}`)), 300],
    ["the count of the days before", calendar(vevent("1", "DTSTART;TZID=Europe/Berlin:19900101T090000", "RRULE:FREQ=DAILY;COUNT=11000")), 50],
    ["events left out", calendar(...Array.from({ length: 300 }, (_, i) => vevent(`${i}`, "DTSTART:20260101T090000Z", "STATUS:CANCELLED"))), 600],
  ])("%s of one event let the window answer in between", (_, cal, least) => {
    const work = layOut(cal, { start: new Date(2026, 0, 1), end: new Date(2027, 0, 1) });
    let pauses = 0;
    while (!work.next().done) pauses++;
    expect(pauses).toBeGreaterThanOrEqual(least);
  });

  /** a portion is over after a few looks at the clock */
  const slowComputer = () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += 2));
  };

  it("lets the window answer in between", async () => {
    slowComputer();
    let answered = 0;
    const answering = setInterval(() => answered++);
    await feedLayout(calendar(...Array.from({ length: 500 }, (_, i) => vevent(`e${i}`, "DTSTART:20261104T090000Z"))), always).occurrencesIn(days(0));
    clearInterval(answering);
    expect(answered).toBeGreaterThan(0);
  });

  it("stops once the subscription is removed", async () => {
    slowComputer();
    let looks = 0;
    const cal = calendar(...Array.from({ length: 500 }, (_, i) => vevent(`e${i}`, "DTSTART:20261104T090000Z")));
    expect(await feedLayout(cal, () => ++looks < 10).occurrencesIn(days(0))).toBeUndefined();
    expect(looks).toBeLessThan(15);
  });

  it("the year is laid out once for two that ask at the same time", async () => {
    slowComputer();
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn } = feedLayout(cal, always);
    await Promise.all([occurrencesIn(days(0)), occurrencesIn(days(7))]);
    await settle(500);
    expect(laid.times).toBe(3);
  });

  it("nothing is laid out for a subscription that is gone", async () => {
    const { cal, laid } = counted(COURSE);
    const { occurrencesIn, search } = feedLayout(cal, () => false);
    expect([await occurrencesIn(days(0)), await search(days(0), always)]).toEqual([undefined, undefined]);
    await settle();
    expect(laid.times).toBe(0);
  });

  it("two far places asked for at once are both answered", async () => {
    slowComputer();
    const { occurrencesIn } = feedLayout(COURSE, always);
    const [a, b] = await Promise.all([occurrencesIn(days(2000)), occurrencesIn(days(-3000))]);
    expect([shown(a), shown(b)]).toEqual([atOnce(COURSE, days(2000)), atOnce(COURSE, days(-3000))]);
  });

  it("an error reaches the one who asks, and the next one tries again", async () => {
    let broken = true;
    const cal = { get events() { if (broken) throw new Error("bad file"); return COURSE.events; } };
    const { occurrencesIn } = feedLayout(cal, always);
    await expect(occurrencesIn(days(0))).rejects.toThrow("bad file");
    broken = false;
    expect(shown(await occurrencesIn(days(0)))).toEqual(atOnce(COURSE, days(0)));
  });
});

it("a search lays out only the events that match, a moved one by its own text", async () => {
  const cal = calendar(
    vevent("yoga", "SUMMARY:Yoga", "DTSTART:20261102T090000Z", "RRULE:FREQ=DAILY;COUNT=5"),
    vevent("yoga", "SUMMARY:Pilates", "RECURRENCE-ID:20261104T090000Z", "DTSTART:20261104T110000Z"),
    vevent("bank", "SUMMARY:Bank", "DTSTART:20261102T090000Z", "RRULE:FREQ=DAILY"),
  );
  const { search } = feedLayout(cal, always);
  const found = async (word: string) => (await search(days(-30, 60), (e) => e.summary === word))?.map((o) => new Date(o.begin).toISOString().slice(5, 13));
  expect(await found("Yoga")).toEqual(["11-02T09", "11-03T09", "11-05T09", "11-06T09"]);
  expect(await found("Pilates")).toEqual(["11-04T11"]);
});
