// Which lines of a rule the app cannot read take a day out of the series
import { expect, it } from "vitest";
import { leftOutOf } from "./left-out";

const at = (time: string) => ({ dateTime: `2026-11-${time}:00.000Z` });
const masterOf = (...recurrence: string[]) => ({ id: "s", start: { dateTime: "2026-11-02T08:00:00Z", timeZone: "UTC" }, recurrence });

it.each([
  ["at the time of the series", "RRULE:FREQ=DAILY;BYDAY=MO,TU", "09T08:00", true],
  ["at another time: it is left from an earlier time of the series", "RRULE:FREQ=DAILY;BYDAY=MO,TU", "09T12:00", false],
  ["at another time of a rule with several in a day", "RRULE:FREQ=DAILY;BYHOUR=8,12", "09T12:00", true],
  ["at a minute the rule names", "RRULE:FREQ=DAILY;BYMINUTE=0,30", "09T08:30", true],
  ["of a rule by hours", "RRULE:FREQ=HOURLY;INTERVAL=4", "09T12:00", true],
])("a day left out %s", (_, rule, day, isLeftOut) => {
  const { ofRule, all } = leftOutOf(masterOf(rule, `EXDATE:202611${day.replace(":", "")}00Z`), "UTC");
  expect(all).toEqual([at(day)]);
  expect(ofRule).toEqual(isLeftOut ? [at(day)] : []);
});

it("a day Google has as cancelled was there at any time, but a date added to the series is none of its rule", () => {
  const master = masterOf("RRULE:FREQ=DAILY;BYDAY=MO,TU", "RDATE:20261112T080000Z", "EXDATE:20261112T080000Z");
  expect(leftOutOf(master, "UTC", [at("10T12:00"), at("12T08:00")]).ofRule).toEqual([at("10T12:00")]);
});
