// A whole time expression, "this evening at 8" or "in 30 min", when it is the only one of its phrase. With anything else
// that may be a time, a phrase is read as it was up to 0.22.3
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

/** Wednesday, November 4, 2026 */
const now = new Date(2026, 10, 4, 10, 0, 25);
const read = (lang: Lang, phrase: string, when = now) => parseQuick(phrase, when, [], lang);
const at = (day: number, h: number, m = 0, month = 11) => new Date(2026, month - 1, day, h, m);

type Case = [lang: Lang, phrase: string, title: string, start: Date, end?: Date];
const anHourAfter = (start: Date) => new Date(start.getTime() + 3_600_000);

const isRead = ([lang, phrase, title, start, end = anHourAfter(start)]: Case) =>
  expect(read(lang, phrase)).toEqual(expect.objectContaining({ title, start, end, allDay: false }));

describe("quick add: an hour with its part of the day", () => {
  it.each<Case>([
    ["ru", "завтра в 3 часа дня врач", "Врач", at(5, 15)],
    ["ru", "врач завтра в 3 часа дня", "Врач", at(5, 15)],
    ["ru", "завтра в 9 часов утра врач", "Врач", at(5, 9)],
    ["ru", "в пятницу в 7 часов вечера кино", "Кино", at(6, 19)],
    ["ru", "завтра в 2 часа ночи поезд", "Поезд", at(5, 2)],
    ["ru", "завтра в 11 часов ночи поезд", "Поезд", at(5, 23)],
    ["ru", "завтра в 12 часов дня обед", "Обед", at(5, 12)],
    ["ru", "завтра вечером в 7 кино", "Кино", at(5, 19)],
    ["ru", "завтра вечером в 7 ч кино", "Кино", at(5, 19)],
    ["ru", "завтра вечером в 7:30 кино", "Кино", at(5, 19, 30)],
    ["ru", "завтра в 7 часов вечером кино", "Кино", at(5, 19)],
    ["ru", "завтра днём в 3 врач 30 мин", "Врач", at(5, 15), at(5, 15, 30)],
    ["ru", "6 ноября в 3 часа дня врач на 2 часа", "Врач", at(6, 15), at(6, 17)],
    ["ru", "вечером в 7 кино", "Кино", at(4, 19)],
    ["ru", "утром в 9 врач", "Врач", at(5, 9)],
    ["ru", "завтра в 19 часов вечера кино", "Кино", at(5, 19)],
    ["ru", "завтра в 23 часа ночи поезд", "Поезд", at(5, 23)],
    ["uk", "завтра о 3 годині дня лікар", "Лікар", at(5, 15)],
    ["uk", "завтра ввечері о 7 кіно", "Кіно", at(5, 19)],
    ["uk", "завтра вранці о 9 лікар", "Лікар", at(5, 9)],
    ["be", "заўтра а 3 гадзіне дня доктар", "Доктар", at(5, 15)],
    ["be", "заўтра ўвечары а 7 кіно", "Кіно", at(5, 19)],
    ["en", "dinner this evening at 8", "Dinner", at(4, 20)],
    ["en", "dinner at 8 this evening", "Dinner", at(4, 20)],
    ["en", "at 8 this evening dinner", "Dinner", at(4, 20)],
    ["en", "gym tomorrow evening at 7:30", "Gym", at(5, 19, 30)],
    ["en", "gym tomorrow morning at 9", "Gym", at(5, 9)],
    ["en", "gym at 7 tomorrow evening", "Gym", at(5, 19)],
    ["en", "dinner friday night at 8 for 2 hours", "Dinner", at(6, 20), at(6, 22)],
    ["en", "tomorrow at 3 in the afternoon dentist", "Dentist", at(5, 15)],
    ["en", "tomorrow evening at 7 o'clock gym", "Gym", at(5, 19)],
    ["en", "dinner on friday at 10 at night", "Dinner", at(6, 22)],
    ["en", "Dec 5 at 3 in the afternoon dentist", "Dentist", at(5, 15, 0, 12)],
    ["de", "Kino Samstagabend um 7", "Kino", at(7, 19)],
    ["de", "Kino am Samstagabend um 7", "Kino", at(7, 19)],
    ["de", "Kino Freitag Abend um 8 Uhr", "Kino", at(6, 20)],
    ["de", "Arzt morgen Nachmittag um 3", "Arzt", at(5, 15)],
    ["de", "Arzt morgen früh um 9", "Arzt", at(5, 9)],
    ["de", "Kino morgen um 8 Uhr am Abend", "Kino", at(5, 20)],
    ["en", "at 7 tomorrow evening: gym", "Gym", at(5, 19)],
    ["en", "dinner at 7 tomorrow evening?", "Dinner", at(5, 19)],
    ["en", "dinner at 7 tomorrow evening with Tom", "Dinner with Tom", at(5, 19)],
    ["en", "meeting at 3 tomorrow afternoon on Zoom", "Meeting on Zoom", at(5, 15)],
    ["en", "dinner at 7 tomorrow evening at Mario's", "Dinner at Mario's", at(5, 19)],
    ["en", "drinks at 8 friday night in the park", "Drinks in the park", at(6, 20)],
    ["en", "drive at 5 tomorrow afternoon to Lviv", "Drive to Lviv", at(5, 17)],
    ["en", "call at 5 tomorrow afternoon from Ola", "Call from Ola", at(5, 17)],
    ["en", "call at 5 tomorrow afternoon about rent", "Call about rent", at(5, 17)],
    ["en", "party at 8 tomorrow evening for Ola", "Party for Ola", at(5, 20)],
    ["en", "dinner at 7 tomorrow evening - Tom", "Dinner - Tom", at(5, 19)],
    ["en", "dinner at 7 tomorrow evening (Tom)", "Dinner (Tom)", at(5, 19)],
    ["en", "dinner at 7 tomorrow evening for 2 hours", "Dinner", at(5, 19), at(5, 21)],
    ["en", "dinner at 7 tomorrow evening an hour", "Dinner an hour", at(5, 19)],
    ["en", "dinner at 7 tomorrow evening half an hour", "Dinner", at(5, 19), at(5, 19, 30)],
    ["en", "dinner at 7 tomorrow evening for half an hour", "Dinner", at(5, 19), at(5, 19, 30)],
    ["en", "dinner at 7 tomorrow evening 90 min", "Dinner", at(5, 19), at(5, 20, 30)],
    ["es", "mañana por la tarde a las 5 dentista", "Dentista", at(5, 17)],
    ["es", "mañana por la tarde a las 5 y media dentista", "Dentista", at(5, 17, 30)],
    ["es", "mañana por la tarde a las 5 y cuarto dentista", "Dentista", at(5, 17, 15)],
    ["es", "mañana por la tarde a las 5 y media p. m. dentista", "Dentista", at(5, 17, 30)],
    ["es", "mañana por la tarde a las 5 menos cuarto dentista", "Dentista", at(5, 16, 45)],
    ["es", "mañana por la mañana a las 9 y media dentista", "Dentista", at(5, 9, 30)],
    ["fr", "demain soir à 8h et demie cinéma", "Cinéma", at(5, 20, 30)],
    ["fr", "demain soir à 8 heures et quart cinéma", "Cinéma", at(5, 20, 15)],
    ["fr", "demain soir à 8h moins le quart cinéma", "Cinéma", at(5, 19, 45)],
    ["fr", "demain soir à 8h moins quart cinéma", "Cinéma", at(5, 19, 45)],
    ["pt", "amanhã à tarde às 5 e um quarto de hora dentista", "Hora dentista", at(5, 17, 15)],
    ["pt", "amanhã de manhã às 9 e quarto de hotel", "Quarto de hotel", at(5, 9)],
    ["pt", "amanhã à tarde às 5 menos um quarto dentista", "Dentista", at(5, 16, 45)],
    ["pt", "amanhã à tarde às 5 e meia dentista", "Dentista", at(5, 17, 30)],
    // half an hour long
    ["pt", "amanhã à tarde às 5:15 e meia hora livre", "Livre", at(5, 17, 15), at(5, 17, 45)],
    ["pt", "amanhã à tarde às 5h15 e meia hora livre", "Livre", at(5, 17, 15), at(5, 17, 45)],
    ["pt", "amanhã à tarde às 5 e meia hora livre", "Livre", at(5, 17), at(5, 17, 30)],
    ["pt", "amanhã à tarde às 5 e quarto dentista", "Dentista", at(5, 17, 15)],
    ["es", "mañana por la tarde a las 5 p. m. dentista", "Dentista", at(5, 17)],
    ["es", "mañana por la mañana a las 9 a. m. dentista", "Dentista", at(5, 9)],
    ["es", "esta tarde a las 5 dentista", "Dentista", at(4, 17)],
    ["fr", "demain soir à 8h dîner", "Dîner", at(5, 20)],
    ["fr", "dentiste cet après-midi à 3h", "Dentiste", at(4, 15)],
    ["fr", "demain matin à 9h30 dentiste", "Dentiste", at(5, 9, 30)],
    ["pt", "amanhã à noite às 8 jantar", "Jantar", at(5, 20)],
    ["pt", "esta tarde às 5 dentista", "Dentista", at(4, 17)],
  ])("%s: «%s»", (...phrase) => isRead(phrase));

  it.each<Case>([
    ["ru", "завтра в 9 часов врач", "Врач", at(5, 9)],
    ["ru", "завтра в 3 часа врач", "Врач", at(5, 3)],
    ["ru", "сегодня в 18 часов ужин", "Ужин", at(4, 18)],
    ["ru", "в среду в 18 часов ужин", "Ужин", at(4, 18)],
    ["ru", "4 ноября в 18 часов ужин", "Ужин", at(4, 18)],
    ["uk", "завтра о 9 годині лікар", "Лікар", at(5, 9)],
    ["be", "заўтра а 9 гадзіне доктар", "Доктар", at(5, 9)],
  ])("%s: «%s» is the hour as it is said", (...phrase) => isRead(phrase));

  it.each<Case>([
    ["en", "at 7 this evening: dinner", "Dinner", at(4, 19)],
    ["ru", "ужин завтра в 7 часов вечера.", "Ужин", at(5, 19)],
    ["en", "call in 30 min.", "Call", at(4, 10, 30)],
    ["en", "call in 30 min!!", "Call", at(4, 10, 30)],
    ["en", "at 7 this evening dinner: Ola", "Dinner: Ola", at(4, 19)],
    ["en", "at 7 this evening : dinner", "Dinner", at(4, 19)],
    ["ru", "через час. Позвонить Оле", "Позвонить Оле", at(4, 11)],
  ])("%s: «%s» loses the mark after the time", (...phrase) => isRead(phrase));

  it("keeps the calendar and the place, whatever their names say", () => {
    const calendars = [{ id: "work", name: "вечером в 7" }, { id: "own", name: "Личное" }];
    expect(parseQuick("кино завтра в 5 часов вечера #личное @Зал_в_7", now, calendars, "ru")).toMatchObject({
      title: "Кино", start: at(5, 17), calendarId: "own", location: "Зал в 7",
    });
  });
});

describe("quick add: every part of the day", () => {
  it.each<[Lang, string, number]>([
    ["ru", "завтра в 9 часов утра", 9], ["ru", "завтра в 3 часа дня", 15], ["ru", "завтра в 7 часов вечера", 19], ["ru", "завтра в 2 часа ночи", 2],
    ["ru", "завтра утром в 9", 9], ["ru", "завтра днём в 3", 15], ["ru", "завтра вечером в 7", 19], ["ru", "завтра ночью в 11", 23],
    ["uk", "завтра о 9 годині ранку", 9], ["uk", "завтра о 3 годині дня", 15], ["uk", "завтра о 7 годині вечора", 19], ["uk", "завтра о 11 годині ночі", 23],
    ["uk", "завтра вранці о 9", 9], ["uk", "завтра вдень о 3", 15], ["uk", "завтра ввечері о 7", 19], ["uk", "завтра вночі об 11", 23],
    ["be", "заўтра а 9 гадзіне раніцы", 9], ["be", "заўтра а 3 гадзіне дня", 15], ["be", "заўтра а 7 гадзіне вечара", 19], ["be", "заўтра а 11 гадзіне ночы", 23],
    ["be", "заўтра раніцай а 9", 9], ["be", "заўтра ўдзень а 3", 15], ["be", "заўтра ўвечары а 7", 19], ["be", "заўтра ўначы а 11", 23],
    ["en", "tomorrow morning at 9", 9], ["en", "tomorrow afternoon at 3", 15], ["en", "tomorrow evening at 7", 19], ["en", "tomorrow night at 11", 23],
    ["de", "morgen früh um 9", 9], ["de", "morgen Nachmittag um 3", 15], ["de", "morgen Abend um 7", 19], ["de", "morgen Nacht um 11", 23],
    ["es", "mañana por la mañana a las 9", 9], ["es", "mañana por la tarde a las 3", 15], ["es", "mañana por la noche a las 9", 21],
    ["fr", "demain matin à 9h", 9], ["fr", "demain après-midi à 3h", 15], ["fr", "demain soir à 7h", 19],
    ["pt", "amanhã de manhã às 9", 9], ["pt", "amanhã à tarde às 3", 15], ["pt", "amanhã à noite às 7", 19],
  ])("%s: «%s» and a length", (lang, phrase, hour) => {
    expect(read(lang, `${phrase} Ola 30 min`.replace("min", { ru: "мин", uk: "хв", be: "хв" }[lang as string] ?? "min"))).toMatchObject({
      start: at(5, hour), end: at(5, hour, 30), allDay: false,
    });
  });

  it.each<[Lang, string, string[]]>([
    ["ru", "через 30 минут", ["утром", "днём", "вечером", "ночью", "утра", "дня", "вечера", "ночи"]],
    ["uk", "через 30 хвилин", ["вранці", "зранку", "вдень", "ввечері", "вночі", "ранку", "дня", "вечора", "ночі"]],
    ["be", "праз 30 хвілін", ["раніцай", "удзень", "увечары", "вечарам", "уначы", "ноччу", "раніцы", "дня", "вечара", "ночы"]],
    ["en", "in 30 min", ["morning", "afternoon", "evening", "tonight", "night"]],
    ["de", "in 30 min", ["früh", "Vormittag", "morgens", "Nachmittag", "Abend", "nachts"]],
    ["es", "en 30 min", ["por la mañana", "de la mañana", "por la tarde", "por la noche"]],
    ["fr", "dans 30 min", ["matin", "après-midi", "soir"]],
    ["pt", "em 30 min", ["de manhã", "à tarde", "à noite"]],
  ])("%s: «%s» beside one of them is not counted from now", (lang, fromNow, parts) => {
    for (const part of parts) expect([part, read(lang, `${fromNow} Ola ${part}`).start]).not.toEqual([part, at(4, 10, 30)]);
  });

  it.each<[Lang, string, string]>([
    ["ru", "завтра утром в 1", "утром"], ["ru", "завтра в 1 час утра", "утра"],
    ["uk", "завтра вранці о 1", "вранці"], ["uk", "завтра о 1 годині ранку", "ранку"],
    ["be", "заўтра раніцай а 1", "раніцай"], ["be", "заўтра а 1 гадзіне раніцы", "раніцы"],
    ["en", "tomorrow morning at 1", "morning"],
    ["de", "morgen früh um 1", "früh"],
    ["es", "mañana por la mañana a las 1", "mañana"],
    ["fr", "demain matin à 1h", "matin"],
    ["pt", "amanhã de manhã às 1", "manhã"],
  ])("%s: «%s» is no hour of the morning, and the word stays", (lang, phrase, part) => {
    expect(read(lang, `${phrase} Ola`).title.toLowerCase()).toContain(part);
  });

  it("and no letter of a name is one", () => {
    expect(read("zh", "30分钟后 Sara")).toMatchObject({ title: "Sara", start: at(4, 10, 30), allDay: false });
  });
});

it.each<[string, string, Date]>([
  ["at 10 Friday Night shift", "Night shift", at(6, 10)],
  ["at 9 tomorrow Morning standup", "Morning standup", at(5, 9)],
])("quick add: «%s» keeps the first word of its title", (phrase, title, start) => {
  expect(read("en", phrase)).toMatchObject({ title, start });
});

it("quick add: a number in the name of a calendar that begins the phrase is no time", () => {
  const calendars = [{ id: "room", name: "Room5" }];
  expect(parseQuick("#Room5 call in 30 min", now, calendars, "en")).toMatchObject({ title: "Call", start: at(4, 10, 30), calendarId: "room" });
});

it("quick add: an hour that begins this minute is still ahead", () => {
  const ten = new Date(2026, 10, 4, 10);
  expect(read("en", "call this morning at 10", ten)).toMatchObject({ title: "Call", start: ten, allDay: false });
});

it("quick add: a calendar and a place inside a time expression are kept", () => {
  const calendars = [{ id: "work", name: "Work" }];
  expect(parseQuick("dinner tomorrow evening #work @Office at 8", now, calendars, "en")).toMatchObject({
    title: "Dinner", start: at(5, 20), calendarId: "work", location: "Office",
  });
});

describe("quick add: a time counted from now", () => {
  it("is that many minutes away, also over a change of the clock", () => {
    const hour = 3_600_000;
    const hours = Array.from({ length: 366 * 24 }, (_, i) => new Date(Date.UTC(2026, 0, 1, i, 45, 12)));
    const changes = hours.filter((moment) => moment.getTimezoneOffset() !== new Date(moment.getTime() + hour).getTimezoneOffset());
    const moments = [hours[0], ...changes.flatMap((change) => [-hour, 0, hour].map((shift) => new Date(change.getTime() + shift)))];
    for (const moment of moments) {
      const { start, end } = read("en", "call in 30 minutes", moment);
      expect([start.getTime() - moment.getTime(), end.getTime() - start.getTime()]).toEqual([30 * 60_000 - 12_000, hour]);
    }
  });

  it.each<Case>([
    ["en", "call in 30 min", "Call", at(4, 10, 30)],
    ["en", "in 2 hours call Ola", "Call Ola", at(4, 12)],
    ["en", "call in an hour", "Call", at(4, 11)],
    ["en", "call in half an hour #work", "Call", at(4, 10, 30)],
    ["en", "late call in 15 hours", "Late call", at(5, 1)],
    ["en", "call in 30 hours", "Call", at(5, 16)],
    ["ru", "позвонить через 30 минут", "Позвонить", at(4, 10, 30)],
    ["ru", "через час позвонить", "Позвонить", at(4, 11)],
    ["ru", "позвонить через полчаса", "Позвонить", at(4, 10, 30)],
    ["uk", "подзвонити через 2 години", "Подзвонити", at(4, 12)],
    ["uk", "подзвонити через 5 годин", "Подзвонити", at(4, 15)],
    ["be", "патэлефанаваць праз 5 гадзін", "Патэлефанаваць", at(4, 15)],
    ["be", "патэлефанаваць праз 30 хвілін", "Патэлефанаваць", at(4, 10, 30)],
    ["de", "Anruf in 30 Minuten", "Anruf", at(4, 10, 30)],
    ["de", "Anruf in einer halben Stunde", "Anruf", at(4, 10, 30)],
    ["es", "llamar en 30 min", "Llamar", at(4, 10, 30)],
    ["es", "llamar dentro de una hora", "Llamar", at(4, 11)],
    ["fr", "appeler dans 30 min", "Appeler", at(4, 10, 30)],
    ["fr", "appeler dans une heure", "Appeler", at(4, 11)],
    ["pt", "ligar daqui a 2 horas", "Ligar", at(4, 12)],
    ["ar", "اتصال بعد 30 دقيقة", "اتصال", at(4, 10, 30)],
    ["hi", "30 मिनट बाद कॉल", "कॉल", at(4, 10, 30)],
    ["bn", "৩০ মিনিট পরে কল", "কল", at(4, 10, 30)],
    ["ja", "30分後に電話", "電話", at(4, 10, 30)],
    ["ja", "三十分後に電話", "電話", at(4, 10, 30)],
    ["en", "e-mail Ola in 30 min", "E-mail Ola", at(4, 10, 30)],
    ["zh", "两个小时后打电话", "打电话", at(4, 12)],
    ["zh", "半小时后 打电话", "打电话", at(4, 10, 30)],
    // a meal is no part of the day
    ["ja", "30分後 朝食", "朝食", at(4, 10, 30)],
    ["ja", "30分後 昼食", "昼食", at(4, 10, 30)],
    ["ja", "30分後 晩ご飯", "晩ご飯", at(4, 10, 30)],
    ["ja", "30分後 夜食", "夜食", at(4, 10, 30)],
    // a word that only begins with one
    ["ja", "30分後 朝会", "朝会", at(4, 10, 30)],
    ["ja", "30分後 晩御飯", "晩御飯", at(4, 10, 30)],
    ["zh", "30分钟后 喝下午茶", "喝下午茶", at(4, 10, 30)],
    ["zh", "30分钟后 吃中午饭", "吃中午饭", at(4, 10, 30)],
    ["zh", "30分钟后 吃晚饭", "吃晚饭", at(4, 10, 30)],
    ["en", "call Ola in 30 min #today", "Call Ola", at(4, 10, 30)],
  ])("%s: «%s»", (...phrase) => isRead(phrase));
});

describe("quick add: every way to count from now", () => {
  it.each<[Lang, minutes: string, hours: string, anHour: string, halfAnHour: string]>([
    ["ru", "через 30 мин", "через 2 ч", "через час", "через полчаса"],
    ["uk", "через 30 хв", "через 2 год", "через годину", "через півгодини"],
    ["be", "праз 30 хв", "праз 2 гадзіны", "праз гадзіну", "праз паўгадзіны"],
    ["en", "in 30 mins", "in 2 hrs", "in an hour", "in half an hour"],
    ["de", "in 30 Min", "in 2 Std", "in einer Stunde", "in einer halben Stunde"],
    ["es", "en 30 minutos", "en 2 horas", "en una hora", "en media hora"],
    ["fr", "dans 30 mn", "dans 2 heures", "dans une heure", "dans une demi-heure"],
    ["pt", "em 30 minutos", "em 2 horas", "em uma hora", "em meia hora"],
    ["ar", "بعد 30 دقيقة", "بعد 2 ساعة", "بعد ساعة", "بعد نصف ساعة"],
    ["hi", "30 मिनट बाद", "2 घंटे बाद", "एक घंटे बाद", "आधे घंटे बाद"],
    ["bn", "30 মিনিট পরে", "2 ঘণ্টা পরে", "এক ঘণ্টা পরে", "আধা ঘণ্টা পরে"],
  ])("%s", (lang, ...times) => {
    const starts = [at(4, 10, 30), at(4, 12), at(4, 11), at(4, 10, 30)];
    expect(times.map((time) => read(lang, `${time} Ola`))).toMatchObject(starts.map((start) => ({ title: "Ola", start, allDay: false })));
  });
});

describe("quick add: a name that ends in \"-in\" and a length", () => {
  it.each<[Lang, string, string]>([
    ["en", "Check-in 30 min", "Check-in"],
    ["en", "Drop-in 1 hour", "Drop-in"],
    // a hyphen that does not break the line
    ["en", "Check\u2011in 30 min", "Check\u2011in"],
    ["de", "Check-in 1 Stunde", "Check-in"],
  ])("%s: «%s» stays all day", (lang, phrase, title) => {
    expect(read(lang, phrase)).toMatchObject({ title, allDay: true });
  });
});

describe("quick add: whatever the title is", () => {
  const TITLES = { en: ["dinner", "Ola", "gym", "Check-in", "late shift", "report"], ru: ["ужин", "Оля", "врач", "онлайн-встреча", "отчёт"] };
  const WHOLE = { en: ["tomorrow evening at 7", "tomorrow at 7 in the evening"], ru: ["завтра вечером в 7", "завтра в 7 часов вечера"] };
  const phrase = fc.constantFrom("en" as const, "ru" as const).chain((lang) =>
    fc.record({
      lang: fc.constant(lang),
      time: fc.constantFrom(...WHOLE[lang]),
      before: fc.array(fc.constantFrom(...TITLES[lang]), { maxLength: 3 }),
      after: fc.array(fc.constantFrom(...TITLES[lang]), { maxLength: 3 }),
    }),
  );
  const joined = (...pieces: string[]) => pieces.filter(Boolean).join(" ");

  it("the time is found and every word of the title stays", async () => {
    await fc.assert(fc.property(phrase, ({ lang, time, before, after }) => {
      const { title, start } = read(lang, joined(...before, time, ...after));
      expect({ title: title.toLowerCase(), start }).toEqual({ title: joined(...before, ...after).toLowerCase(), start: at(5, 19) });
    }));
  });

  it("a second hour in the phrase decides, as without the whole expression", async () => {
    await fc.assert(fc.property(phrase, fc.boolean(), ({ lang, time, before, after }, isFirst) => {
      const words = joined(...before, time, ...after);
      expect(read(lang, isFirst ? `11:15 ${words}` : `${words}, 11:15`).start).toEqual(at(5, 11, 15));
    }));
  });
});

describe("quick add: with more than one whole time expression the phrase is read as before", () => {
  type Start = [lang: Lang, phrase: string, start: Date, allDay: boolean];
  it.each<Start>([
    // a second hour, a second day
    ["en", "gym tomorrow morning at 7 and dinner tomorrow night at 8", at(5, 8), false],
    ["ru", "завтра в 9 часов врач, в 5 часов вечера кино", at(5, 0), true],
    ["ru", "завтра с 9 часов до 6 часов вечера работа", at(5, 0), true],
    ["uk", "завтра з 9 годин до 6 годин вечора робота", at(5, 0), true],
    ["be", "заўтра з 9 гадзін да 6 гадзін вечара праца", at(5, 0), true],
    ["uk", "завтра ввечері о 7 робота до 9 годин", at(5, 7), false],
    ["be", "заўтра ўвечары а 7 праца да 9 гадзін", at(5, 7), false],
    ["de", "Arbeit Samstagabend um 7 bis 9 h", at(5, 7), false],
    ["es", "trabajo mañana por la tarde a las 7 hasta 9 horas", at(5, 7), false],
    ["fr", "travail demain soir à 7h avant 9 heures", at(5, 7), false],
    ["pt", "trabalho amanhã à noite às 7 até 9 horas", at(5, 7), false],
    ["en", "lunch tomorrow at noon, evening at 8", at(5, 12), false],
    ["en", "lunch at noon, back this evening at 8", at(4, 12), false],
    ["en", "friday evening at 7 gym, call monday", at(9, 7), false],
    ["en", "monday evening at 7 gym, call wednesday", at(9, 7), false],
    // a number nobody explains, a range, another part of the day
    ["ru", "кабинет 5 завтра в 3 часа дня", at(5, 0), true],
    ["en", "tomorrow evening at 7 to 9 gym", at(5, 7), false],
    ["en", "tomorrow evening at 7-9 gym", at(5, 7), false],
    ["en", "tomorrow evening at 7 pm gym", at(5, 19), false],
    ["ru", "завтра утром кофе, в 7 часов вечера кино", at(5, 0), true],
    // the hour does not fit the part of the day, and which midnight it is nobody says
    ["en", "tomorrow afternoon at 11 call", at(5, 11), false],
    ["ru", "завтра в 12 часов ночи поезд", at(5, 0), true],
    ["en", "friday night at 12 party", at(6, 12), false],
    // the words after the hour begin a name
    ["en", "tomorrow at 10 at Night Market with Ann", at(5, 10), false],
    ["en", "at 10 Friday Night shift", at(6, 10), false],
    ["en", "at 7 tomorrow Evening class", at(5, 7), false],
    // no more than the first letters of "to" and "for"
    ["en", "at 7 tomorrow Evening tour", at(5, 7), false],
    ["en", "at 7 tomorrow Evening forum", at(5, 7), false],
    ["en", "at 10 friday Night-shift", at(6, 10), false],
    // no such hour
    ["ru", "завтра в 24 часа поезд", at(5, 0), true],
    ["ru", "завтра в 25 часов поезд", at(5, 0), true],
    // already past
    ["ru", "сегодня в 2 часа ночи поезд", at(4, 0), true],
    // minutes in words
    ["ru", "завтра в 18 часов 30 минут собрание", at(5, 0), true],
    ["ru", "завтра вечером в 7 часов 30 минут кино", at(5, 0), true],
    ["ru", "завтра в 9 часов и 30 минут врач", at(5, 0), true],
    ["ru", "завтра в 9 часов с половиной врач", at(5, 0), true],
    // an hour and a time counted from now
    ["en", "dinner this evening at 8 in 30 min", at(5, 8), false],
    ["ru", "завтра в 9 часов врач через 30 минут", at(5, 0), true],
    ["de", "Kino Samstagabend um 7 in 30 min", at(5, 7), false],
    // the mark after the hour says another part of the day
    ["es", "mañana por la tarde a las 5 a. m. dentista", at(5, 5), false],
    ["es", "mañana por la mañana a las 9 pm dentista", at(5, 9), false],
    // how long or how often, and not when
    ["ru", "таблетка раз в 8 часов", at(4, 0), true],
    ["ru", "завтра таблетка раз в 8 часов", at(5, 0), true],
    ["ru", "сделать отчёт в 2 часа", at(4, 0), true],
  ])("%s: «%s»", (lang, phrase, start, allDay) => {
    expect(read(lang, phrase)).toMatchObject({ start, allDay });
  });

  it.each<[Lang, string]>([
    ["en", "report in 2 hours tomorrow"],
    ["en", "wednesday call in 24 hours"],
    ["en", "train in 1 hour and 20 minutes"],
    ["en", "in 1 hour 20 minutes train"],
    ["en", "in an hour and a half lunch"],
    ["en", "pill in 2 hours after dinner"],
    ["en", "in 2 hours after dinner pill"],
    ["en", "break in 15 min increments"],
    ["en", "run 5k in 30 min"],
    ["ru", "перезвонить через 2 часа 15 минут"],
    ["ru", "через час 20 минут перезвонить"],
    ["ru", "таблетка через час после еды"],
    ["ru", "через час после еды таблетка"],
    ["ru", "через час пик проехать"],
    ["ru", "через час с небольшим обед"],
    ["ru", "через час с четвертью обед"],
    ["ru", "через час с копейками обед"],
    ["uk", "через годину з гаком обід"],
    ["uk", "через годину з хвостиком обід"],
    ["uk", "через годину з копійками обід"],
    ["be", "праз гадзіну з капейкамі абед"],
    ["be", "праз гадзіну з гакам абед"],
    ["be", "праз гадзіну з хвосцікам абед"],
    ["uk", "вийти за годину до поїзда"],
    ["uk", "борщ за 30 хвилин"],
    ["de", "Zug in 2 Stunden und 15 Minuten"],
    ["fr", "train dans 2 heures et 15 minutes"],
    ["pt", "ônibus em 1 hora e 30 minutos"],
    ["hi", "खाने के 30 मिनट बाद दवा"],
    ["hi", "30 मिनट में खाना बनाना"],
    ["bn", "খাওয়ার 30 মিনিট পর ওষুধ"],
    ["ja", "食後30分後に薬"],
    ["ja", "1時間30分後に電話"],
    ["zh", "饭后30分钟后吃药"],
    ["zh", "1个半小时后开会"],
    ["ar", "دواء بعد ساعة من الأكل"],
    ["ar", "بعد ساعة من الأكل دواء"],
    ["ar", "بعد ساعة ونصف اجتماع"],
    ["ar", "بعد ساعة إلا ربع اجتماع"],
    ["bn", "২ ঘণ্টা পর পর ওষুধ"],
    ["hi", "2 घंटे बाद और दवा"],
    ["ar", "الدواء بعد الأكل بعد ساعة"],
    ["ru", "таблетка после еды через 2 часа"],
    ["uk", "таблетка після їжі через годину"],
    ["be", "таблетка пасля яды праз гадзіну"],
    ["de", "Kuchen nach dem Essen in 1 Stunde"],
    ["es", "pastilla después de comer en 2 horas"],
    ["fr", "médicament après le repas dans 1 heure"],
    ["pt", "remédio depois do almoço em 2 horas"],
    ["hi", "दवा खाने के 30 मिनट बाद"],
    ["hi", "कॉल साढ़े 3 घंटे बाद"],
    ["bn", "ওষুধ খাওয়ার 30 মিনিট পরে"],
    ["ja", "薬 食後30分後"],
    ["zh", "吃药 饭后30分钟后"],
    ["zh", "下班半小时后"],
    ["en", "in an hour or two call Ola"],
    ["ru", "через час или два позвонить"],
    ["ru", "через час-два позвонить"],
    ["en", "in 99999999999999 hours call"],
    // the day is said too, today as well
    ["en", "today call in 24 hours"],
    ["en", "call today in 30 min"],
    ["ru", "сегодня позвонить через 2 часа"],
    ["uk", "сьогодні подзвонити через 2 години"],
    ["be", "сёння патэлефанаваць праз 2 гадзіны"],
    ["de", "heute Anruf in 30 Minuten"],
    ["es", "hoy llamar en 30 min"],
    ["fr", "appeler aujourd'hui dans 30 min"],
    ["fr", "appeler l’école aujourd’hui dans 30 min"],
    ["pt", "ligar hoje em 30 min"],
    ["ar", "اليوم اتصال بعد 30 دقيقة"],
    ["hi", "30 मिनट बाद आज कॉल"],
    ["bn", "৩০ মিনিট পরে আজ কল"],
    ["ja", "30分後 今日 電話"],
    ["zh", "30分钟后 今天 开会"],
    // a part of the day is said too
    ["zh", "30分钟后 下午 开会"],
    ["zh", "30分钟后 今晚 开会"],
    ["ja", "30分後 午後 電話"],
    ["ja", "30分後 昼 電話"],
    ["ar", "اجتماع المساء بعد 30 دقيقة"],
    ["hi", "30 मिनट बाद शाम कॉल"],
    ["bn", "৩০ মিনিট পরে বিকেলে কল"],
  ])("%s: «%s» is not counted from now", (lang, phrase) => {
    const { start } = read(lang, phrase);
    expect([start.getHours(), start.getMinutes()]).toEqual([0, 0]);
  });
});
