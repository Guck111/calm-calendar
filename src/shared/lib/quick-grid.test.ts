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
    ["fr", "vendredi 5 amis 9h", "Amis", at(5), at(14)],
    ["pt", "Sala 5 às 9 sex.", "Sala", at(5), at(9)],
    ["pt", "2 clientes 5 às 9 sex.", "2 clientes", at(5), at(9)],
    ["fr", "ven. cours 2h à 9h", "Cours", at(2), at(9)],
    ["fr", "ven. garde pendant 12h à 7 heures et demie", "Garde et demie", at(7), at(19)],
    ["ja", "金曜日 英会話 19時 50分", "英会話", at(19, 50), at(20, 50)],
    // at 8:00, or for eight hours
    ["es", "dormir 8 hs viernes", "Dormir", at(8), at(9)],
    ["es", "guardia 12hs viernes", "Guardia", at(12), at(13)],
  ])("%s: «%s» has an hour", (lang, phrase, title, start, end) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, end, allDay: false });
  });

  it.each<[GridLang, string, string, Date]>([
    ["en", "Dinner 6 Nov 10", "Dinner 6", at(0, 0, 10)],
    ["en", "Room 5 Nov 6", "Room 5", at(0)],
    ["en", "Room  5 Nov 6", "Room 5", at(0)],
    ["pt", "Lista do que vou ter. Sala 5", "Lista do que vou ter. Sala 5", at(0, 0, 4)],
    ["es", "viernes 3 hs taller", "Taller", at(0)],
    ["es", "viernes 9h taller", "Taller", at(0)],
    ["es", "cada 8 hs antibiótico viernes", "Cada 8 hs antibiótico", at(0)],
    ["es", "ayuno durante 8 hs viernes", "Ayuno", at(0)],
    ["es", "entrega en 8 hs viernes", "Entrega", at(0)],
    ["pt", "gotas a cada 8hs sexta", "Gotas a cada 8hs", at(0)],
    ["es", "Gotas Cada 8 hs, pastilla Cada 12 hs viernes", "Gotas Cada 8 hs, pastilla Cada 12 hs", at(0)],
    ["es", "antibiótico c/8 hs viernes", "Antibiótico c/8 hs", at(0)],
    ["es", "gotas cada 4 a 6 hs viernes", "Gotas cada 4 a 6 hs", at(0)],
    ["pt", "remédio de 8 em 8 hs sexta", "Remédio de 8 em 8 hs", at(0)],
    ["es", "pausa cada 30 min viernes", "Pausa cada 30 min", at(0)],
    ["pt", "gotas cada 12 horas sexta", "Gotas cada 12 horas", at(0)],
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
    ["en", "Dinner At 7 Nov 6", "Dinner", at(7), at(8)],
    ["en", "Fri 6 Nov 5 friends 7pm", "Fri 5 friends", at(19), at(20)],
    ["en", "From 9 Nov 6 to 11 gym", "Gym", at(9), at(11)],
    ["en", "Dinner 6 Nov 7 P.M.", "Dinner", at(19), at(20)],
    ["en", "Dinner 6 Nov 7 - 9 pm", "Dinner", at(19), at(21)],
    ["en", "Dinner 6 Nov 7 to 9 pm", "Dinner", at(19), at(21)],
    ["en", "fri 18 dinner at 5 Elm Street", "Dinner at 5 Elm Street", at(18), at(19)],
    ["en", "fri 5 friends at 7", "5 friends", at(7), at(8)],
    ["fr", "10h vendredi 5 amis", "5 amis", at(10), at(11)],
    ["fr", "4h Vendredi 5 amis", "5 amis", at(4), at(5)],
    ["pt", "9h sexta 3 pessoas", "3 pessoas", at(9), at(10)],
    ["fr", "vol 14h vendredi 9", "Vol 9", at(14), at(15)],
    ["fr", "déjeuner 12h le 6 novembre 4 invités", "Déjeuner 4 invités", at(12), at(13)],
    ["fr", "15h le 6 novembre 3 personnes", "3 personnes", at(15), at(16)],
    ["es", "cena a las 21 el 6 de noviembre 6 personas", "Cena 6 personas", at(21), at(22)],
    ["pt", "almoço 12h no dia 6 de novembro 4 pessoas", "Almoço 4 pessoas", at(12), at(13)],
    ["pt", "almoço às 12 dia 6/11 4 pessoas", "Almoço 4 pessoas", at(12), at(13)],
    ["pt", "almoço ao meio-dia 6 de novembro", "Almoço", at(12), at(13)],
    ["pt", "reunião do meio dia 6/11 com Ana", "Reunião com Ana", at(12), at(13)],
    ["pt", "voo de 14h sexta 9 hs", "Voo", at(9), at(23)],
    ["fr", "dentiste 9h vendredi 6", "Dentiste", at(9), at(10)],
    ["fr", "dentiste 9h vendredi 6 @Paris", "Dentiste", at(9), at(10)],
    ["fr", "déjeuner 12h vendredi 6 1h", "Déjeuner 6", at(12), at(13)],
    ["pt", "sexta 6 jantar 14h", "6 jantar", at(14), at(15)],
    ["pt", "sexta 13 #work jantar 14h", "13 jantar", at(14), at(15)],
    ["pt", "sexta 13 Jantar 14H", "13 Jantar", at(14), at(15)],
    ["fr", "dentiste 9H vendredi 6", "Dentiste", at(9), at(10)],
    ["fr", "vol 14h vendredi 9 Du Matin", "Vol", at(9), at(23)],
    ["en", "At 9 check-in at Fri 6", "Check-in", at(9), at(10)],
    ["pt", "ter. 10 jantar", "Jantar", at(10, 0, 10), at(11, 0, 10)],
    ["en", "Fri. 13 at 8 dinner", "Dinner", at(8, 0, 13), at(9, 0, 13)],
    ["en", "check-in at Fri. 13 at 9", "Check-in", at(9, 0, 13), at(10, 0, 13)],
    ["en", "Fri. 13 dinner at 8 with Ann", "13 dinner with Ann", at(8), at(9)],
    ["en", "fri 18 dinner at 5 Elm Street", "Dinner at 5 Elm Street", at(18), at(19)],
    ["ru", "пт. 13 в 8 ужин", "13 ужин", at(8), at(9)],
    ["uk", "пт. 13 о 21 вечеря", "13 вечеря", at(21), at(22)],
    ["be", "пт. 13 а 8 вячэра", "13 вячэра", at(8), at(9)],
    ["fr", "réunion ven. 13 15h", "Réunion 13", at(15), at(16)],
    ["fr", "ven. 13 ciné 15h", "13 ciné", at(15), at(16)],
    ["pt", "dentista sex. 9 8h", "Dentista 9", at(8), at(9)],
    ["es", "vie. 13 a las 20 reunión", "13 reunión", at(20), at(21)],
    ["pt", "sexta 13 jantar 9 hs", "Jantar", at(13), at(22)],
    ["en", "at 9 lunch fri 13 pizza", "Lunch 13 pizza", at(9), at(10)],
    ["fr", "garde pendant 12h vendredi 9", "Garde", at(9), at(21)],
    ["fr", "garde Pendant 8h vendredi 13", "Garde", at(13), at(21)],
    ["pt", "plantão durante 12h sexta 7", "Plantão", at(7), at(19)],
    ["pt", "jejum por 8h sexta 14", "Jejum", at(14), at(22)],
    ["fr", "salle 5 vendredi 24 à 9h", "Salle 5 24", at(9), at(10)],
    ["pt", "sala 5 sexta 25 às 10:30", "Sala 5 25", at(10, 30), at(11, 30)],
    ["es", "21h viernes 21 cena", "21 cena", at(21), at(22)],
    ["es", "cena 21 h 30 viernes", "Cena", at(21, 30), at(22, 30)],
    ["pt", "sexta 18 jantar", "Jantar", at(18), at(19)],
    ["en", "at 9 check-in at Fri 6", "Check-in", at(9), at(10)],
    ["es", "a las 9 hs viernes día 6 cena", "Día 6 cena", at(9), at(10)],
    ["pt", "almoço 12h sexta 6", "Almoço", at(12), at(13)],
    ["es", "a las 9 cena viernes 6", "Cena", at(9), at(10)],
    ["en", "Fri. 6 at 9 dinner", "Dinner", at(9), at(10)],
    ["ru", "пт. 6 в 9 ужин", "6 ужин", at(9), at(10)],
    ["pt", "voo De 14h sexta 9 hs", "Voo", at(9), at(23)],
    ["en", "carry-on 6 nov 10:00", "Carry-on", at(10), at(11)],
    ["en", "hands-on Nov 6 10:00 workshop", "Hands-on workshop", at(10), at(11)],
    ["fr", "rappelle-le 6 novembre à 10h", "Rappelle-le", at(10), at(11)],
    ["pt", "último dia 6 de novembro 10h", "Último dia", at(10), at(11)],
    ["es", "todo el día 6 de noviembre a las 10", "Todo el día", at(10), at(11)],
    ["fr", "ven. 2 clients 15h", "2 clients", at(15), at(16)],
    ["fr", "ven. 10 amis 15h", "10 amis", at(15), at(16)],
    ["pt", "sex. 2 visitas 9h", "2 visitas", at(9), at(10)],
    ["fr", "vendredi 9 vol 14h", "Vol", at(9), at(23)],
    ["fr", "ven. 18 ciné 2h", "Ciné", at(18), at(20)],
    ["en", "6 on Nov 6 #work to 11 gym", "Gym", at(6), at(11)],
    ["en", "9 on November 6th to 11 gym", "Gym", at(9), at(11)],
    ["fr", "vol 14h vendredi 9 #work", "Vol 9", at(14), at(15)],
    ["fr", "vol 14h vendredi 9 du matin", "Vol", at(9), at(23)],
    ["pt", "voo 14h sexta 9 da manhã", "Voo", at(9), at(23)],
    ["fr", "visite 10h vendredi 3 personnes", "Visite 3 personnes", at(10), at(11)],
    ["fr", "#work 10h vendredi 5 amis", "5 amis", at(10), at(11)],
    ["fr", "visite 10h #work vendredi 5 amis", "Visite 5 amis", at(10), at(11)],
    ["pt", "almoço 12h sexta 5 pessoas", "Almoço 5 pessoas", at(12), at(13)],
    ["pt", "aula 9h sexta 2 turmas", "Aula 2 turmas", at(9), at(10)],
    ["fr", "vendredi 3h réveil", "Réveil", at(3), at(4)],
    ["fr", "vendredi 2h du matin vol 9h", "Vol", at(2), at(11)],
    ["fr", "vendredi 5 amis 9h du matin", "5 amis", at(9), at(10)],
    ["fr", "cours de 2h vendredi à 19h", "Cours", at(19), at(21)],
    ["fr", "de 9h vendredi à 11h réunion", "Réunion", at(9), at(11)],
    ["es", "viernes 9 vuelo 14hs", "Vuelo", at(9), at(23)],
    ["hi", "आज शाम 7.30 मीटिंग", "मीटिंग", at(19, 30, 4), at(20, 30, 4)],
    ["ar", "غرفة 5 ساعة 10 الجمعة", "غرفة 5", at(10), at(11)],
    ["ar", "الجمعة ساعة 10 عشاء", "عشاء", at(10), at(11)],
    ["en", "from 9 fri #work to 11 sync", "Sync", at(9), at(11)],
    ["en", "7pm fri - 9pm dinner", "Dinner", at(19), at(21)],
    ["fr", "de 9h vendredi #Work à 11h", "", at(9), at(11)],
    ["ja", "金曜日 14時から #Work 15時まで会議", "会議", at(14), at(15)],
    ["es", "viernes 9hs a las 11hs clase", "Clase", at(9), at(11)],
    ["pt", "sexta 12hs às 14hs almoço", "Almoço", at(12), at(14)],
    ["pt", "sexta 6hs às 8hs corrida", "Corrida", at(6), at(8)],
    ["pt", "sexta plantão 12hs às 19hs", "Plantão", at(19), at(7, 0, 7)],
    ["es", "6/11 10hs acto", "Acto", at(10), at(11)],
    ["es", "a las 9 taller de 2h con Ana viernes", "Taller con Ana", at(9), at(11)],
    ["es", "viernes hasta las 12 hs trabajo", "Trabajo", at(12), at(13)],
    ["es", "dentista 10hs vie", "Dentista", at(10), at(11)],
    ["es", "viernes 9 guardia 12 hs", "Guardia", at(9), at(21)],
    ["es", "viernes 7 guardia 12 hs", "Guardia", at(7), at(19)],
    ["es", "de 9h viernes a 11h taller", "Taller", at(9), at(11)],
    ["es", "taller 9 a 11h viernes", "Taller", at(9), at(11)],
    ["es", "entre 9 viernes y 11h taller", "Taller", at(9), at(11)],
    ["de", "Freitag 18 Kino um 5 Ecken", "Kino um 5 Ecken", at(18), at(19)],
    ["es", "tomar pastilla cada 8 hs a las 9 viernes", "Tomar pastilla cada 8 hs", at(9), at(10)],
    ["es", "viernes 5 amigos 9 hs", "5 amigos", at(9), at(10)],
    ["ru", "пт к 9 утра врач", "Врач", at(9), at(10)],
    ["bn", "আজ সন্ধ্যা ৭.৩০ থেকে ৯.৩০ মিটিং", "মিটিং", at(19, 30, 4), at(21, 30, 4)],
  ])("%s: «%s»", (lang, phrase, title, start, end) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, end, allDay: false });
  });

  // the third review: a day inside a time, a length with «hs», a number of the title beside an hour
  it.each<[GridLang, string, string, Date, Date]>([
    ["ru", "работа с 9 утра в пятницу до 18:00", "Работа", at(9), at(18)],
    ["ru", "с 10 утра в пятницу до 6 вечера уборка", "Уборка", at(10), at(18)],
    ["ru", "встреча с 2 дня в пятницу до 4 дня", "Встреча", at(14), at(16)],
    ["ru", "ужин 19 пт до 21", "Ужин", at(19), at(21)],
    ["ru", "пт с 11 до 1 дня обед", "Обед", at(11), at(13)],
    ["ru", "пт с 10 до 2 ночи смена", "Смена", at(22), at(2, 0, 7)],
    ["ru", "поезд 11 ночи пт", "Поезд", at(23), at(0, 0, 7)],
    ["fr", "réunion 9h30 vendredi à 11h", "Réunion", at(9, 30), at(11)],
    ["fr", "salle 12 vendredi à 15h", "Salle 12", at(15), at(16)],
    ["fr", "quai 11 vendredi à 6h45 train", "Quai 11 train", at(6, 45), at(7, 45)],
    ["pt", "portão 14 sexta às 9h40 voo", "Portão 14 voo", at(9, 40), at(10, 40)],
    ["fr", "réunion 9 vendredi à 11h", "Réunion 9", at(11), at(12)],
    ["fr", "réunion 9 vendredi jusqu'à 11h", "Réunion", at(9), at(11)],
    ["fr", "de 9 vendredi à 11h réunion", "Réunion", at(9), at(11)],
    ["fr", "de vendredi 9h à 18h", "", at(9), at(18)],
    ["de", "Besprechung 9.30 Uhr Freitag bis 11 Uhr", "Besprechung", at(9, 30), at(11)],
    ["en", "dinner 7 fri - 9pm", "Dinner", at(19), at(21)],
    ["en", "call 2 fri to 3", "Call", at(2), at(3)],
    ["en", "dinner at @Joes 7 with Ann fri", "Dinner with Ann", at(7), at(8)],
    ["en", "meeting from fri 9.30 to 11", "Meeting", at(9, 30), at(11)],
    ["es", "curso de 8 hs el viernes a las 9 hs", "Curso", at(9), at(17)],
    ["es", "guardia 12 hs viernes 7 hs", "Guardia", at(7), at(19)],
    ["pt", "plantão 12hs sexta 7h", "Plantão", at(7), at(19)],
    ["pt", "plantão 24hs sexta às 7h", "Plantão", at(7), at(7, 0, 7)],
    ["pt", "9h sexta aula 8hs", "Aula", at(9), at(17)],
    ["es", "vie 10k 9 hs", "10k", at(9), at(10)],
    ["pt", "sex 10º aniversário 9hs", "10º aniversário", at(9), at(10)],
    ["ar", "غرفة 5 ساعة 10:30 الجمعة", "غرفة 5", at(10, 30), at(11, 30)],
    ["ar", "الجمعة ساعتين 9-11 اجتماع", "اجتماع", at(9), at(11)],
    ["ru", "смена 6 пт - 18:00", "Смена", at(6), at(18)],
    ["uk", "зміна 6 пт - 18:00", "Зміна", at(6), at(18)],
    ["be", "змена 6 пт - 18:00", "Змена", at(6), at(18)],
    ["en", "Room  5 Nov 6 at 7pm", "Room 5", at(19), at(20)],
    ["en", "fri 6:30-6pm shift", "Shift", at(6, 30), at(18)],
    ["en", "fri 12-6am shift", "Shift", at(0), at(6)],
    ["en", "fri 12-1pm lunch", "Lunch", at(12), at(13)],
    ["en", "dinner at 9 Nov 6 #work - 11", "Dinner", at(9), at(11)],
    ["ru", "пт с 6:30 до 6 вечера смена", "Смена", at(6, 30), at(18)],
    ["ru", "с 5 пт - 7 ужин", "Ужин", at(5), at(7)],
    ["uk", "з 5 пт - 7 вечеря", "Вечеря", at(5), at(7)],
    ["be", "з 5 пт - 7 вячэра", "Вячэра", at(5), at(7)],
    ["en", "from 3 fri - 5 gym", "Gym", at(3), at(5)],
    ["ru", "пт с 7 до 7:30 вечера звонок", "Звонок", at(19), at(19, 30)],
    ["uk", "пт з 7 до 7:30 вечора дзвінок", "Дзвінок", at(19), at(19, 30)],
    ["be", "пт з 7 да 7:30 вечара званок", "Званок", at(19), at(19, 30)],
    ["uk", "пт з 10 до 2 ночі зміна", "Зміна", at(22), at(2, 0, 7)],
    ["be", "пт з 10 да 2 ночы змена", "Змена", at(22), at(2, 0, 7)],
    ["ru", "пт в 12 ночи поезд", "Поезд", at(0), at(1)],
    ["ru", "пт в 2 ночи поезд", "Поезд", at(2), at(3)],
    ["es", "viernes 9 hs vuelo 14h", "Vuelo", at(9), at(23)],
    ["es", "viernes 9 hs vuelo 13h", "Vuelo", at(9), at(22)],
    ["es", "vuelo 14h viernes 9 hs", "Vuelo", at(9), at(23)],
    ["pt", "sexta 9h voo 14h", "Voo", at(9), at(23)],
    ["pt", "sexta 12h voo 14h", "Voo", at(12), at(2, 0, 7)],
    ["pt", "voo 14h sexta 9 hs", "Voo", at(14), at(23)],
    ["es", "llamada 2 viernes - 15h", "Llamada", at(2), at(15)],
    ["es", "entre 5 viernes y 7h taller", "Taller", at(5), at(7)],
    ["es", "ayuno 12 hs 6/11 9 hs", "Ayuno", at(9), at(21)],
    ["es", "ayuno 12 hs en 2 días 9 hs", "Ayuno", at(9), at(21)],
    ["es", "ayuno 12 hs 6 de noviembre de 2026 9 hs", "Ayuno", at(9), at(21)],
    ["es", "ayuno 12 hs viernes que viene 9 hs", "Ayuno", at(9), at(21)],
    ["ar", "عشاء 2 ساعة الجمعة 10", "عشاء", at(10), at(12)],
    ["ja", "午後 金曜日 7時 会議", "会議", at(19), at(20)],
    ["zh", "晚饭, 周五, 19点, 张三", "晚饭, 张三", at(19), at(20)],
    ["zh", "晚饭 周五 , 19点", "晚饭", at(19), at(20)],
    ["zh", "周五 3点  30分 开会", "开会", at(3, 30), at(4, 30)],
  ])("%s: «%s» is read whole", (lang, phrase, title, start, end) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start, end, allDay: false });
  });

  it.each<[GridLang, string, string]>([
    ["hi", "शुक्रवार सुबह 5.25 किमी दौड़", "सुबह 5.25 किमी दौड़"],
    ["ja", "牛乳 , 卵 金曜日", "牛乳 , 卵"],
    ["en", "book room for Friday 2h with Ann", "Book room with Ann"],
  ])("%s: «%s» is a whole day with its title", (lang, phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start: at(0), allDay: true });
  });

  it.each<[string, string]>([["rent $1200 Nov 6", "Rent $1200"], ["pay 50 Nov 6", "Pay 50"], ["pay $20 Nov 6", "Pay $20"], ["pay $20 Nov 6 - 2 people", "Pay $20 - 2 people"]])("en: «%s» keeps the sum", (phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], "en")).toMatchObject({ title, start: at(0), allDay: true });
  });

  it.each<[GridLang, string, string]>([
    ["en", "Room 5 Friday - 7 people", "Room 5 - 7 people"],
    ["ru", "кабинет 5 пт - 7 человек", "Кабинет 5 - 7 человек"],
    ["uk", "кабінет 5 пт - 7 людей", "Кабінет 5 - 7 людей"],
    ["be", "кабінет 5 пт - 7 чалавек", "Кабінет 5 - 7 чалавек"],
    ["de", "Raum 5 Freitag - 7 Personen", "Raum 5 - 7 Personen"],
    ["ja", "牛乳, パン, 金曜日", "牛乳, パン"],
    ["ja", "会議室5 金曜日 - 7人", "会議室5 - 7人"],
  ])("%s: «%s»: numbers on both sides of a day are no range", (lang, phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start: at(0), allDay: true });
  });

  it.each(["check-in at Fri. 6", "check-in at Fri. #work 6"])("en: «%s» is on Friday and has no hour, as up to 0.20.8", (phrase) => {
    expect(parseQuick(phrase, GRID_NOW, [], "en")).toMatchObject({ start: at(0), allDay: true });
  });

  it.each<[GridLang, string, string]>([
    ["pt", "bom dia 6 de novembro", "Bom dia"],
    ["pt", "primeiro dia 6 de novembro", "Primeiro dia"],
    ["es", "buen día 6 de noviembre", "Buen día"],
    ["es", "primer día 6 de noviembre", "Primer día"],
    ["es", "al medio día 6 de noviembre", "Al medio día"],
  ])("%s: «%s» keeps «dia» in its title", (lang, phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title, start: at(0), allDay: true });
  });

  it("pt: «sexta 6 Jantar» is a day and no hour, as up to 0.20.8", () => {
    expect(parseQuick("sexta 6 Jantar", GRID_NOW, [], "pt")).toMatchObject({ title: "6 Jantar", start: at(0), allDay: true });
  });

  it("fr: a length with «de» before the day is no hour", () => {
    expect(parseQuick("garde de 12h vendredi 9 amis", GRID_NOW, [], "fr")).toMatchObject({ start: at(9), end: at(21) });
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

  it("ru: the last number after a comma is the day, also before a calendar", () => {
    expect(parseQuick("кино, 14 #личное", GRID_NOW, [], "ru")).toMatchObject({ title: "Кино", start: at(0, 0, 14), allDay: true });
  });

  it.each<[GridLang, string, string]>([
    ["hi", "आज रात ₹9.50 चाय", "₹9.50 चाय"],
    ["hi", "आज शाम 5.10 किमी दौड़", "5.10 किमी दौड़"],
    ["hi", "आज शाम किराया 9.50", "किराया 9.50"],
    ["hi", "आज शाम किराया  9.50", "किराया 9.50"],
    ["bn", "আজ রাতে ৯.৫০ টাকা", "9.50 টাকা"],
  ])("%s: «%s» has no hour: the evening has a sum or a distance", (lang, phrase, title) => {
    expect(parseQuick(phrase, GRID_NOW, [], lang)).toMatchObject({ title: title.normalize("NFC"), start: at(0, 0, 4), allDay: true });
  });

  it("hi: a sum stays in the title beside an hour of this evening", () => {
    expect(parseQuick("किराया 9.50 रुपये आज रात 9 बजे", GRID_NOW, [], "hi")).toMatchObject({ title: "किराया 9.50 रुपये", start: at(21, 0, 4) });
    expect(parseQuick("मीटिंग आज शाम 7.30", GRID_NOW, [], "hi")).toMatchObject({ title: "मीटिंग", start: at(19, 30, 4) });
  });
});
