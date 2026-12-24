// The dot of an abbreviation («ven.», «5 нояб.», «50 min.») goes with it; the dots of the title stay.
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

// Wednesday, November 4, 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);
const day = (date: string) => new Date(`${date}T00:00`);
const time = (at: string) => new Date(at.replace(" ", "T"));
const read = (lang: Lang, phrase: string) => {
  const { title, start, allDay } = parseQuick(phrase, now, [], lang);
  return { title, start, allDay };
};

type Timed = [lang: Lang, phrase: string, title: string, start: string];

describe("quick add: the dot after a short day, month or unit", () => {
  it.each<Timed>([
    ["fr", "ven. 19h dîner", "Dîner", "2026-11-06 19:00"],
    ["fr", "dîner ven. à 19h.", "Dîner", "2026-11-06 19:00"],
    ["fr", "auj. 19h dîner", "Dîner", "2026-11-04 19:00"],
    ["fr", "ven.19h dîner", "Dîner", "2026-11-06 19:00"],
    ["fr", "ven., 19h dîner", "Dîner", "2026-11-06 19:00"],
    ["fr", "dîner 19h, ven.", "Dîner", "2026-11-06 19:00"],
    ["fr", "5 déc. 10h dentiste", "Dentiste", "2026-12-05 10:00"],
    ["fr", "ven. 19h dîner chez M. Martin.", "Dîner chez M. Martin.", "2026-11-06 19:00"],
    ["es", "el vie. a las 21:00 cena", "Cena", "2026-11-06 21:00"],
    ["es", "cena con Luis Jr. vie. 21:00", "Cena con Luis Jr.", "2026-11-06 21:00"],
    ["pt", "sáb. 20:00 festa", "Festa", "2026-11-07 20:00"],
    ["pt", "ter. 10h dentista", "Dentista", "2026-11-10 10:00"],
    ["de", "Arzt bei Dr. Meier Fr. 10 Uhr", "Arzt bei Dr. Meier", "2026-11-06 10:00"],
    ["en", "Fri. 7pm dinner", "Dinner", "2026-11-06 19:00"],
    ["en", "next Fri., 7pm dinner", "Dinner", "2026-11-06 19:00"],
    ["en", "tomorrow 9am call 30 min. notes", "Call notes", "2026-11-05 09:00"],
    ["ru", "в пт. 19:00 кино", "Кино", "2026-11-06 19:00"],
    ["ru", "5 нояб. 19:00 кино", "Кино", "2026-11-05 19:00"],
    ["uk", "5 лист. 19:00 кіно", "Кіно", "2026-11-05 19:00"],
    ["be", "пт. 19:00 кіно", "Кіно", "2026-11-06 19:00"],
    ["ko", "내일 19시. 회식", "회식", "2026-11-05 19:00"],
  ])("%s: «%s» leaves no dot in the title", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toEqual({ title, start: time(start), allDay: false });
  });

  it.each<Timed>([
    ["fr", "ven. 18 ciné", "Ciné", "2026-11-06 18:00"],
    ["es", "mié. 20 gimnasio", "Gimnasio", "2026-11-04 20:00"],
    ["pt", "seg. 18 cinema", "Cinema", "2026-11-09 18:00"],
    ["en", "Fri. 18 cinema", "Cinema", "2026-11-06 18:00"],
    ["en", "Thurs. 18 cinema", "Cinema", "2026-11-05 18:00"],
    ["ru", "пт. 18 кино", "Кино", "2026-11-06 18:00"],
    ["ru", "5 нояб. 18 кино", "Кино", "2026-11-05 18:00"],
    ["uk", "пт. 18 кіно", "Кіно", "2026-11-06 18:00"],
    ["uk", "5 лист. 18 кіно", "Кіно", "2026-11-05 18:00"],
    ["be", "пт. 18 кіно", "Кіно", "2026-11-06 18:00"],
    ["be", "5 ліст. 18 кіно", "Кіно", "2026-11-05 18:00"],
    ["en", "tomorrow 9 maybe call", "Maybe call", "2026-11-05 09:00"],
    ["ru", "завтра 18 маркетинг", "Маркетинг", "2026-11-05 18:00"],
    ["uk", "завтра 10 листи", "Листи", "2026-11-05 10:00"],
    ["be", "заўтра 10 ліст маме", "Ліст маме", "2026-11-05 10:00"],
  ])("%s: «%s» has an hour after the day", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toEqual({ title, start: time(start), allDay: false });
  });

  it.each<Timed>([
    ["fr", "ven. prochain revue", "Revue", "2026-11-06"],
    ["fr", "mer. prochain revue", "Revue", "2026-11-11"],
    ["es", "mié. que viene revisión", "Revisión", "2026-11-11"],
    ["pt", "qua. que vem revisão", "Revisão", "2026-11-11"],
    ["ru", "5 нояб. 2027 отпуск", "Отпуск", "2027-11-05"],
    ["uk", "5 лист. 2027 відпустка", "Відпустка", "2027-11-05"],
    ["be", "5 ліст. 2027 адпачынак", "Адпачынак", "2027-11-05"],
  ])("%s: «%s» has the year or «next» after the dot", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toEqual({ title, start: day(start), allDay: true });
  });
});

describe("quick add: a dot that ends a sentence or belongs to the title", () => {
  it.each<Timed>([
    ["en", "Dinner tomorrow.", "Dinner", "2026-11-05"],
    ["en", "Dinner tomorrow...", "Dinner", "2026-11-05"],
    ["en", "Dinner today. 5 friends coming", "Dinner 5 friends coming", "2026-11-04"],
    ["en", "Dinner friday. 5 friends coming", "Dinner 5 friends coming", "2026-11-06"],
    ["en", "buy milk etc. tomorrow", "Buy milk etc.", "2026-11-05"],
    ["en", "Read vol. 2 tomorrow", "Read vol. 2", "2026-11-05"],
    ["en", "check today.com", "Check .com", "2026-11-04"],
    ["en", "tomorrow, bread, milk", "Bread, milk", "2026-11-05"],
    ["fr", "dîner jeudi. 5 amis viennent", "Dîner 5 amis viennent", "2026-11-05"],
    ["es", "cena lunes. 5 amigos", "Cena 5 amigos", "2026-11-09"],
    ["es", "comprar pan, leche, etc. mañana", "Comprar pan, leche, etc.", "2026-11-05"],
    ["pt", "jantar sexta. 5 amigos", "Jantar 5 amigos", "2026-11-06"],
    ["pt", "ter paciência amanhã", "Ter paciência", "2026-11-05"],
    ["de", "Sept. planen", "Sept. planen", "2026-11-04"],
    ["ru", "ужин в среду. 5 гостей", "Ужин 5 гостей", "2026-11-04"],
    ["ru", "отпуск 5 ноября. 18 человек", "Отпуск 18 человек", "2026-11-05"],
    ["ru", "отпуск 5 мая. 18 человек", "Отпуск 18 человек", "2027-05-05"],
    ["ru", "отпуск 5 июня. 18 человек", "Отпуск 18 человек", "2027-06-05"],
    ["ru", "отпуск 5 июля. 18 человек", "Отпуск 18 человек", "2027-07-05"],
    ["be", "адпачынак 5 мая. 18 чалавек", "Адпачынак 18 чалавек", "2027-05-05"],
    ["ru", "купить хлеб и т. д. завтра", "Купить хлеб и т. д.", "2026-11-05"],
    ["uk", "вечеря в середу. 5 гостей", "Вечеря 5 гостей", "2026-11-04"],
  ])("%s: «%s» gets no hour and keeps its own dots", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toEqual({ title, start: day(start), allDay: true });
  });

  it.each<Timed>([
    ["en", "Fri. 6 Nov dinner", "Fri. dinner", "2026-11-06"],
    ["en", "Fri 6 Nov dinner", "Fri dinner", "2026-11-06"],
    ["ru", "пт. 6 ноября кино", "Пт. кино", "2026-11-06"],
    ["ru", "пт 6 ноября кино", "Пт кино", "2026-11-06"],
    ["uk", "пт. 6 лист. кіно", "Пт. кіно", "2026-11-06"],
    ["be", "пт. 6 ліст. кіно", "Пт. кіно", "2026-11-06"],
  ])("%s: «%s» has a date after the day, not an hour", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toEqual({ title, start: day(start), allDay: true });
  });

  it("a dot between digits is part of the number", () => {
    expect(read("en", "call at 7.30 tomorrow")).toEqual({ title: "Call", start: time("2026-11-05 07:30"), allDay: false });
    expect(read("en", "pay 10.50 to Anna tomorrow")).toEqual({ title: "Pay 10.50 to Anna", start: day("2026-11-05"), allDay: true });
  });
});
