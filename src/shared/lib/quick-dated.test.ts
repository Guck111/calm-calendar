// "Friday 13 at 8": a weekday with its day of the month before an hour. And a day of the month with its own word, «dia 9 às 14h»
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

/** Wednesday, November 4, 2026 */
const now = new Date(2026, 10, 4, 10);
const read = (lang: Lang, phrase: string) => parseQuick(phrase, now, [], lang);
const at = (day: number, h: number, m = 0, month = 11) => new Date(2026, month - 1, day, h, m);

describe("quick add: a weekday with its day of the month", () => {
  it.each<[Lang, string, string, Date]>([
    ["en", "Friday 13 at 8 dinner", "Dinner", at(13, 8)],
    ["en", "dinner Fri. 13 at 8pm", "Dinner", at(13, 20)],
    ["en", "dinner on Friday the 13th at 7:30", "Dinner", at(13, 7, 30)],
    ["en", "Friday 13 at 8 in the evening dinner", "Dinner", at(13, 20)],
    ["en", "Friday, 13 at 8 dinner", "Dinner", at(13, 8)],
    ["en", "Friday 4 at 8 dinner", "Dinner", at(4, 8, 0, 12)],
    ["de", "Freitag 13 um 20 Uhr Essen", "Essen", at(13, 20)],
    ["de", "Essen am Freitag, 13. um 20 Uhr", "Essen", at(13, 20)],
    ["de", "diesen Freitag 13 um 20 Uhr Essen", "Essen", at(13, 20)],
    ["de", "kommenden Freitag 13 um 20 Uhr Essen", "Essen", at(13, 20)],
    ["es", "este viernes 13 a las 20 cena", "Cena", at(13, 20)],
    ["de", "nächsten Freitag 13 um 20 Uhr Essen", "Essen", at(13, 20)],
    ["de", "Essen am nächsten Freitag 13 um 20 Uhr", "Essen", at(13, 20)],
    ["es", "el próximo viernes 13 a las 20 cena", "Cena", at(13, 20)],
    ["es", "próximo viernes 13 a las 20 cena", "Cena", at(13, 20)],
    ["es", "cena viernes 13 a las 20", "Cena", at(13, 20)],
    ["es", "el martes 10 a las 7 de la tarde dentista", "Dentista", at(10, 19)],
    ["ru", "в пятницу 13 в 20:00 ужин", "Ужин", at(13, 20)],
    ["ru", "ужин в пятницу 13 в 8 часов вечера", "Ужин", at(13, 20)],
    ["uk", "вечеря у п'ятницю 13 о 20:00", "Вечеря", at(13, 20)],
    ["be", "вячэра у пятніцу 13 а 20:00", "Вячэра", at(13, 20)],
  ])("%s: «%s»", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toMatchObject({ title, start, allDay: false });
  });

  it.each<[Lang, string, string, Date]>([
    ["pt", "reunião dia 9 às 14h", "Reunião", at(9, 14)],
    ["pt", "reunião dia 9 as 14", "Reunião", at(9, 14)],
    ["pt", "reunião dia 9 a 14h", "Reunião", at(9, 14)],
    ["pt", "consulta dia 9 à 1 da tarde", "Consulta", at(9, 13)],
    ["pt", "consulta dia 9 à 1.30 da tarde", "Consulta", at(9, 13, 30)],
    ["pt", "reunião dia 9 a 14 horas", "Reunião", at(9, 14)],
    ["pt", "reunião dia 9 à 14:30", "Reunião", at(9, 14, 30)],
    ["pt", "próxima sexta dia 13 às 14h reunião", "Reunião", at(13, 14)],
    ["pt", "reunião na próxima sexta dia 13 às 14h", "Reunião", at(13, 14)],
    ["pt", "reunião nesta sexta dia 13 às 14h", "Reunião", at(13, 14)],
    ["fr", "réunion ce vendredi le 13 à 14h", "Réunion", at(13, 14)],
    ["es", "reunión el 31 a las 14", "Reunión", at(31, 14, 0, 12)],
    ["pt", "reunião no dia 2 às 14h", "Reunião", at(2, 14, 0, 12)],
    ["fr", "école le 9 à 12h", "École", at(9, 12)],
    ["es", "reunión el 9 a las 14", "Reunión", at(9, 14)],
    ["es", "reunión día 9 a las 14", "Reunión", at(9, 14)],
    ["pt", "reunião sexta dia 13 às 14h", "Reunião", at(13, 14)],
    ["pt", "reunião na sexta-feira, dia 13 às 14h", "Reunião", at(13, 14)],
    ["fr", "réunion vendredi le 13 à 14h", "Réunion", at(13, 14)],
    ["es", "reunión el viernes día 13 a las 14", "Reunión", at(13, 14)],
  ])("%s: «%s» has a word of a date", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toMatchObject({ title, start, allDay: false });
  });
});

it("quick add: a place after the date is taken once", () => {
  expect(read("en", "Friday 13 at 8 dinner @Office")).toMatchObject({ title: "Dinner", start: at(13, 8), location: "Office" });
});

it("quick add: a dated hour that begins this minute is still ahead", () => {
  expect(read("en", "Wednesday 4 at 10 dinner")).toMatchObject({ title: "Dinner", start: at(4, 10), allDay: false });
});

it.each<[Lang, (weekday: number) => string, string]>([
  ["en", (weekday) => ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][weekday], "at"],
  ["ru", (weekday) => ["воскресенье", "понедельник", "вторник", "среда", "четверг", "пятница", "суббота"][weekday], "в"],
])("quick add in %s: a weekday with its day in every month", (lang, weekday, word) => {
  for (let month = 0; month < 12; month++) {
    const day = new Date(2026, month, 20, 8);
    expect(parseQuick(`${weekday(day.getDay())} 20 ${word} 8:00`, new Date(2026, month, 2), [], lang).start).toEqual(day);
  }
});

describe("quick add: \"next Friday 13\" said on Friday the 13th", () => {
  it("is not today, and with no other such Friday soon it is read as before", () => {
    const friday = new Date(2026, 10, 13, 10);
    expect(parseQuick("next Friday 13 at 20 dinner", friday, [], "en").start).toEqual(at(20, 13));
    expect(parseQuick("Friday 13 at 20 dinner", friday, [], "en").start).toEqual(at(13, 20));
  });

  it.each<[Lang, string]>([
    ["en", "next Friday 13 at 20 dinner"],
    ["de", "nächsten Freitag 13 um 20 Uhr Essen"],
    ["es", "próximo viernes 13 a las 20 cena"],
    ["pt", "próxima sexta dia 13 às 20h jantar"],
  ])("is the one a month later, when there is such, in %s: «%s»", (lang, phrase) => {
    const friday = new Date(2026, 1, 13, 10);
    expect(parseQuick(phrase, friday, [], lang).start).toEqual(at(13, 20, 0, 3));
  });
});

it("quick add: a calendar between the weekday and its date is kept", () => {
  const calendars = [{ id: "work", name: "Work" }];
  expect(parseQuick("Friday #work 13 at 8 dinner", now, calendars, "en")).toMatchObject({ title: "Dinner", start: at(13, 8), calendarId: "work" });
});

describe("quick add: a number after a weekday that may be something else is read as before", () => {
  it.each<[Lang, string, Date, Date]>([
    // in French and Portuguese it may be a range
    ["pt", "reunião sexta 13 às 18h", at(6, 13), at(6, 18)],
    ["fr", "dentiste mardi 10 à 15h", at(10, 10), at(10, 15)],
    ["pt", "reunião sexta dia 14 às 18h", at(6, 14), at(6, 18)],
    ["pt", "reunião quarta dia 13 às 18h", at(4, 13), at(4, 18)],
    // the word of a date belongs to another one
    ["pt", "academia todo dia 9 às 18h", at(5, 9), at(5, 18)],
    // from the 9th to the 14th
    ["pt", "férias dia 9 a 14", at(5, 9), at(5, 14)],
    ["pt", "férias dia 9 a 14 hotel em Lisboa", at(5, 9), at(5, 14)],
    ["pt", "academia todo o dia 9 às 18h", at(5, 9), at(5, 18)],
    ["pt", "academia cada dia 9 às 18h", at(5, 9), at(5, 18)],
    ["fr", "rappelle-le 9 à 12h", at(5, 9), at(5, 12)],
    ["es", "curso último día 9 a las 18", at(4, 18), at(4, 19)],
    // the weekday does not fall on that day soon
    ["en", "Friday 14 at Anna's", at(6, 14), at(6, 15)],
    ["en", "Friday 14 at 8 dinner", at(6, 14), at(6, 15)],
    ["en", "Friday 25 at 8 dinner", at(6, 8), at(6, 9)],
    // no such hour: it is a name, or a mistake
    ["en", "Friday 13 at 30 Rock", at(6, 13), at(6, 14)],
    ["de", "Freitag 13 um 24 Uhr Essen", at(6, 13), at(6, 14)],
    // already past
    ["en", "Wednesday 4 at 8 dinner", at(4, 4), at(4, 5)],
    // the number is not beside an hour
    ["en", "run Saturday 14 at 10 km", at(7, 14), at(7, 15)],
    ["en", "run Saturday 14 at 10.50 km", at(7, 10, 50), at(7, 11, 50)],
    ["en", "sale Friday 13 at 20% off", at(6, 20), at(6, 21)],
    ["en", "fri 13 cinema", at(6, 13), at(6, 14)],
    ["en", "fri 13 dinner at 5 Elm Street", at(6, 13), at(6, 14)],
    // a second day
    ["en", "call Friday 13 at 8, party Saturday", at(6, 8), at(6, 9)],
    ["pt", "reunião sexta dia 13 às 14h e dia 20 às 15h", at(6, 13), at(6, 14)],
    // a number nobody explains
    ["en", "room 5 Friday 13 at 8", at(6, 8), at(6, 9)],
  ])("%s: «%s»", (lang, phrase, start, end) => {
    expect(read(lang, phrase)).toMatchObject({ start, end });
  });

  // Known and accepted: the 13th is that Friday, and nothing says that the number after "at" is not an hour
  it.each<[Lang, string, Date]>([
    ["en", "lunch Friday 13 at 5 Guys", at(13, 5)],
    ["en", "dinner Friday 20 at 8 Hoxton Square", at(20, 8)],
    ["ru", "в пятницу 13 в 5 кабинете собрание", at(13, 5)],
  ])("%s: «%s» is taken for an hour", (lang, phrase, start) => {
    expect(read(lang, phrase).start).toEqual(start);
  });
});
