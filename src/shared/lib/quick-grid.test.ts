// Quick add reads phrases put together from parts in every order. Here a sample of them, the same one each time;
// `npm run test:quick` reads all of them and compares with the last release.
import { describe, expect, it } from "vitest";
import { parseQuick } from "./quick";
import { GRID_LANGS, GRID_NOW, mistakeIn, sampleOf, type GridLang } from "./quick-grid.test-utils";

it.each(GRID_LANGS)("quick add in %s reads a day, an hour, a range, a length and a title in any order", (lang) => {
  expect(sampleOf(lang, 400).flatMap((phrase) => mistakeIn(parseQuick, phrase) ?? [])).toEqual([]);
});

const at = (h: number, m = 0, day = 6, month = 11) => new Date(2026, month - 1, day, h, m);

/** what the grid leaves out (UNCLEAR): each could be meant in two ways */
describe("quick add: of two readings", () => {
  it.each<[GridLang, string, string, Date, Date]>([
    ["en", "Fri 5 friends", "Friends", at(5), at(6)],
    ["fr", "ven. 5 amis 9h", "Amis", at(5), at(14)],
    ["pt", "Sala 5 às 9 sex.", "Sala", at(5), at(9)],
    ["fr", "ven. cours 2h à 9h", "Cours", at(2), at(9)],
    ["ja", "金曜日 英会話 19時 50分", "英会話", at(19, 50), at(20, 50)],
  ])("%s: «%s» has an hour", (lang, phrase, title, start, end) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, end, allDay: false });
  });

  it.each<[GridLang, string, string, Date]>([
    ["en", "Dinner 6 Nov 10", "Dinner 6", at(0, 0, 10)],
    ["en", "Room 5 Nov 6", "Room 5", at(0)],
    ["pt", "Lista do que vou ter. Sala 5", "Lista do que vou ter. Sala 5", at(0, 0, 4)],
    ["es", "viernes 3 hs taller", "Taller", at(0)],
    ["es", "viernes 9h taller", "Taller", at(0)],
  ])("%s: «%s» is a whole day", (lang, phrase, title, start) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, allDay: true });
  });
});

describe("quick add: what the second review before 0.21.0 found", () => {
  it.each<[GridLang, string, string, Date, Date]>([
    ["en", "Dinner 19:00 Dec 24", "Dinner", at(19, 0, 24, 12), at(20, 0, 24, 12)],
    ["en", "10:00-11:00 Nov 6 sync", "Sync", at(10), at(11)],
    ["en", "Room 5 Nov 6 at 7pm", "Room 5", at(19), at(20)],
    ["en", "dinner at 7 Nov 6", "Dinner", at(7), at(8)],
    ["en", "from 9 to 11 Nov 6 sync", "Sync", at(9), at(11)],
    ["en", "Fri, 6 Nov 5 friends 7pm", "Fri, 5 friends", at(19), at(20)],
    ["es", "viernes 9 hs reunión", "Reunión", at(9), at(10)],
    ["pt", "sexta 9hs às 11hs aula", "Aula", at(9), at(11)],
    ["pt", "9h às 11h sexta 5 amigos", "5 amigos", at(9), at(11)],
    ["fr", "salle 5 ven. à 19h", "Salle 5", at(19), at(20)],
    ["pt", "sala 5 sex. às 19h", "Sala 5", at(19), at(20)],
    ["hi", "शुक्रवार सुबह 9.30 बजे मीटिंग", "मीटिंग", at(9, 30), at(10, 30)],
    ["ru", "пт 10:30 маркетинг", "Маркетинг", at(10, 30), at(11, 30)],
  ])("%s: «%s»", (lang, phrase, title, start, end) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, end, allDay: false });
  });

  it.each<[string, string]>([["rent $1200 Nov 6", "Rent $1200"], ["pay 50 Nov 6", "Pay 50"], ["pay $20 Nov 6", "Pay $20"]])("en: «%s» keeps the sum", (phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], "en")).toMatchObject({ title, start: at(0), allDay: true });
  });

  it("es, pt: «10hs dentista» at the start is the hour; «8 hs de curso» and «curso 3hs» are lengths", () => {
    expect(parseQuick("10hs dentista", GRID_NOW, [], "pt")).toMatchObject({ title: "Dentista", start: at(10, 0, 5) });
    expect(parseQuick("viernes 8 hs de curso", GRID_NOW, [], "es")).toMatchObject({ title: "Curso", allDay: true });
    expect(parseQuick("viernes curso 3hs", GRID_NOW, [], "es")).toMatchObject({ title: "Curso", allDay: true });
  });

  it("ru: «7 вечера» is an hour without «в», «3 вечера» may be three evenings", () => {
    expect(parseQuick("пт 7 вечера ужин", GRID_NOW, [], "ru")).toMatchObject({ title: "Ужин", start: at(19) });
    expect(parseQuick("3 вечера подряд пт", GRID_NOW, [], "ru")).toMatchObject({ title: "3 вечера подряд", start: at(0), allDay: true });
    expect(parseQuick("командировка 3 дня", GRID_NOW, [], "ru")).toMatchObject({ title: "Командировка 3 дня", allDay: true });
  });

  it("hi: a sum stays in the title of this evening", () => {
    expect(parseQuick("किराया 9.50 रुपये आज रात 9 बजे", GRID_NOW, [], "hi")).toMatchObject({ title: "किराया 9.50 रुपये", start: at(21, 0, 4) });
  });
});
