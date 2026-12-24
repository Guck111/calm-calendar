import { afterEach, describe, expect, it } from "vitest";
import { buildReminders } from "@/model/reminders";
import { countdown } from "@/widget/countdown";
import type { CalendarEvent } from "@/shared/api/types";
import { parseQuick } from "@/shared/lib/quick";
import { formatHour, formatTime, startOfWeek, toDateKey, viewTitle, weekdayLabels } from "@/shared/lib/date";
import { describeRule, parseRecurrence } from "@/shared/lib/rrule";
import { LANGS, dictOf, setLang, t, type Lang } from "./index";
import jaSource from "./ja.ts?raw";
import koSource from "./ko.ts?raw";
import { ru } from "./ru";

const event = (over: Partial<CalendarEvent>): CalendarEvent => ({
  key: "c\u0000e",
  id: "e",
  calendarId: "c", account: "",
  title: "Gym",
  start: new Date(2026, 10, 4, 19, 0),
  end: new Date(2026, 10, 4, 20, 0),
  allDay: false,
  recurring: false,
  ...over,
});

afterEach(() => setLang("ru"));

// Intl puts narrow spaces (U+2009, U+202F) around dashes and before AM: compare with regular ones
const plain = (s: string) => s.replace(/[\u2009\u202f]/g, " ");

describe("dictionaries", () => {
  it("the Store package names every language of the app and no other, in the same order", () => {
    const [storeManifest] = Object.values(import.meta.glob<string>("/src-tauri/msix/AppxManifest.xml", { query: "?raw", import: "default", eager: true }));
    const inPackage = [...storeManifest.matchAll(/<Resource Language="([a-z]+)-[a-z]+"/g)].map((m) => m[1]);
    expect(inPackage).toEqual(LANGS);
  });

  // identical keys at any depth: English can't silently fall behind Russian
  const keys = (o: object, prefix = ""): string[] =>
    Object.entries(o).flatMap(([k, v]) =>
      v && typeof v === "object" ? keys(v, `${prefix}${k}.`) : [`${prefix}${k}:${typeof v}`],
    );

  it.each(LANGS)("%s has the same keys and value kinds as Russian", (l) => {
    expect(keys(dictOf(l)).sort()).toEqual(keys(ru).sort());
  });
  it.each(LANGS)("%s keeps the name Calm untranslated, like a brand", (l) => {
    expect(dictOf(l).settings.styles.calm).toBe("Calm");
  });
  it.each(LANGS)("%s tells in Settings that the statistics send the style, palette, theme, quiet sounds and widget view", (l) => {
    const { settings: s, welcome } = dictOf(l);
    const sent = s.usageStatsText.toLowerCase();
    for (const part of [s.style, s.palette, s.theme, s.uiSounds, welcome.widget]) expect(sent).toContain(part.toLowerCase());
  });
  it.each(LANGS)("%s tells in Settings that the statistics send how the tasks are used", (l) => {
    const { settings: s, tasks } = dictOf(l);
    expect(s.usageStatsText.toLowerCase()).toContain(tasks.title.toLowerCase());
  });
  it.each([
    ["en", "subtask"],
    ["ru", "подзадача"],
    ["uk", "підзавдання"],
    ["be", "падзадача"],
    ["de", "unteraufgabe"],
    ["es", "subtarea"],
    ["fr", "sous-tâche"],
    ["pt", "subtarefa"],
    ["ar", "مهمة فرعية"],
    ["hi", "सबटास्क"],
    ["bn", "সাবটাস্ক"],
    ["ja", "サブタスク"],
    ["ko", "하위 할 일"],
    ["zh", "子任务"],
  ] as const)("%s tells in Settings that the statistics send whether a new task is a subtask and what the side panel shows", (l, subtask) => {
    const { settings: s, toolbar } = dictOf(l);
    const sent = s.usageStatsText.toLowerCase();
    expect(sent).toContain(subtask);
    expect(sent).toContain(toolbar.sidebar.toLowerCase());
  });
  it.each([
    ["en", "a changed series"],
    ["ru", "изменённую серию"],
    ["uk", "змінену серію"],
    ["be", "змененую серыю"],
    ["de", "geänderte serie"],
    ["es", "serie cambiada"],
    ["fr", "série modifiée"],
    ["pt", "série alterada"],
    ["ar", "سلسلة متغيّرة"],
    ["hi", "बदली हुई शृंखला"],
    ["bn", "বদলানো সিরিজ"],
    ["ja", "変更された繰り返し"],
    ["ko", "변경된 반복 일정"],
    ["zh", "已更改的重复活动"],
  ] as const)("%s tells in Settings that the statistics send how a pending deletion met a changed series", (l, changedSeries) => {
    expect(dictOf(l).settings.usageStatsText.toLowerCase()).toContain(changedSeries);
  });
  it.each([
    ["en", "this day or an earlier one"],
    ["ru", "с этого или более раннего дня"],
    ["uk", "з цього або ранішого дня"],
    ["be", "з гэтага або больш ранняга дня"],
    ["de", "ab diesem oder einem früheren Tag"],
    ["es", "desde este día o uno anterior"],
    ["fr", "à partir de ce jour ou d’un jour antérieur"],
    ["pt", "a partir deste dia ou de um dia anterior"],
    ["ar", "بدءًا من هذا اليوم أو يوم سابق"],
    ["hi", "इसी दिन या किसी पहले के दिन से"],
    ["bn", "এই দিন বা আগের কোনো দিন থেকে"],
    ["ja", "この日またはそれより前の日から"],
    ["ko", "이날 또는 그 이전 날짜부터"],
    ["zh", "从这一天或更早的一天起"],
  ] as const)("%s does not claim an earlier day when the series was changed from the deleted day itself", (l, fromDay) => {
    const { deleteDroppedBySplit, occurrenceDeleteDroppedBySplit } = dictOf(l).errors;
    for (const text of [deleteDroppedBySplit("Yoga"), occurrenceDeleteDroppedBySplit("Yoga")]) expect(text).toContain(fromDay);
  });
  it.each(LANGS)("%s names the account of a copy whose series changed without saying twice that it was not deleted", (l) => {
    const { copySeriesChanged, deleteCopyFailed, occurrenceDeleteDroppedBySplit } = dictOf(l).errors;
    const cut = occurrenceDeleteDroppedBySplit("Yoga");
    const text = copySeriesChanged("work@x", cut);
    expect(text).toContain("work@x");
    expect(text).toContain(cut);
    expect(text.length).toBeLessThan(deleteCopyFailed("work@x", cut).length);
  });
  it.each(LANGS)("%s names every account whose copy kept the old Do not disturb mark, and the error", (l) => {
    const text = dictOf(l).errors.markNotCopied(["a@x", "b@x"], "Offline", 2);
    expect(text).toContain("a@x, b@x");
    expect(text).toContain("Offline");
  });
  it.each(LANGS)("%s puts a space between the colon and the accounts whose calendars did not load; a full-width colon has its own", (l) => {
    expect(dictOf(l).errors.accountsFailed("a@x")).toMatch(/(: |：)a@x$/);
  });
});

describe("the count of tasks in the compact widget", () => {
  it.each([
    ["ru", [1, 2, 5, 11, 21, 22, 25], ["1 задача", "2 задачи", "5 задач", "11 задач", "21 задача", "22 задачи", "25 задач"]],
    ["uk", [1, 2, 5, 12, 21], ["1 завдання", "2 завдання", "5 завдань", "12 завдань", "21 завдання"]],
    ["be", [1, 3, 5, 14, 21], ["1 задача", "3 задачы", "5 задач", "14 задач", "21 задача"]],
    ["en", [1, 2], ["1 task", "2 tasks"]],
    ["fr", [1, 2], ["1 tâche", "2 tâches"]],
    ["ar", [1, 2, 3, 11, 100], ["مهمة واحدة", "مهمتان", "3 مهام", "11 مهمة", "100 مهمة"]],
  ] as const)("%s puts the noun in the right form", (l, counts, forms) => {
    counts.forEach((n, i) => expect(dictOf(l).widget.tasksToday(n)).toContain(forms[i]));
  });

  it.each(LANGS)("%s writes the number", (l) => {
    expect(dictOf(l).widget.tasksToday(7)).toContain("7");
  });
});

describe("a Do not disturb mark that did not reach a copy", () => {
  it.each(LANGS.filter((l) => l !== "ja" && l !== "ko" && l !== "zh"))("%s speaks of several copies differently from one, also in one account", (l) => {
    const { markNotCopied } = dictOf(l).errors;
    expect(markNotCopied(["a@x"], "Offline", 2)).not.toBe(markNotCopied(["a@x"], "Offline", 1));
  });

  it("speaks of one copy or of several", () => {
    expect(ru.errors.markNotCopied(["a@x"], "Нет сети", 1)).toBe(
      "Событие сохранено, но копия в a@x осталась с прежней отметкой «Напоминать даже в режиме „Не беспокоить“»: Нет сети",
    );
    expect(ru.errors.markNotCopied(["a@x"], "Нет сети", 2)).toBe(
      "Событие сохранено, но копии в a@x остались с прежней отметкой «Напоминать даже в режиме „Не беспокоить“»: Нет сети",
    );
    expect(ru.errors.markNotCopied(["a@x", "b@x"], "Нет сети", 2)).toBe(
      "Событие сохранено, но копии в a@x, b@x остались с прежней отметкой «Напоминать даже в режиме „Не беспокоить“»: Нет сети",
    );
    setLang("en");
    expect(t.errors.markNotCopied(["a@x", "b@x"], "Offline", 2)).toBe(
      "The event is saved, but its copies in a@x, b@x kept the old “Remind even in Do not disturb” setting: Offline",
    );
  });
});

describe("English, US region", () => {
  it("starts the week on Sunday", () => {
    setLang("en", "en-US");
    expect(toDateKey(startOfWeek(new Date(2026, 10, 4)))).toBe("2026-11-01");
    expect(weekdayLabels("narrow")).toEqual(["S", "M", "T", "W", "T", "F", "S"]);
  });

  it("formats week titles, times and hours", () => {
    setLang("en", "en-US");
    expect(plain(viewTitle("week", new Date(2026, 10, 4)))).toBe("November 1 – 7, 2026");
    expect(plain(formatTime(new Date(2026, 0, 1, 9, 5)))).toBe("9:05 AM");
    expect(plain(formatHour(15))).toBe("3 PM");
  });

  it("writes the widget countdown and reminders in English", () => {
    setLang("en", "en-US");
    const now = new Date(2026, 10, 4, 18, 35);
    expect(countdown([event({})], now)).toMatchObject({ title: "Gym", text: "in 25 min" });
    const later = event({ start: new Date(2026, 10, 4, 20, 5), end: new Date(2026, 10, 4, 21, 0), reminders: [90] });
    const [r] = buildReminders([later], [], now);
    expect(plain(r.body)).toBe("In 1 h 30 min · 8:05–9:00 PM");
    expect(r.privateTitle).toBe("Event");
  });
});

describe("the short example of quick add in the side panel", () => {
  // Wednesday 11 November 2026, 9:50
  const now = new Date(2026, 10, 11, 9, 50);
  const READ: Record<Lang, [day: number, hour: number, title: string]> = {
    en: [13, 19, "Dinner"],
    ru: [13, 19, "Кино"],
    uk: [13, 19, "Кіно"],
    be: [13, 19, "Кіно"],
    es: [13, 21, "Cena"],
    fr: [16, 19, "Dîner"],
    pt: [13, 19, "Jantar"],
    de: [13, 19, "Kino"],
    ja: [12, 19, "英会話"],
    ko: [12, 19, "회식"],
    zh: [12, 19, "晚饭"],
    hi: [12, 19, "चाय"],
    ar: [12, 19, "عشاء"],
    bn: [12, 19, "জিম"],
  };

  it.each(LANGS)("%s: quick add reads its day, time and title", (l) => {
    setLang(l);
    const { start, end, allDay, title } = parseQuick(t.quick.sideExample, now);
    const [day, hour, name] = READ[l];
    expect({ start, end, allDay, title }).toEqual({
      start: new Date(2026, 10, day, hour),
      end: new Date(2026, 10, day, hour + 1),
      allDay: false,
      title: name,
    });
    expect(t.quick.sidePlaceholder(t.quick.sideExample)).toContain(t.quick.sideExample);
  });
});

describe("quick add with a Sunday-first region", () => {
  it("still finds the right weekday", () => {
    setLang("en", "en-US");
    const wednesday = new Date(2026, 10, 4, 18, 0);
    expect(parseQuick("fri gym", wednesday).start).toEqual(new Date(2026, 10, 6));
    expect(parseQuick("sun brunch", wednesday).start).toEqual(new Date(2026, 10, 8));
    expect(parseQuick("в пятницу ужин", wednesday, [], "ru").start).toEqual(new Date(2026, 10, 6));
  });
});

describe("Korean", () => {
  it("starts the week on Sunday and writes 12 hours with the part of the day first, as the region does", () => {
    setLang("ko", "ko-KR");
    expect(toDateKey(startOfWeek(new Date(2026, 10, 4)))).toBe("2026-11-01");
    expect(weekdayLabels()).toEqual(["일", "월", "화", "수", "목", "금", "토"]);
    expect(plain(formatTime(new Date(2026, 0, 1, 21, 5)))).toBe("오후 9:05");
    expect(plain(formatHour(15))).toBe("오후 3시");
    expect(plain(viewTitle("week", new Date(2026, 10, 4)))).toBe("2026년 11월 1일~7일");
  });

  it("describes a repeat with the weekdays as one word", () => {
    setLang("ko", "ko-KR");
    const rule = (body: string, start = new Date(2026, 10, 4)) => describeRule(parseRecurrence([`RRULE:${body}`], start).rule, start);
    expect(rule("FREQ=WEEKLY;BYDAY=WE")).toBe("매주 수요일");
    expect(rule("FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=10")).toBe("2주마다 월·수요일 10회");
    expect(rule("FREQ=WEEKLY;BYDAY=MO,WE,FR")).toBe("매주 월·수·금요일");
    expect(rule("FREQ=MONTHLY;BYDAY=1WE")).toBe("매월 첫 번째 수요일");
    expect(rule("FREQ=MONTHLY;BYDAY=-1WE", new Date(2026, 10, 25))).toBe("매월 마지막 수요일");
    expect(rule("FREQ=MONTHLY;INTERVAL=3")).toBe("3개월마다 4일");
    expect(rule("FREQ=YEARLY;UNTIL=20281231")).toBe("매년 11월 4일 2028년 12월 31일까지");
  });

  it("puts no particle that depends on the last sound after a name or a number", () => {
    const glued = /\}(?:이|가|을|를|은|는|과|와|로|으로|이나|나|라고|이라고)(?![가-힣])|\}’(?:이|가|을|를|은|는|과|와|로|으로)(?![가-힣])/;
    expect(koSource.split("\n").filter((line) => glued.test(line))).toEqual([]);
  });
});

describe("English, British region", () => {
  it("keeps Monday and 24-hour time", () => {
    setLang("en", "en-GB");
    expect(toDateKey(startOfWeek(new Date(2026, 10, 4)))).toBe("2026-11-02");
    expect(formatTime(new Date(2026, 0, 1, 9, 5))).toBe("09:05");
    expect(formatHour(15)).toBe("15:00");
    expect(t.common.today).toBe("Today");
  });
});

describe("Russian", () => {
  it("is the default in tests and keeps Monday", () => {
    expect(t.common.today).toBe("Сегодня");
    expect(weekdayLabels()).toEqual(["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"]);
    expect(plain(viewTitle("week", new Date(2026, 10, 30)))).toBe("30 ноября – 6 декабря 2026");
  });
});

describe("wording", () => {
  it("ja keeps a space between a Latin word and Japanese text, in plain texts and in templates", () => {
    const glued = /[A-Za-z][぀-ヿ一-鿿]|[぀-ヿ一-鿿][A-Za-z]/;
    const lines = jaSource
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .map((line) => line.replace(/\\[nt]/g, " ").trim());
    expect(lines.filter((line) => glued.test(line))).toEqual([]);
  });

  it("ar lists what the Telegram channel posts without the article", () => {
    expect(dictOf("ar").settings.telegramText).toBe("إصدارات جديدة ونصائح قصيرة. يمكنك مراسلتنا هناك أيضًا.");
  });

  it.each([
    ["hi", "सुझाव"],
    ["bn", "পরামর্শ"],
  ] as const)("%s does not call the tips of the Telegram channel by its word for a suggestion", (l, suggestion) => {
    expect(dictOf(l).settings.feedbackKinds.idea).toBe(suggestion);
    expect(dictOf(l).settings.telegramText).not.toContain(suggestion);
  });
});
