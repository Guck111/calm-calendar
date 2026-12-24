// Time typed by hand into the time fields
import { afterEach, describe, expect, it } from "vitest";
import { setFormat, setLang } from "@/shared/i18n";
import { timeParts } from "./date";
import { displayTime, keyOfMinutes, latinDigits, minutesOfKey, parseTime, pickerColumns, stepTime, withPart } from "./time-input";

const plain = (s: string) => s.replace(/\s/g, " ");
const hm = (h: number, m = 0) => h * 60 + m;

afterEach(() => {
  setLang("ru");
  setFormat({ weekStart: "system", timeFormat: "system" });
});

describe("reading a typed time", () => {
  it.each([
    ["9", hm(9)],
    ["09", hm(9)],
    ["21", hm(21)],
    ["905", hm(9, 5)],
    ["0905", hm(9, 5)],
    ["2105", hm(21, 5)],
    ["9:5", hm(9, 5)],
    ["21:05", hm(21, 5)],
    [" 21.05 ", hm(21, 5)],
    ["21h05", hm(21, 5)],
    ["0:00", 0],
    ["23:59", hm(23, 59)],
  ])("24 hours: %s", (typed, minutes) => {
    expect(parseTime(typed)).toBe(minutes);
  });

  it.each([
    ["9 pm", hm(21)],
    ["9pm", hm(21)],
    ["9p", hm(21)],
    ["9:05 PM", hm(21, 5)],
    ["9:05 p.m.", hm(21, 5)],
    ["12 am", 0],
    ["12:30a", hm(0, 30)],
    ["12 pm", hm(12)],
    ["11:59 PM", hm(23, 59)],
  ])("AM and PM in English: %s", (typed, minutes) => {
    setLang("en", "en-US");
    expect(parseTime(typed)).toBe(minutes);
  });

  it("the language's words for AM and PM and its digits", () => {
    setLang("ja", "ja-JP");
    expect(parseTime("午後9:05")).toBe(hm(21, 5));
    expect(parseTime("午前12:05")).toBe(hm(0, 5));
    setLang("ar", "ar-EG");
    expect(parseTime("٩:٠٥ م")).toBe(hm(21, 5));
    expect(parseTime("٢١٫٠٥")).toBe(hm(21, 5));
    expect(parseTime("٢١:٠٥")).toBe(hm(21, 5));
    setLang("bn", "bn-BD");
    expect(parseTime("২১:০৫")).toBe(hm(21, 5));
  });

  it("AM and PM typed in English are read in every language", () => {
    for (const [l, region] of [["ja", "ja-JP"], ["uk", "uk-UA"], ["ar", "ar-EG"]] as const) {
      for (const [typed, minutes] of [["9:05 am", hm(9, 5)], ["9:05 a", hm(9, 5)], ["9:05 pm", hm(21, 5)], ["9:05 p", hm(21, 5)], ["9:05 p.m.", hm(21, 5)]] as const) {
        setLang("en", "en-GB");
        parseTime("9");
        setLang(l, region);
        expect(parseTime(typed), `${region} ${typed}`).toBe(minutes);
      }
    }
  });

  it("the marks Japanese input makes of . , and - stand between hours and minutes, the one of / does not", () => {
    for (const typed of ["２１。０５", "２１、０５", "２１ー０５"]) expect([typed, parseTime(typed)]).toEqual([typed, hm(21, 5)]);
    for (const typed of ["２１・０５", "21/05"]) expect([typed, parseTime(typed)]).toEqual([typed, null]);
  });

  it.each([
    ["오후 3시 반", 15 * 60 + 30],
    ["오후3시반", 15 * 60 + 30],
    ["9시 반", 9 * 60 + 30],
    ["午後3時半", 15 * 60 + 30],
    ["정오", 12 * 60],
    [" 자정 ", 0],
    ["正午", 12 * 60],
  ])("half past, noon and midnight in words: %s", (typed, minutes) => {
    setLang(typed.includes("午") ? "ja" : "ko");
    expect(parseTime(typed)).toBe(minutes);
  });

  it.each(["반", "오후 반", "3시 반 반"])("half of nothing is no time: %s", (typed) => {
    setLang("ko");
    expect(parseTime(typed)).toBeNull();
  });

  it("full-width digits and marks of a Japanese keyboard", () => {
    setLang("ja", "ja-JP");
    expect(parseTime("１０：３０")).toBe(hm(10, 30));
    expect(parseTime("午後９：０５")).toBe(hm(21, 5));
    expect(parseTime("９：０５ ＰＭ")).toBe(hm(21, 5));
  });

  it.each([
    ["hi", "hi-IN", "२१:०५"],
    ["ar", "ar-AE", "٢١:٠٥"],
    ["bn", "en-US", "২১:০৫"],
    ["ja", "ja-JP", "21時05分"],
    ["ja", "ja-JP", "午後9時5分"],
    ["ko", "ko-KR", "21시 5분"],
    ["ko", "ko-KR", "오후 9시 5분"],
    ["ko", "ko-KR", "오후 9:05"],
    ["zh", "zh-CN", "21时05分"],
    ["zh", "zh-CN", "下午9点5分"],
    ["zh", "zh-TW", "下午9點5分"],
  ] as const)("the language's digits and signs also where the region writes others: %s in %s, %s", (lang, region, typed) => {
    setLang(lang, region);
    expect(parseTime(typed)).toBe(hm(21, 5));
  });

  it("every digit of Arabic, Hindi and Bengali", () => {
    for (const digits of ["٠١٢٣٤٥٦٧٨٩", "०१२३४५६७८९", "০১২৩৪৫৬৭৮৯"]) expect(latinDigits(`a${digits}z`)).toBe("a0123456789z");
  });

  it("the first and the last hour of each half of the day", () => {
    setLang("en", "en-US");
    expect(parseTime("1 am")).toBe(hm(1));
    expect(parseTime("1 pm")).toBe(hm(13));
    expect(parseTime("12:59 pm")).toBe(hm(12, 59));
  });

  it("the time as the field shows it reads back as the same time, in each format", () => {
    for (const [l, region] of [["en", "en-US"], ["en", "en-GB"], ["ru", "ru-RU"], ["ja", "ja-JP"], ["ko", "ko-KR"], ["ar", "ar-EG"], ["zh", "zh-CN"], ["hi", "hi-IN"], ["bn", "bn-BD"], ["fr", "fr-CA"], ["fr", "fr-FR"], ["de", "de-DE"], ["es", "es-MX"], ["pt", "pt-PT"], ["be", "be-BY"], ["uk", "uk-UA"]] as const) {
      setLang(l, region);
      for (const timeFormat of ["system", "12h", "24h"] as const) {
        setFormat({ timeFormat });
        for (const key of ["00:00", "00:30", "09:05", "12:00", "12:45", "21:05", "23:59"]) {
          expect(parseTime(displayTime(key)), `${region} ${timeFormat} ${displayTime(key)}`).toBe(minutesOfKey(key));
        }
      }
    }
  });

  it.each([[""], ["  "], ["abc"], ["24:00"], ["9:60"], ["12345"], ["1:2:3"], ["13 pm"], ["0 am"], ["9 xm"], ["9:05 pmx"], ["pm"], ["00905"], ["009:05"], ["9:005"], ["1:2:3 pm"]])(
    "not a time: %j",
    (typed) => {
      setLang("en", "en-US");
      expect(parseTime(typed)).toBeNull();
    },
  );
});

describe("keys and steps", () => {
  it("minutes and HH:MM both ways, wrapped around midnight", () => {
    expect(minutesOfKey("09:05")).toBe(hm(9, 5));
    expect(minutesOfKey("24:00")).toBeNull();
    expect(minutesOfKey("9:05")).toBeNull();
    expect(minutesOfKey("09:60")).toBeNull();
    expect(minutesOfKey("109:05")).toBeNull();
    expect(minutesOfKey("09:051")).toBeNull();
    expect(keyOfMinutes(hm(9, 5))).toBe("09:05");
    expect(keyOfMinutes(hm(24, 10))).toBe("00:10");
    expect(keyOfMinutes(-5)).toBe("23:55");
  });

  it("a step goes to the next multiple of it, around midnight too", () => {
    expect(stepTime(hm(9, 0), 5, 1)).toBe(hm(9, 5));
    expect(stepTime(hm(9, 2), 5, 1)).toBe(hm(9, 5));
    expect(stepTime(hm(9, 2), 5, -1)).toBe(hm(9, 0));
    expect(stepTime(hm(9, 0), 5, -1)).toBe(hm(8, 55));
    expect(stepTime(hm(23, 55), 5, 1)).toBe(0);
    expect(stepTime(0, 5, -1)).toBe(hm(23, 55));
    expect(stepTime(hm(9, 30), 60, 1)).toBe(hm(10));
  });

  it("the field shows HH:MM in the app's format and leaves anything else as it is", () => {
    setLang("en", "en-US");
    expect(plain(displayTime("21:05"))).toBe("9:05 PM");
    setFormat({ timeFormat: "24h" });
    expect(displayTime("21:05")).toBe("21:05");
    expect(displayTime("")).toBe("");
  });
});

describe("the picker's parts", () => {
  it("in 12 hours an hour keeps its half of the day, AM and PM move the hour across", () => {
    setLang("en", "en-US");
    expect(withPart(hm(21, 5), "hour", 0)).toBe(hm(12, 5));
    expect(withPart(hm(9, 5), "hour", 0)).toBe(hm(0, 5));
    expect(withPart(hm(9, 5), "period", 1)).toBe(hm(21, 5));
    expect(withPart(hm(12, 5), "period", 0)).toBe(hm(0, 5));
    expect(withPart(hm(21, 5), "minute", 40)).toBe(hm(21, 40));
    expect(withPart(hm(12, 5), "hour", 3)).toBe(hm(15, 5));
  });

  it("in 24 hours an hour is the hour", () => {
    setLang("en", "en-GB");
    expect(withPart(hm(9, 5), "hour", 23)).toBe(hm(23, 5));
    expect(pickerColumns(hm(23, 5), 15).map((c) => [c.id, c.selected])).toEqual([["hour", 23], ["minute", 5]]);
    expect(pickerColumns(hm(23, 5), 15)[1].options.map((o) => o.value)).toEqual([0, 5, 15, 30, 45]);
  });

  it("in 12 hours AM is chosen until noon and PM from noon", () => {
    setLang("en", "en-US");
    const period = (minutes: number) => pickerColumns(minutes, 5)[2];
    expect(period(hm(9)).options).toEqual([{ value: 0, label: "AM" }, { value: 1, label: "PM" }]);
    expect([0, hm(11, 59), hm(12), hm(23, 59)].map((m) => period(m).selected)).toEqual([0, 0, 1, 1]);
  });

  it("the parts of a time have no AM or PM in 24 hours", () => {
    setLang("en", "en-GB");
    expect(timeParts(new Date(2026, 0, 1, 21, 5))).toEqual({ hour: "21", minute: "05", period: "", order: ["hour", "minute"] });
  });

  it("the language's digits in the list", () => {
    setLang("ar", "ar-EG");
    const [hour] = pickerColumns(hm(21, 5), 5).filter((c) => c.id === "hour");
    expect(hour.options[9].label).toBe("٩");
  });
});

