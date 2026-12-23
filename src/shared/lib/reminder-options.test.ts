import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLang } from "@/shared/i18n";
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
    expect(splitAllDay(0)).toEqual({ days: 0, time: "00:00" });
    // past the end of the day there is no clock time left: the last minute stands for it
    expect(splitAllDay(-1439)).toEqual({ days: 0, time: "23:59" });
    expect(splitAllDay(-1500)).toEqual({ days: 0, time: "23:59" });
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

  it("an all-day event with every usual time taken gets three days before at 9:00, not a repeat", () => {
    expect(nextReminder(ALL_DAY_PRESETS, true)).toBe(3 * 1440 - 540);
    expect(nextReminder([360, 900, 2340, 3780], true)).toBe(9540);
  });

  it("repeats the first one only when nothing else is left", () => {
    expect(nextReminder([10, 30, 60, 1440, 5, 0], false)).toBe(10);
    expect(nextReminder([...ALL_DAY_PRESETS, 3780], true)).toBe(900);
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

  it("Arabic writes one and two as a word without a number; after قبل the dual stands in the genitive", () => {
    setLang("ar", "ar-EG");
    expect(describeReminder(1, false)).toBe("قبل دقيقة");
    expect(describeReminder(2, false)).toBe("قبل دقيقتين");
    expect(describeReminder(120, false)).toBe("قبل ساعتين");
    expect(describeReminder(2880, false)).toBe("قبل يومين");
    expect(describeReminder(20160, false)).toBe("قبل أسبوعين");
    expect(describeReminder(60, false)).toBe("قبل ساعة");
    expect(describeReminder(5, false)).toMatch(/^قبل \S+ دقائق$/);
    expect(describeReminder(2340, true)).toMatch(/^قبل يومين، الساعة /);
    expect(describeReminder(900, true)).toMatch(/^قبل يوم، الساعة /);
  });

  it("Arabic: next to the number field the unit does not say two again", () => {
    setLang("ar", "ar-EG");
    expect(unitName("minute", 2)).toBe("دقائق");
    expect(unitName("day", 2)).toBe("أيام");
    expect(unitName("hour", 2)).toBe("ساعات");
    expect(unitName("week", 2)).toBe("أسابيع");
    // one is the plain singular, three and more already come with a number
    expect(unitName("minute", 1)).toBe("دقيقة");
    expect(unitName("minute", 5)).toBe("دقائق");
    expect(unitName("minute", 11)).toBe("دقيقة");
  });

  it("other languages name the unit by the amount as before", () => {
    setLang("en", "en-GB");
    expect([unitName("day", 1), unitName("day", 2)]).toEqual(["day", "days"]);
    setLang("ru");
    expect([unitName("minute", 1), unitName("minute", 2), unitName("minute", 5)]).toEqual(["минута", "минуты", "минут"]);
  });
});
