// The hour as people say it: a part of the day beside it, half past, a.m. and p.m., and a weekday with its day of the month
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { toDateKey, toTimeKey } from "./date";
import { parseQuick } from "./quick";
import { GRID_NOW } from "./quick-grid.test-utils";

const read = (lang: Lang, phrase: string): string => {
  const { title, start, end, allDay } = parseQuick(phrase, GRID_NOW, [], lang);
  return `${title} | ${toDateKey(start).slice(5)}${allDay ? "" : ` ${toTimeKey(start)}-${toTimeKey(end)}`}`;
};

const check = (rows: string) => rows.trim().split("\n").map((row) => row.split(" => ")).map(([asked, answer]) => [asked.slice(0, 2) as Lang, asked.slice(3), answer] as const);

describe("quick add: the hour as people say it", () => {
  it.each(check(`
ru завтра в 3 часа дня стоматолог => Стоматолог | 11-05 15:00-16:00
ru ужин в 7 часов вечера => Ужин | 11-04 19:00-20:00
ru завтра с 2 часов дня до 5 часов вечера склад => Склад | 11-05 14:00-17:00
ru завтра утром в 9 зарядка => Зарядка | 11-05 09:00-10:00
ru сегодня вечером в 8:30 бар => Бар | 11-04 20:30-21:30
ru вечером в 19:30 ужин завтра => Ужин | 11-05 19:30-20:30
ru днем в 2 обед завтра => Обед | 11-05 14:00-15:00
ru днём в 2 обед завтра => Обед | 11-05 14:00-15:00
ru завтра днём в 11 врач => Врач | 11-05 11:00-12:00
ru завтра в 10 часов дня врач => Врач | 11-05 10:00-11:00
ru завтра ночью в 11 поезд => Поезд | 11-05 23:00-00:00
ru завтра вечером в 7 часов кино => Кино | 11-05 19:00-20:00
ru Завтра Вечером в 8 кино => Кино | 11-05 20:00-21:00
ru кино завтра в 8 вечером => Кино | 11-05 20:00-21:00
uk вечеря о 7 годині вечора => Вечеря | 11-04 19:00-20:00
uk завтра з 2 години дня до 5 години вечора склад => Склад | 11-05 14:00-17:00
uk зранку о 9 зарядка завтра => Зарядка | 11-05 09:00-10:00
uk завтра вдень о 2 обід => Обід | 11-05 14:00-15:00
uk завтра вдень об 11 лікар => Лікар | 11-05 11:00-12:00
uk завтра вночі об 11 потяг => Потяг | 11-05 23:00-00:00
be вячэра а 7 гадзіне вечара => Вячэра | 11-04 19:00-20:00
be заўтра ўдзень а 2 абед => Абед | 11-05 14:00-15:00
be заўтра ўдзень а 11 лекар => Лекар | 11-05 11:00-12:00
be заўтра ўначы а 11 цягнік => Цягнік | 11-05 23:00-00:00
be вечарам а 8 кіно заўтра => Кіно | 11-05 20:00-21:00
en gym tomorrow at half past 7 => Gym | 11-05 07:30-08:30
en gym tomorrow half past 7 pm => Gym | 11-05 19:30-20:30
en dinner tonight at half past 7 => Dinner | 11-04 19:30-20:30
en vet tomorrow morning at 9:15 => Vet | 11-05 09:15-10:15
en friday afternoon at 3 call => Call | 11-06 15:00-16:00
en friday evening at 19:00 dinner => Dinner | 11-06 19:00-20:00
en flight tomorrow night at 11 => Flight | 11-05 23:00-00:00
en flight tomorrow night at 1 => Flight | 11-05 01:00-02:00
en flight friday night at 6 => Flight | 11-06 18:00-19:00
en flight friday afternoon at 9 => Flight | 11-06 09:00-10:00
en dinner tomorrow at half past 7 in the evening => Dinner | 11-05 19:30-20:30
en run tomorrow half past 7 in the morning => Run | 11-05 07:30-08:30
en movie tomorrow at half past 9 at night => Movie | 11-05 21:30-22:30
en movie tomorrow night at 9 pm => Movie | 11-05 21:00-22:00
de Tierarzt morgen früh um 9 => Tierarzt | 11-05 09:00-10:00
de Yoga morgen um halb 8 => Yoga | 11-05 07:30-08:30
de Essen morgen um halb 1 => Essen | 11-05 12:30-13:30
de Kino morgen Abend um halb 8 => Kino | 11-05 19:30-20:30
de Kino morgen um halb 8 am Abend => Kino | 11-05 19:30-20:30
de Anruf morgen Nachmittag um 3 => Anruf | 11-05 15:00-16:00
de Kino morgen Abend um 20:15 Uhr => Kino | 11-05 20:15-21:15
de Anruf Freitag Vormittag um 10 Uhr => Anruf | 11-06 10:00-11:00
de heute Abend um 8 Kino => Kino | 11-04 20:00-21:00
es dentista mañana 3pm => Dentista | 11-05 15:00-16:00
es dentista mañana a las 3:30 p. m. => Dentista | 11-05 15:30-16:30
es yoga mañana 9 am => Yoga | 11-05 09:00-10:00
es comida mañana 12pm => Comida | 11-05 12:00-13:00
es tren mañana 12am => Tren | 11-05 00:00-01:00
es taller mañana de 3 a 5pm => Taller | 11-05 15:00-17:00
es taller mañana de 3:30 a 5:15pm => Taller | 11-05 15:30-17:15
es taller mañana de 11 a 1pm => Taller | 11-05 11:00-13:00
es taller mañana de las 9 a las 11am => Taller | 11-05 09:00-11:00
es taller mañana 3-5pm => Taller | 11-05 15:00-17:00
es fiesta mañana de 11:15 a 11:45pm => Fiesta | 11-05 23:15-23:45
es guardia mañana de 5 a 5pm => Guardia | 11-05 05:00-17:00
es yoga mañana a las 7 y media de la tarde => Yoga | 11-05 19:30-20:30
es veterinario mañana por la mañana a las 9 => Veterinario | 11-05 09:00-10:00
es cine mañana por la noche a las 9:30 => Cine | 11-05 21:30-22:30
es vuelo mañana por la noche a la 1 => Vuelo | 11-05 01:00-02:00
es cita mañana por la tarde a las 5 => Cita | 11-05 17:00-18:00
es cena sábado 21h 10 personas => Cena 10 personas | 11-07 21:00-22:00
pt jantar sábado 21hs 10 pessoas => Jantar 10 pessoas | 11-07 21:00-22:00
es cena sábado 21h 30 => Cena | 11-07 21:30-22:30
fr vétérinaire demain matin à 9h => Vétérinaire | 11-05 09:00-10:00
fr appel demain matin à 12h => Appel | 11-05 12:00-13:00
fr ciné demain soir à 8h => Ciné | 11-05 20:00-21:00
fr vol demain soir à 1h => Vol soir | 11-05 01:00-02:00
fr ciné demain soir à 20h30 => Ciné | 11-05 20:30-21:30
fr appel vendredi après-midi à 3h15 => Appel | 11-06 15:15-16:15
fr demain à 3h de l'après-midi dentiste => Dentiste | 11-05 15:00-16:00
fr entre 2h et 4h de l’après-midi demain atelier => Atelier | 11-05 14:00-16:00
fr yoga demain à 7h et demie => Yoga | 11-05 07:30-08:30
fr cours de 2h et demie demain à 9h => Cours | 11-05 09:00-11:30
pt veterinário amanhã de manhã às 9 => Veterinário | 11-05 09:00-10:00
pt exame amanhã de manhã às 12h => Exame | 11-05 12:00-13:00
pt cinema sexta à noite às 8h30 => Cinema | 11-06 20:30-21:30
pt voo amanhã à noite às 2 => Voo | 11-05 02:00-03:00
pt ioga amanhã às 7 e meia => Ioga | 11-05 07:30-08:30
`))("%s: «%s»", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));

  it.each(check(`
ru вечером ужин в 8 завтра => Вечером ужин | 11-05 08:00-09:00
ru вечером с 7 до 9 кино завтра => Вечером кино | 11-05 07:00-09:00
ru вечером в 7 до 9 кино завтра => Вечером в кино | 11-05 07:00-09:00
uk увечері о 7 до 9 кіно завтра => Увечері о кіно | 11-05 07:00-09:00
be увечары а 7 да 9 кіно заўтра => Увечары а кіно | 11-05 07:00-09:00
ru завтра утром в 9-10 звонок => Утром в звонок | 11-05 09:00-10:00
ru завтра утром в 2 поликлинике приём в 10 => Утром в 2 поликлинике приём | 11-05 10:00-11:00
ru завтра вечером в 5 зале йога в 19 => Вечером в 5 зале йога | 11-05 19:00-20:00
ru завтра вечером в 5 зале йога в 19:00 => Вечером в 5 зале йога | 11-05 19:00-20:00
ru завтра в 5 зале вечером йога в 19 => 5 зале вечером йога | 11-05 19:00-20:00
be заўтра раніцай у 2 корпусе лекцыя а 10 => Раніцай у 2 корпусе лекцыя | 11-05 10:00-11:00
uk завтра ввечері о 5 залі йога о 19 => Ввечері о 5 залі йога | 11-05 19:00-20:00
en tomorrow evening at 5 Guys at 7pm => Evening at 5 Guys | 11-05 19:00-20:00
en tomorrow evening at 5 Guys at 19:00 => Evening at 5 Guys | 11-05 19:00-20:00
de morgen Abend um 5 Freunde um 19 Uhr => Abend Freunde um 19 Uhr | 11-05 05:00-06:00
es mañana por la noche a las 5 cena 21h => La noche cena | 11-05 05:00-02:00
fr demain soir à 7h jusqu'à 9h cours => Soir cours | 11-05 07:00-09:00
pt amanhã à noite às 5 festa às 21h => Noite festa | 11-05 05:00-02:00
en every morning at 9 vitamins => Every morning vitamins | 11-05 09:00-10:00
en coffee morning friday at 10 => Coffee morning | 11-06 10:00-11:00
en friday morning at 9-10 call => Morning at call | 11-06 09:00-10:00
es ensayo mañana 2 horas y media => Ensayo y media | 11-05
fr demain matin réunion à 9h => Matin réunion | 11-05 09:00-10:00
`))("%s: «%s» stays as it was: what the words belong to is not clear", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));
});

describe("quick add: a weekday with its day of the month", () => {
  it.each(check(`
en Friday 13 at 8 dinner => Dinner | 11-13 08:00-09:00
en on Friday the 13th at 8 dinner => Dinner | 11-13 08:00-09:00
en dinner 7pm Fri 13 => Dinner | 11-13 19:00-20:00
en dinner 7 pm Fri 13 => Dinner | 11-13 19:00-20:00
en dinner next Fri 13 at 8 with Ann => Dinner with Ann | 11-13 08:00-09:00
en dinner on Fri 13 at 8 with Ann => Dinner with Ann | 11-13 08:00-09:00
en 19:00 dinner fri 6 #work @Rome => Dinner | 11-06 19:00-20:00
en dinner Fri. 4 at 8 => Dinner | 12-04 08:00-09:00
fr dentiste 15h vendredi 13 => Dentiste | 11-13 15:00-16:00
es cita 15h viernes 13 => Cita | 11-13 15:00-16:00
pt reunião às 19h sexta 13 => Reunião | 11-13 19:00-20:00
fr dentiste 9h mardi 10 => Dentiste | 11-10 09:00-10:00
es cita 15h martes 10 => Cita | 11-10 15:00-16:00
es dentista 15h el martes 10 => Dentista | 11-10 15:00-16:00
pt reunião 9h segunda 9 => Reunião | 11-09 09:00-10:00
pt reunião às 19h sexta-feira 13 => Reunião | 11-13 19:00-20:00
en 1 on 1 Friday 13 at 3pm => 1 on 1 | 11-13 15:00-16:00
en 2 on 2 Saturday 14 at 10am => 2 on 2 | 11-14 10:00-11:00
de Zahnarzt Freitag 13 um 8 => Zahnarzt | 11-13 08:00-09:00
de Dienstag 10 um 15 Uhr Zahnarzt => Zahnarzt | 11-10 15:00-16:00
de Zahnarzt 15 Uhr, Dienstag 10. => Zahnarzt | 11-10 15:00-16:00
`))("%s: «%s»", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));

  it.each(check(`
en fri 6 friends at 7 => 6 friends | 11-06 07:00-08:00
en fri 13 dinner at 5 Elm Street => Dinner at 5 Elm Street | 11-06 13:00-14:00
en fri 18 cinema => Cinema | 11-06 18:00-19:00
en cinema fri 13 => Cinema | 11-06 13:00-14:00
en format 8 fri 13 => Format 8 | 11-06 13:00-14:00
en cinema 2h fri 13 => Cinema | 11-06 13:00-15:00
fr mardi 10 à 12 réunion => Réunion | 11-10 10:00-12:00
pt segunda 9 às 11h reunião => Reunião | 11-09 09:00-11:00
fr vendredi 9 à 11h réunion => Réunion | 11-06 09:00-11:00
fr vendredi 6 amis 19h => 6 amis | 11-06 19:00-20:00
es vuelo 14h viernes 9 => Vuelo | 11-06 09:00-23:00
pt plantão 8hs sexta 13 => Plantão | 11-06 13:00-21:00
fr garde de 12h vendredi 13 => Garde | 11-06 13:00-01:00
`))("%s: «%s»: the number is no day of the month", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));

  it.each(check(`
ru завтра в 4 часа вечера чай => Чай | 11-05 16:00-17:00
ru завтра в 3 часа вечера чай => Чай | 11-05 15:00-16:00
ru завтра в 11 часов дня чай => Чай | 11-05 11:00-12:00
ru завтра вечером в 4 чай => Чай | 11-05 16:00-17:00
ru завтра к 4 часам вечера отчёт => К 4 часам вечера отчёт | 11-05
uk завтра о 4 годині вечора чай => Чай | 11-05 16:00-17:00
be заўтра а 4 гадзіне вечара чай => Чай | 11-05 16:00-17:00
en tomorrow half past 4 in the evening tea => Tea | 11-05 16:30-17:30
en tomorrow night at 6 flight => Flight | 11-05 18:00-19:00
es vuelo mañana a las 4 y media de la noche => Vuelo | 11-05 04:30-05:30
pt voo amanhã às 4 e meia da noite => Voo | 11-05 04:30-05:30
fr thé demain soir à 4h => Thé | 11-05 16:00-17:00
de tee morgen abend um 4 => Tee | 11-05 16:00-17:00
`))("an early evening and a late night: %s %s", (lang, phrase, expected) => {
    expect(read(lang, phrase)).toBe(expected);
  });

  it.each(check(`
ru завтра в 12 часов вечера чай => Вечера чай | 11-05
ru завтра вечером в 12 чай => Вечером чай | 11-05 12:00-13:00
ru завтра вечером в 2 чай => Вечером чай | 11-05 02:00-03:00
en tomorrow half past 12 at night flight => Half past 12 at night flight | 11-05
en tomorrow night at 5 flight => Night flight | 11-05 05:00-06:00
en tomorrow night at 4 flight => Night flight | 11-05 04:00-05:00
en tomorrow evening at 1 tea => Evening tea | 11-05 01:00-02:00
en tomorrow afternoon at 0 tea => Afternoon tea | 11-05 00:00-01:00
de tee morgen abend um 12 => Tee abend | 11-05 12:00-13:00
`))("an hour the part of the day does not fit: the word stays to be seen: %s %s", (lang, phrase, expected) => {
    expect(read(lang, phrase)).toBe(expected);
  });

  it.each(check(`
en 1:1 tomorrow evening at 8 => 1:1 | 11-05 20:00-21:00
en tomorrow evening at 7 with 2 American clients => With 2 American clients | 11-05 19:00-20:00
en dinner sunday evening at 8 2 friends => Dinner 2 friends | 11-08 20:00-21:00
en call tomorrow at half past 7pm => Call | 11-05 19:30-20:30
en call tomorrow half past 7 a.m. => Call | 11-05 07:30-08:30
en call tomorrow half past 7 pm in the evening => Call | 11-05 19:30-20:30
en tomorrow evening at 9pm flight => Flight | 11-05 21:00-22:00
en tomorrow morning at 9am flight => Flight | 11-05 09:00-10:00
en tomorrow afternoon at 12pm flight => Flight | 11-05 12:00-13:00
en tomorrow night at 5am flight => Flight | 11-05 05:00-06:00
en tomorrow night at 6pm flight => Flight | 11-05 18:00-19:00
es guardia mañana de 14 a 4am => Guardia | 11-05 14:00-04:00
es guardia mañana de 00 a 3pm => Guardia | 11-05 00:00-15:00
es guardia mañana de 12 a 3pm => Guardia | 11-05 12:00-15:00
fr demain soir à 8h dîner 2h => Dîner | 11-05 20:00-22:00
fr vendredi soir à 8h cinéma 2h30 => Cinéma | 11-06 20:00-22:30
fr demain après-midi à 3h réunion 1h30 => Réunion | 11-05 15:00-16:30
pt amanhã à noite às 8 jantar 2h => Jantar | 11-05 20:00-22:00
pt amanhã à tarde às 3 reunião 1h30 => Reunião | 11-05 15:00-16:30
es mañana por la noche a las 8 cena 1h30 => Cena | 11-05 20:00-21:30
es 3pm dentista con Ana mañana => Dentista con Ana | 11-05 15:00-16:00
es dentista 2h mañana 3pm => Dentista | 11-05 15:00-17:00
es mañana 3pm pagar 10.50 => Pagar 10.50 | 11-05 15:00-16:00
es cita mañana 3pm y 5pm => Cita y 5pm | 11-05 15:00-16:00
es mañana de 9am a 5pm trabajo => Trabajo | 11-05 09:00-17:00
es mañana 3pm-5pm reunión => Reunión | 11-05 15:00-17:00
es mañana de 3 pm a 5 pm reunión => Reunión | 11-05 15:00-17:00
es reunión mañana desde las 3pm hasta las 5pm => Reunión | 11-05 15:00-17:00
es mañana 9 a.m. a 5 p.m. trabajo => Trabajo | 11-05 09:00-17:00
es turno mañana 10pm a 6am => Turno | 11-05 22:00-06:00
es reunión mañana entre las 3pm y las 5:30pm => Reunión | 11-05 15:00-17:30
fr rangée 5 à 9h demain => Rangée | 11-05 05:00-09:00
pt fila 5 às 9 amanhã => Fila | 11-05 05:00-09:00
`))("%s: «%s»: what is no hour does not stop it", (lang, phrase, expected) => {
    expect(read(lang, phrase)).toBe(expected);
  });

  it.each(check(`
ru завтра утром в 2 кабинете встреча 9 утра => Утром в 2 кабинете встреча | 11-05 09:00-10:00
ru завтра вечером в 5 зале йога 7 вечера => Вечером в 5 зале йога | 11-05 19:00-20:00
ru завтра утром в 2 поликлинике приём 10.30 => Утром в 2 поликлинике приём | 11-05 10:30-11:30
uk завтра вранці о 2 кабінет 9 ранку => Вранці о 2 кабінет | 11-05 09:00-10:00
be заўтра раніцай а 2 кабінет 9 раніцы => Раніцай а 2 кабінет | 11-05 09:00-10:00
en workshop tomorrow evening at 7 pm to 21 => Workshop evening | 11-05 19:00-21:00
de Training morgen Abend um 7 Uhr bis 9 => Training Abend | 11-05 07:00-09:00
pt encontro amanhã à noite às 8 h até 11 => Encontro à noite | 11-05 08:00-11:00
es planta mañana por la tarde a las 2 cita 10:30 => Planta por la tarde cita 10:30 | 11-05 02:00-03:00
pt sala amanhã à tarde às 2 consulta 10:30 => Sala à tarde consulta 10:30 | 11-05 02:00-03:00
es cita a las 9 mañana 3pm => Cita 3pm | 11-05 09:00-10:00
es cita a las 9 mañana entre 3pm y 5pm => Cita entre 3pm y 5pm | 11-05 09:00-10:00
es cena mañana por la noche a las 8 h a 11 => Cena por la noche | 11-05 08:00-11:00
en tomorrow morning at 9pm flight => Morning flight | 11-05 21:00-22:00
en tomorrow evening at 9am flight => Evening flight | 11-05 09:00-10:00
en tomorrow morning at 12pm flight => Morning flight | 11-05 12:00-13:00
en tomorrow afternoon at 11am flight => Afternoon flight | 11-05 11:00-12:00
en tomorrow evening at 12pm flight => Evening flight | 11-05 12:00-13:00
en tomorrow night at 6am flight => Night flight | 11-05 06:00-07:00
en tomorrow night at 5pm flight => Night flight | 11-05 17:00-18:00
ru завтра кабинет в 2 утром приём 10:30 => Кабинет в 2 утром приём | 11-05 10:30-11:30
en flight tomorrow half past 9 am at night => Flight half past at night | 11-05 09:00-10:00
de Flug morgen früh um 21 Uhr => Flug früh | 11-05 21:00-22:00
fr vol demain matin à 20h => Vol matin | 11-05 20:00-21:00
ru завтра утром в 21 чай => Утром чай | 11-05 21:00-22:00
ja 会議\ue001 明日 9時 => 会議\ue001 | 11-05 09:00-10:00
en meeting\ue001 tomorrow 9am => Meeting\ue001 | 11-05 09:00-10:00
`.replaceAll("\\ue001", "\ue001")))("%s: «%s» is read as before, another hour, a range, or a part of the day against the hour", (lang, phrase, expected) => {
    expect(read(lang, phrase)).toBe(expected);
  });

  it.each(check(`
en 1:1 Fri 13 => 1:1 | 11-06 13:00-14:00
en party Friday the 13th at noon => Party | 11-13 12:00-13:00
en test undefined Friday 13 at 8 => Test undefined | 11-13 08:00-09:00
fr réunion mardi 10 à 12 hôtel => Réunion hôtel | 11-10 10:00-12:00
fr réunion mardi 10 à 12 hôpital => Réunion hôpital | 11-10 10:00-12:00
fr GARDE DE 12H VENDREDI 13 => GARDE | 11-06 13:00-01:00
en sat 5 friends, Friday 13 => Sat friends, 13 | 11-06 05:00-06:00
fr sam 5 amis, vendredi 13 => Sam amis, 13 | 11-06 05:00-06:00
en fri 13, mon 9 gym => Fri 13, gym | 11-09 09:00-10:00
en fri 13, tomorrow 9 gym => Fri 13, gym | 11-05 09:00-10:00
es 16h de estudio viernes 13 => Estudio | 11-06 13:00-05:00
`))("a weekday with a number, by the hour the parser itself finds: %s «%s»", (lang, phrase, expected) => {
    expect(read(lang, phrase)).toBe(expected);
  });

  it("\"next\" is never today, and the date is one of the next five such weekdays", () => {
    const from = (now: Date, phrase: string, lang: Lang = "en") => toDateKey(parseQuick(phrase, now, [], lang).start);
    const friday = new Date(2026, 1, 13, 7);
    expect(["Friday 13 at 8", "next Friday the 13th at 8"].map((said) => from(friday, `meeting ${said}`))).toEqual(["2026-02-13", "2026-03-13"]);
    expect(from(friday, "reunión 15h el próximo viernes 13", "es")).toBe("2026-03-13");
    // 28 days on, and 35: the sixth Friday
    expect(from(new Date(2026, 0, 16, 7), "meeting Friday 13 at 8")).toBe("2026-02-13");
    expect(from(new Date(2026, 0, 9, 7), "meeting Friday 13 at 8")).toBe("2026-01-09");
  });

  it("a number of people after an hour is no other hour", () => {
    for (const [people, one] of [["amigos", "amigos"], ["amigas", "amigas"], ["invitados", "invitados"], ["pax", "pax"], ["clientes", "clientes"], ["niños", "niños"]])
      expect([people, read("es", `cena sábado 21h 10 ${people}`)]).toEqual([people, `Cena 10 ${one} | 11-07 21:00-22:00`]);
  });

  it("the name of a calendar or a place is not read as a time", () => {
    const calendars = [{ id: "own", name: "grupo-3pm privado" }, { id: "shared", name: "grupo-15:00 compartido" }];
    const draft = (phrase: string, lang: Lang) => {
      const { calendarId, location, title } = parseQuick(phrase, GRID_NOW, calendars, lang);
      return [calendarId, location, title, read(lang, phrase).slice(-17)];
    };
    expect(draft("cita mañana a las 9 #grupo-3pm @Sala-3pm", "es")).toEqual(["own", "Sala-3pm", "Cita", "11-05 09:00-10:00"]);
    expect(draft("#grupo-3pm cita mañana a las 9", "es")).toEqual(["own", undefined, "Cita", "11-05 09:00-10:00"]);
    expect(draft("cita mañana @Sala-3pm", "es")[1]).toBe("Sala-3pm");
    expect(draft("cita mañana a las 9 de 3 a 5pm @de_3_a_5pm", "es")[1]).toBe("de 3 a 5pm");
    expect(parseQuick("lunch tomorrow at 1 @Friday 13 at 8", GRID_NOW, [], "en").location).toBe("Friday");
  });
});

describe("quick add: a form that stands in the phrase twice", () => {
  const DAYS: Partial<Record<Lang, { day: string; hour: string; dated: string[]; words: string[] }>> = {
    en: { day: "monday", hour: "at 9", dated: ["friday 13", "wed 11", "sun 15"], words: ["about party", "lunch,", "for"] },
    de: { day: "Montag", hour: "um 9 Uhr", dated: ["Freitag 13", "Mittwoch 11", "So 15"], words: ["für die Party", "Essen,", "für"] },
    es: { day: "lunes", hour: "a las 9h", dated: ["viernes 13", "el miércoles 11", "dom 15"], words: ["sobre la fiesta", "comida,", "para"] },
    fr: { day: "lundi", hour: "à 9h", dated: ["vendredi 13", "mercredi 11", "dim 15"], words: ["pour la fête", "repas,", "pour"] },
    pt: { day: "segunda", hour: "às 9h", dated: ["sexta 13", "quarta 11", "dom 15"], words: ["sobre a festa", "almoço,", "para"] },
  };
  it.each(Object.entries(DAYS) as [Lang, NonNullable<(typeof DAYS)[Lang]>][])("%s: the day said first is the day, a later weekday with its number stays in the title", (lang, { day, hour, dated, words }) => {
    for (const said of [`${day} ${hour}`, `${hour} ${day}`])
      for (const other of dated)
        for (const word of words) {
          const phrase = `call ${said} ${word} ${other}`;
          expect([phrase, read(lang, phrase).split(" | ")[1]]).toEqual([phrase, "11-09 09:00-10:00"]);
        }
  });

  it.each(check(`
en rehearsal sat 7 at 8, fri 13 at 7 => Rehearsal , fri 13 at 7 | 11-07 08:00-09:00
en Friday 13 at 8 dinner, monday call => Dinner, monday call | 11-13 08:00-09:00
en Friday 13 at 7 at St Mary's church concert => St Mary's church concert | 11-13 07:00-08:00
en friday 13 at 8 pm Street party => Street party | 11-13 20:00-21:00
en friday 13 at 8 for road trip => Road trip | 11-13 08:00-09:00
en friday 13 at 7 tennis court => Tennis court | 11-13 07:00-08:00
`))("%s: «%s»: the first is the day, a later one and a house number stay in the title", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));

  // the parsers choose one of two hours by how it is written: a form written another way would change their choice
  it.each(check(`
en flight 9am fri 6 return sun 8 => Flight 6 return sun 8 | 11-06 09:00-10:00
en dinner friday 8pm, lunch sun 8 => Dinner , lunch sun 8 | 11-06 20:00-21:00
en call monday 9 at 5 Elm Street => Call at 5 Elm Street | 11-09 09:00-10:00
en call monday 9 at 5 High Park Road visit => Call at 5 High Park Road visit | 11-09 09:00-10:00
en call monday 9 at 5 King's Road => Call at 5 King's Road | 11-09 09:00-10:00
en call monday 9 at 15 High St => Call at 15 High St | 11-09 09:00-10:00
de Lernen Montag um 18 Uhr für Mittwoch 11 => Lernen für Mittwoch 11 | 11-09 18:00-19:00
ru завтра утром в 9 и вечером в 8 таблетки => Утром и вечером в 8 таблетки | 11-05 09:00-10:00
ru завтра вечером в 7 ужин, вечером в 9 кино => Вечером ужин, вечером в 9 кино | 11-05 07:00-08:00
ru завтра в 9 утром врач, в 7 утром бег => Утром врач, в 7 утром бег | 11-05 09:00-10:00
ru завтра в 9 часов утра врач, в 5 часов вечера кино => Утра врач, в 5 часов вечера кино | 11-05
ru завтра в 7 часов вечера ужин, в субботу утром в 9 рынок => Вечера ужин, в субботу утром рынок | 11-05 09:00-16:00
ru завтра в 7 часов вечера ужин, в 8 вечером кино => Вечера ужин, вечером кино | 11-05 08:00-15:00
uk завтра після 4 години дня йога, ввечері о 8 кіно => Після дня йога, ввечері кіно | 11-05 08:00-12:00
ru завтра в 11 часов дня врач, в 5 часов вечера кино => Дня врач, в 5 часов вечера кино | 11-05
en gym tomorrow morning at 7 and dinner tomorrow night at 8 => Gym morning at 7 and dinner tomorrow night | 11-05 08:00-09:00
en call friday morning at 10 and drinks friday night at 9 => Call morning at 10 and drinks friday night | 11-06 09:00-10:00
ru йога завтра утром в 7 и ужин завтра вечером в 8 => Йога утром в 7 и ужин завтра вечером | 11-05 08:00-09:00
uk йога завтра вранці о 7 і вечеря завтра ввечері о 8 => Йога вранці о 7 і вечеря завтра ввечері | 11-05 08:00-09:00
be ёга заўтра раніцай а 7 і вячэра заўтра ўвечары а 8 => Ёга раніцай а 7 і вячэра заўтра ўвечары | 11-05 08:00-09:00
ru завтра с 9 часов до 6 часов вечера работа => До 6 часов вечера работа | 11-05
uk завтра з 9 годин до 6 годин вечора робота => До 6 годин вечора робота | 11-05
be заўтра з 9 гадзін да 6 гадзін вечара праца => Да 6 гадзін вечара праца | 11-05
ru завтра в 9 часов врач, в 5 часов вечера кино => Врач, в 5 часов вечера кино | 11-05
ru завтра врач в 9 часов и в 5 часов вечера кино => Врач в и в 5 часов вечера кино | 11-05
ru завтра встреча в 7 корпусе, в 4 часа дня => Встреча корпусе, в дня | 11-05 07:00-11:00
ru встреча завтра в 3 кабинете, в 2 часа дня => Встреча кабинете, в дня | 11-05 03:00-05:00
ru завтра лекция в 12 аудитории, в 2 часа дня => Лекция аудитории, в дня | 11-05 12:00-14:00
ru завтра в 9 совещание, в 5 часов вечера кино => Совещание, в вечера кино | 11-05 09:00-14:00
uk завтра лекція о 9 аудиторії, о 2 годині дня => Лекція аудиторії, о 2 годині дня | 11-05 09:00-10:00
be заўтра а 9 снеданне, а 5 гадзіне вечара кіно => Снеданне, а 5 гадзіне вечара кіно | 11-05 09:00-10:00
ru завтра в 9 врач, в 5 часов вечера кино => Врач, в вечера кино | 11-05 09:00-14:00
ru завтра днём в 7 обед, в 5 часов вечера кино => Днём обед, в вечера кино | 11-05 07:00-12:00
ru завтра в 9-10 врач, в 5 часов вечера кино => Врач, в вечера кино | 11-05 09:00-10:00
ru завтра в 2 кабинете в 3 часа дня врач => Кабинете в дня врач | 11-05 02:00-05:00
ru завтра после 9 часов утра звонок => После утра звонок | 11-05
ru к 9 часам утра завтра врач => К 9 часам утра врач | 11-05
uk завтра вранці о 9 лікар, ввечері о 7 кіно => Вранці лікар, ввечері о 7 кіно | 11-05 09:00-10:00
be заўтра раніцай а 9 лекар, увечары а 7 кіно => Раніцай лекар, увечары а 7 кіно | 11-05 09:00-10:00
en pills tomorrow morning at 8 and tomorrow night at 8 => Pills morning at 8 and tomorrow night | 11-05 08:00-09:00
de Kino morgen Abend um 7 und Freitag früh um 9 Arzt => Kino Abend und Freitag früh um 9 Arzt | 11-05 07:00-08:00
de Freitag Abend von halb 8 bis halb 10 Kino => Abend von halb 8 bis halb 10 Kino | 11-06
de Freitag Abend halb 8 bis 10 Uhr Kino => Abend halb Kino | 11-06 08:00-10:00
de Freitag Abend halb 8 bis 22:15 Kino => Abend halb Kino | 11-06 08:00-22:15
de Freitag Abend halb 11 bis 1 Uhr Kino => Abend halb Kino | 11-06 11:00-01:00
de heute Nachmittag halb 8 bis halb 10 Yoga => Nachmittag halb 8 bis halb 10 Yoga | 11-04
de Freitag Abend halb 8 bis 12 Party => Abend halb Party | 11-06 08:00-12:00
de Freitag Abend halb 8 bis 7 Uhr Party => Abend halb Party | 11-06 08:00-07:00
de morgen Vormittag halb 10 bis 9 Messe => Vormittag halb Messe | 11-05 10:00-09:00
en tomorrow afternoon from half past 7 to 9 gym => Afternoon from half past gym | 11-05 07:00-09:00
de Mittwoch Nachmittag halb 3 Uhr bis 4 Uhr Arzt => Nachmittag halb Arzt | 11-04 03:00-04:00
de Mittwoch Nachmittag halb 3 Uhr bis halb 4 Uhr Arzt => Nachmittag halb bis halb 4 Uhr Arzt | 11-04 03:00-04:00
de abends Essen morgen halb 8 => Abends Essen halb 8 | 11-05
en friday evening after half past 7 dinner => Evening after half past 7 dinner | 11-06
de Freitag Abend halb 1 Bar => Abend halb 1 Bar | 11-06
de Abend halb 8 Essen morgen => Abend halb 8 Essen | 11-05
de Abend um halb 8 Essen morgen => Abend um halb 8 Essen | 11-05
de Abend von halb 8 bis halb 10 Essen morgen => Abend von halb 8 bis halb 10 Essen | 11-05
en tomorrow evening half past 7 to 10 cinema => Evening half past cinema | 11-05 07:00-10:00
en tomorrow evening from half past 7 to half past 9 cinema => Evening from half past 7 to half past 9 cinema | 11-05
en tomorrow night half past 12 bar => Night half past 12 bar | 11-05
en every evening half past 7 pills => Every evening half past 7 pills | 11-04
en party evening from half past 7 to half past 9 tomorrow => Party evening from half past 7 to half past 9 | 11-05
es martes 5 a 7pm futbol => 7pm futbol | 11-10 05:00-06:00
es lunes de 5pm a 7 clase => 5pm a 7 clase | 11-09
es cita mañana a las 9, clase 5 a 7pm => Cita , clase 5 a 7pm | 11-05 09:00-10:00
es reunión mañana a las 10 sala 3 a 5pm => Reunión sala 3 a 5pm | 11-05 10:00-11:00
es lunes 8 a 10am y 5 a 7pm clase => 10am y 5 a 7pm clase | 11-09 08:00-09:00
es lunes 5pm a 7 clase => 5pm a 7 clase | 11-09
es martes de 5pm a 7h clase => 5pm a clase | 11-10
es lunes de 9am a 5 trabajo => 9am a 5 trabajo | 11-09
es lunes de 9am a 11:30 trabajo => 9am a trabajo | 11-09 11:30-12:30
es lunes de 9am a 14 trabajo => 9am a 14 trabajo | 11-09
es lunes de 10pm a 6 turno => 10pm a 6 turno | 11-09
es lunes de 8pm a 12 fiesta => 8pm a 12 fiesta | 11-09
es lunes de 9am a 9 turno => 9am a 9 turno | 11-09
es lunes de 5pm a 5 turno => 5pm a 5 turno | 11-09
es lunes de 3pm a 14 turno => 3pm a 14 turno | 11-09
es cita a las 9 mañana entre las 3 y las 5pm => Cita entre las 3 y las 5pm | 11-05 09:00-10:00
es lunes de 10am a 12 turno => 10am a 12 turno | 11-09
es reunión mañana entre las 3 y las 5 pm => Reunión entre las 3 y las 5 pm | 11-05
fr demain de 2h de l'après-midi à 4h de l'après-midi atelier => De l'après- à 4h de l'après-midi atelier | 11-05 12:00-14:00
fr demain de 2h30 de l'après-midi à 4h de l'après-midi atelier => De l'après- à 4h de l'après-midi atelier | 11-05 12:00-14:30
en call saturday at 9 about party friday 13 => Call saturday about party 13 | 11-06 09:00-10:00
de Anruf Samstag um 9 Uhr wegen Party Freitag 13 => Anruf Samstag wegen Party 13 | 11-06 09:00-10:00
en pills tomorrow morning at 8 and tomorrow night at 9 => Pills morning at 8 and tomorrow night | 11-05 09:00-10:00
en gym tomorrow morning at 9 and friday evening half past 7 call => Gym morning and friday evening half past 7 call | 11-05 09:00-10:00
ru завтра в 7 часов вечера кино, в 9 часов утра врач => Вечера кино, в 9 часов утра врач | 11-05
ru завтра в 9 утра врач, в 11 часов дня обед => Врач, в дня обед | 11-05 09:00-20:00
es mañana a las 9 cita y de 3pm a 5 clase => Cita y de 3pm a 5 clase | 11-05 09:00-10:00
fr demain réunion à 9h, de 2h de l'après-midi à 4h de l'après-midi atelier => Réunion à , de 2h de l'après- à 4h de l'après-midi atelier | 11-05 12:00-21:00
ru завтра встреча в 2 кабинете, в 5 часов вечера => Встреча кабинете, в вечера | 11-05 02:00-07:00
ru завтра утром в 2 поликлинике, приём в 5 часов вечера => Утром поликлинике, приём в вечера | 11-05 02:00-07:00
en tomorrow morning half past 7 to 7:45 breakfast => Morning half past breakfast | 11-05 07:00-07:45
en tomorrow evening half past 7 to 19:45 call => Evening half past call | 11-05 07:00-19:45
en tomorrow morning from half past 7 to 8pm shift => Morning from half past shift | 11-05 19:00-20:00
en tomorrow evening half past 7 to 8.45 dinner => Evening half past 7 to 8.45 dinner | 11-05
en meet monday 9 at 5 West Elm Street => Meet at 5 West Elm Street | 11-09 09:00-10:00
en call monday 9 at 15 King's Road => Call at 15 King's Road | 11-09 09:00-10:00
en call friday 13 at 8 north main street => Call at 8 north main street | 11-06 13:00-14:00
es mañana de 3pm a las 5 clase => 3pm clase | 11-05 05:00-06:00
es mañana de 9am a las 5 trabajo => 9am trabajo | 11-05 05:00-06:00
fr demain de 2 heures de l'après-midi à 4 heures de l'après-midi atelier => De l'après- à 4 heures de l'après-midi atelier | 11-05 12:00-14:00
uk завтра після 9 години ранку до 6 години вечора => Після ранку до 6 години вечора | 11-05
be заўтра пасля 9 гадзін раніцы да 6 гадзін вечара => Пасля раніцы да 6 гадзін вечара | 11-05
de Essen halb 8 am Freitagabend => Essen halb 8 am Freitagabend | 11-04
de Essen heute abends halb 8 => Essen abends halb 8 | 11-04
en call half past 2 tomorrow afternoon => Call half past 2 afternoon | 11-05
en call monday 9 at 12 Baker St #work => Call at 12 Baker St | 11-09 09:00-10:00
en call monday 9 at 12 Baker St. visit => Call at 12 Baker St. visit | 11-09 09:00-10:00
en dinner half past 7 friday evening => Dinner half past 7 evening | 11-06
en half past 7 this evening call => Half past 7 this evening call | 11-04
es cena mañana por la noche sobre las 7 y media => Cena por la noche sobre las 7 y media | 11-05
es cena viernes noche sobre las 9 y media => Cena noche sobre las 9 y media | 11-06
pt jantar amanhã à noite por volta das 7 e meia => Jantar à noite por volta das 7 e meia | 11-05
ru завтра 9 часов врач, в 5 часов вечера кино => Врач, в 5 часов вечера кино | 11-05
ru завтра после 4 часов вечера отчёт => После вечера отчёт | 11-05
ru завтра после 9 часов утра до 6 часов вечера => После утра до 6 часов вечера | 11-05
es cita a las 9 mañana 3-5pm clase => Cita 3-5pm clase | 11-05 09:00-10:00
es cita mañana a las 9, clase de 3 a 5pm => Cita , clase de 3 a 5pm | 11-05 09:00-10:00
be заўтра а 9 гадзін раніцы лекар, а 7 гадзін вечара кіно => Раніцы лекар, а 7 гадзін вечара кіно | 11-05
be заўтра 9 гадзін раніцы лекар, а 7 гадзін вечара кіно => Раніцы лекар, а 7 гадзін вечара кіно | 11-05
de Kurs morgen um 9 Uhr, Yoga halb 8 => Kurs , Yoga halb 8 | 11-05 09:00-10:00
fr cours demain à 9h et yoga à 7h et demie => Cours et yoga à et demie | 11-05 09:00-16:00
ru завтра кабинет в 2 утром приём 10.30 => Кабинет в 2 утром приём | 11-05 10:30-11:30
en tomorrow morning at 5 Guys 7.30pm => Morning at 5 Guys | 11-05 19:30-20:30
de morgen Abend um 5 Freunde 7 abends => Abend Freunde 7 abends | 11-05 05:00-06:00
de morgen Abend um 5 Freunde 19-21 Uhr => Abend um 5 Freunde | 11-05 19:00-21:00
ru завтра работа до 6 часов вечера с 9 часов утра => Работа до вечера с 9 часов утра | 11-05
uk завтра робота до 6 години вечора з 9 години ранку => Робота до вечора з 9 години ранку | 11-05
be заўтра праца да 6 гадзін вечара з 9 гадзін раніцы => Праца да вечара з 9 гадзін раніцы | 11-05
de Arbeit morgen bis halb 6 von 9 => Arbeit bis halb 6 von 9 | 11-05
ru завтра в 3 часа дня в 2 поликлинике врач => Дня поликлинике врач | 11-05 02:00-05:00
en tomorrow evening at half past 7 at 21 Club => Evening at half past 7 Club | 11-05 21:00-22:00
en half past 7 at 5 Elm Street tomorrow => Half past 7 Elm Street | 11-05 05:00-06:00
fr réunion 1h et demie à 14h demain => Réunion et demie | 11-05 14:00-15:00
fr réunion demain 1h et demie à 14h => Réunion et demie | 11-05 14:00-15:00
fr cours 2h et demie à 9h mardi => Cours et demie | 11-10 09:00-11:00
fr sport 1 heure et demie à 18h demain => Sport et demie | 11-05 18:00-19:00
ru завтра днём в 3 ч врач => Днём в врач | 11-05
ru завтра утром в 9 ч. врач => Утром в врач | 11-05
ru завтра вечером в 8ч ужин => Вечером в ужин | 11-05
ru завтра в 9 ч утром врач => Утром врач | 11-05
uk завтра вдень о 3 год лікар => Вдень о лікар | 11-05
be заўтра раніцай а 9 гадз лекар => Раніцай а лекар | 11-05
en lunch tomorrow half past 12 to half past 1 => Lunch half past 12 to half past 1 | 11-05
en work tomorrow half past 9 to 5 => Work half past | 11-05 09:00-05:00
de Mittagessen morgen halb 1 bis halb 2 => Mittagessen halb 1 bis halb 2 | 11-05
de Schule morgen von 8 bis halb 2 => Schule von 8 bis halb 2 | 11-05
es fiesta sábado de 10 a 2am => Fiesta de 10 a 2am | 11-07
fr réunion 1h et demie à 14:30 demain => Réunion et demie | 11-05 14:30-15:30
es Sala 3 a las 5pm mañana => Sala 3 a las 5pm | 11-05
fr salle 5 à 9h demain => Salle | 11-05 05:00-09:00
pt sala 5 às 9 amanhã => Sala | 11-05 05:00-09:00
fr réunion mardi 10 à 15h => Réunion | 11-10 10:00-15:00
fr réunion le mardi 17 à 15:30 => Réunion | 11-10 17:00-15:30
fr réunion Mardi 10 À 15H => Réunion | 11-10 10:00-15:00
es cena el próximo viernes 13 a las 20 con Ana => Cena a las 20 con Ana | 11-06 13:00-14:00
es viernes 13 a las 20 reunión => Las 20 reunión | 11-06 13:00-14:00
es cena 9pm viernes, recoger a Ana a las 8 => Cena 9pm , recoger a Ana | 11-06 08:00-09:00
es mañana 3pm reunión, llegar a las 2 => 3pm reunión, llegar | 11-05 02:00-03:00
es mañana 3pm capítulo 4:30 => 3pm capítulo | 11-05 04:30-05:30
es mañana desayuno 8am comida 2pm => Desayuno 8am comida 2pm | 11-05
es mañana de 9am a 5pm trabajo, cena 8pm => 9am a 5pm trabajo, cena 8pm | 11-05
fr table 5 à 9h demain => Table | 11-05 05:00-09:00
pt mesa 5 às 9 amanhã => Mesa | 11-05 05:00-09:00
fr test undefined mardi 10 à 15h => Test undefined | 11-10 10:00-15:00
fr réunion mardi 10 à 12 heures => Réunion heures | 11-10 10:00-12:00
fr réunion mardi 10 à 12h30 => Réunion | 11-10 10:00-12:30
fr réunion mardi 10 à midi => Réunion 10 | 11-10 12:00-13:00
es clase mañana por la tarde a las 4 y mañana por la noche a las 9 => Clase por la tarde y mañana por la noche a las 9 | 11-05 04:00-05:00
es mañana 9am cita, clase 5 a 7pm => 9am cita, clase 5 a 7pm | 11-05
es cena viernes 6 a las 8pm => Cena a las 8pm | 11-06 06:00-07:00
en work tomorrow from half past 9 to half past 10 => Work from half past 9 to half past 10 | 11-05
de morgen früh halb 8 bis 7:45 Yoga => Früh halb Yoga | 11-05 08:00-07:45
fr cours demain de 7:30 à 9h et demie => Cours et demie | 11-05 07:30-09:00
fr cours demain de 14h à 15h et demie => Cours et demie | 11-05 14:00-15:00
de Kurs morgen von halb 8 bis 9 Uhr => Kurs von halb | 11-05 08:00-09:00
en work tomorrow half past 9 - half past 10 => Work half past 9 - half past 10 | 11-05
fr demain 19h et demie à 21h cours => Et demie à cours | 11-05 19:00-20:00
fr cours demain de 2h et demie à 4h => Cours de et demie | 11-05 04:00-06:00
en work tomorrow half past 9 to 5pm => Work half past | 11-05 09:00-17:00
de Kurs morgen halb 12 bis halb 1 => Kurs halb 12 bis halb 1 | 11-05
de Kurs morgen von 8 bis halb 10 => Kurs von 8 bis halb 10 | 11-05
fr film de 2 heures et demie à 20h30 vendredi => Film de et demie | 11-06 20:30-22:30
fr réunion de 1h et demie à 14h demain => Réunion de et demie | 11-05 14:00-15:00
fr réunion 1h et demie a 14h demain => Réunion et demie | 11-05 14:00-15:00
fr réunion 1h et demie jusqu'à 14h demain => Réunion et demie jusqu' | 11-05 14:00-15:00
fr demain 9h et demie jusqu'à 11h yoga => Et demie jusqu'à yoga | 11-05 09:00-20:00
fr demain entre 9h et demie et 11h yoga => Entre et demie et yoga | 11-05 09:00-20:00
fr demain entre 9h et 10h et demie yoga => Et demie yoga | 11-05 09:00-10:00
es yoga mañana de las 10 a las 2am => Yoga de las 10 a las 2am | 11-05
es yoga mañana de 10 a las 2am => Yoga de 10 a las 2am | 11-05
es yoga mañana 10-2am => Yoga -2am | 11-05 10:00-11:00
es yoga mañana de las 12 a las 2am => Yoga de las 12 a las 2am | 11-05
es yoga mañana entre las 9 y media y las 11 => Yoga entre las 9 y media y las 11 | 11-05
es yoga mañana desde las 9 y media hasta las 11 => Yoga y media hasta las 11 | 11-05 09:00-10:00
en meeting tomorrow 11 to half past 12pm => Meeting 11 to half past | 11-05 12:00-13:00
en meeting tomorrow 9 to half past 12pm => Meeting 9 to half past | 11-05 12:00-13:00
en meeting tomorrow half past 11 to half past 12 pm => Meeting half past 11 to half past | 11-05 12:00-13:00
en meeting tomorrow 11am to half past 1 => Meeting to half past 1 | 11-05 11:00-12:00
en meeting tomorrow 9am to half past 5 => Meeting to half past 5 | 11-05 09:00-10:00
en meeting tomorrow between 9 and half past 10 => Meeting between 9 and half past 10 | 11-05
en meeting tomorrow between half past 9 and 11 => Meeting between half past 9 and 11 | 11-05
en meeting tomorrow half past 9 through 11 => Meeting half past 9 through 11 | 11-05
de Yoga morgen zwischen 9 und halb 11 => Yoga zwischen 9 und halb 11 | 11-05
de Yoga morgen zwischen 11 und halb 2 => Yoga zwischen 11 und halb 2 | 11-05
de Yoga morgen zwischen halb 9 und 11 => Yoga zwischen halb 9 und 11 | 11-05
de Yoga morgen halb 9 bis um 11 => Yoga halb 9 | 11-05 11:00-12:00
pt yoga amanhã entre as 9 e meia e as 11 => Yoga entre e meia e as 11 | 11-05 09:00-10:00
pt yoga amanhã das 9 e meia até as 11 => Yoga das 9 e meia até | 11-05 11:00-12:00
ru лекция завтра в 3 часа дня ч. 2 => Лекция в дня ч. 2 | 11-05
es clase sábado de 3 a las 5pm => Clase de 3 a las 5pm | 11-07
es clase sábado de 3 a las 5am => Clase de 3 a las 5am | 11-07
es clase sábado de 3:30 a las 5pm => Clase de a las 5pm | 11-07 03:30-04:30
es clase sábado 3 a las 5pm => Clase a las 5pm | 11-07 03:00-04:00
es clase sábado de 15 a las 5pm => Clase de 15 a las 5pm | 11-07
de Kurs morgen 9h bis halb 11 => Kurs bis halb 11 | 11-05
de Kurs morgen 9 h bis halb 11 => Kurs bis halb 11 | 11-05
de Kurs morgen halb 9 h bis 11 => Kurs halb bis 11 | 11-05
de Kurs morgen ab halb 9, Ende 11 Uhr => Kurs ab halb 9, Ende | 11-05 11:00-12:00
en meeting tomorrow 9h to half past 10 => Meeting to half past 10 | 11-05
en meeting tomorrow 9 o'clock to half past 10 => Meeting o'clock to half past 10 | 11-05 09:00-10:00
en meeting tomorrow half past 9 till about 11 => Meeting half past 9 till about 11 | 11-05
de Kurs morgen halb 9 bis ca. 11 => Kurs halb 9 bis ca. 11 | 11-05
de Kurs morgen halb 9 bis gegen 11 Uhr => Kurs halb 9 bis gegen | 11-05 11:00-12:00
de Kurs morgen halb 9 bis ungefähr 11 => Kurs halb 9 bis ungefähr 11 | 11-05
fr cours demain 9h30 à 10h et demie => Cours et demie | 11-05 09:30-10:00
fr cours demain 9 heures et demie - 11 heures => Cours et demie - 11 heures | 11-05
es clase mañana de 9h a 10 y media => Clase y media | 11-05 09:00-10:00
es clase mañana de 9 hs a 10 y media => Clase y media | 11-05 09:00-10:00
pt aula amanhã das 9 horas às 10 horas e meia => Aula das e meia | 11-05 10:00-19:00
pt aula amanhã das 9hs às 10 e meia => Aula e meia | 11-05 09:00-10:00
`))("%s: «%s»: with two hours, a half in a range, a length before the hour or a part of the day not beside its hour it is read as in 0.21.0", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));
});

describe("quick add: a part of the day beside its hour", () => {
  it.each(check(`
ru завтра с 11 часов дня до 5 часов вечера склад => Склад | 11-05 11:00-17:00
pt aula amanhã à tarde às 4 e sexta à noite às 9 => Aula e sexta às 9 da noite | 11-05 16:00-17:00
de Freitag Abend halb 8 Essen => Essen | 11-06 19:30-20:30
de morgen Nachmittag halb 3 Arzt => Arzt | 11-05 14:30-15:30
de morgen Nachmittag halb 1 Arzt => Arzt | 11-05 12:30-13:30
de morgen früh halb 8 Yoga => Yoga | 11-05 07:30-08:30
de heute Abend halb 8 Essen => Essen | 11-04 19:30-20:30
de heute Nachmittag halb 8 Essen => Essen | 11-04 19:30-20:30
de Freitagabend halb 8 Essen => Essen | 11-06 19:30-20:30
de Essen Freitagnachmittag halb 3 => Essen | 11-06 14:30-15:30
de Essen morgen Abend gegen halb 8 => Essen | 11-05 19:30-20:30
de Freitag Nacht halb 11 Party => Party | 11-06 22:30-23:30
de Montag Mittag halb 2 Essen => Essen | 11-09 13:30-14:30
de Montag Vormittag halb 10 Essen => Essen | 11-09 09:30-10:30
de Freitag abends halb 8 Essen => Essen | 11-06 19:30-20:30
de Freitag nachmittags halb 3 Essen => Essen | 11-06 14:30-15:30
de heute Abend Essen halb 8 => Essen | 11-04 19:30-20:30
en friday evening around half past 7 dinner => Dinner | 11-06 19:30-20:30
en friday evening, half past 7 dinner => Dinner | 11-06 19:30-20:30
fr demain matin 7h et demie yoga et dîner à 21h => Matin yoga et dîner | 11-05 07:30-08:30
en tomorrow evening half past 7 cinema => Cinema | 11-05 19:30-20:30
en friday night half past 8 dinner => Dinner | 11-06 20:30-21:30
en this morning half past 7 run => Run | 11-04 07:30-08:30
en tomorrow morning half past 7 run => Run | 11-05 07:30-08:30
en this evening half past 7 cinema => Cinema | 11-04 19:30-20:30
en tomorrow evening at half past 7 cinema => Cinema | 11-05 19:30-20:30
en tomorrow morning half past 7 pm cinema => Morning cinema | 11-05 19:30-20:30
en tomorrow evening half past 7 in the evening cinema => Evening cinema | 11-05 19:30-20:30
en tomorrow evening half past 7 in the office => The office | 11-05 19:30-20:30
fr demain soir 7h et demie dîner => Dîner | 11-05 19:30-20:30
fr demain matin 7 heures et demie yoga => Yoga | 11-05 07:30-08:30
es reunión mañana de las 3 a las 5pm => Reunión | 11-05 15:00-17:00
fr demain à 2 heures de l'après-midi atelier => Atelier | 11-05 14:00-15:00
de Essen morgen halb 3 Uhr nachmittags => Essen | 11-05 14:30-15:30
de Essen morgen halb 8 abends => Essen | 11-05 19:30-20:30
en dinner tomorrow half past 7 in the evening => Dinner | 11-05 19:30-20:30
es cena mañana a las 7 y media de la tarde => Cena | 11-05 19:30-20:30
pt jantar amanhã às 7 e meia da noite => Jantar | 11-05 19:30-20:30
ru завтра смена 2 часа в 5 часов вечера => Смена | 11-05 17:00-19:00
de Freitag Vormittag halb 9 Kurs => Kurs | 11-06 08:30-09:30
fr demain à 14h 1h et demie réunion => Réunion | 11-05 14:00-15:30
ru завтра вечером в 8 ужин 3 ч => Ужин | 11-05 20:00-23:00
es fiesta sábado de 10 a 2pm => Fiesta | 11-07 10:00-14:00
es guardia sábado de 14 a 4am => Guardia | 11-07 14:00-04:00
es cita mañana de 3pm a las 5pm => Cita | 11-05 15:00-17:00
es cita mañana 3pm a las 5pm => Cita | 11-05 15:00-17:00
es cita mañana de las 3pm a las 5pm => Cita | 11-05 15:00-17:00
es cita mañana de 3pm a 5pm => Cita | 11-05 15:00-17:00
`))("%s: «%s»", (lang, phrase, answer) => expect(read(lang, phrase)).toBe(answer));
});
