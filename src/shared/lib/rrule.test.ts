import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "@/shared/i18n";
import {
  buildRecurrence,
  countBeyondRule,
  describeRule,
  endOf,
  excludedTimes,
  followStart,
  formatRule,
  nthOccurrence,
  occurrencePlace,
  occurrences,
  parseRecurrence,
  presetOf,
  presetRule,
  truncateBefore,
  utcStamp,
  type Rule,
} from "./rrule";
import { toDateKey } from "./date";

afterEach(() => setLang("ru"));

// Wednesday, November 4, 2026, 9:00 local time
const wed = new Date(2026, 10, 4, 9, 0);
const rule = (lines: string[], start = wed) => parseRecurrence(lines, start).rule;
const keys = (dates: Date[]) => dates.map(toDateKey);

describe("rule parsing", () => {
  it("understands frequency, interval, weekdays and end", () => {
    expect(rule(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10"])).toEqual({
      freq: "WEEKLY",
      interval: 2,
      days: ["MO", "WE"],
      end: { kind: "count", count: 10 },
    });
    expect(rule(["RRULE:FREQ=DAILY;UNTIL=20261231"])?.end).toEqual({ kind: "until", date: "2026-12-31" });
  });

  it("without BYDAY a weekly rule repeats on the start day", () => {
    expect(rule(["RRULE:FREQ=WEEKLY"])?.days).toEqual(["WE"]);
  });

  it("UNTIL in UTC is converted to a local day", () => {
    const end = new Date(2026, 11, 31, 23, 59, 59);
    expect(rule([`RRULE:FREQ=DAILY;UNTIL=${utcStamp(end)}`])?.end).toEqual({ kind: "until", date: "2026-12-31" });
  });

  it("nth weekday of the month — only if it matches the start", () => {
    expect(rule(["RRULE:FREQ=MONTHLY;BYDAY=1WE"])?.nth).toBe(1);
    expect(rule(["RRULE:FREQ=MONTHLY;BYDAY=2WE"])).toBeNull();
    // November 25, 2026 is the last Wednesday of the month
    expect(rule(["RRULE:FREQ=MONTHLY;BYDAY=-1WE"], new Date(2026, 10, 25))?.nth).toBe(-1);
  });

  it("complex rules are not edited, but EXDATE lines are kept", () => {
    const parsed = parseRecurrence(["RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=MO,TU", "EXDATE:20261111T090000Z"], wed);
    expect(parsed.rule).toBeNull();
    expect(parsed.extra).toEqual(["EXDATE:20261111T090000Z"]);
    expect(rule(["RRULE:FREQ=DAILY;COUNT=2;UNTIL=20261231"])).toBeNull();
    expect(rule(["RRULE:FREQ=MONTHLY;BYMONTHDAY=5"])).toBeNull();
    expect(rule(["RRULE:FREQ=MONTHLY;BYMONTHDAY=4"])).not.toBeNull();
  });
});

describe("rule building", () => {
  it("round trip without losses", () => {
    const r: Rule = { freq: "WEEKLY", interval: 2, days: ["FR", "MO"], end: { kind: "count", count: 5 } };
    const line = formatRule(r, wed, false);
    expect(line).toBe("RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,FR;COUNT=5");
    expect(rule([line])).toEqual({ ...r, days: ["MO", "FR"] });
  });

  it("UNTIL: a date for an all-day event, end of day in UTC for a timed event", () => {
    const r: Rule = { freq: "DAILY", interval: 1, days: [], end: { kind: "until", date: "2026-12-31" } };
    expect(formatRule(r, wed, true)).toBe("RRULE:FREQ=DAILY;UNTIL=20261231");
    expect(formatRule(r, wed, false)).toBe(`RRULE:FREQ=DAILY;UNTIL=${utcStamp(new Date(2026, 11, 31, 23, 59, 59))}`);
  });

  it("nth weekday is written via BYDAY", () => {
    expect(buildRecurrence(presetRule("monthlyNth", wed), ["EXDATE:x"], wed, false)).toEqual([
      "RRULE:FREQ=MONTHLY;BYDAY=1WE",
      "EXDATE:x",
    ]);
    expect(buildRecurrence(null, ["EXDATE:x"], wed, false)).toEqual([]);
  });
});

describe("presets", () => {
  it("recognizes the preset from a Google rule", () => {
    expect(presetOf(rule(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]) as Rule, wed)).toBe("weekdays");
    expect(presetOf(rule(["RRULE:FREQ=WEEKLY;BYDAY=WE"]) as Rule, wed)).toBe("weekly");
    expect(presetOf(rule(["RRULE:FREQ=YEARLY"]) as Rule, wed)).toBe("yearly");
    expect(presetOf(rule(["RRULE:FREQ=DAILY;COUNT=3"]) as Rule, wed)).toBeNull();
  });

  it("the fifth weekday of the month becomes the last", () => {
    // November 30, 2026 is the fifth and last Monday
    expect(presetRule("monthlyNth", new Date(2026, 10, 30)).nth).toBe(-1);
  });
});

describe("start shift", () => {
  it("'every Wednesday' becomes 'every Thursday'", () => {
    const thu = new Date(2026, 10, 5, 9, 0);
    expect(followStart(presetRule("weekly", wed), wed, thu).days).toEqual(["TH"]);
    // several weekdays are left alone
    expect(followStart(presetRule("weekdays", wed), wed, thu).days).toHaveLength(5);
  });

  it("'first Wednesday' becomes 'second Friday'", () => {
    expect(followStart(presetRule("monthlyNth", wed), wed, new Date(2026, 10, 13)).nth).toBe(2);
  });
});

describe("trimming a series before an occurrence", () => {
  it("timed event: UNTIL a second earlier, COUNT removed", () => {
    const split = new Date(2026, 10, 18, 9, 0);
    const lines = truncateBefore(["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=10", "EXDATE:20261111T090000Z"], split, false);
    expect(lines).toEqual([
      `RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=${utcStamp(new Date(2026, 10, 18, 8, 59, 59))}`,
      "EXDATE:20261111T090000Z",
    ]);
    expect(keys(occurrences(rule(lines) as Rule, wed, new Date(2027, 0, 1)))).toEqual(["2026-11-04", "2026-11-11"]);
  });

  it("a rule that already ends before the split is left as it is, not made longer", () => {
    const split = new Date(2026, 10, 18, 9, 0);
    expect(truncateBefore(["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261104T235959Z"], split, false)).toEqual([
      "RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261104T235959Z",
    ]);
    expect(truncateBefore(["RRULE:FREQ=DAILY;UNTIL=20261105"], new Date(2026, 10, 10), true)).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261105"]);
    expect(truncateBefore(["RRULE:FREQ=DAILY;UNTIL=20261110"], new Date(2026, 10, 10), true)).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261109"]);
    expect(truncateBefore(["RRULE:FREQ=DAILY;COUNT=3"], new Date(2026, 10, 10), true)).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261109"]);
    expect(truncateBefore(["RRULE:FREQ=DAILY;UNTIL=20261104T235959"], split, false)).toEqual([
      `RRULE:FREQ=DAILY;UNTIL=${utcStamp(new Date(2026, 10, 18, 8, 59, 59))}`,
    ]);
    expect(truncateBefore(["RRULE:FREQ=DAILY;UNTIL=20261105T000000Z"], new Date(2026, 10, 10), true)).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261109"]);
    for (const later of [new Date(2026, 10, 18, 9, 30), new Date(2026, 10, 18, 9, 0, 10)]) {
      expect(truncateBefore([`RRULE:FREQ=DAILY;UNTIL=${utcStamp(later)}`], split, false)).toEqual([
        `RRULE:FREQ=DAILY;UNTIL=${utcStamp(new Date(2026, 10, 18, 8, 59, 59))}`,
      ]);
    }
    const sameSecond = new Date(2026, 10, 18, 9, 0);
    expect(truncateBefore([`RRULE:FREQ=DAILY;UNTIL=${utcStamp(sameSecond)}`], sameSecond, false)).toEqual([
      `RRULE:FREQ=DAILY;UNTIL=${utcStamp(new Date(2026, 10, 18, 8, 59, 59))}`,
    ]);
  });

  it("a rule ended by a count before the split is left as it is: only its later dates go", () => {
    const start = new Date(2026, 10, 4, 9, 0);
    const trim = (lines: string[], split: Date) => truncateBefore(lines, split, false, undefined, start);
    const december = new Date(2026, 11, 2, 9, 0);
    expect(trim(["RRULE:FREQ=WEEKLY;COUNT=2", `RDATE:${utcStamp(december)}`], december)).toEqual(["RRULE:FREQ=WEEKLY;COUNT=2"]);
    expect(trim(["RRULE:FREQ=WEEKLY;COUNT=2"], new Date(2026, 10, 25, 9, 0))).toEqual(["RRULE:FREQ=WEEKLY;COUNT=2"]);
    expect(trim(["RRULE:FREQ=WEEKLY;COUNT=2"], new Date(2026, 10, 11, 9, 0))).toEqual([
      `RRULE:FREQ=WEEKLY;UNTIL=${utcStamp(new Date(2026, 10, 11, 8, 59, 59))}`,
    ]);
    expect(trim(["RRULE:FREQ=WEEKLY;BYSETPOS=1;COUNT=2"], december)).toEqual([
      `RRULE:FREQ=WEEKLY;BYSETPOS=1;UNTIL=${utcStamp(new Date(2026, 11, 2, 8, 59, 59))}`,
    ]);
  });

  it("a counted rule the app cannot follow is judged by its last occurrence from Google", () => {
    const start = new Date(2026, 10, 4, 9, 0);
    const split = new Date(2026, 10, 25, 9, 0);
    const until = `UNTIL=${utcStamp(new Date(2026, 10, 25, 8, 59, 59))}`;
    const trim = (line: string, last?: Date) => truncateBefore([line], split, false, undefined, start, last);
    expect(trim("RRULE:FREQ=WEEKLY;BYSETPOS=1;COUNT=2", new Date(2026, 10, 11, 9, 0))).toEqual(["RRULE:FREQ=WEEKLY;BYSETPOS=1;COUNT=2"]);
    expect(trim("RRULE:FREQ=WEEKLY;BYSETPOS=1;COUNT=2", split)).toEqual([`RRULE:FREQ=WEEKLY;BYSETPOS=1;${until}`]);
    expect(trim("RRULE:FREQ=WEEKLY;BYSETPOS=1", new Date(2026, 10, 11, 9, 0))).toEqual([`RRULE:FREQ=WEEKLY;BYSETPOS=1;${until}`]);
  });

  it("tells a counted rule the app cannot follow", () => {
    const start = new Date(2026, 10, 4, 9, 0);
    expect(countBeyondRule(["RRULE:FREQ=WEEKLY;BYSETPOS=1;COUNT=2"], start, false)).toBe(true);
    expect(countBeyondRule(["EXDATE:20261111T090000Z", "RRULE:FREQ=WEEKLY;BYSETPOS=1;count=2"], start, false)).toBe(true);
    expect(countBeyondRule(["RRULE:FREQ=WEEKLY;COUNT=2", "RDATE:20261111T090000Z"], start, false)).toBe(false);
    expect(countBeyondRule(["RRULE:FREQ=WEEKLY;BYSETPOS=1"], start, false)).toBe(false);
    expect(countBeyondRule(["RRULE:FREQ=MONTHLY;BYMONTHDAY=4;COUNT=2"], new Date(2026, 10, 4), true, "Pacific/Pago_Pago")).toBe(false);
  });

  it("a timed rule ended by a count is judged by the series clock", () => {
    const pagoPago = (day: number) => new Date(Date.UTC(2026, 10, day + 1, 10, 30));
    expect(truncateBefore(["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=2"], pagoPago(11), false, "Pacific/Pago_Pago", pagoPago(4))).toEqual([
      `RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=${utcStamp(new Date(pagoPago(11).getTime() - 1000))}`,
    ]);
  });

  it("an all-day rule ended by a count is judged by its days, whatever the series zone", () => {
    const day = (n: number) => new Date(2026, 10, n);
    for (const zone of ["Pacific/Pago_Pago", "Pacific/Kiritimati", undefined]) {
      expect(truncateBefore(["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"], day(18), true, zone, day(4))).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=WE;UNTIL=20261117"]);
      expect(truncateBefore(["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"], day(25), true, zone, day(4))).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=WE;COUNT=3"]);
      expect(truncateBefore(["RRULE:FREQ=DAILY;COUNT=3"], day(6), true, zone, day(4))).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261105"]);
    }
  });

  it("all-day event: UNTIL is the previous day", () => {
    expect(truncateBefore(["RRULE:FREQ=DAILY;UNTIL=20270101"], new Date(2026, 10, 10), true)).toEqual([
      "RRULE:FREQ=DAILY;UNTIL=20261109",
    ]);
  });
});

describe("occurrences", () => {
  it("every two weeks on Mondays and Wednesdays", () => {
    const r = rule(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE"]) as Rule;
    expect(keys(occurrences(r, wed, new Date(2026, 10, 30)))).toEqual(["2026-11-04", "2026-11-16", "2026-11-18"]);
  });

  it("last Friday of the month and occurrence count", () => {
    const fri = new Date(2026, 10, 27, 18, 0);
    const r = rule(["RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=3"], fri) as Rule;
    expect(keys(occurrences(r, fri, new Date(2028, 0, 1)))).toEqual(["2026-11-27", "2026-12-25", "2027-01-29"]);
  });

  it("monthly on the 31st skips short months", () => {
    const start = new Date(2026, 0, 31);
    expect(keys(occurrences(presetRule("monthly", start), start, new Date(2026, 4, 1)))).toEqual([
      "2026-01-31",
      "2026-03-31",
    ]);
  });
});

describe("the place of an occurrence", () => {
  const weekly = rule(["RRULE:FREQ=WEEKLY;BYDAY=MO,WE"], new Date(2026, 10, 2)) as Rule;

  it("counts the occurrences from a day on before it; a day the rule skips has none", () => {
    const from = new Date(2026, 10, 9, 9, 0);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), from, new Date(2026, 10, 9))).toBe(0);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), from, new Date(2026, 10, 18, 9, 0))).toBe(3);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), from, new Date(2026, 10, 17))).toBeNull();
  });

  it("counts from a date added to the series as from its first occurrence", () => {
    const thursday = new Date(2026, 10, 12, 9, 0);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), thursday, new Date(2026, 10, 12))).toBe(0);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), thursday, new Date(2026, 10, 16, 9, 0))).toBe(1);
    expect(occurrencePlace(weekly, new Date(2026, 10, 2), thursday, new Date(2026, 10, 18))).toBe(2);
  });

  it("finds the occurrence at a place, the start first, until the rule ends", () => {
    const tuesday = new Date(2026, 10, 10, 9, 0);
    expect(keys([0, 1, 2, 3].map((n) => nthOccurrence(weekly, tuesday, n) as Date))).toEqual(["2026-11-10", "2026-11-11", "2026-11-16", "2026-11-18"]);
    expect(nthOccurrence(weekly, tuesday, 3)?.getHours()).toBe(9);
    const twice = { ...weekly, end: { kind: "count", count: 2 } } satisfies Rule;
    // the rule has no Tuesday: Google shows that first day and does not count it
    expect(nthOccurrence(twice, tuesday, 2)).toEqual(new Date(2026, 10, 16, 9, 0));
    expect(nthOccurrence(twice, tuesday, 3)).toBeNull();
  });
});

const plain = (s: string) => s.replace(/[  ]/g, " ");

describe("rule description", () => {
  it("in Russian", () => {
    expect(describeRule(presetRule("weekdays", wed), wed)).toBe("По будням");
    expect(describeRule(rule(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;UNTIL=20261231"]), wed)).toBe(
      "Раз в 2 недели, по пн и ср, до 31 декабря 2026",
    );
    expect(describeRule(presetRule("monthlyNth", new Date(2026, 10, 10)), new Date(2026, 10, 10))).toBe(
      "Каждый месяц, во второй вторник",
    );
    expect(describeRule(presetRule("monthlyNth", new Date(2026, 10, 30)), new Date(2026, 10, 30))).toBe(
      "Каждый месяц, в последний понедельник",
    );
    expect(describeRule(rule(["RRULE:FREQ=DAILY;COUNT=3"]), wed)).toBe("Каждый день, 3 раза");
    expect(describeRule(null, wed)).toBe("Особый повтор, настроенный в Google");
  });

  it("in English", () => {
    setLang("en", "en-GB");
    expect(describeRule(presetRule("monthlyNth", wed), wed)).toBe("Monthly, on the first Wednesday");
    expect(plain(describeRule(presetRule("yearly", wed), wed))).toBe("Annually, on 4 November");
    expect(describeRule(rule(["RRULE:FREQ=DAILY;INTERVAL=3;COUNT=1"]), wed)).toBe("Every 3 days, once");
  });
});

describe("days left out of a series", () => {
  it("are read in any case, zone and form; what is no date is passed over", () => {
    expect(excludedTimes(["RRULE:FREQ=DAILY", "exdate;tzid=Asia/Tokyo:20261104T090000,20261105T000000Z", "EXDATE;VALUE=DATE:20261106,soon"])).toEqual([
      { dateTime: "2026-11-04T00:00:00.000Z" }, { dateTime: "2026-11-05T00:00:00.000Z" }, { date: "2026-11-06" },
    ]);
  });
});

it("a series ended by a count and started off its rule ends after the days of the rule alone", () => {
  // Monday 2 November, then Tuesdays and Thursdays: 3, 5, 10
  const monday = new Date(2026, 10, 2, 9);
  const lines = ["RRULE:FREQ=WEEKLY;BYDAY=TU,TH;COUNT=3"];
  expect(truncateBefore(lines, new Date(2026, 10, 10, 9), false, undefined, monday)).not.toEqual(lines);
  expect(truncateBefore(lines, new Date(2026, 10, 12, 9), false, undefined, monday)).toEqual(lines);
});

describe("endOf", () => {
  it.each([
    [["RRULE:COUNT=3;FREQ=DAILY", "EXDATE:20261104T080000Z"], { kind: "count", count: 3 }],
    [["EXDATE:20261104T080000Z", "RRULE:FREQ=WEEKLY;BYDAY=MO;BYSETPOS=1;UNTIL=20261116T075959Z"], { kind: "until", date: "2026-11-15" }],
    [["RRULE:FREQ=HOURLY"], { kind: "never" }],
    [["RDATE:20261104T080000Z"], undefined],
  ])("%s", (lines, end) => {
    expect(endOf(lines, new Date(2026, 10, 2, 8), "UTC")).toEqual(end);
  });
});
