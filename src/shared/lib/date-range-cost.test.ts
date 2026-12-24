// A week draws the times of every event anew at each redraw, so a range of times costs no more than its two ends:
// one text each, and no formatter made for it but the one that names the time zone of the computer.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LANGS, setFormat, setLang, type Lang } from "@/shared/i18n";
import { formatClock, formatTime, formatTimeRange, isSameDay } from "./date";

const Real = Intl.DateTimeFormat;
const count = { made: 0, texts: 0 };

class Counted extends Real {
  constructor(locales?: string | string[], options?: Intl.DateTimeFormatOptions) {
    super(locales, options);
    count.made++;
    const { format } = this;
    Object.defineProperty(this, "format", {
      value: (date?: Date | number) => {
        count.texts++;
        return format(date);
      },
    });
  }
  override formatToParts(date?: Date | number) {
    count.texts++;
    return super.formatToParts(date);
  }
}

beforeAll(() => {
  // the app also calls it without `new`
  vi.stubGlobal("Intl", Object.create(Intl, {
    DateTimeFormat: { value: new Proxy(Counted, { apply: (_, __, args) => new Counted(...(args as [])) }) },
  }));
});
afterAll(() => {
  vi.unstubAllGlobals();
});
afterEach(() => {
  setFormat({ timeFormat: "system" });
  setLang("ru");
});

const at = (h: number, m = 0, day = 4) => new Date(2026, 10, day, h, m);

describe("a range of times is cheap to write", () => {
  it.each([
    ["24 hours of the region", "ru", "ru-RU", "system"],
    ["12 hours of the region", "en", "en-US", "system"],
    ["AM or PM before the hour", "ko", "ko-KR", "system"],
    ["chosen 24 hours", "en", "en-US", "24h"],
    ["chosen 12 hours", "ja", "ja-JP", "12h"],
    ["dates of our own", "be", "be-BY", "system"],
  ] as const)("%s: one text for each end", (_, lang, region, timeFormat) => {
    setLang(lang, region);
    setFormat({ timeFormat });
    // the formatter of the language is made once and kept
    formatTimeRange(at(9), at(10));
    count.made = count.texts = 0;
    formatTimeRange(at(14, 30), at(15, 30));
    formatTimeRange(at(11), at(12, 30));
    formatTimeRange(at(14, 30), at(15, 30, 5));
    expect(count).toEqual({ made: 6, texts: 6 });
  });
});

describe("the clock of the region follows the language", () => {
  it("12 and 24 hours change with every change of the region", () => {
    const times = (["en-US", "en-GB", "en-US"] as const).map((region) => {
      setLang("en", region);
      return formatTime(at(14, 30)).replace(/\s/g, " ");
    });
    expect(times).toEqual(["2:30 PM", "14:30", "2:30 PM"]);
  });
});

describe("a range is made of the two times as the app writes them", () => {
  const REGIONS: [Lang, string | undefined][] = [...LANGS.map((lang): [Lang, undefined] => [lang, undefined]), ["en", "en-GB"], ["en", "en-US"], ["zh", "zh-TW"], ["es", "es-MX"], ["pt", "pt-PT"], ["fr", "fr-CA"]];
  const ENDS = [0, 4, 9, 11, 12, 13, 18, 23].map((h) => at(h, 5));

  it.each(REGIONS)("in %s (%s), hours of all parts of the day, in 12 and 24 hours", (lang, region) => {
    setLang(lang, region);
    for (const timeFormat of ["12h", "24h", "system"] as const) {
      setFormat({ timeFormat });
      for (const start of ENDS) {
        for (const end of [...ENDS, at(start.getHours(), 45, 5)]) {
          const [from, to] = [formatClock(start), formatClock(end)];
          const [first, last] = [formatTime(start), formatTime(end)];
          const shared = from.period !== "" && from.period === to.period && isSameDay(start, end);
          const once = first.startsWith(from.period) ? `${first}–${to.time}` : `${from.time}–${last}`;
          expect(formatTimeRange(start, end)).toBe(shared ? once : `${first}–${last}`);
        }
      }
    }
  });
});
