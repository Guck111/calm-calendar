// «h», «hs» and «hrs» in Spanish, «hs» and «hrs» in Portuguese: a time («21h»), though «2h» is a length.
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

// Wednesday, November 4, 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);
const at = (h: number, m = 0, d = 5) => new Date(2026, 10, d, h, m);
const read = (lang: Lang, phrase: string) => {
  const { title, start, end, allDay } = parseQuick(phrase, now, [], lang);
  return { title, start, end, allDay };
};

type Row = [lang: Lang, phrase: string, title: string, start: Date, end: Date];

describe("quick add: the hour with «h»", () => {
  it.each<Row>([
    ["es", "mañana 21h cena", "Cena", at(21), at(22)],
    ["es", "mañana 21 h cena", "Cena", at(21), at(22)],
    ["es", "mañana 21h. cena", "Cena", at(21), at(22)],
    ["es", "mañana 13h comida", "Comida", at(13), at(14)],
    ["es", "mañana 19h yoga", "Yoga", at(19), at(20)],
    ["es", "mañana 20h yoga", "Yoga", at(20), at(21)],
    ["es", "mañana 23h tren", "Tren", at(23), at(0, 0, 6)],
    ["es", "mañana 21hs cena", "Cena", at(21), at(22)],
    ["es", "mañana 21 hrs cena", "Cena", at(21), at(22)],
    ["es", "cena 21h vie.", "Cena", at(21, 0, 6), at(22, 0, 6)],
    ["es", "esta noche 21h cena", "Cena", at(21, 0, 4), at(22, 0, 4)],
    ["es", "cena 21h del viernes con Ana", "Cena del con Ana", at(21, 0, 6), at(22, 0, 6)],
    ["es", "mañana vuelo sale 14h llega 17h", "Vuelo sale llega", at(14), at(15)],
    ["es", "mañana 21h salida 13h regreso", "Salida regreso", at(21), at(22)],
    ["es", "mañana vuelo 21h durante 2h clase 3h", "Vuelo clase 3h", at(21), at(23)],
    ["es", "mañana vuelo 21h durante 14h", "Vuelo", at(21), at(11, 0, 6)],
    ["es", "mañana vuelo 21h 12h", "Vuelo", at(21), at(9, 0, 6)],
    ["es", "mañana 21h30 cena", "Cena", at(21, 30), at(22, 30)],
    ["es", "mañana 21 h 30 cena", "Cena", at(21, 30), at(22, 30)],
    ["es", "mañana 21h 30 min cena", "Cena", at(21), at(21, 30)],
    ["es", "mañana 21h 30 minigolf", "Minigolf", at(21, 30), at(22, 30)],
    ["es", "mañana 21:30h cena", "Cena", at(21, 30), at(22, 30)],
    ["es", "mañana 21:30 hs cena", "Cena", at(21, 30), at(22, 30)],
    ["es", "mañana 21.30 h cena", "Cena", at(21, 30), at(22, 30)],
    ["es", "mañana 9.30h dentista", "Dentista", at(9, 30), at(10, 30)],
    ["es", "mañana a las 21 hrs cena", "Cena", at(21), at(22)],
    ["es", "mañana a las 9h gimnasio", "Gimnasio", at(9), at(10)],
    ["es", "mañana 9h de la noche cena", "Cena", at(21), at(22)],
    ["es", "mañana 21h cena 2h", "Cena", at(21), at(23)],
    ["es", "cena mañana 21h durante 2h", "Cena", at(21), at(23)],
    ["pt", "amanhã 21hs jantar", "Jantar", at(21), at(22)],
    ["pt", "amanhã 21 hrs jantar", "Jantar", at(21), at(22)],
    ["pt", "amanhã às 9hs dentista", "Dentista", at(9), at(10)],
    ["pt", "amanhã 21:30hs jantar", "Jantar", at(21, 30), at(22, 30)],
    ["pt", "amanhã 21h30 jantar", "Jantar", at(21, 30), at(22, 30)],
    ["pt", "amanhã 15 h30 jantar", "Jantar", at(15, 30), at(16, 30)],
  ])("%s: «%s» is a time", (lang, phrase, title, start, end) => {
    expect(read(lang, phrase)).toEqual({ title, start, end, allDay: false });
  });

  it.each<Row>([
    ["es", "de 19h a 21h cena mañana", "Cena", at(19), at(21)],
    ["es", "de 19h30 a 21h cena mañana", "Cena", at(19, 30), at(21)],
    ["es", "mañana 19h-21h cena", "Cena", at(19), at(21)],
    ["es", "mañana 9h-15h taller", "Taller", at(9), at(15)],
    ["es", "mañana 22h-2h fiesta", "Fiesta", at(22), at(2, 0, 6)],
    ["es", "de 9h a 11h clase mañana", "Clase", at(9), at(11)],
    ["es", "mañana 9:00h-11:30h clase", "Clase", at(9), at(11, 30)],
    ["es", "mañana 9 a 15h taller", "Taller", at(9), at(15)],
    ["es", "mañana 9-11 taller", "Taller", at(9), at(11)],
    ["es", "taller 9 a 15h mañana", "Taller", at(9), at(15)],
    ["pt", "das 19hs às 21hs jantar amanhã", "Jantar", at(19), at(21)],
    ["es", "mañana reunión de 9 a 11h", "Reunión", at(9), at(11)],
    ["es", "mañana cena entre 19h y 21h", "Cena", at(19), at(21)],
    ["es", "mañana cena entre 19 y 21h", "Cena", at(19), at(21)],
    ["pt", "amanhã das 9 às 11hs aula", "Aula", at(9), at(11)],
    ["pt", "amanhã das 9h às 11hs aula", "Aula", at(9), at(11)],
    ["pt", "amanhã jantar entre 19hs e 21hs", "Jantar", at(19), at(21)],
    ["pt", "das 9hs às 11hs aula amanhã", "Aula", at(9), at(11)],
  ])("%s: «%s» is a range", (lang, phrase, title, start, end) => {
    expect(read(lang, phrase)).toEqual({ title, start, end, allDay: false });
  });
});

describe("quick add: a length or a number of the title is not an hour", () => {
  it.each<[Lang, string, string]>([
    ["es", "mañana 2h limpieza", "Limpieza"],
    ["es", "mañana 9h gimnasio", "Gimnasio"],
    ["es", "mañana 12h guardia", "Guardia"],
    ["es", "mañana 24h guardia", "Guardia"],
    ["es", "mañana curso de 20h", "Curso"],
    ["es", "mañana 16h de estudio", "Estudio"],
    ["es", "mañana salas 2 y 3", "Salas 2 y 3"],
    ["pt", "amanhã 20hs de curso", "Curso"],
    ["es", "mañana 20 horas de curso", "Curso"],
    ["es", "durante 14h vuelo mañana", "Vuelo"],
    ["es", "mañana reunión 21", "Reunión 21"],
    ["es", "mañana 121h guardia", "Guardia"],
    ["pt", "amanhã reunião 21", "Reunião 21"],
    ["pt", "amanhã durante 2h faxina", "Faxina"],
    ["pt", "amanhã 21 horas faxina", "Faxina"],
  ])("%s: «%s» stays all-day", (lang, phrase, title) => {
    expect(read(lang, phrase)).toMatchObject({ title, start: at(0), allDay: true });
  });

  it("a language without such a word reads no hour before the word 'undefined'", () => {
    expect(read("de", "Raum 21 undefined morgen")).toMatchObject({ title: "Raum 21 undefined", start: at(0), allDay: true });
  });

  it("with another time in the phrase «14h» and «1.30h» are its length", () => {
    expect(read("es", "vuelo 14h mañana a las 10:00")).toEqual({ title: "Vuelo", start: at(10), end: at(0, 0, 6), allDay: false });
    expect(read("es", "mañana 10:00 vuelo 14h")).toEqual({ title: "Vuelo", start: at(10), end: at(0, 0, 6), allDay: false });
    expect(read("es", "mañana reunión de 1h a las 9")).toEqual({ title: "Reunión", start: at(9), end: at(10), allDay: false });
    expect(read("es", "vuelo de 2h a las 10:00 mañana")).toEqual({ title: "Vuelo", start: at(10), end: at(12), allDay: false });
    expect(read("es", "mañana curso de 3h a las 16h")).toEqual({ title: "Curso", start: at(16), end: at(19), allDay: false });
    expect(read("es", "mañana cena de 10 a las 21:00")).toEqual({ title: "Cena de 10", start: at(21), end: at(22), allDay: false });
    expect(read("es", "mañana vuelo 14h a las 10:00")).toMatchObject({ start: at(10), end: at(0, 0, 6) });
    expect(read("pt", "amanhã curso de 3hs às 9")).toEqual({ title: "Curso", start: at(9), end: at(12), allDay: false });
    expect(read("pt", "amanhã curso 2hs às 16h")).toEqual({ title: "Curso", start: at(16), end: at(18), allDay: false });
    expect(read("pt", "amanhã plantão de 12hs às 7hs")).toEqual({ title: "Plantão", start: at(7), end: at(19), allDay: false });
    expect(read("pt", "amanhã plantão de 8hs às 9h")).toEqual({ title: "Plantão", start: at(9), end: at(17), allDay: false });
    expect(read("es", "vuelo 1.30h mañana a las 10:00").start).toEqual(at(10));
  });
});
