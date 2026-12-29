import { describe, expect, it, vi } from "vitest";
import { occurrences, parseRecurrence, type Rule } from "./rrule";
import { shiftRule } from "./rule-shift";
import { fromDateKey, toDateKey } from "./date";

vi.mock("./rrule", { spy: true });

const read = (rule: string, from: string): Rule => parseRecurrence([`RRULE:FREQ=${rule}`], fromDateKey(from), "UTC").rule as Rule;
const days = (rule: Rule, from: string, until: string) => occurrences(rule, fromDateKey(from), fromDateKey(until)).map(toDateKey);

describe("a repeat on other dates of another zone", () => {
  it.each<[string, string, string, number, Partial<Rule>]>([
    ["every day to an end", "DAILY;UNTIL=20261130T235959Z", "2026-11-02", 1, { end: { kind: "until", date: "2026-12-01" } }],
    ["earlier", "DAILY;UNTIL=20261130T235959Z", "2026-11-02", -1, { end: { kind: "until", date: "2026-11-29" } }],
    ["every third day", "DAILY;INTERVAL=3;UNTIL=20261130T235959Z", "2026-11-02", 2, { interval: 3, end: { kind: "until", date: "2026-12-02" } }],
    ["a number of repeats", "DAILY;COUNT=5", "2026-11-02", 1, { end: { kind: "count", count: 5 } }],
    ["weekdays", "WEEKLY;BYDAY=MO,TU,WE,TH,FR", "2026-11-02", 1, { days: ["TU", "WE", "TH", "FR", "SA"] }],
    ["weekdays a day earlier", "WEEKLY;BYDAY=MO,FR", "2026-11-02", -1, { days: ["SU", "TH"] }],
    ["two days, from Midway to Kiritimati", "WEEKLY;BYDAY=MO,SA", "2026-11-02", 2, { days: ["WE", "MO"] }],
    ["every second week, whose first day moves as well", "WEEKLY;INTERVAL=2;BYDAY=MO,SU", "2026-11-02", 1, { days: ["MO", "TU"], weekStartsOn: "TU" }],
    ["every second week that starts on Sunday", "WEEKLY;INTERVAL=2;WKST=SU;BYDAY=MO,SU", "2026-11-02", -1, { weekStartsOn: "SA" }],
    ["the 2nd of a month", "MONTHLY", "2026-11-02", 1, { freq: "MONTHLY" }],
    ["the 2nd Tuesday six times, always the day before the 2nd Wednesday", "MONTHLY;BYDAY=2TU;COUNT=6", "2026-11-10", 1, { nth: 2 }],
    ["1 March each year", "YEARLY", "2027-03-01", 1, { freq: "YEARLY" }],
  ])("%s", (_, rule, from, by, expected) => {
    expect(shiftRule(read(rule, from), fromDateKey(from), by)).toMatchObject(expected);
  });

  it.each(["WEEKLY;BYDAY=MO", "DAILY;INTERVAL=3"])("%s gets no first day of the week", (rule) => {
    expect(shiftRule(read(rule, "2026-11-02"), fromDateKey("2026-11-02"), 1)).not.toHaveProperty("weekStartsOn");
  });

  it.each([["MONTHLY;INTERVAL=12", "2026-11-02"], ["YEARLY;INTERVAL=10", "2027-03-05"], ["YEARLY;INTERVAL=1000", "2027-03-05"]])("a rare repeat, %s, is compared for a century at most", (rule, from) => {
    vi.mocked(occurrences).mockClear();
    expect(shiftRule(read(rule, from), fromDateKey(from), 1)).not.toBeNull();
    // every day of these years is looked at: the years are the time it takes, on any computer
    const years = vi.mocked(occurrences).mock.calls.map(([, start, before]) => before.getFullYear() - start.getFullYear());
    expect(years).toEqual([100, 100]);
  });

  it("days of every second week stay the same days", () => {
    const shifted = shiftRule(read("WEEKLY;INTERVAL=2;BYDAY=MO,SU", "2026-11-02"), fromDateKey("2026-11-02"), 1) as Rule;
    // 2, 8, 16 and 22 November, a day later
    expect(days(shifted, "2026-11-03", "2026-11-24")).toEqual(["2026-11-03", "2026-11-09", "2026-11-17", "2026-11-23"]);
  });

  it.each([
    ["the day after the 2nd Tuesday", "MONTHLY;BYDAY=2TU", "2026-11-10", 1],
    ["the day after the 30th", "MONTHLY", "2026-11-30", 1],
    ["the day after the 28th", "MONTHLY", "2026-12-28", 1],
    ["the day before the 1st", "MONTHLY", "2026-12-01", -1],
    ["the day after 28 February", "YEARLY", "2027-02-28", 1],
    ["the day before 1 March", "YEARLY", "2027-03-01", -1],
    ["the day before 1 March of every fifteenth year, whose first leap year is the fourth", "YEARLY;INTERVAL=15", "2027-03-01", -1],
    ["the day before 1 March of every 180th month, whose first leap year is the fourth", "MONTHLY;INTERVAL=180", "2027-03-01", -1],
    ["the day before 1 March of every fifth year", "YEARLY;INTERVAL=5", "2027-03-01", -1],
  ])("%s has no rule", (_, rule, from, by) => {
    expect(shiftRule(read(rule, from), fromDateKey(from), by)).toBeNull();
  });
});
