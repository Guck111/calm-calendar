import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expandIcs } from "./ics.test-utils";
import { firstIndex } from "./ics/first-index";
import { parseIcs } from "./ics/parse";
import { parseRule, ruleStarts, type IcsRule } from "./ics/rule";
import { dayNumber, daysInMonth, daysInYear, fromDayNumber, type IcsTime, onDay, parseTime, timeAt, toInstant, wallStamp } from "./ics/time";
import { findMeetingInText } from "./meeting";

const ics = (...parts: string[]) => ["BEGIN:VCALENDAR", ...parts, "END:VCALENDAR"].join("\r\n");
const vevent = (...lines: string[]) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"].join("\r\n");
const times = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
const november = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z") };
const read = (text: string, range = november) => expandIcs(parseIcs(text), range, "cal", "ics");
const dates = (text: string, range = november) => read(text, range).map((e) => e.start.toISOString().slice(0, 10));

afterEach(() => vi.restoreAllMocks());

/** Runs the work and says how many times it counted with dates. Stops it at the limit */
const dateSteps = (limit: number, work: () => void): number => {
  let steps = 0;
  const step = () => {
    if (++steps > limit) throw new Error(`more than ${limit} steps`);
  };
  const { UTC } = Date;
  const { getUTCFullYear, getTime } = Date.prototype;
  const { formatToParts } = Intl.DateTimeFormat.prototype;
  vi.spyOn(Date, "UTC").mockImplementation((...args) => (step(), UTC(...args)));
  vi.spyOn(Date.prototype, "getUTCFullYear").mockImplementation(function (this: Date) { return step(), getUTCFullYear.call(this); });
  vi.spyOn(Date.prototype, "getTime").mockImplementation(function (this: Date) { return step(), getTime.call(this); });
  vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts").mockImplementation(function (this: Intl.DateTimeFormat, date) {
    return step(), formatToParts.call(this, date);
  });
  try {
    work();
  } finally {
    vi.restoreAllMocks();
  }
  return steps;
};

describe("the work for large and old series", () => {
  const old = (uid: number, rule: string, start = "01000101T090000Z") => vevent(`UID:${uid}`, `DTSTART:${start}`, `RRULE:${rule}`);

  it("a series far older than the shown month, with a COUNT that lasts past it, is not followed from its start", () => {
    let shown: string[] = [];
    dateSteps(1_000, () => { shown = dates(ics(old(1, "FREQ=DAILY;COUNT=9999999"))); });
    expect(shown).toHaveLength(30);
  });

  it("a finished series of 60 repeats takes 120 steps of the 15,000,000 of its file, so there is room for 125,000", () => {
    const steps = { left: 1_000 };
    expect(expandIcs(parseIcs(ics(old(1, "FREQ=WEEKLY;COUNT=60", "20200106T090000Z"))), november, "cal", "ics", steps)).toEqual([]);
    expect(1_000 - steps.left).toBeLessThanOrEqual(120);
  });

  it("a finished all-day series takes as few", () => {
    const steps = { left: 1_000 };
    expandIcs(parseIcs(ics(vevent("UID:1", "DTSTART;VALUE=DATE:20200101", "RRULE:FREQ=WEEKLY;COUNT=60"))), november, "cal", "ics", steps);
    expect(1_000 - steps.left).toBeLessThanOrEqual(120);
  });

  it.each([
    ["the year 100", 1, "0100", 1, undefined], ["1970", 5, "1970", 5, undefined], ["the year 100, more zones than there are steps for", 10, "0100", undefined, { left: 1_000_000 }],
  ])("yearly series from %s, each in a zone of its own, take a limited number of looks at the zones", async (_, many, year, shown, steps) => {
    vi.resetModules();
    const [{ parseIcs }, { expandIcs }] = [await import("./ics/parse"), await import("./ics.test-utils")];
    const zones = Intl.supportedValuesOf("timeZone").slice(0, many);
    const calendar = parseIcs(ics(...zones.map((zone) => vevent(`UID:${zone}`, `DTSTART;TZID=${zone}:${year}1105T090000`, "RRULE:FREQ=YEARLY;COUNT=5000"))));
    const convert = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
    const events = expandIcs(calendar, november, "cal", "ics", steps);
    const { length } = convert.mock.calls;
    vi.restoreAllMocks();
    if (shown !== undefined) expect(events).toHaveLength(shown);
    // 230 parts of 120 looks for one zone; the steps are over within the first zones
    expect(length).toBeLessThan(Math.min(many * 30_000, 100_000));
  });

  it("one zone written in other letters is read once", async () => {
    vi.resetModules();
    const [{ parseIcs }, { expandIcs }] = [await import("./ics/parse"), await import("./ics.test-utils")];
    const looks = (zone: string) => {
      const calendar = parseIcs(ics(vevent("UID:1", `DTSTART;TZID=${zone}:19700101T090000`, "RRULE:FREQ=YEARLY;COUNT=50")));
      const convert = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
      expandIcs(calendar, november, "cal", "ics");
      const { length } = convert.mock.calls;
      vi.restoreAllMocks();
      return length;
    };
    expect(looks("Europe/Madrid")).toBeGreaterThan(3_000);
    expect(looks("europe/MADRID")).toBeLessThan(100);
  });

  it("a zone of the file that goes forward by day: a series with a COUNT ends on the same day whatever days are shown", () => {
    const zone = [
      "BEGIN:VTIMEZONE", "TZID:Own", "BEGIN:STANDARD", "DTSTART:20120101T000000", "TZOFFSETFROM:+0000", "TZOFFSETTO:+0000", "END:STANDARD",
      "BEGIN:DAYLIGHT", "DTSTART:20120601T100000", "TZOFFSETFROM:+0000", "TZOFFSETTO:+0100", "END:DAYLIGHT", "END:VTIMEZONE",
    ];
    const text = ics(...zone, vevent("UID:own", "DTSTART;TZID=Own:20120520T103000", "RRULE:FREQ=DAILY;COUNT=30"));
    const range = (from: string) => ({ start: new Date(from), end: new Date("2012-07-01T00:00:00Z") });
    expect(dates(text, range("2012-05-01T00:00:00Z")).at(-1)).toBe("2012-06-19");
    expect(dates(text, range("2012-06-15T00:00:00Z")).at(-1)).toBe("2012-06-19");
  });

  // the clocks change on a Sunday and on a Friday
  it.each([["Europe/Berlin", 1996, "0301T023000", "04-30"], ["Africa/Cairo", 2023, "0401T003000", "05-30"]])("a night hour skipped in spring in %s is not counted, whatever days are shown", (zone, from, start, last) => {
    for (let year = from; year < 2036; year++) {
      const text = ics(vevent("UID:night", `DTSTART;TZID=${zone}:${year}${start}`, "RRULE:FREQ=DAILY;COUNT=60"));
      expect(dates(text, { start: new Date(`${year}-04-28T00:00:00Z`), end: new Date(`${year}-07-01T00:00:00Z`) }).at(-1)).toBe(`${year}-${last}`);
    }
  });

  it("a clock that goes forward and back within a week skips a night hour too: Gaza in 2040", () => {
    const text = ics(vevent("UID:night", "DTSTART;TZID=Asia/Gaza:20401001T023000", "RRULE:FREQ=DAILY;COUNT=40"));
    const lastFrom = (from: string) => dates(text, { start: new Date(from), end: new Date("2040-12-31T00:00:00Z") }).at(-1);
    expect(lastFrom("2040-11-05T00:00:00Z")).toBe(lastFrom("2040-09-30T00:00:00Z"));
  });

  it.each(["DAILY;COUNT=600000", "DAILY;COUNT=9999999", "WEEKLY;BYDAY=MO,TU,WE,TH,FR,SA,SU;COUNT=600000", "DAILY;BYMONTH=2;BYMONTHDAY=30"])(
    "a thousand old series FREQ=%s together stop at the limit of their file",
    (rule) => {
      const calendar = parseIcs(ics(...times(1_000, (i) => old(i, `FREQ=${rule}`))));
      const steps = { left: 10_000 };
      dateSteps(1_000_000, () => expandIcs(calendar, november, "cal", "ics", steps));
      // a COUNT that lasts past the month needs no counting at all
      expect(steps.left > 0).toBe(rule.endsWith("9999999"));
    },
  );

  it("one series that takes too long does not take the repeats of the others", () => {
    const text = ics(old(1, "FREQ=DAILY;COUNT=600000"), vevent("UID:2", "DTSTART:20261102T090000Z", "RRULE:FREQ=WEEKLY;COUNT=3"));
    expect(dates(text)).toEqual(["2026-11-02", "2026-11-09", "2026-11-16"]);
  });

  it("a large calendar shows the repeats of each of its series, also over the four years of the search", () => {
    const weekly = ics(...times(1_000, (i) => vevent(`UID:${i}`, "DTSTART:20240101T090000Z", "RRULE:FREQ=WEEKLY")));
    const years = { start: new Date("2024-11-04T00:00:00Z"), end: new Date("2028-11-04T00:00:00Z") };
    const found = read(weekly, years);
    expect(new Set(found.map((e) => e.id.split("_")[0])).size).toBe(1_000);
    expect(found).toHaveLength(209_000);
  });

  it("thousands of series that ended long ago leave the repeats of the last one", () => {
    const ended = times(3_000, (i) => vevent(`UID:${i}`, "DTSTART:20180101T090000Z", "RRULE:FREQ=WEEKLY;COUNT=60"));
    expect(dates(ics(...ended, vevent("UID:new", "DTSTART:20261102T090000Z", "RRULE:FREQ=WEEKLY;COUNT=4")))).toEqual(["2026-11-02", "2026-11-09", "2026-11-16", "2026-11-23"]);
  });

  it("the days of an old series before the shown month are counted without their time zone, but for the days its clock changes", async () => {
    // what is known of the zones stays for as long as the app runs: here nothing is known yet
    vi.resetModules();
    const [{ parseIcs }, { expandIcs }] = [await import("./ics/parse"), await import("./ics.test-utils")];
    const conversions = (start: string, rule: string) => {
      const calendar = parseIcs(ics(vevent("UID:1", `DTSTART;TZID=Europe/Berlin:${start}`, `RRULE:${rule}`)));
      const convert = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
      expandIcs(calendar, november, "cal", "ics");
      const { length } = convert.mock.calls;
      vi.restoreAllMocks();
      return length;
    };
    // the zone is asked once for a few days of every year, whatever series ask
    expect(conversions("20200101T090000", "FREQ=DAILY;COUNT=2400")).toBeLessThan(6_000);
    for (const start of ["20200101T090000", "20200101T040000", "20200102T023000"]) expect(conversions(start, "FREQ=DAILY;COUNT=2400")).toBeLessThan(200);
  });

  it("series without a time zone do not ask for the zone of the computer one by one", () => {
    const calendar = ics(...times(200, (i) => vevent(`UID:${i}`, "DTSTART:20261102T090000", "RRULE:FREQ=WEEKLY")));
    const asked = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions");
    expect(dates(calendar)).toHaveLength(200 * 5);
    expect(asked.mock.calls.length).toBeLessThan(20);
    vi.restoreAllMocks();
  });

  it("a day whose hour was skipped as clocks went forward does not count toward COUNT, whatever day that was", () => {
    for (let day = 1; day <= 28; day++) {
      const forward = `202602${String(day).padStart(2, "0")}T020000`;
      const own = ["BEGIN:VTIMEZONE", "TZID:Own", "BEGIN:DAYLIGHT", `DTSTART:${forward}`, "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "END:DAYLIGHT", "END:VTIMEZONE"].join("\r\n");
      const last = (clock: string) => dates(ics(own, vevent("UID:1", `DTSTART;TZID=Own:20260110T${clock}`, "RRULE:FREQ=DAILY;COUNT=300"))).at(-1);
      expect([day, last("023000"), last("090000")]).toEqual([day, "2026-11-06", "2026-11-05"]);
    }
  });

  it.each([
    ["Asia/Baku", "20150325T043000", "2015-04-03", "2015-04-04"],
    ["Pacific/Apia", "20111225T090000", "2012-01-03", "2012-01-04"],
    ["America/Recife", "20001001T003000", "2000-10-10", "2000-10-11"],
  ])("a series with a COUNT ends on the same day whatever days are shown, over a change of the clock late at night, by a day or for a week: %s", (zone, first, from, last) => {
    const series = parseIcs(ics(vevent("UID:1", `DTSTART;TZID=${zone}:${first}`, "RRULE:FREQ=DAILY;COUNT=10")));
    const shown = (start: string) => expandIcs(series, { start: new Date(start), end: new Date("2016-01-01") }, "cal", "ics").map((e) => e.start.toLocaleDateString("sv", { timeZone: zone }));
    expect(shown("2000-01-01").at(-1)).toBe(last);
    expect(shown(from).at(-1)).toBe(last);
  });

  it("a calendar of many series shows the repeats of each", () => {
    const text = ics(...times(20, (i) => vevent(`UID:${i}`, "DTSTART:20261102T090000Z", "RRULE:FREQ=WEEKLY;COUNT=3")));
    expect(read(text)).toHaveLength(60);
  });

  it("a very long event that repeats is not followed from a far past", () => {
    dateSteps(1_000_000, () => read(ics(vevent("UID:1", "DTSTART:01000101T090000Z", "DTEND:99990101T090000Z", "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30"))));
  });

  it("only the added and removed dates near the shown month are compared", () => {
    const list = times(3_000, (i) => new Date(Date.UTC(2000, 0, 1 + i, 9)).toISOString().replace(/[-:]|\.000/g, ""));
    const near = ["20261110T090000Z", "20261111T090000Z", "20261111T090000Z"];
    const text = ics(vevent("UID:1", "DTSTART:20000101T090000Z", `RDATE:${[...list, ...near].join()}`, `EXDATE:${[...list, near[0]].join()}`));
    let shown: string[] = [];
    dateSteps(60_000, () => { shown = dates(text); });
    expect(shown).toEqual(["2026-11-11"]);
  });

  it("times far from the shown month are not converted from their time zone", () => {
    const days = times(3_000, (i) => new Date(Date.UTC(2015, 0, 1 + i)).toISOString().slice(0, 10).replace(/-/g, ""));
    const far = (name: string) => `${name};TZID=Europe/Berlin:${days.map((day) => `${day}T090000`).join()}`;
    const conversions = (...lines: string[]) => {
      const calendar = parseIcs(ics(vevent("UID:1", ...lines)));
      const convert = vi.spyOn(Intl.DateTimeFormat.prototype, "formatToParts");
      expandIcs(calendar, november, "cal", "ics");
      const { length } = convert.mock.calls;
      vi.restoreAllMocks();
      return length;
    };
    const start = (day: string) => `DTSTART;TZID=Europe/Berlin:${day}T090000`;
    expect(conversions(start("20150101"))).toBe(0);
    expect(conversions(start("20370101"))).toBe(0);
    expect(conversions(start("20150101"), far("RDATE"), far("EXDATE"))).toBe(0);
    expect(conversions(start("20150101"), "RDATE;TZID=Europe/Berlin:20370101T090000")).toBe(0);
    // with nothing added or removed the times are converted for the event alone
    expect(conversions(start("20261110"), "EXDATE;VALUE=DATE:20261111")).toBe(conversions(start("20261110")));
    const oneEvent = conversions(start("20261110"));
    expect(oneEvent).toBeLessThanOrEqual(4);
  });

  it("many dates added within one month are compared once each", () => {
    const list = times(3_000, (i) => `202611${String(1 + (i % 28)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}${String(i % 60).padStart(2, "0")}00Z`);
    dateSteps(100_000, () => read(ics(vevent("UID:1", "DTSTART:20261101T090000Z", `RDATE:${list.join()}`, `EXDATE:${list.join()}`))));
  });

  it("many edits of one series, each for all the following events, are looked up without going through them all", () => {
    const edits = times(2_000, (i) => {
      const at = new Date(Date.UTC(2020, 0, 1 + i, 9)).toISOString().replace(/[-:]|\.000/g, "");
      return vevent("UID:1", `RECURRENCE-ID;RANGE=THISANDFUTURE:${at}`, `DTSTART:${at}`, `SUMMARY:${i}`);
    });
    const calendar = parseIcs(ics(vevent("UID:1", "DTSTART:20200101T090000Z", "RRULE:FREQ=DAILY"), ...edits));
    let shown: string[] = [];
    // one day costs some tens of steps; going through 2,000 edits for each of 30 days is 60,000
    dateSteps(30_000, () => { shown = expandIcs(calendar, november, "cal", "ics").map((e) => e.start.toISOString().slice(0, 10)); });
    expect(shown).toHaveLength(30);
    const looked: number[] = [];
    expect(firstIndex(2_000, (i) => (looked.push(i), i >= 1_234))).toBe(1_234);
    expect(looked.length).toBeLessThanOrEqual(11);
  });

  const zone = (...lines: string[]) => ["BEGIN:VTIMEZONE", "TZID:Own", ...lines, "END:VTIMEZONE"].join("\r\n");
  const change = (kind: string, start: string, from: string, to: string, ...more: string[]) =>
    [`BEGIN:${kind}`, `DTSTART:${start}`, `TZOFFSETFROM:${from}`, `TZOFFSETTO:${to}`, ...more, `END:${kind}`].join("\r\n");
  const inOwnZone = (day: string) => vevent(`UID:${day}`, `DTSTART;TZID=Own:${day}T090000`);

  it("a time zone described from 1601, as Outlook does, takes few steps", () => {
    const outlook = zone(
      change("STANDARD", "16010101T030000", "+0200", "+0100", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=10"),
      change("DAYLIGHT", "16010101T020000", "+0100", "+0200", "RRULE:FREQ=YEARLY;BYDAY=-1SU;BYMONTH=3"),
    );
    let shown: string[] = [];
    dateSteps(20_000, () => {
      shown = read(ics(outlook, inOwnZone("20261111"), inOwnZone("20260701")), { start: new Date("2026-01-01"), end: new Date("2027-01-01") })
        .map((e) => e.start.toISOString());
    });
    expect(shown).toEqual(["2026-07-01T07:00:00.000Z", "2026-11-11T08:00:00.000Z"]);
  });

  it("time zones with many daily rules and events of far years have a limit", () => {
    const daily = zone(...times(200, () => change("STANDARD", "01000101T030000", "+0200", "+0100", "RRULE:FREQ=DAILY")));
    dateSteps(3_000_000, () => read(ics(daily, ...times(200, (i) => inOwnZone(`${9_000 + i}0101`)))));
  });

  const offset = (minutes: number) => `+${String(Math.floor(minutes / 60)).padStart(2, "0")}${String(minutes % 60).padStart(2, "0")}`;
  it.each([
    ["51 offsets", times(50, (i) => change("STANDARD", `19${10 + i}0101T000000`, offset(i), offset(i + 1)))],
    ["1001 changes", [change("STANDARD", "19000101T000000", "+0500", "+0500", `RDATE:${times(1_000, () => "19000102T000000").join()}`)]],
  ])("a time zone with %s is not a real one: the time floats", (_, changes) => {
    expect(read(ics(zone(...changes), inOwnZone("20261111")))[0].start).toEqual(new Date(2026, 10, 11, 9));
  });

  it.each([
    ["50 offsets", times(49, (i) => change("STANDARD", `19${10 + i}0101T000000`, offset(i), offset(i + 1))), "2026-11-11T08:11:00.000Z"],
    ["1000 changes", [change("STANDARD", "19000101T000000", "+0500", "+0500", `RDATE:${times(999, () => "19000102T000000").join()}`)], "2026-11-11T04:00:00.000Z"],
  ])("a time zone with %s is still read", (_, changes, start) => {
    expect(read(ics(zone(...changes), inOwnZone("20261111")))[0].start.toISOString()).toBe(start);
  });

  it("the description of a series is searched for a call link once", () => {
    const matchAll = vi.spyOn(String.prototype, "matchAll");
    const events = read(ics(vevent("UID:1", "DTSTART:20261101T090000Z", "RRULE:FREQ=DAILY", "DESCRIPTION:https://meet.jit.si/standup")));
    expect(events).toHaveLength(30);
    expect(events.every((e) => e.meeting?.provider === "Jitsi Meet")).toBe(true);
    expect(matchAll).toHaveBeenCalledTimes(1);
  });

  it("an endless identifier is cut, a long one is not", () => {
    const id = (uid: string) => read(ics(vevent(`UID:${uid}`, "DTSTART:20261111T090000Z")))[0].id.split("_")[0];
    expect(id("a".repeat(1_000))).toHaveLength(1_000);
    expect(id("a".repeat(5_000)).length).toBeLessThanOrEqual(1_000);
  });

  it("two endless identifiers that begin alike are two events: a moved day is of its own one", () => {
    const long = "a".repeat(5_000);
    for (const [one, other] of [[`${long}1`, `${long}2`], [long, `${long}a`]]) {
      const series = (uid: string) => vevent(`UID:${uid}`, "DTSTART:20261109T090000Z", "RRULE:FREQ=DAILY;COUNT=2");
      const moved = vevent(`UID:${one}`, "RECURRENCE-ID:20261109T090000Z", "DTSTART:20261120T090000Z");
      const events = read(ics(series(one), series(other), moved));
      expect(events.map((e) => e.start.getUTCDate())).toEqual([9, 10, 10, 20]);
      expect(new Set(events.map((e) => e.key)).size).toBe(4);
    }
  });
});

describe("lengths and lists out of the ordinary", () => {
  it.each([
    ["its own", "RDATE;VALUE=PERIOD:20261020T090000Z/P20D"],
    ["the first one's", "RDATE;VALUE=PERIOD:20260901T090000Z/P70D"],
  ])("an added period much longer than its event is shown to its end: %s start", (_, period) => {
    const [event, ...rest] = read(ics(vevent("UID:1", "DTSTART:20260901T090000Z", "DTEND:20260901T100000Z", period)));
    expect(rest).toEqual([]);
    expect(event.end > november.start).toBe(true);
  });

  it("an added period from another day is taken out by its moment in another zone", () => {
    const period = "RDATE;VALUE=PERIOD;TZID=America/New_York:20261018T200000/P40D";
    const event = (...lines: string[]) => read(ics(vevent("UID:1", "DTSTART:20260901T090000Z", "DTEND:20260901T100000Z", period, ...lines)));
    expect(event()).toHaveLength(1);
    expect(event("EXDATE:20261019T000000Z")).toEqual([]);
    expect(event("EXDATE:20261019T010000Z")).toHaveLength(1);
    const inAuckland = "RDATE;VALUE=PERIOD;TZID=Pacific/Auckland:20261019T050000/P40D";
    expect(read(ics(vevent("UID:1", "DTSTART:20260901T090000Z", "DTEND:20260901T100000Z", inAuckland, "EXDATE:20261018T160000Z")))).toEqual([]);
    const inKiritimati = "RDATE;VALUE=PERIOD;TZID=Pacific/Kiritimati:20261020T003000/P40D";
    expect(read(ics(vevent("UID:1", "DTSTART:20260901T090000Z", "DTEND:20260901T100000Z", inKiritimati, "EXDATE;TZID=Pacific/Pago_Pago:20261018T233000")))).toEqual([]);
  });

  it("a very long added period that is over does not take the repeats of its series", () => {
    expect(dates(ics(vevent("UID:1", "DTSTART:20100101T090000Z", "RRULE:FREQ=DAILY", "RDATE;VALUE=PERIOD:20100101T090000Z/P5500D")))).toHaveLength(30);
  });

  it("the end of an added period without a zone goes by the clock of the computer, also after its zone was changed", () => {
    vi.stubEnv("TZ", "UTC");
    const calendar = parseIcs(ics(vevent("UID:1", "DTSTART:20260101T090000", "RDATE;VALUE=PERIOD:20260308T013000/20260308T033000")));
    vi.stubEnv("TZ", "America/New_York");
    const [event] = expandIcs(calendar, { start: new Date(2026, 2, 8), end: new Date(2026, 2, 9) }, "cal", "ics");
    vi.unstubAllEnvs();
    expect([event.start, event.end].map((t) => t.toISOString())).toEqual(["2026-03-08T06:30:00.000Z", "2026-03-08T07:30:00.000Z"]);
  });

  it.each(["EXDATE:20261020T090000Z", "EXDATE;VALUE=DATE:20261020"])("an added period taken out is not shown, however long before it began: %s", (out) => {
    expect(dates(ics(vevent("UID:1", "DTSTART:20260901T090000Z", "DURATION:PT1H", "RDATE;VALUE=PERIOD:20261020T090000Z/P30D", out)))).toEqual([]);
  });

  it.each(["20261110T090000Z", "20261110T080000Z"])("an added period that ends at its start or before it (%s) is no event", (end) => {
    expect(dates(ics(vevent("UID:1", "DTSTART:20261102T090000Z", `RDATE;VALUE=PERIOD:20261110T090000Z/${end}`)))).toEqual(["2026-11-02"]);
  });

  it("a length of a thousand years is still one", () => {
    const [event] = read(ics(vevent("UID:1", "DTSTART:20261111T090000Z", "DURATION:P365000D")));
    expect(event.end.getUTCFullYear()).toBe(3026);
  });

  it("an event that starts as the shown period ends is not in it", () => {
    expect(dates(ics(vevent("UID:1", "DTSTART:20261130T000000Z", "RRULE:FREQ=DAILY")))).toEqual(["2026-11-30"]);
  });

  it.each(["P9999999999D", "PT99999999999999H", "-P9999999999D"])("a length no event has, %s, counts as none", (length) => {
    const [event] = read(ics(vevent("UID:1", "DTSTART:20261111T090000Z", `DURATION:${length}`)));
    expect(event.end).toEqual(event.start);
  });

  it("a time zone called like a property every object has is no zone: the time floats", () => {
    expect(read(ics(vevent("UID:1", "DTSTART;TZID=constructor:20261111T090000")))[0].start).toEqual(new Date(2026, 10, 11, 9));
  });

  it("a very long list of dates on one line is read", () => {
    const list = `20261111T090000Z,${"20200101T090000Z,".repeat(150_000)}20261112T090000Z`;
    expect(dates(ics(vevent("UID:1", "DTSTART:20261110T090000Z", `RDATE:${list}`, "EXDATE:20261112T090000Z")))).toEqual(["2026-11-10", "2026-11-11"]);
  });
});

describe("old series on their days", () => {
  it("a birthday of 1931 with COUNT is on its day, and gone when COUNT runs out", () => {
    const birthday = (count: number) => ics(vevent("UID:1", "DTSTART;VALUE=DATE:19311111", `RRULE:FREQ=YEARLY;COUNT=${count}`));
    expect(read(birthday(96)).map((e) => e.start)).toEqual([new Date(2026, 10, 11)]);
    expect(read(birthday(95))).toEqual([]);
  });

  it("a daily series of a hundred years ago still counts to its last day", () => {
    const count = dayNumber(2026, 11, 3) - dayNumber(1926, 1, 1) + 1;
    expect(dates(ics(vevent("UID:1", "DTSTART:19260101T090000Z", `RRULE:FREQ=DAILY;COUNT=${count}`)))).toEqual(["2026-11-01", "2026-11-02", "2026-11-03"]);
  });

  it("an INTERVAL past any calendar leaves the first period", () => {
    const text = ics(vevent("UID:1", "DTSTART:20261102T090000Z", `RRULE:FREQ=WEEKLY;BYDAY=MO,WE;INTERVAL=1${"0".repeat(308)}`));
    expect(dates(text)).toEqual(["2026-11-02", "2026-11-04"]);
  });
});

describe("the steps of one rule", () => {
  const first: IcsTime = { y: 2026, mo: 1, d: 5 };
  const start = dayNumber(2026, 1, 5);
  const walk = (text: string, left: number, from = 0, to = 10_000) => {
    const rule = parseRule(text);
    if (!rule) throw new Error(`unreadable: ${text}`);
    const steps = { left };
    const days = [...ruleStarts(first, rule, start + from, start + to, steps)].flatMap((t) => t ?? []).map((t) => dayNumber(t.y, t.mo, t.d) - start);
    return { days, used: left - steps.left };
  };

  it("a period is one step and an occurrence another; with none left the series ends", () => {
    expect(walk("FREQ=DAILY", 6).days).toEqual([1, 2, 3]);
    expect(walk("FREQ=DAILY", 5).days).toEqual([1, 2]);
    // the step that was not there is counted once
    expect(walk("FREQ=DAILY", 4)).toEqual({ days: [1, 2], used: 5 });
    expect(walk("FREQ=MONTHLY", 5)).toEqual({ days: [31, 59], used: 6 });
    expect(walk("FREQ=WEEKLY", 5).days).toEqual([7, 14]);
    expect(walk("FREQ=MONTHLY", 4).days).toEqual([31]);
    expect(walk("FREQ=DAILY;BYMONTH=3", 10).days).toEqual([]);
    expect(walk("FREQ=MONTHLY;BYMONTH=12", 11).days).toEqual([]);
  });

  it("the periods past the last day take no steps", () => {
    expect(walk("FREQ=DAILY", 1_000, 0, 3)).toEqual({ days: [1, 2, 3], used: 6 });
    expect(walk("FREQ=MONTHLY", 1_000, 0, 59)).toEqual({ days: [31, 59], used: 5 });
    expect(walk("FREQ=MONTHLY", 1_000, 0, 58)).toEqual({ days: [31], used: 4 });
  });

  it("the periods before the first shown day take none either, unless COUNT ends the series", () => {
    expect(walk("FREQ=DAILY", 1_000, 500, 501)).toEqual({ days: [500, 501], used: 4 });
    expect(walk("FREQ=DAILY;COUNT=502", 1_000, 500, 501)).toEqual({ days: [500, 501], used: 4 });
    expect(walk("FREQ=DAILY;COUNT=501", 2_000, 500, 501)).toEqual({ days: [500], used: 1_000 });
    expect(walk("FREQ=MONTHLY", 1_000, 59, 59)).toEqual({ days: [59], used: 2 });
  });

  it("a year takes a step for each of its months that is looked through", () => {
    expect(walk("FREQ=YEARLY;BYDAY=53SU", 1_000, 0, 360)).toEqual({ days: [], used: 13 });
    expect(walk("FREQ=YEARLY;BYDAY=53SU;BYMONTH=1,2", 1_000, 0, 360)).toEqual({ days: [], used: 3 });
    expect(walk("FREQ=YEARLY;BYDAY=1TU", 5, 0, 720)).toEqual({ days: [1], used: 6 });
  });

  it("COUNT=1 is the first one alone", () => {
    expect(walk("FREQ=DAILY;COUNT=1", 1_000).days).toEqual([]);
  });
});

/** The rule read day by day, as the text of RFC 5545 says: slow and plain, to compare with */
const fits = (rule: IcsRule, start: number, day: number): boolean => {
  const s = fromDayNumber(start);
  const c = fromDayNumber(day);
  const week = (n: number) => Math.floor((n - ((fromDayNumber(n).wd - rule.wkst + 7) % 7) + 700_000 * 7) / 7);
  const passed = { DAILY: day - start, WEEKLY: week(day) - week(start), MONTHLY: (c.y - s.y) * 12 + c.mo - s.mo, YEARLY: c.y - s.y }[rule.freq];
  if (passed % rule.interval !== 0) return false;
  const long = rule.freq === "MONTHLY" || rule.freq === "YEARLY";
  const bare = !rule.byDay.length && !rule.byMonthDay.length;
  if (rule.byMonth.length ? !rule.byMonth.includes(c.mo) : rule.freq === "YEARLY" && bare && c.mo !== s.mo) return false;
  if (long && bare && c.d !== s.d) return false;
  if (rule.byMonthDay.length && !rule.byMonthDay.some((n) => (n > 0 ? n : daysInMonth(c.y, c.mo) + n + 1) === c.d)) return false;
  if (!rule.byDay.length) return rule.freq !== "WEEKLY" || c.wd === s.wd;
  const inYear = rule.freq === "YEARLY" && !rule.byMonth.length;
  const index = inYear ? day - dayNumber(c.y, 1, 1) : c.d - 1;
  const total = inYear ? daysInYear(c.y) : daysInMonth(c.y, c.mo);
  return rule.byDay.some(({ n, wd }) => wd === c.wd
    && (n === undefined || !long || [Math.floor(index / 7) + 1, -Math.floor((total - 1 - index) / 7) - 1].includes(n)));
};

const dayByDay = (first: IcsTime, rule: IcsRule, earliest: number, lastDay: number): number[] => {
  const start = dayNumber(first.y, first.mo, first.d);
  const clock = { zone: first.zone, utc: first.utc };
  const dayEnd = first.time && { time: { h: 23, mi: 59, s: 59 }, ...clock };
  const until = rule.until && toInstant({ ...rule.until, ...(rule.until.time ? { ...clock, utc: rule.until.utc || clock.utc } : dayEnd) });
  const days: number[] = [];
  let produced = 1;
  for (let day = start + 1; day <= lastDay && produced < (rule.count ?? Infinity); day++) {
    if (!fits(rule, start, day)) continue;
    const time = onDay(first, day);
    if (time.time && !time.utc && wallStamp(timeAt(time, toInstant(time))) !== wallStamp(time)) continue;
    if (until && toInstant(time) > until) break;
    produced++;
    if (day >= earliest) days.push(day);
  }
  return days;
};

describe("a rule gives the days a walk through every day gives", () => {
  const some = <T>(values: readonly T[], maxLength: number) => fc.oneof(fc.constant([]), fc.uniqueArray(fc.constantFrom(...values), { maxLength }));
  const weekday = fc.tuple(fc.constantFrom("", "", "1", "2", "-1", "-2", "5", "-5", "20", "53"), fc.constantFrom("SU", "MO", "TU", "WE", "TH", "FR", "SA")).map((p) => p.join(""));
  const rules = fc.record({
    freq: fc.constantFrom("DAILY", "WEEKLY", "MONTHLY", "YEARLY"),
    interval: fc.constantFrom(1, 1, 2, 3, 5, 13),
    end: fc.oneof(
      fc.constant(""),
      fc.integer({ min: 1, max: 400 }).map((n) => `;COUNT=${n}`),
      fc.constantFrom(";UNTIL=20270328", ";UNTIL=20261025T013000Z", ";UNTIL=20270101T023000"),
    ),
    byDay: fc.oneof(fc.constant([]), fc.array(weekday, { maxLength: 4 })),
    byMonthDay: some([1, 13, 29, 30, 31, -1, -2, -31], 3),
    byMonth: some([1, 2, 3, 10, 12], 3),
    wkst: fc.constantFrom("", ";WKST=SU", ";WKST=WE"),
  }).map((r) => [
    `FREQ=${r.freq};INTERVAL=${r.interval}${r.end}${r.wkst}`,
    ...(r.byDay.length ? [`BYDAY=${r.byDay.join()}`] : []),
    ...(r.byMonthDay.length ? [`BYMONTHDAY=${r.byMonthDay.join()}`] : []),
    ...(r.byMonth.length ? [`BYMONTH=${r.byMonth.join()}`] : []),
  ].join(";"));
  const firsts = fc.record({
    date: fc.constantFrom("20231231", "20240229", "20250131", "20250330", "20251026", "20260101", "20260328"),
    time: fc.constantFrom("", "T023000", "T040000", "T090000", "T233000", "T023000Z"),
    zone: fc.constantFrom("Europe/Berlin", "America/New_York", "Australia/Lord_Howe", "Pacific/Auckland", "America/Santiago"),
  });

  it("for any rule, start, clock change and shown period", async () => {
    await fc.assert(
      fc.property(rules, firsts, fc.integer({ min: -40, max: 900 }), fc.integer({ min: 0, max: 500 }), (text, { date, time, zone }, after, length) => {
        const rule = parseRule(text);
        const first = parseTime(date + time, time && !time.endsWith("Z") ? { TZID: zone } : {});
        if (!rule || !first) throw new Error(`unreadable: ${text}`);
        const earliest = dayNumber(first.y, first.mo, first.d) + after;
        const got = [...ruleStarts(first, rule, earliest, earliest + length, { left: 1e6 })].flatMap((t) => t ?? []).map((t) => dayNumber(t.y, t.mo, t.d));
        expect(got).toEqual(dayByDay(first, rule, earliest, earliest + length));
      }),
      { numRuns: 400 },
    );
  });
});

describe("a call link in a long text", () => {
  it("dots after the link are dropped, dots inside it are not", () => {
    expect(findMeetingInText("https://meet.jit.si/a...b...")?.url).toBe("https://meet.jit.si/a...b");
  });
});
