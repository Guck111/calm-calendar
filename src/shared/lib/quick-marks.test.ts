// A phrase copied from a page may have U+200B, a space of no width, where a word ends, and also inside a word or a time,
// where the page only allows a line to break.
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

// Wednesday, November 4, 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);
const MARK = "\u200b";
const read = (lang: Lang, phrase: string) => parseQuick(phrase, now, [{ id: "work", name: "Work" }], lang);
const at = (h: number, m = 0) => new Date(2026, 10, 5, h, m);

const PHRASES: [Lang, string, Date][] = [
  ["en", "tomorrow 7 pm team dinner", at(19)],
  ["ru", "завтра в 7 вечера ужин с Олей", at(19)],
  ["uk", "завтра о 7 вечора вечеря з Олею", at(19)],
  ["be", "заўтра а 7 вечара вячэра з Оляй", at(19)],
  ["es", "mañana a las 7 de la tarde cena con Ana", at(19)],
  ["fr", "demain à 7h du soir dîner avec Ola", at(19)],
  ["pt", "amanhã às 7 da noite jantar com Ana", at(19)],
  ["de", "morgen um 7 abends Essen mit Ola", at(19)],
  ["ar", "غدا الساعة 7 مساء عشاء مع أحمد", at(19)],
  ["hi", "कल शाम 7 बजे टीम मीटिंग", at(19)],
  ["bn", "কাল সন্ধ্যা 7টায় টিম মিটিং", at(19)],
  ["ja", "明日 午後7時 会議", at(19)],
  ["zh", "明天 晚上7点 开会", at(19)],
  ["ko", "내일 오후 7시 팀 회의", at(19)],
];

describe("quick add: U+200B in a copied phrase", () => {
  it.each(PHRASES)("%s: stands between the words in place of the spaces of «%s»", (lang, phrase, start) => {
    const [marked, plain] = [read(lang, phrase.replaceAll(" ", MARK)), read(lang, phrase)];
    expect(plain.start).toEqual(start);
    expect({ ...marked, title: marked.title.replaceAll(" ", "") }).toEqual({ ...plain, title: plain.title.replaceAll(" ", "") });
  });

  it("two of them are one, in every place", () => {
    const twice = (phrase: string) => read("hi", phrase.replaceAll(" ", MARK + MARK));
    expect(twice("कल शाम 7 बजे टीम मीटिंग")).toMatchObject({ title: "टीम मीटिंग", start: at(19) });
  });

  it("es: the reading with the longer time wins when both leave as much in the title", () => {
    expect(read("es", `trabajo de 9 de la${MARK}mañana a 6 de la tarde mañana`).start).toEqual(read("es", "trabajo de 9 de la mañana a 6 de la tarde mañana").start);
  });

  it("ar: a reading that only leaves a little less in the title does not win", () => {
    expect(read("ar", `عمل من${MARK}الساعة 9 غدا إلى الساعة 18`).start).toEqual(at(9));
  });

  it("ru: a word made of two known ones does not win when it leaves more in the title", () => {
    expect(read("ru", `ужин с 9.30 через 3 дня${MARK}до 11`)).toMatchObject({ title: "Ужин", start: new Date(2026, 10, 7, 9, 30), end: new Date(2026, 10, 7, 11) });
  });

  it("the words of the title get their spaces", () => {
    expect(read("hi", "कल शाम 7 बजे टीम मीटिंग".replaceAll(" ", MARK)).title).toBe("टीम मीटिंग");
    expect(read("en", "tomorrow 7 pm team dinner".replaceAll(" ", MARK)).title).toBe("Team dinner");
    expect(read("ko", "내일 오후 7시 팀 회의".replaceAll(" ", MARK)).title).toBe("팀 회의");
  });

  it.each<[Lang, string, string]>([
    ["en", `tomor${MARK}row 7pm dinner`, "Dinner"],
    ["en", `tomorrow 7pm mar${MARK}keting`, "Marketing"],
    ["en", `tomor${MARK}row 7pm mar${MARK}keting`, "Marketing"],
    ["ja", `明日午後7時会${MARK}議`, "会議"],
    ["pt", `cinem${MARK}a amanhã às 7 da noite`, "Cinema"],
    ["ru", `с${MARK}мена завтра 19:00`, "Смена"],
    ["es", `en${MARK}trenamiento mañana 19:00`, "Entrenamiento"],
    ["ja", `明日 19時 母の${MARK}誕生日`, "母の誕生日"],
    ["ru", `завтра 19:00 марке${MARK}тинг`, "Маркетинг"],
    ["hi", `कल शाम 7 बजे मीटिं${MARK}ग`, "मीटिंग"],
    ["hi", `कल${MARK}शाम 7 बजे टीम${MARK}मीटिंग`, "टीम मीटिंग"],
    ["ja", `明日 午後7時 会${MARK}議`, "会議"],
    ["zh", `明天晚上7点开${MARK}会`, "开会"],
    ["ko", `내일 오후 7시 회${MARK}의`, "회의"],
  ])("%s: «%s» has it inside a word, which stays whole", (lang, phrase, title) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: at(19), allDay: false });
  });

  it.each([`19${MARK}:00`, `19:${MARK}00`, `19:0${MARK}0`, `${MARK}19:00${MARK}`, `7${MARK}pm`, `7${MARK}-${MARK}8pm`])("«%s» is a time as without it", (time) => {
    expect(read("en", `tomorrow ${time} dinner`)).toMatchObject({ title: "Dinner", start: at(19), end: at(20) });
  });

  it.each<[Lang, string, string, Date]>([
    ["hi", `कल शाम 7${MARK}बजे मीटिंग`, "मीटिंग", at(19)],
    ["ru", `завтра${MARK}19:00 релиз${MARK}2.5`, "Релиз 2.5", at(19)],
    ["de", `Freitag 14.${MARK}November 19:00 Party`, "Freitag Party", new Date(2026, 10, 14, 19)],
    ["de", `Party 14.11.${MARK}19 Uhr`, "Party", new Date(2026, 10, 14, 19)],
    ["hi", `कल को रात 7 बजे${MARK}पार्टी`, "पार्टी", at(19)],
    ["ko", `내일반납${MARK}오후7시5분두시간반`, "반납", at(19, 5)],
    ["ru", `работа${MARK}с 7 вечера завтра до 21:00`, "Работа", at(19)],
    ["ru", `кино${MARK}в четверг 19:00`, "Кино", at(19)],
    ["en", `tomorrow,${MARK}dinner 7pm`, "Dinner", at(19)],
  ])("%s: «%s» has it beside a number or a dot", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toMatchObject({ title, start, allDay: false });
  });

  it.each([`tomorrow 7pm dinner${MARK}#work`, `tomorrow${MARK}7pm${MARK}dinner${MARK}#work`, `dinner${MARK}#work${MARK}tomorrow${MARK}7pm`])("«%s» has a calendar", (phrase) => {
    expect(read("en", phrase)).toMatchObject({ title: "Dinner", start: at(19), calendarId: "work" });
  });

  it("en: a day after the name of a place is the day", () => {
    expect(read("en", `lunch${MARK}@Luigi${MARK}tomorrow${MARK}7pm`)).toMatchObject({ title: "Lunch", start: at(19), location: "Luigi" });
    expect(read("en", `today${MARK}dinner #work`)).toMatchObject({ title: "Dinner", allDay: true });
  });

  it("a narrow space a page has is a space, and the title has one space between words", () => {
    expect(read("en", "tomorrow\u20057pm team\u2005dinner")).toMatchObject({ title: "Team dinner", start: at(19) });
    expect(read("en", `party on november 14th${MARK}from 8pm`).title).toBe("Party from");
  });

  it("other marks beside it change nothing", () => {
    expect(read("hi", `कल${MARK}\u200eशाम 7 बजे मीटिंग`)).toMatchObject({ title: "मीटिंग", start: at(19) });
  });

  it("en: a length with it between the words is a length", () => {
    expect(read("en", `tomorrow 7pm gym half an${MARK}hour`)).toMatchObject({ title: "Gym", start: at(19), end: at(19, 30) });
  });

  it("the name of a calendar and of a place stays whole", () => {
    expect(read("en", `tomorrow 7pm dinner @Cafe${MARK}7`)).toMatchObject({ title: "Dinner", location: "Cafe7" });
    expect(read("en", `tomorrow 7pm dinner #Wo${MARK}rk @${MARK}Cof${MARK}fee`)).toMatchObject({ title: "Dinner", start: at(19), calendarId: "work", location: "Coffee" });
  });

  it.each<[Lang, string, string]>([
    ["en", "pay $49.99 for hosting tomorrow", "Pay $49.99 for hosting"],
    ["fr", "payer 49,99 € d'hébergement demain", "Payer 49,99 € d'hébergement"],
    ["en", "1:1 with Sam tomorrow 7pm", "1:1 with Sam"],
  ])("%s: «%s» with it in place of the spaces keeps them in the title", (lang, phrase, title) => {
    const marked = read(lang, phrase.replaceAll(" ", MARK));
    expect(marked).toEqual(read(lang, phrase));
    expect(marked.title).toBe(title);
  });

  it.each<[Lang, string, string]>([
    ["en", `sun${MARK}day roast 7pm`, "Roast"],
    ["de", `Zahnarzt mo${MARK}rgen um 19:00`, "Zahnarzt"],
    ["ru", `в${MARK}стреча завтра в 19:00`, "Встреча"],
    ["en", `tomor${MARK}row 7pm team${MARK}dinner`, "Teamdinner"],
    ["ru", `урок 7 ч${MARK}т 19:00`, "Урок 7"],
  ])("%s: «%s»: a piece of a word is no word", (lang, phrase, title) => {
    expect(read(lang, phrase).title).toBe(title);
    expect(read(lang, phrase).start.getHours()).toBe(19);
  });

  it("the marks that join letters stay", () => {
    expect(read("hi", "कल शाम 7 बजे क्\u200dष").title).toBe("क्\u200dष");
    expect(read("ar", "غدا الساعة 7 مساء نمی\u200cخواهم").title).toBe("نمی\u200cخواهم");
    expect(read("bn", "কাল সন্ধ্যা 7টায় র\u200d্যালি").title).toBe("র\u200d্যালি");
  });
});
