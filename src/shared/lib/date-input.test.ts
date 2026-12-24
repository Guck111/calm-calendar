// Dates typed by hand into the date fields
import { afterEach, describe, expect, it } from "vitest";
import { setLang } from "@/shared/i18n";
import { displayDate, parseDate } from "./date-input";

const plain = (s: string) => s.replace(/[‎‏؜]/g, "");
const ref = new Date(2026, 11, 10);

afterEach(() => setLang("ru"));

describe("showing a date", () => {
  it("the day and the month have two digits", () => {
    setLang("en", "en-US");
    expect(displayDate("2026-05-09")).toBe("05/09/2026");
  });

  it.each([
    ["en", "en-US", "12/10/2026"],
    ["en", "en-GB", "10/12/2026"],
    ["ru", "ru-RU", "10.12.2026"],
    ["de", "de-DE", "10.12.2026"],
    ["ja", "ja-JP", "2026/12/10"],
    ["ko", "ko-KR", "2026. 12. 10."],
    ["zh", "zh-CN", "2026/12/10"],
    ["fr", "fr-CA", "2026-12-10"],
  ] as const)("%s in %s: %s", (lang, region, shown) => {
    setLang(lang, region);
    expect(displayDate("2026-12-10")).toBe(shown);
  });

  it("in the language's own digits where the region writes them", () => {
    setLang("ar", "ar-EG");
    expect(plain(displayDate("2026-12-10"))).toBe("١٠/١٢/٢٠٢٦");
    setLang("bn", "bn-BD");
    expect(displayDate("2026-12-10")).toMatch(/^[০-৯/]+$/);
  });

  it("an empty value or one that is not a date stays as it is", () => {
    setLang("en", "en-US");
    expect(displayDate("")).toBe("");
    expect(displayDate("2026-02-31")).toBe("2026-02-31");
    expect(displayDate("12026-12-10")).toBe("12026-12-10");
    expect(displayDate("2026-12-10x")).toBe("2026-12-10x");
  });
});

describe("reading a typed date", () => {
  it.each([
    ["12/10/2026", "2026-12-10"],
    ["12.10.2026", "2026-12-10"],
    ["12-10-2026", "2026-12-10"],
    [" 1/5/2027 ", "2027-01-05"],
    ["12/10/26", "2026-12-10"],
    ["12102026", "2026-12-10"],
    ["121026", "2026-12-10"],
    ["3/4", "2026-03-04"],
    ["2027-01-05", "2027-01-05"],
    ["2/29/2028", "2028-02-29"],
  ])("month first in the US: %s", (typed, key) => {
    setLang("en", "en-US");
    expect(parseDate(typed, ref)).toBe(key);
  });

  it.each([
    ["10/12/2026", "2026-12-10"],
    ["10.12.26", "2026-12-10"],
    ["10122026", "2026-12-10"],
    ["3/4", "2026-04-03"],
    ["2027-01-05", "2027-01-05"],
  ])("day first in Britain: %s", (typed, key) => {
    setLang("en", "en-GB");
    expect(parseDate(typed, ref)).toBe(key);
  });

  it("year first where the region writes it so, with its marks for year, month and day", () => {
    setLang("ja", "ja-JP");
    expect(parseDate("2026/12/10", ref)).toBe("2026-12-10");
    expect(parseDate("2026年12月10日", ref)).toBe("2026-12-10");
    expect(parseDate("12/10", ref)).toBe("2026-12-10");
    expect(parseDate("20261210", ref)).toBe("2026-12-10");
  });

  it("in Korean: as the field shows it, with its marks for year, month and day, or without spaces", () => {
    setLang("ko", "ko-KR");
    for (const typed of ["2026. 12. 10.", "2026.12.10", "2026년 12월 10일", "12월 10일", "12. 10."]) {
      expect([typed, parseDate(typed, ref)]).toEqual([typed, "2026-12-10"]);
    }
  });

  it("the language's own digits and the marks around them", () => {
    setLang("ar", "ar-EG");
    expect(parseDate(displayDate("2026-12-10"), ref)).toBe("2026-12-10");
    expect(parseDate("١٠/١٢/٢٠٢٦", ref)).toBe("2026-12-10");
    setLang("bn", "bn-BD");
    expect(parseDate(displayDate("2026-12-10"), ref)).toBe("2026-12-10");
  });

  it.each(["", "1", "12/", "2/30/2026", "13/1/2026", "12/10/2", "12/10/202", "12/10/20266", "1/2/3/4", "Dec 10", "123/1/2026", "12/10/2026x"])(
    "not a date: %j",
    (typed) => {
      setLang("en", "en-US");
      expect(parseDate(typed, ref)).toBeNull();
    },
  );

  it.each(["0/10/2026", "12/0/2026", "012/10/2026", "12/010/2026", "12/10/0999", "12/10/02026", "12026-12-10", "2026-12-100", "2026-13-10"])(
    "not a date, though its parts look like one: %s",
    (typed) => {
      setLang("en", "en-US");
      expect(parseDate(typed, ref)).toBeNull();
    },
  );

  it("the first and the last year with four digits are read", () => {
    setLang("en", "en-US");
    expect(parseDate("12/10/1000", ref)).toBe("1000-12-10");
    expect(parseDate("12/10/9999", ref)).toBe("9999-12-10");
  });

  it.each(["２０２６／１２／１０", "２０２６－１２－１０", "２０２６年１２月１０日", "２０２６１２１０"])("full-width, as a Japanese keyboard types it: %s", (typed) => {
    setLang("ja", "ja-JP");
    expect(parseDate(typed, ref)).toBe("2026-12-10");
  });

  it.each([
    ["en", "en-US", "１・５・２０２７"],
    ["en", "en-US", "１。５。２０２７"],
    ["en", "en-US", "１、５、２０２７"],
    ["en", "en-US", "２０２７ー１ー５"],
    ["ja", "ja-JP", "２０２７・１・５"],
    ["ja", "ja-JP", "２０２７｡１｡５"],
  ] as const)("the marks Japanese input makes of / . , and -: %s in %s, %s", (lang, region, typed) => {
    setLang(lang, region);
    expect(parseDate(typed, ref)).toBe("2027-01-05");
  });

  it.each([
    ["hi", "hi-IN", "१०/१२/२०२६"],
    ["ar", "ar-AE", "١٠/١٢/٢٠٢٦"],
  ] as const)("the language's digits also where the region writes others: %s in %s, %s", (lang, region, typed) => {
    setLang(lang, region);
    expect(parseDate(typed, ref)).toBe("2026-12-10");
  });

  it("a date written from the year is read with spaces around it, whatever order the region has", () => {
    setLang("en", "en-GB");
    expect(parseDate(" 2027-1-5 ", ref)).toBe("2027-01-05");
  });

  it.each(["1", "10", "101", "1012", "10122", "1012202", "101220260"])("digits in a row of another length than a date has: %s", (typed) => {
    for (const region of ["en-GB", "ja-JP"]) {
      setLang("en", region);
      expect(parseDate(typed, ref)).toBeNull();
    }
  });

  it("each region reads back the date it shows", () => {
    const regions = [
      ["en", "en-US"],
      ["en", "en-GB"],
      ["ru", "ru-RU"],
      ["uk", "uk-UA"],
      ["be", "be-BY"],
      ["de", "de-DE"],
      ["es", "es-ES"],
      ["fr", "fr-FR"],
      ["fr", "fr-CA"],
      ["pt", "pt-BR"],
      ["ja", "ja-JP"],
      ["ko", "ko-KR"],
      ["zh", "zh-CN"],
      ["hi", "hi-IN"],
      ["ar", "ar-EG"],
      ["bn", "bn-BD"],
    ] as const;
    for (const [lang, region] of regions) {
      setLang(lang, region);
      for (const key of ["2026-01-05", "2026-12-31", "2028-02-29"]) {
        expect([region, parseDate(displayDate(key), ref)]).toEqual([region, key]);
      }
    }
  });
});
