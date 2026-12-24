// A number of a phrase has one meaning: it is not cut in two, and what is not a year, an hour or a month stays in the title.
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

// Wednesday, November 4, 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);
const time = (at: string) => new Date(at.replace(" ", "T"));
const read = (lang: Lang, phrase: string) => {
  const { title, start, end, allDay } = parseQuick(phrase, now, [], lang);
  return { title, start, end, allDay };
};

describe("quick add: a word that only begins like a month or a unit", () => {
  it.each<[Lang, string, string, string]>([
    ["en", "Fri 10:30 marketing meeting", "Marketing meeting", "2026-11-06 10:30"],
    ["en", "fri 9 marketing", "Marketing", "2026-11-06 09:00"],
    ["ru", "пт 10:30 маркетинг", "Маркетинг", "2026-11-06 10:30"],
    ["ru", "пт 9 маршрут", "Маршрут", "2026-11-06 09:00"],
    ["es", "viernes 10 mayonesa", "Mayonesa", "2026-11-06 10:00"],
    ["fr", "demain 9 hôpital", "Hôpital", "2026-11-05 09:00"],
    ["pt", "amanhã 9 hospital", "Hospital", "2026-11-05 09:00"],
    ["de", "Fr 10:30 Marketing", "Marketing", "2026-11-06 10:30"],
    ["hi", "शुक्रवार 10:30 marketing", "Marketing", "2026-11-06 10:30"],
    ["en", "5 Nov 18:00 dinner", "Dinner", "2026-11-05 18:00"],
    ["en", "5 Nov 18 dinner", "Dinner", "2026-11-05 18:00"],
    ["be", "5 студз. 18 кіно", "Кіно", "2027-01-05 18:00"],
  ])("%s: «%s» keeps its hour", (lang, phrase, title, start) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: time(start), allDay: false });
  });

  it.each<[Lang, string, string, string]>([
    ["bn", "৫ নভেম্বরে মিটিং", "মিটিং", "2026-11-05"],
    ["bn", "৫ ডিসেম্বরের মিটিং", "মিটিং", "2026-12-05"],
    ["bn", "৫ ফেব্রুয়ারিতে মিটিং", "মিটিং", "2027-02-05"],
    ["bn", "৫ জানুয়ারির মিটিং", "মিটিং", "2027-01-05"],
    ["bn", "৫ মার্চে মিটিং", "মিটিং", "2027-03-05"],
    ["bn", "৫ জুলাইয়ে মিটিং", "মিটিং", "2027-07-05"],
    ["bn", "৫ মেই মিটিং", "মিটিং", "2027-05-05"],
    ["bn", "৫ নভেম্বরেই মিটিং", "মিটিং", "2026-11-05"],
    ["bn", "৫ ফেব্রুয়ারিতেই মিটিং", "মিটিং", "2027-02-05"],
    ["uk", "5 листопаду зустріч", "Зустріч", "2026-11-05"],
    ["be", "5 лістападу сустрэча", "Сустрэча", "2026-11-05"],
    ["en", "5 Febuary dinner", "Dinner", "2027-02-05"],
  ])("%s: «%s» is a month with an ending or a common slip", (lang, phrase, title, date) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: time(`${date} 00:00`), allDay: true });
  });

  it.each<[Lang, string, string]>([
    ["en", "5 marathons", "5 marathons"],
    ["bn", "৫ মেয়ে", "৫ মেয়ে".normalize("NFC").replace("৫", "5")],
    ["ru", "купить 3 марки", "Купить 3 марки"],
    ["uk", "5 листів", "5 листів"],
  ])("%s: «%s» has no date", (lang, phrase, title) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: time("2026-11-04 00:00"), allDay: true });
  });
});

it("the seconds of a time do not hide it, and a sum is not a range", () => {
  expect(read("en", "tomorrow 10:05:30 test").start).toEqual(time("2026-11-05 10:05"));
  expect(read("en", "pay 10.50 to 12.50 tomorrow")).toMatchObject({ title: "Pay 10.50 to 12.50", allDay: true });
  expect(read("en", "price 5.99-7.99 tomorrow")).toMatchObject({ title: "Price 5.99-7.99", allDay: true });
  expect(read("ru", "5.11.18:00 кино").start).toEqual(time("2026-11-05 18:00"));
  expect(read("en", "tomorrow 7-9pm run 2-3 km")).toMatchObject({ title: "Run 2-3 km", start: time("2026-11-05 19:00") });
});

describe("quick add: a year", () => {
  it.each<[Lang, string, string, string]>([
    ["ru", "оплатить 5 ноября. 1500 руб", "Оплатить 1500 руб", "2026-11-05"],
    ["ru", "оплатить 5 ноября 1500 руб", "Оплатить 1500 руб", "2026-11-05"],
    ["uk", "оплатити 5 листопада. 1500 грн", "Оплатити 1500 грн", "2026-11-05"],
    ["be", "аплаціць 5 лістапада 1500 руб", "Аплаціць 1500 руб", "2026-11-05"],
    ["en", "November 5 2000 steps", "2000 steps", "2026-11-05"],
    ["es", "5 nov 1500 euros", "1500 euros", "2026-11-05"],
    ["hi", "5 नवंबर 1500 रुपये", "1500 रुपये", "2026-11-05"],
    ["ru", "5 нояб. 2027 отпуск", "Отпуск", "2027-11-05"],
    ["ru", "5 декабря 2026 г. отчет", "Отчет", "2026-12-05"],
    ["ru", "5 декабря 2027 года отчет", "Отчет", "2027-12-05"],
    ["ru", "5.12.2027 г. отчет", "Отчет", "2027-12-05"],
    ["uk", "5 грудня 2026 р. звіт", "Звіт", "2026-12-05"],
    ["be", "5 снежня 2026 г. справаздача", "Справаздача", "2026-12-05"],
    ["en", "Nov 5 2016 trip", "Trip", "2016-11-05"],
    ["en", "Nov 5 2036 trip", "Trip", "2036-11-05"],
    ["en", "Nov 5 2015 steps", "2015 steps", "2026-11-05"],
    ["en", "Nov 5 2037 steps", "2037 steps", "2026-11-05"],
    ["en", "Nov 5 20270 steps", "20270 steps", "2026-11-05"],
  ])("%s: «%s» is a year only near this one", (lang, phrase, title, date) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: time(`${date} 00:00`), allDay: true });
  });
});

describe("quick add: a number after the day that is no hour", () => {
  it.each<[Lang, string, string]>([
    ["en", "Fri. 5% off", "5% off"],
    ["en", "Fri 10 km run", "10 km run"],
    ["en", "Fri. 25 dinner", "25 dinner"],
    ["ru", "пт. 5 км бег", "5 км бег"],
    ["ru", "пт 25 гостей", "25 гостей"],
    ["uk", "пт 5 кг яблук", "5 кг яблук"],
    ["be", "пт 5 кг яблык", "5 кг яблык"],
    ["de", "Fr. 10 km Lauf", "10 km Lauf"],
    ["fr", "ven. 5 € café", "5 € café"],
    ["ru", "в пт 10 чел", "10 чел"],
    ["fr", "ven. 24 convives", "24 convives"],
  ])("%s: «%s» leaves it in the title", (lang, phrase, title) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: time("2026-11-06 00:00"), allDay: true });
  });

  it("a word that begins like an amount does not take the hour away", () => {
    expect(read("es", "vie 21 mi cumpleaños")).toMatchObject({ title: "Mi cumpleaños", start: time("2026-11-06 21:00") });
    expect(read("fr", "demain 14 mi-temps")).toMatchObject({ title: "Mi-temps", start: time("2026-11-05 14:00") });
    expect(read("en", "fri 10 kmart")).toMatchObject({ title: "Kmart", start: time("2026-11-06 10:00") });
  });
});

describe("quick add: two times in Spanish, Portuguese and French", () => {
  it.each<[Lang, string, string, string, string]>([
    ["es", "mañana a las 14h llega 17h", "Llega", "14:00", "15:00"],
    ["es", "mañana 13h y 17h reunión", "Reunión", "13:00", "14:00"],
    ["pt", "amanhã às 14h chega 17h", "Chega", "14:00", "15:00"],
    ["pt", "amanhã 13h e 17h reunião", "Reunião", "13:00", "14:00"],
    ["fr", "demain 14h réunion 17h appel", "Réunion appel", "14:00", "15:00"],
    // a length still is one
    ["fr", "demain 9h garde 12h", "Garde", "09:00", "21:00"],
    ["fr", "demain 9:00 garde 13h", "Garde", "09:00", "22:00"],
    ["es", "mañana 21:00 cena 2hs", "Cena", "21:00", "23:00"],
    ["fr", "demain 14 h réunion 17 h appel", "Réunion appel", "14:00", "15:00"],
    ["fr", "demain 14h réunion 17h30 appel", "Réunion appel", "14:00", "15:00"],
    ["es", "mañana 14h llega 17h 2h", "Llega", "14:00", "16:00"],
    ["fr", "demain 7h vol de 14h", "Vol", "07:00", "21:00"],
  ])("%s: «%s» does not last till the next day", (lang, phrase, title, start, end) => {
    expect(read(lang, phrase)).toEqual({ title, start: time(`2026-11-05 ${start}`), end: time(`2026-11-05 ${end}`), allDay: false });
  });
});

it.each<[Lang, string, string]>([
  ["es", "mañana a las 9h guardia 24h", "Guardia"],
  ["pt", "amanhã 9h plantão 24h", "Plantão"],
  ["fr", "demain 9h garde 24h", "Garde"],
])("%s: «%s» lasts a day", (lang, phrase, title) => {
  expect(read(lang, phrase)).toEqual({ title, start: time("2026-11-05 09:00"), end: time("2026-11-06 09:00"), allDay: false });
});

describe("quick add: «ter» in Portuguese", () => {
  it.each<[string, string, string]>([
    ["lista do que preciso ter.", "Lista do que preciso ter.", "2026-11-04 00:00"],
    ["ter.18h jantar", "Jantar", "2026-11-10 18:00"],
    ["jantar ter. às 18h", "Jantar", "2026-11-10 18:00"],
    ["jantar 20h ter.", "Jantar", "2026-11-10 20:00"],
    ["jantar 20:00 ter.", "Jantar", "2026-11-10 20:00"],
    ["dentista ter., 10h", "Dentista", "2026-11-10 10:00"],
    ["ter. dentista", "Dentista", "2026-11-10 00:00"],
  ])("«%s»", (phrase, title, start) => {
    expect(read("pt", phrase)).toMatchObject({ title, start: time(start) });
  });
});
