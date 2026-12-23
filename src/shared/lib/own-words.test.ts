// Belarusian words WebView2 has not: it would take them from the language of Windows. Node has the CLDR ones to compare with
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLang } from "@/shared/i18n";
import { freeTimes } from "./free";
import { HOLIDAY_REGIONS, regionName, sortedRegions } from "./holidays";
import { describeReminder, unitName } from "./reminder-options";
import { describeRule, type Rule } from "./rrule";

const withoutBelarusian = <T extends (locale?: string | string[], options?: never) => unknown>(Real: T) =>
  function (tag: string | string[], options: never) {
    return Reflect.construct(Real, [[tag].flat().map((l) => (l.startsWith("be") ? "en-US" : l)), options]);
  };

const REAL = { NumberFormat: Intl.NumberFormat, ListFormat: Intl.ListFormat, DisplayNames: Intl.DisplayNames };
const cldrRegions = new Intl.DisplayNames(["be-BY"], { type: "region" });
const cldrUnit = (unit: string, n: number) => new Intl.NumberFormat("be-BY", { style: "unit", unit, unitDisplay: "long" }).format(n);
const AMOUNTS = [0, 1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 111, 112];
const expectedUnits = ["minute", "hour", "week"].map((unit) => AMOUNTS.map((n) => cldrUnit(unit, n).replace(/^\d+\s/, "")));

beforeEach(() => {
  for (const name of ["NumberFormat", "ListFormat", "DisplayNames"] as const)
    vi.spyOn(Intl, name).mockImplementation(withoutBelarusian(REAL[name] as never) as never);
  setLang("be", "be-BY");
});
afterEach(() => {
  vi.restoreAllMocks();
  setLang("ru");
});

describe("Belarusian words in a window that has none", () => {
  it("the units of a reminder agree with the number, as in CLDR", () => {
    expect((["minute", "hour", "week"] as const).map((unit) => AMOUNTS.map((n) => unitName(unit, n)))).toEqual(expectedUnits);
    expect(AMOUNTS.map((n) => unitName("day", n))).toEqual([
      "дзён", "дзень", "дні", "дні", "дзён", "дзён", "дзён", "дзён", "дзень", "дні", "дзён", "дзён", "дзён",
    ]);
  });

  it("a reminder", () => {
    expect([5, 30, 60, 120, 1440, 20160].map((m) => describeReminder(m, false))).toEqual([
      "5 хвілін да пачатку", "30 хвілін да пачатку", "1 гадзіна да пачатку", "2 гадзіны да пачатку", "1 дзень да пачатку", "2 тыдні да пачатку",
    ]);
    expect(describeReminder(900, true)).toBe("1 дзень да пачатку, а 09:00");
  });

  it("the days of a repeat and the free hours are joined in Belarusian", () => {
    const weekly = (days: Rule["days"]) =>
      describeRule({ freq: "WEEKLY", interval: 1, days, end: { kind: "never" } }, new Date(2026, 10, 9));
    expect(weekly(["MO"])).toBe("Кожны тыдзень, па пн");
    expect(weekly(["MO", "WE"])).toBe("Кожны тыдзень, па пн і ср");
    expect(weekly(["MO", "WE", "FR"])).toBe("Кожны тыдзень, па пн, ср і пт");
    const slot = (h: number) => ({ start: new Date(2026, 10, 9, h), end: new Date(2026, 10, 9, h + 1) });
    expect(freeTimes([slot(9), slot(15)])).toBe("09:00–10:00 і 15:00–16:00");
  });

  it("the countries of the holidays are named as in CLDR and stand in the order of the alphabet", () => {
    const codes = Object.keys(HOLIDAY_REGIONS);
    const names = codes.map((code) => cldrRegions.of(code) as string);
    expect(codes.map(regionName)).toEqual(names);
    expect(sortedRegions().map((r) => r.name)).toEqual([...names].sort(new Intl.Collator("be-BY").compare));
    expect(regionName("x")).toBe("x");
  });
});

describe("the other languages", () => {
  it("take these words from the system as before", () => {
    setLang("en", "en-GB");
    expect([unitName("minute", 5), regionName("PL"), describeReminder(30, false)]).toEqual(["minutes", "Poland", "30 minutes before"]);
  });
});
