// Which lines of a rule the app cannot read take a day out of the series
import { expect, it } from "vitest";
import { leftOutOf } from "./left-out";

const at = (time: string) => ({ dateTime: `2026-11-${time}:00.000Z` });
const masterOf = (...recurrence: string[]) => ({ id: "s", start: { dateTime: "2026-11-02T08:00:00Z", timeZone: "UTC" }, recurrence });

it.each([
  ["at the time of the series", "RRULE:FREQ=DAILY;BYDAY=MO,TU", "09T08:00", true],
  ["at another time: it is left from an earlier time of the series", "RRULE:FREQ=DAILY;BYDAY=MO,TU", "09T12:00", false],
])("a day left out %s", (_, rule, day, isLeftOut) => {
  const { ofRule, all } = leftOutOf(masterOf(rule, `EXDATE:202611${day.replace(":", "")}00Z`), "UTC");
  expect(all).toEqual([at(day)]);
  expect(ofRule).toEqual(isLeftOut ? [at(day)] : []);
});

it("a date added to such a series is none of its rule for certain", () => {
  const master = masterOf("RRULE:FREQ=DAILY;BYDAY=MO,TU", "RDATE:20261112T080000Z", "EXDATE:20261112T080000Z");
  expect(leftOutOf(master, "UTC", [at("10T08:00")])).toEqual({ all: [at("12T08:00"), at("10T08:00")], ofRule: [at("10T08:00")] });
});
