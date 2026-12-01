import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLang } from "../i18n";
import {
  ALL_DAY_PRESETS,
  MAX_MINUTES,
  TIMED_PRESETS,
  describeReminder,
  joinAllDay,
  joinTimed,
  nextReminder,
  splitAllDay,
  splitTimed,
  unitName,
} from "./reminder-options";

beforeEach(() => setLang("en", "en-GB"));
afterEach(() => setLang("ru"));

describe("reminder of a timed event", () => {
  it("is described by the largest whole unit", () => {
    expect(TIMED_PRESETS.map((m) => describeReminder(m, false))).toEqual([
      "At the start",
      "5 minutes before",
      "10 minutes before",
      "30 minutes before",
      "1 hour before",
      "1 day before",
    ]);
    expect(describeReminder(45, false)).toBe("45 minutes before");
    expect(describeReminder(90, false)).toBe("90 minutes before");
    expect(describeReminder(2880, false)).toBe("2 days before");
    expect(describeReminder(20160, false)).toBe("2 weeks before");
  });

  it("splits into an amount and a unit and joins back", () => {
    expect(splitTimed(0)).toEqual({ amount: 0, unit: "minute" });
    expect(splitTimed(45)).toEqual({ amount: 45, unit: "minute" });
    expect(splitTimed(120)).toEqual({ amount: 2, unit: "hour" });
    expect(splitTimed(1440)).toEqual({ amount: 1, unit: "day" });
    expect(splitTimed(10080)).toEqual({ amount: 1, unit: "week" });
    expect(splitTimed(60, "minute")).toEqual({ amount: 60, unit: "minute" });
    expect(splitTimed(0, "hour")).toEqual({ amount: 0, unit: "hour" });
    expect(splitTimed(90, "hour")).toEqual({ amount: 90, unit: "minute" });
    expect(joinTimed(3, "hour")).toBe(180);
    expect(joinTimed(2, "week")).toBe(20160);
  });

  it("stays within what Google accepts: zero to four weeks, whole minutes", () => {
    expect(joinTimed(5, "week")).toBe(MAX_MINUTES);
    expect(joinTimed(-3, "minute")).toBe(0);
    expect(joinTimed(2.6, "minute")).toBe(3);
    expect(joinTimed(Number.NaN, "hour")).toBe(0);
  });

  it("names the unit by the amount", () => {
    expect(unitName("minute", 1)).toBe("minute");
    expect(unitName("hour", 3)).toBe("hours");
  });
});

describe("reminder of an all-day event", () => {
  it("counts from the midnight the day starts with: days before and a clock time", () => {
    expect(ALL_DAY_PRESETS.map((m) => describeReminder(m, true))).toEqual([
      "1 day before, at 09:00",
      "1 day before, at 18:00",
      "2 days before, at 09:00",
      "7 days before, at 09:00",
    ]);
    expect(describeReminder(0, true)).toBe("On the day, at 00:00");
    // set on the Google website: the API gives it as minutes after midnight
    expect(describeReminder(-540, true)).toBe("On the day, at 09:00");
    expect(describeReminder(1440, true)).toBe("1 day before, at 00:00");
  });

  it("splits into days and time and joins back", () => {
    expect(splitAllDay(900)).toEqual({ days: 1, time: "09:00" });
    expect(splitAllDay(2340)).toEqual({ days: 2, time: "09:00" });
    expect(splitAllDay(1440)).toEqual({ days: 1, time: "00:00" });
    expect(splitAllDay(-540)).toEqual({ days: 0, time: "09:00" });
    expect(joinAllDay(1, "09:00")).toBe(900);
    expect(joinAllDay(3, "07:30")).toBe(3 * 1440 - 450);
  });

  it("stays within what Google accepts: at least a day before, four weeks at most", () => {
    expect(joinAllDay(0, "09:00")).toBe(900);
    expect(joinAllDay(40, "09:00")).toBe(28 * 1440 - 540);
    expect(joinAllDay(28, "00:00")).toBe(MAX_MINUTES);
    expect(joinAllDay(2, "")).toBe(2 * 1440);
  });

  it("follows the 12-hour clock of the region", () => {
    setLang("en", "en-US");
    expect(describeReminder(900, true).replace(/ /g, " ")).toBe("1 day before, at 9:00 AM");
  });
});

describe("a reminder added to the list", () => {
  it("is the first usual time not in the list yet", () => {
    expect(nextReminder([10], false)).toBe(30);
    expect(nextReminder([10, 30, 60], false)).toBe(1440);
    expect(nextReminder([45], false)).toBe(10);
    expect(nextReminder([900], true)).toBe(360);
  });

  it("repeats the first one when every usual time is taken", () => {
    expect(nextReminder([10, 30, 60, 1440, 5, 0], false)).toBe(10);
    expect(nextReminder(ALL_DAY_PRESETS, true)).toBe(900);
  });
});

describe("other languages", () => {
  it("Russian keeps the number and the unit in agreement", () => {
    setLang("ru");
    expect(describeReminder(1, false)).toBe("1 минута до начала");
    expect(describeReminder(5, false)).toBe("5 минут до начала");
    expect(describeReminder(10080, false)).toBe("1 неделя до начала");
    expect(describeReminder(0, false)).toBe("В момент начала");
    expect(describeReminder(900, true)).toBe("1 день до начала, в 09:00");
  });
});
