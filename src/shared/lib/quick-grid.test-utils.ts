// Phrases for quick add put together from parts, each with the reading its parts have: every written form of a day × every
// form of an hour, a range or a length × every order × titles with a number, a sum or a word like a month. The reading
// never comes from a parser, so any parser can be measured: this one in quick-grid.test.ts (a sample), and the parsers of
// other versions beside it by `npm run test:quick` (all the phrases).
import type { Lang } from "@/shared/i18n";
import type { QuickResult } from "./quick-core";

/** Korean has a grid of its own: quick-grid-ko.test-utils.ts */
export type GridLang = Exclude<Lang, "ko">;
export const GRID_LANGS: GridLang[] = ["en", "ru", "uk", "be", "es", "fr", "pt", "de", "ar", "hi", "bn", "ja", "zh"];

/** Wednesday, November 4, 2026, 18:00 */
export const GRID_NOW = new Date(2026, 10, 4, 18, 0);

type Forms = {
  /** the text and the day of November, or of another month after a slash: "5/12" */
  days: [text: string, day: string][];
  /** a number that is an hour only right after a day */
  bareHours?: [text: string, time: string][];
  hours: [text: string, time: string][];
  /** a day and an hour that are said together: «завтра утром в 9», "Friday 13 at 8" */
  together?: [text: string, day: string, time: string][];
  /** phrases with a form that stands only in one place, an hour long */
  whole?: [phrase: string, title: string, day: string, time: string][];
  ranges: [text: string, start: string, end: string][];
  /** a day may stand inside: «from 9 tomorrow to 11», «a las 7 mañana de la tarde» */
  around?: [before: string, after: string, start: string, end?: string][];
  /** every start with every end after it, a day between them: «с 9 утра завтра до 18:00» */
  spans: { starts: [text: string, time: string][]; ends: [text: string, time: string][] }[];
  lengths: [text: string, minutes: number][];
  /** "|" is where a day and an hour may stand inside the title */
  titles: string[];
};

const HOURS: Forms["hours"] = [["19:00", "19:00"], ["10:30", "10:30"], ["9:00", "9:00"]];
const BARE: Forms["bareHours"] = [["10", "10:00"], ["18", "18:00"]];

const FORMS: Record<GridLang, Forms> = {
  en: {
    days: [["on Nov 6", "6"], ["on 6 Nov", "6"], ["on November 6th", "6"], ["today", "4"], ["tomorrow", "5"], ["day after tomorrow", "6"], ["in 3 days", "7"], ["Fri", "6"], ["Fri.", "6"], ["on Friday", "6"], ["next Friday", "6"], ["Nov 6", "6"], ["Nov. 6", "6"], ["6 Nov", "6"], ["6 Nov.", "6"], ["Dec 24", "24/12"], ["December 5th", "5/12"], ["5th of December", "5/12"], ["5 Dec 2026", "5/12"], ["Dec 5, 2026", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["at 10:30", "10:30"], ["7pm", "19:00"], ["at 7pm", "19:00"], ["7:30 pm", "19:30"], ["7.30pm", "19:30"], ["7 p.m.", "19:00"], ["at 7:30", "7:30"], ["at 7.30", "7:30"], ["at 9", "9:00"], ["noon", "12:00"], ["half past 7", "7:30"], ["at half past 7", "7:30"], ["at half past 7 pm", "19:30"], ["half past 7pm", "19:30"], ["at half past 7 in the evening", "19:30"], ["half past 4 in the evening", "16:30"], ["half past 9 in the morning", "9:30"]],
    together: [["tomorrow morning at 9", "5", "9:00"], ["tomorrow evening at 8", "5", "20:00"], ["Friday afternoon at 3:30", "6", "15:30"], ["tomorrow night at 9pm", "5", "21:00"], ["tomorrow night at 1", "5", "1:00"], ["Friday 13 at 8", "13", "8:00"], ["Fri 13 at 7pm", "13", "19:00"], ["on Friday the 13th at 8", "13", "8:00"], ["Tue 10 at 19:00", "10", "19:00"]],
    ranges: [["7-9pm", "19:00", "21:00"], ["7.30-9pm", "19:30", "21:00"], ["9-10.30", "9:00", "10:30"], ["9.30-11", "9:30", "11:00"], ["from 9.30 to 11", "9:30", "11:00"], ["from 9 to 11", "9:00", "11:00"], ["9 to 10:30", "9:00", "10:30"], ["from 2 to 3:30pm", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["10:00-11:00", "10:00", "11:00"], ["11am-1pm", "11:00", "13:00"]],
    around: [["from 9", "to 11", "9:00", "11:00"], ["at 9", "- 11", "9:00", "11:00"], ["7pm", "- 9pm", "19:00", "21:00"], ["19:00", "to 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["from 9", "9:00"], ["at 9", "9:00"], ["9", "9:00"], ["6", "6:00"], ["9:30", "9:30"], ["9am", "9:00"], ["9.30am", "9:30"], ["9:30 am", "9:30"], ["from 9am", "9:00"], ["from 9:30", "9:30"], ["from 9.30", "9:30"]], ends: [["to 11", "11:00"], ["to 11:30", "11:30"], ["- 11am", "11:00"], ["to 6pm", "18:00"], ["until 11", "11:00"], ["- 11:00", "11:00"]] }],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["for 2 hours", 120], ["1.5 hours", 90], ["half an hour", 30]],
    titles: ["Dinner", "Dentist| with Ola", "Marketing", "Maybe call Ola", "Room 5", "Room 5 check", "Lunch with Luis Jr.", "5 friends", "Buy 6 eggs", "Rent $1200", "Pay 50", "Flight 1234", "Race 10k", "10k run", "2 clients"],
  },
  ru: {
    days: [["сегодня", "4"], ["завтра", "5"], ["послезавтра", "6"], ["через 3 дня", "7"], ["пт", "6"], ["пт.", "6"], ["в пятницу", "6"], ["6 ноября", "6"], ["6 нояб.", "6"], ["6 ноя", "6"], ["06.11", "6"], ["24 декабря", "24/12"], ["5 декабря 2026", "5/12"], ["5 декабря 2026 г.", "5/12"], ["5.12.2026", "5/12"], ["5.12.26", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["в 11 ночи", "23:00"], ["11 ночи", "23:00"], ["в 19:30", "19:30"], ["в 19.30", "19:30"], ["в 19", "19:00"], ["в 9", "9:00"], ["в 7 вечера", "19:00"], ["7 вечера", "19:00"], ["в 9 утра", "9:00"], ["в 3 часа дня", "15:00"], ["в 7 часов вечера", "19:00"], ["в 4 часа вечера", "16:00"], ["вечером в 4", "16:00"], ["в 9 часов утра", "9:00"], ["в 11 часов ночи", "23:00"], ["утром в 9", "9:00"], ["вечером в 8", "20:00"], ["вечером в 7:30", "19:30"], ["днём в 2", "14:00"], ["днём в 11", "11:00"], ["в 11 часов дня", "11:00"], ["в 9 утром", "9:00"], ["в 8 вечером", "20:00"], ["вечером в 7 часов", "19:00"]],
    together: [["завтра утром в 9", "5", "9:00"], ["сегодня вечером в 8", "4", "20:00"], ["в пятницу вечером в 7", "6", "19:00"]],
    ranges: [["с 14 до 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["с 9.30 до 11", "9:30", "11:00"], ["с 19 до 21", "19:00", "21:00"], ["19–21", "19:00", "21:00"], ["10:00 - 11:00", "10:00", "11:00"]],
    around: [["с 9", "до 11", "9:00", "11:00"], ["в 7", "вечера", "19:00"], ["19:00", "до 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["с 9", "9:00"], ["с 9 утра", "9:00"], ["9 утра", "9:00"], ["9:30", "9:30"], ["9.30", "9:30"], ["с 9:30", "9:30"], ["с 9.30", "9:30"], ["9", "9:00"], ["6", "6:00"]], ends: [["до 11", "11:00"], ["до 11:30", "11:30"], ["до 6 вечера", "18:00"], ["- 11:00", "11:00"], ["до 18:00", "18:00"]] }],
    lengths: [["50 мин", 50], ["50 мин.", 50], ["2 ч", 120], ["на 2 часа", 120], ["1,5 часа", 90], ["полчаса", 30]],
    titles: ["Ужин", "Ужин| с Олей", "Маркетинг", "Маршрут", "Декорации", "Кабинет 5", "Кабинет 5 проверка", "5 друзей", "Купить 6 яиц", "Аренда 1200 руб", "Рейс 1234", "Забег 10к", "Забег 10 км", "2 клиента"],
  },
  uk: {
    days: [["сьогодні", "4"], ["завтра", "5"], ["післязавтра", "6"], ["через 3 дні", "7"], ["пт", "6"], ["пт.", "6"], ["у п'ятницю", "6"], ["6 листопада", "6"], ["6 лист.", "6"], ["06.11", "6"], ["24 грудня", "24/12"], ["5 груд. 2026", "5/12"], ["5 грудня 2026 р.", "5/12"], ["5.12.26", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["об 11 ночі", "23:00"], ["11 ночі", "23:00"], ["о 19.30", "19:30"], ["о 10:30", "10:30"], ["о 9", "9:00"], ["о 7 вечора", "19:00"], ["7 вечора", "19:00"], ["о 3 годині дня", "15:00"], ["о 7 годині вечора", "19:00"], ["о 9 годині ранку", "9:00"], ["вранці о 9", "9:00"], ["ввечері о 8", "20:00"], ["увечері о 7:30", "19:30"], ["вдень о 2", "14:00"], ["вдень об 11", "11:00"], ["о 9 вранці", "9:00"]],
    together: [["завтра вранці о 9", "5", "9:00"], ["сьогодні ввечері о 8", "4", "20:00"]],
    ranges: [["з 14 до 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["з 19 до 21", "19:00", "21:00"], ["19–21", "19:00", "21:00"]],
    around: [["з 9", "до 11", "9:00", "11:00"], ["о 7", "вечора", "19:00"], ["19:00", "- 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["з 9", "9:00"], ["з 9 ранку", "9:00"], ["9 ранку", "9:00"], ["9:30", "9:30"], ["9.30", "9:30"], ["з 9:30", "9:30"], ["від 9", "9:00"], ["9", "9:00"], ["6", "6:00"]], ends: [["до 11", "11:00"], ["до 11:30", "11:30"], ["до 6 вечора", "18:00"], ["- 11:00", "11:00"], ["до 18:00", "18:00"]] }],
    lengths: [["50 хв", 50], ["50 хв.", 50], ["2 год", 120], ["на 2 години", 120], ["півгодини", 30]],
    titles: ["Вечеря", "Вечеря| з Олею", "Листи", "Бермуди", "Кабінет 5", "Кабінет 5 огляд", "5 друзів", "Купити 6 яєць", "Оренда 1200 грн", "2 клієнти"],
  },
  be: {
    days: [["сёння", "4"], ["заўтра", "5"], ["паслязаўтра", "6"], ["праз 3 дні", "7"], ["пт", "6"], ["пт.", "6"], ["у пятніцу", "6"], ["6 лістапада", "6"], ["6 ліст.", "6"], ["06.11", "6"], ["24 снежня", "24/12"], ["1 верасьня", "1/9/2027"], ["1 верасня", "1/9/2027"], ["6 сьнежня", "6/12"], ["5 снеж. 2026", "5/12"], ["5 снежня 2026 г.", "5/12"], ["5.12.26", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["а 11 ночы", "23:00"], ["11 ночы", "23:00"], ["а 19.30", "19:30"], ["а 10:30", "10:30"], ["а 9", "9:00"], ["а 7 вечара", "19:00"], ["7 вечара", "19:00"], ["а 3 гадзіне дня", "15:00"], ["а 7 гадзіне вечара", "19:00"], ["а 9 гадзіне раніцы", "9:00"], ["раніцай а 9", "9:00"], ["увечары а 8", "20:00"], ["увечары а 7:30", "19:30"], ["удзень а 2", "14:00"], ["удзень а 11", "11:00"], ["а 9 раніцай", "9:00"]],
    together: [["заўтра раніцай а 9", "5", "9:00"], ["сёння ўвечары а 8", "4", "20:00"]],
    ranges: [["з 14 да 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["з 19 да 21", "19:00", "21:00"], ["19–21", "19:00", "21:00"]],
    around: [["з 9", "да 11", "9:00", "11:00"], ["а 7", "вечара", "19:00"], ["19:00", "да 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["з 9", "9:00"], ["з 9 раніцы", "9:00"], ["9 раніцы", "9:00"], ["9:30", "9:30"], ["9.30", "9:30"], ["з 9:30", "9:30"], ["ад 9", "9:00"], ["9", "9:00"], ["6", "6:00"]], ends: [["да 11", "11:00"], ["да 11:30", "11:30"], ["да 6 вечара", "18:00"], ["- 11:00", "11:00"], ["да 18:00", "18:00"]] }],
    lengths: [["50 хв", 50], ["50 хв.", 50], ["2 гадз", 120], ["на 2 гадзіны", 120], ["паўгадзіны", 30]],
    titles: ["Вячэра", "Вячэра| з Оляй", "Лісты сябрам", "Жнучка", "Кабінет 5", "Кабінет 5 агляд", "5 сяброў", "Купіць 6 яек", "Арэнда 1200 руб", "2 кліенты"],
  },
  es: {
    days: [["el 6 de noviembre", "6"], ["día 6 de noviembre", "6"], ["el día 6 de noviembre", "6"], ["el 6/11", "6"], ["hoy", "4"], ["mañana", "5"], ["pasado mañana", "6"], ["en 3 días", "7"], ["vie", "6"], ["vie.", "6"], ["viernes", "6"], ["el viernes", "6"], ["el próximo viernes", "6"], ["6 nov", "6"], ["6 nov.", "6"], ["6 de noviembre", "6"], ["6/11", "6"], ["24 dic", "24/12"], ["5 dic 2026", "5/12"], ["5 de diciembre de 2026", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["al mediodía", "12:00"], ["a medianoche", "0:00"], ["a las 13", "13:00"], ["a las 21", "21:00"], ["9 hs", "9:00"], ["10hs", "10:00"], ["9 hrs", "9:00"], ["a las 9", "9:00"], ["a las 10:30", "10:30"], ["a la 1", "1:00"], ["a las 9h", "9:00"], ["a las 9 hs", "9:00"], ["a las 9.30h", "9:30"], ["a las 21:30h", "21:30"], ["21h", "21:00"], ["21 h", "21:00"], ["21 h.", "21:00"], ["21hs", "21:00"], ["21 hs", "21:00"], ["21h30", "21:30"], ["21:30h", "21:30"], ["9.30h", "9:30"], ["desde las 21h", "21:00"], ["a las 7 de la tarde", "19:00"], ["9h de la noche", "21:00"], ["3pm", "15:00"], ["3 pm", "15:00"], ["a las 3pm", "15:00"], ["a las 3 p. m.", "15:00"], ["9 a.m.", "9:00"], ["7:30pm", "19:30"], ["a las 7 y media", "7:30"], ["a las 7 y media de la tarde", "19:30"]],
    together: [["mañana por la mañana a las 9", "5", "9:00"], ["mañana por la noche a la 1", "5", "1:00"], ["el viernes por la tarde a las 5", "6", "17:00"], ["viernes 13 a las 20", "13", "20:00"], ["martes 10 a las 15h", "10", "15:00"], ["el sábado 21h", "7", "21:00"]],
    whole: [["cita 15h martes 10", "Cita", "10", "15:00"], ["Cena con Ana 15h el martes 10 #work", "Cena con Ana", "10", "15:00"], ["Sala 5 21h viernes 13", "Sala 5", "13", "21:00"], ["Cena sábado 21h 10 personas", "Cena 10 personas", "7", "21:00"]],
    ranges: [["19:00-20:30", "19:00", "20:30"], ["de 9 a 11", "9:00", "11:00"], ["de 9 a 11h", "9:00", "11:00"], ["de 9h a 11h", "9:00", "11:00"], ["9.30h a 11h", "9:30", "11:00"], ["9 a 15h", "9:00", "15:00"], ["19h-21h", "19:00", "21:00"], ["de las 9 a las 11", "9:00", "11:00"], ["de la 1 a las 3", "1:00", "3:00"], ["desde 9h a las 11h", "9:00", "11:00"], ["de las 16h a las 20h", "16:00", "20:00"], ["desde las 9h hasta las 14h", "9:00", "14:00"], ["9hs a las 11hs", "9:00", "11:00"], ["9hs a 11hs", "9:00", "11:00"], ["entre 19h y 21h", "19:00", "21:00"], ["entre las 16h y las 20h", "16:00", "20:00"], ["de 9am a 5pm", "9:00", "17:00"], ["3pm-5pm", "15:00", "17:00"], ["de 3 pm a 5 pm", "15:00", "17:00"], ["desde las 3pm hasta las 5pm", "15:00", "17:00"], ["9 a.m. a 5 p.m.", "9:00", "17:00"], ["entre las 3pm y las 5pm", "15:00", "17:00"], ["de 3 a 5pm", "15:00", "17:00"]],
    around: [["de 9", "a 11", "9:00", "11:00"], ["de las 9", "a las 11", "9:00", "11:00"], ["a las 7", "de la tarde", "19:00"], ["entre 9h", "y 11h", "9:00", "11:00"], ["19h", "- 21h", "19:00", "21:00"], ["19:00", "a 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["de 9", "9:00"], ["de 9h", "9:00"], ["9:30", "9:30"], ["9h30", "9:30"], ["de 9h30", "9:30"], ["9.30h", "9:30"], ["de 9:30", "9:30"]], ends: [["a 11", "11:00"], ["a 11h", "11:00"], ["a 11:30", "11:30"], ["- 11:00", "11:00"], ["hasta las 11", "11:00"]] },
      { starts: [["de las 9", "9:00"], ["desde las 9", "9:00"], ["de las 9:30", "9:30"], ["de las 9h", "9:00"]], ends: [["a las 11", "11:00"], ["a las 11h", "11:00"], ["a las 11:30", "11:30"], ["hasta las 11", "11:00"]] },
      { starts: [["19h", "19:00"], ["19:00", "19:00"], ["21hs", "21:00"]], ends: [["- 22h", "22:00"], ["a 22h", "22:00"], ["hasta las 22:30", "22:30"]] }],
    lengths: [["8 hs", 480], ["de 8 hs", 480], ["24hs", 1440], ["50 min", 50], ["50 min.", 50], ["2h", 120], ["2hs", 120], ["durante 8 hs", 480], ["2 horas", 120], ["de 2h", 120], ["durante 2h", 120], ["media hora", 30]],
    titles: ["Cena", "Cena| con Ana", "Marketing", "Mayonesa", "Sala 5", "Sala 5 abierta", "5 amigos", "Comprar 6 huevos", "Gotas cada 8 hs", "Pagar 50€", "Vuelo 1234", "Carrera 10k", "10k solidaria", "2 clientes", "10 personas"],
  },
  fr: {
    days: [["le 6 novembre", "6"], ["le 6 nov.", "6"], ["le 6/11", "6"], ["aujourd'hui", "4"], ["demain", "5"], ["après-demain", "6"], ["dans 3 jours", "7"], ["ven", "6"], ["ven.", "6"], ["vendredi", "6"], ["le vendredi", "6"], ["vendredi prochain", "6"], ["6 nov.", "6"], ["6 novembre", "6"], ["6/11", "6"], ["1er décembre", "1/12"], ["5 déc. 2026", "5/12"], ["5 décembre 2026", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["15h", "15:00"], ["12h", "12:00"], ["19h", "19:00"], ["9h", "9:00"], ["19 h", "19:00"], ["19h30", "19:30"], ["à 9h", "9:00"], ["à 19h", "19:00"], ["à 10:30", "10:30"], ["à 9 heures", "9:00"], ["à 7h du soir", "19:00"], ["à midi", "12:00"], ["7h et demie", "7:30"], ["à 7h et demie", "7:30"], ["à 7 heures et demie", "7:30"], ["à 7h et demie du soir", "19:30"]],
    together: [["demain matin à 9h", "5", "9:00"], ["demain soir à 8h", "5", "20:00"], ["vendredi après-midi à 3h", "6", "15:00"], ["demain soir à 20h30", "5", "20:30"], ["mardi 10 à 15h", "10", "15:00"], ["vendredi 13 à 19h30", "13", "19:30"], ["le lundi 9 à 14h", "9", "14:00"]],
    ranges: [["de 14h à 15h30", "14:00", "15:30"], ["19h-21h", "19:00", "21:00"], ["entre 19h et 21h", "19:00", "21:00"], ["de 9h à 11h", "9:00", "11:00"], ["de 9 à 11h", "9:00", "11:00"], ["19:00-20:30", "19:00", "20:30"]],
    around: [["de 9h", "à 11h", "9:00", "11:00"], ["à 7h", "du soir", "19:00"], ["19h", "- 21h", "19:00", "21:00"], ["19:00", "à 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["de 9h", "9:00"], ["de 9h30", "9:30"], ["9h30", "9:30"], ["9h", "9:00"], ["9:30", "9:30"], ["de 9", "9:00"], ["14h30", "14:30"]], ends: [["à 16h", "16:00"], ["jusqu'à 16h", "16:00"], ["- 16h", "16:00"], ["à 16h30", "16:30"]] }],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["1h30", 90], ["2 heures", 120], ["pendant 2h", 120], ["une demi-heure", 30], ["pendant 12h", 720]],
    titles: ["Dîner", "Dîner| avec Ola", "Marketing", "Hôpital", "Décoration", "Salle 5", "Salle 5 fermée", "Salle 12", "5 amis", "Acheter 6 œufs", "Payer 50€", "Vol 1234", "Course 10k", "2 clients"],
  },
  pt: {
    days: [["dia 6 de novembro", "6"], ["no dia 6 de novembro", "6"], ["em 6 de novembro", "6"], ["dia 6/11", "6"], ["hoje", "4"], ["amanhã", "5"], ["depois de amanhã", "6"], ["em 3 dias", "7"], ["sex", "6"], ["sex.", "6"], ["sexta", "6"], ["na sexta-feira", "6"], ["ter.", "10"], ["6 nov.", "6"], ["6 de novembro", "6"], ["6/11", "6"], ["24 dez", "24/12"], ["5 de dezembro de 2026", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["ao meio-dia", "12:00"], ["meio dia", "12:00"], ["à meia-noite", "0:00"], ["15h", "15:00"], ["12h", "12:00"], ["às 12", "12:00"], ["9 hs", "9:00"], ["10hs", "10:00"], ["19h", "19:00"], ["9h", "9:00"], ["19 h", "19:00"], ["19h30", "19:30"], ["21hs", "21:00"], ["21 hs", "21:00"], ["às 9", "9:00"], ["às 9h", "9:00"], ["às 9hs", "9:00"], ["às 19h", "19:00"], ["às 10:30", "10:30"], ["às 21:30hs", "21:30"], ["desde as 14hs", "14:00"], ["às 7 da noite", "19:00"], ["às 7 e meia", "7:30"], ["às 7 e meia da noite", "19:30"], ["às 7h e meia", "7:30"]],
    together: [["amanhã de manhã às 9", "5", "9:00"], ["amanhã à noite às 8", "5", "20:00"], ["amanhã à noite às 2", "5", "2:00"], ["sexta à tarde às 3h", "6", "15:00"]],
    whole: [["Sala 5 às 9hs segunda 9", "Sala 5", "9", "9:00"], ["Sala 5 às 9h segunda 9 #work", "Sala 5", "9", "9:00"], ["#work Mesa 5 às 9 segunda 9", "Mesa 5", "9", "9:00"]],
    ranges: [["das 14h às 15h30", "14:00", "15:30"], ["das 9 às 11", "9:00", "11:00"], ["das 9 às 11hs", "9:00", "11:00"], ["das 9hs às 11hs", "9:00", "11:00"], ["das 3hs às 5", "3:00", "5:00"], ["desde as 9hs às 11", "9:00", "11:00"], ["de 9hs às 11hs", "9:00", "11:00"], ["de 9hs às 11:30hs", "9:00", "11:30"], ["9h às 11h", "9:00", "11:00"], ["9hs às 11hs", "9:00", "11:00"], ["12hs às 14hs", "12:00", "14:00"], ["6hs às 8hs", "6:00", "8:00"], ["de 12hs às 14hs", "12:00", "14:00"], ["19hs às 21hs", "19:00", "21:00"], ["9:30hs às 11h", "9:30", "11:00"], ["19h-21h", "19:00", "21:00"], ["desde as 9h até as 14h", "9:00", "14:00"], ["9h até as 14h", "9:00", "14:00"], ["às 9 até as 11", "9:00", "11:00"], ["9:30 até as 11:00", "9:30", "11:00"], ["19hs até as 21hs", "19:00", "21:00"], ["entre as 14h e as 16h", "14:00", "16:00"]],
    around: [["das 9h", "às 11h", "9:00", "11:00"], ["às 7", "da noite", "19:00"], ["19h", "às 21h", "19:00", "21:00"], ["21hs", "- 23hs", "21:00", "23:00"]],
    spans: [{ starts: [["das 9h", "9:00"], ["das 9", "9:00"], ["9h30", "9:30"], ["das 9h30", "9:30"], ["9h", "9:00"], ["9:30", "9:30"], ["das 9hs", "9:00"], ["desde as 9h", "9:00"]], ends: [["às 11h", "11:00"], ["às 11", "11:00"], ["às 11hs", "11:00"], ["- 11h", "11:00"], ["até as 11h", "11:00"], ["às 11h30", "11:30"]] }],
    lengths: [["8hs", 480], ["de 8hs", 480], ["24hs", 1440], ["50 min", 50], ["50 min.", 50], ["2h", 120], ["2 horas", 120], ["2hs", 120], ["durante 8hs", 480], ["de 2hs", 120], ["durante 2h", 120], ["meia hora", 30], ["durante 12h", 720]],
    titles: ["Jantar", "Jantar| com Ana", "Marketing", "Hospital", "Sala 5", "Sala 5 fechada", "Sala 12", "5 amigos", "Comprar 6 ovos", "Gotas a cada 8hs", "Pagar 50€", "Voo 1234", "10º aniversário", "2 clientes"],
  },
  de: {
    days: [["am 6. November", "6"], ["am 6.11.", "6"], ["heute", "4"], ["morgen", "5"], ["übermorgen", "6"], ["in 3 Tagen", "7"], ["Fr", "6"], ["Fr.", "6"], ["am Freitag", "6"], ["nächsten Freitag", "6"], ["6. Nov.", "6"], ["6. November", "6"], ["6.11.", "6"], ["24. Dezember", "24/12"], ["5. Dez. 2026", "5/12"], ["5.12.2026", "5/12"]],
    bareHours: BARE,
    hours: [...HOURS, ["mittags", "12:00"], ["19 Uhr", "19:00"], ["um 9", "9:00"], ["um 9 Uhr", "9:00"], ["um 10:30", "10:30"], ["um 19.30 Uhr", "19:30"], ["19.30 Uhr", "19:30"], ["um 7 abends", "19:00"], ["um halb 8", "7:30"], ["halb 8", "7:30"], ["um halb 1", "12:30"], ["um halb 8 abends", "19:30"]],
    together: [["morgen früh um 9", "5", "9:00"], ["morgen früh um halb 9", "5", "8:30"], ["morgen Abend um 8", "5", "20:00"], ["Freitag Nachmittag um 3 Uhr", "6", "15:00"], ["heute früh um 9", "4", "9:00"], ["Dienstag 10 um 15 Uhr", "10", "15:00"], ["Freitag 13. um 8", "13", "8:00"]],
    ranges: [["von 14 bis 15:30 Uhr", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["von 9 bis 11 Uhr", "9:00", "11:00"], ["9-11 Uhr", "9:00", "11:00"]],
    around: [["von 9", "bis 11 Uhr", "9:00", "11:00"], ["um 7", "abends", "19:00"], ["19 Uhr", "bis 21 Uhr", "19:00", "21:00"]],
    spans: [{ starts: [["von 9", "9:00"], ["9 Uhr", "9:00"], ["9.30 Uhr", "9:30"], ["um 9.30 Uhr", "9:30"], ["von 9:30", "9:30"], ["ab 9", "9:00"], ["9:30", "9:30"], ["9", "9:00"], ["6", "6:00"], ["von 9 Uhr", "9:00"]], ends: [["bis 11", "11:00"], ["bis 11 Uhr", "11:00"], ["bis 11.30 Uhr", "11:30"], ["- 11 Uhr", "11:00"]] }],
    lengths: [["50 min", 50], ["50 Min.", 50], ["2 Std.", 120], ["2 Stunden", 120], ["1,5 Std", 90], ["halbe Stunde", 30]],
    titles: ["Kino", "Kino| mit Ola", "Marketing", "Maibaum", "Raum 5", "Raum 5 putzen", "5 Freunde", "6 Eier kaufen", "Miete 1200 €", "Flug 1234", "Lauf 10k", "2 Kunden"],
  },
  ar: {
    days: [["يوم 6 نوفمبر", "6"], ["اليوم", "4"], ["غدًا", "5"], ["بعد غد", "6"], ["الجمعة", "6"], ["يوم الجمعة", "6"], ["6 نوفمبر", "6"], ["٦ نوفمبر", "6"], ["6/11", "6"], ["5 ديسمبر 2026", "5/12"]],
    bareHours: [["10", "10:00"]],
    hours: [...HOURS, ["ساعة 10:30", "10:30"], ["الساعة 9", "9:00"], ["الساعة ٩", "9:00"], ["ساعة 10", "10:00"], ["الساعة 9.30", "9:30"], ["الساعة 7 مساءً", "19:00"], ["7 مساءً", "19:00"]],
    ranges: [["من 14 إلى 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["من 9 إلى 11", "9:00", "11:00"]],
    around: [["من 9", "إلى 11", "9:00", "11:00"], ["الساعة 7", "مساءً", "19:00"], ["19:00", "- 21:00", "19:00", "21:00"]],
    spans: [{ starts: [["من 9", "9:00"], ["9:30", "9:30"], ["من 9:30", "9:30"]], ends: [["إلى 11", "11:00"], ["حتى 11", "11:00"], ["- 11:00", "11:00"], ["إلى 11:30", "11:30"]] }],
    lengths: [["50 دقيقة", 50], ["2 ساعة", 120], ["نصف ساعة", 30]],
    titles: ["عشاء", "تسويق", "غرفة 5", "غرفة 5 فحص", "5 أصدقاء"],
  },
  hi: {
    days: [["6 नवंबर को", "6"], ["आज", "4"], ["कल", "5"], ["परसों", "6"], ["3 दिन बाद", "7"], ["शुक्रवार", "6"], ["शुक्रवार को", "6"], ["6 नवंबर", "6"], ["६ नवंबर", "6"], ["6 nov", "6"], ["6/11", "6"], ["5 दिसंबर 2026", "5/12"]],
    hours: [...HOURS, ["शाम 7 बजे", "19:00"], ["9 बजे", "9:00"], ["सुबह 9 बजे", "9:00"], ["सुबह 9:30 बजे", "9:30"], ["सुबह 9.30 बजे", "9:30"], ["शाम 7.30 बजे", "19:30"], ["शाम ७.३० बजे", "19:30"], ["सुबह 9.30", "9:30"], ["9.30 बजे", "9:30"], ["रात 9 बजे", "21:00"], ["साढ़े 7 बजे", "7:30"]],
    ranges: [["2 से 3 बजे", "2:00", "3:00"], ["19:00-20:30", "19:00", "20:30"], ["शाम 7 से 9 बजे तक", "19:00", "21:00"], ["शाम 7.30 से 9.30 बजे", "19:30", "21:30"], ["7.30-9.30 बजे", "7:30", "9:30"], ["7.30 से 9 बजे तक", "7:30", "9:00"]],
    around: [["शाम 7 से", "9 बजे तक", "19:00", "21:00"], ["10 बजे", "से 12 बजे", "10:00", "12:00"]],
    spans: [{ starts: [["सुबह 9 बजे", "9:00"], ["9 बजे", "9:00"], ["9:30", "9:30"], ["सुबह 9.30 बजे", "9:30"], ["सुबह 9", "9:00"]], ends: [["से 11 बजे", "11:00"], ["से 11 बजे तक", "11:00"], ["- 11:30", "11:30"]] }],
    lengths: [["50 मिनट", 50], ["2 घंटे", 120], ["1.5 घंटे", 90], ["डेढ़ घंटा", 90], ["आधा घंटा", 30]],
    titles: ["चाय", "Marketing मीटिंग", "कमरा 5", "कमरा 5 जाँच", "5 दोस्त", "किराया ₹500", "किराया 99.50 रुपये", "5.25 किमी दौड़"],
  },
  bn: {
    days: [["আজ", "4"], ["কাল", "5"], ["পরশু", "6"], ["3 দিন পরে", "7"], ["শুক্রবার", "6"], ["শুক্রবারে", "6"], ["6 নভেম্বর", "6"], ["৬ নভেম্বরে", "6"], ["৬ নভেম্বরেই", "6"], ["৬ই নভেম্বর", "6"], ["6 nov", "6"], ["6/11", "6"], ["5 ডিসেম্বর 2026", "5/12"]],
    hours: [...HOURS, ["সন্ধ্যা 7টায়", "19:00"], ["সকাল ৯টায়", "9:00"], ["সকাল 9:30", "9:30"], ["সকাল ৯.৩০", "9:30"], ["সকাল ৯.৩০টায়", "9:30"], ["সন্ধ্যা ৭.৩০টায়", "19:30"], ["৯.৩০টায়", "9:30"], ["রাত ৯টায়", "21:00"], ["সাড়ে ৭টায়", "7:30"]],
    ranges: [["19:00-20:30", "19:00", "20:30"], ["সন্ধ্যা ৭টা থেকে ৯টা পর্যন্ত", "19:00", "21:00"], ["সন্ধ্যা ৭.৩০ থেকে ৯.৩০", "19:30", "21:30"], ["৭.৩০-৯.৩০টা", "7:30", "9:30"]],
    around: [["সন্ধ্যা ৭টা থেকে", "৯টা পর্যন্ত", "19:00", "21:00"], ["10টা", "থেকে 12টা", "10:00", "12:00"]],
    spans: [{ starts: [["সকাল ৯টা", "9:00"], ["৯টা", "9:00"], ["9:30", "9:30"], ["সকাল ৯.৩০টা", "9:30"], ["সকাল ৯", "9:00"]], ends: [["থেকে ১১টা", "11:00"], ["থেকে ১১টা পর্যন্ত", "11:00"], ["- 11:30", "11:30"]] }],
    lengths: [["50 মিনিট", 50], ["2 ঘণ্টা", 120], ["1.5 ঘণ্টা", 90], ["দেড় ঘণ্টা", 90]],
    titles: ["জিম", "Marketing মিটিং", "রুম 5", "রুম 5 পরীক্ষা", "5 বন্ধু", "ভাড়া ৳500", "ভাড়া 99.50 টাকা", "5.25 কেজি আলু"],
  },
  ja: {
    days: [["今日", "4"], ["明日", "5"], ["明後日", "6"], ["3日後", "7"], ["金曜日", "6"], ["11月6日", "6"], ["11/6", "6"], ["2026年12月5日", "5/12"]],
    hours: [...HOURS, ["19時", "19:00"], ["9時", "9:00"], ["午後7時", "19:00"], ["19時30分", "19:30"], ["午後7時半", "19:30"]],
    ranges: [["14時から15時まで", "14:00", "15:00"], ["19:00-20:30", "19:00", "20:30"], ["午後7時から9時", "19:00", "21:00"]],
    around: [["14時から", "15時まで", "14:00", "15:00"], ["14時", "から15時", "14:00", "15:00"]],
    spans: [{ starts: [["9時", "9:00"], ["午前9時", "9:00"], ["9:30", "9:30"], ["9時30分", "9:30"], ["9時半", "9:30"]], ends: [["から11時", "11:00"], ["から11時まで", "11:00"], ["- 11時", "11:00"]] }],
    lengths: [["50分", 50], ["2時間", 120], ["1時間半", 90]],
    titles: ["英会話", "会議室5", "マーケティング"],
  },
  zh: {
    days: [["今天", "4"], ["明天", "5"], ["后天", "6"], ["3天后", "7"], ["周五", "6"], ["星期五", "6"], ["11月6号", "6"], ["11/6", "6"], ["2026年12月5日", "5/12"]],
    hours: [...HOURS, ["19点", "19:00"], ["9点", "9:00"], ["晚上7点", "19:00"], ["下午3点", "15:00"], ["19点30分", "19:30"], ["晚上7点半", "19:30"]],
    ranges: [["14点到15点", "14:00", "15:00"], ["19:00-20:30", "19:00", "20:30"], ["晚上7点到9点", "19:00", "21:00"]],
    around: [["14点到", "15点", "14:00", "15:00"], ["14点", "到15点", "14:00", "15:00"]],
    spans: [{ starts: [["9点", "9:00"], ["上午9点", "9:00"], ["9:30", "9:30"], ["9点30分", "9:30"], ["9点半", "9:30"]], ends: [["到11点", "11:00"], ["- 11点", "11:00"]] }],
    lengths: [["50分钟", 50], ["2小时", 120], ["1个半小时", 90]],
    titles: ["晚饭", "会议室5", "市场营销"],
  },
};

type Kind = "day" | "hour" | "bare" | "range" | "length" | "title" | "tag";
type Part = { kind: Kind; text: string };
export type GridPhrase = { lang: Lang; phrase: string; title: string; start: Date; end: Date; allDay: boolean };

const at = (day: string, time = "0:00", plus = 0): Date => {
  const [date, month = 11, year = 2026] = day.split("/").map(Number);
  const [h, m] = time.split(":").map(Number);
  return new Date(year, month - 1, date, h, m + plus);
};

/** Phrases a person could mean in two ways: the parsers take the reading in the comment, quick-grid.test.ts checks one of each */
const UNCLEAR: Record<string, (part: Part, next: Part, parts: Part[], sep: string) => boolean> = {
  // «fri 5 friends»: 5:00, as in «fri 18 cinema». «demain 5 amis 9h»: from 5:00 for 9 hours, as in «demain 9 garde 12h»,
  // but «sam. 5 amis 9h» at 9:00: both as 0.20.8 read them
  "a number right after a day, with no sure time": (part, next, parts, sep) =>
    sep === " " && part.kind === "day" && !(/^\p{L}+\.$/u.test(part.text) && !/^(?:Mo|Di|Mi|Do|Fr|Sa|So)\.$/.test(part.text)) && next.kind === "title" && /^\d/.test(next.text) && !parts.some(({ kind, text }, i) => /hour|range|bare/.test(kind) && (!/^(?:9|12|15)h$/.test(text) || /^\p{L}+\.$/u.test(part.text) || parts.slice(i + 1).find((x) => x.kind !== "tag") === part)),
  // «viernes 10 personas»: 10:00, as in «fri 18 cinema», and for 9 hours with «9 hs»
  "a number of people right after a day": (part, next, _, sep) => sep === " " && part.kind === "day" && /^10 personas/.test(next.text),
  // With a day between them they are apart: «salle 12 vendredi à 15h» is at 15:00. In French and Portuguese that holds for every
  // number with no «h», so «réunion 9 vendredi à 11h» is at 11:00 too, though 0.20.8 read 9:00–11:00: the one stated exception
  // to "nothing worse than the last release"
  // «cours 2h à 9h»: from 2 to 9, and so any number that is not of a room or a table: «rangée 5 à 9h». «Salle 5 à 9h», «sala 5 às
  // 9» are at 9:00 in room 5
  "a number before the word that joins a range": (part, next, _, sep) =>
    sep === " " && /title|length/.test(part.kind) && /\s\d{1,2}$|^\dh(?:30)?$|\d ?hr?s$/.test(part.text) && /hour|range/.test(next.kind) && /^(?:às|à|a las) /.test(next.text) && (/hs$/.test(part.text) || !/^a las/.test(next.text)) && !(/^(?:Sala|Salle) \d/.test(part.text) && /^(?:às|à) /.test(next.text)),
  // «dinner 9 Nov 6 to 11»: the ninth of November
  "an hour with no mark before a month": (part, _, parts) =>
    /^\d$/.test(part.text) && parts.slice(parts.indexOf(part)).find(({ kind }) => kind !== "tag" && kind !== "hour")?.text.search(/^\p{L}+\.? \d/u) === 0,
  // «Cena 8 hs 9 hs viernes»: the first is the hour, unless one stands right after the day
  "two hours with «hs»": (_part, _next, parts) => {
    const isHs = (x?: Part) => /^\d{1,2} ?hr?s$/.test(x?.text ?? "");
    const hour = parts.findIndex((x) => x.kind === "hour" && isHs(x));
    const length = parts.findIndex((x) => x.kind === "length" && isHs(x) && !/^2|^24/.test(x.text));
    return hour >= 0 && length >= 0 && parts[hour - 1]?.kind !== "day" && (parts[length - 1]?.kind === "day" || length < hour);
  },
  // «Dinner 6 Nov 10»: November 10, as in «Room 5 Nov 6»
  "a number on both sides of a month": (part, next, parts) =>
    part.kind === "title" && /^\d\S* \p{L}+\.?$/u.test(next.text) && next.kind === "day" && parts[parts.indexOf(next) + 1]?.kind === "bare",
  // «19時 50分»: 19:50
  "minutes right after an hour": (part, next) => part.kind === "hour" && /時$/.test(part.text) && next.kind === "length" && /^\d+分$/.test(next.text),
  // «ter.» is also the verb: the day only beside a digit of the hour or at the start
  "a short word that is not always a day": (part, next, parts, sep) => {
    const [day, i] = next.text === "ter." ? [next, parts.indexOf(next)] : [part, parts.indexOf(part)];
    if (day.text !== "ter." || i === 0 || (parts[i + 1] && /^(?:hour|bare|range)$/.test(parts[i + 1].kind) && /\d/.test(parts[i + 1].text + parts[i + 1].kind.replace("range", "1")))) return false;
    return sep !== " " || !/\d(?: ?hr?s?)?$/.test(parts[i - 1].text) || !/^(?:hour|bare|range)$/.test(parts[i - 1].kind);
  },
};

/** the hour right after a named day: after no year, date in digits, «in 3 days», «prochain» or comma */
const standsRight = (parts: Part[], sep: string): boolean =>
  parts.every(({ kind }, i) => kind !== "bare" || (sep === " " && parts[i - 1]?.kind === "day" && !/\d{4}|\/|\d\.\d|^[^\d]+ 3 |prochain/.test(parts[i - 1].text)));

const ORDERS: ("day" | "time" | "title")[][] = [
  ["day", "time", "title"], ["day", "title", "time"], ["title", "day", "time"],
  ["title", "time", "day"], ["time", "title", "day"], ["time", "day", "title"],
];

type Time = { kind: "hour" | "bare" | "range"; text: string; start: string; end?: string; around?: [before: string, after: string] };

const TAG: Part = { kind: "tag", text: "#work" };

/** the end of a day, of a range, or of an hour with its length */
const endOf = (day: string, time: Time | null, minutes: number): Date => {
  if (!time) return at(day, "24:00");
  return time.end ? at(day, time.end) : at(day, time.start, minutes);
};

/** a day, a time and a title in every order; a day inside its time; a day and a time inside the title */
const ordersOf = (day: Part, time: Time | null, title: string): Part[][] => {
  const [head, tail] = title.split("|");
  const part = { day, time, title: { kind: "title", text: title.replaceAll("|", "") } } as const;
  if (time?.around) {
    const [before, after] = time.around.map((text): Part => ({ kind: "hour", text }));
    return [[part.title, before, day, after], [before, day, after, part.title]];
  }
  if (time?.text === "") return [[day, part.title], [part.title, day]];
  const orders = ORDERS.map((order) => order.flatMap((name) => part[name] ?? []));
  if (tail) orders.push([{ kind: "title", text: head }, day, ...(time ? [time] : []), { kind: "title", text: tail.trim() }]);
  return orders;
};

const isUnclear = (parts: Part[], sep: string): boolean =>
  parts.slice(1).some((next, i) => Object.values(UNCLEAR).some((unclear) => unclear(parts[i], next, parts, sep)));

/** the parts in every order; `reads`: which of the orders have one reading */
const placed = (lang: GridLang, [dayText, day]: [string, string], time: Time | null, length: [string, number] | null, title: string, reads: (parts: Part[], sep: string) => boolean = () => true): GridPhrase[] => {
  const reading = { title: title.replaceAll("|", ""), start: at(day, time?.start), end: endOf(day, time, length?.[1] ?? 60), allDay: !time };
  // a length stands after the title or at the end; without one there is also a calendar in every place
  const withLength = (order: Part[]): Part[][] => {
    if (!length) return [order, ...Array.from({ length: order.length + 1 }, (_, i) => [...order.slice(0, i), TAG, ...order.slice(i)])];
    const places = new Set([order.length, order.findIndex(({ kind }) => kind === "title") + 1]);
    return [...places].map((place) => [...order.slice(0, place), { kind: "length", text: length[0] }, ...order.slice(place)]);
  };
  // commas only in a plain list of parts
  const seps = title.includes("|") || length || time?.around ? [" "] : [" ", ", "];
  return ordersOf({ kind: "day", text: dayText }, time, title)
    .flatMap(withLength)
    .flatMap((parts) => seps.filter((sep) => !(parts.includes(TAG) && sep !== " ") && reads(parts, sep)).map((sep) => ({ lang, phrase: parts.map(({ text }) => text).join(sep), ...reading })));
};

const phrasesOf = (lang: GridLang, day: [string, string], time: Time | null, length: [string, number] | null, title: string): GridPhrase[] =>
  placed(lang, day, time, length, title, (parts, sep) => standsRight(parts, sep) && !isUnclear(parts, sep));

const timesOf = (lang: GridLang): Time[] => {
  const { hours, bareHours = [], ranges, around = [], spans } = FORMS[lang];
  const inSpans = spans.flatMap(({ starts, ends }) => starts.flatMap(([before, start]) => ends.map(([after, end]): Time => ({ kind: "range", text: "", start, end, around: [before, after] }))));
  return [
    ...hours.map(([text, start]): Time => ({ kind: "hour", text, start })),
    ...bareHours.map(([text, start]): Time => ({ kind: "bare", text, start })),
    ...ranges.map(([text, start, end]): Time => ({ kind: "range", text, start, end })),
    ...around.map(([before, after, start, end]): Time => ({ kind: "range", text: "", start, end, around: [before, after] })),
    ...inSpans,
  ];
};

/** every phrase of a language
 *  @public scripts/quick-grid.mjs reads them */
export const gridOf = function* (lang: GridLang): Generator<GridPhrase> {
  const { days, lengths, titles, together = [], whole = [] } = FORMS[lang];
  for (const [phrase, title, day, time] of whole) yield { lang, phrase, title, start: at(day, time), end: at(day, time, 60), allDay: false };
  const times = timesOf(lang);
  for (const [text, day, start] of together) {
    for (const title of titles) for (const length of [null, ...lengths.filter(([text], i) => i === 0 || /\dh/.test(text))]) yield* placed(lang, [text, day], { kind: "hour", text: "", start }, length, title);
  }
  for (const day of days) {
    for (const title of titles) {
      // a length and a day inside a range change little in how the title is read: a plain title, one around the hour and
      // one that ends in a number
      const fewTitles = title !== titles[0] && !/\D\d$|\|/.test(title);
      for (const time of [null, ...times]) if (!(fewTitles && time?.around)) yield* phrasesOf(lang, day, time, null, title);
      if (fewTitles) continue;
      for (const time of times.filter(({ kind }) => kind !== "range")) for (const length of lengths) yield* phrasesOf(lang, day, time, length, title);
    }
  }
};

/** Forms the parsers do not read whole: a weekday with the day of the month, noon and midnight in words, titles that end like
 *  the word before a date. They are only measured: what the last release found of the day and the hour must not be lost */
const EDGES: Record<GridLang, { days: string[]; later: [text: string, day: string][]; hours: [text: string, time: string][]; titles: string[] }> = {
  en: { later: [["Tue 10", "10"], ["Mon 9", "9"]], days: ["Fri 6", "Friday 6", "Fri 6th", "Friday the 6th", "on Fri 6", "Fri. 6", "Fri. 13", "Fri 13"], hours: [["noon", "12:00"], ["at noon", "12:00"], ["midnight", "0:00"], ["at midnight", "0:00"]], titles: ["Dinner", "2 clients", "Room 5", "Carry-on", "Check-in at", "Hands-on 3 people"] },
  ru: { later: [["вт 10", "10"], ["понедельник 9", "9"]], days: ["пт 6", "пятница 6", "в пятницу 6", "пт 6-го", "пт. 6", "пт. 13", "в пятницу 13"], hours: [["в полдень", "12:00"], ["полдень", "12:00"], ["в полночь", "0:00"]], titles: ["Ужин", "2 клиента", "Кабинет 5", "Онлайн-встреча", "Всё-таки на", "Кое-что до"] },
  uk: { later: [["вт 10", "10"], ["понеділок 9", "9"]], days: ["пт 6", "у п'ятницю 6", "пт 6-го", "пт. 6", "пт. 13", "у п'ятницю 13"], hours: [["опівдні", "12:00"], ["опівночі", "0:00"]], titles: ["Вечеря", "2 клієнти", "Кабінет 5", "Онлайн-зустріч", "Все-таки на"] },
  be: { later: [["аўт 10", "10"], ["панядзелак 9", "9"]], days: ["пт 6", "у пятніцу 6", "пт 6-га", "пт. 6", "пт. 13", "у пятніцу 13"], hours: [["апоўдні", "12:00"], ["апоўначы", "0:00"]], titles: ["Вячэра", "2 кліенты", "Кабінет 5", "Анлайн-сустрэча", "Усё-ткі на"] },
  es: { later: [["martes 10", "10"], ["lun 9", "9"]], days: ["vie 6", "viernes 6", "el viernes 6", "vie. 6", "viernes día 6", "el viernes 6 de noviembre", "vie. 13", "viernes 13", "viernes 21"], hours: [["al mediodía", "12:00"], ["mediodía", "12:00"], ["a mediodía", "12:00"], ["a medianoche", "0:00"], ["medianoche", "0:00"], ["15h", "15:00"]], titles: ["Cena", "2 clientes", "Sala 5", "Último día", "Todo el día", "Check-in en", "Medio día"] },
  fr: { later: [["mardi 10", "10"], ["lun 9", "9"]], days: ["ven 6", "vendredi 6", "le vendredi 6", "ven. 6", "vendredi le 6", "vendredi 6 novembre", "ven. 13", "vendredi 13", "vendredi 24"], hours: [["midi", "12:00"], ["à midi", "12:00"], ["minuit", "0:00"], ["à minuit", "0:00"], ["8h", "8:00"], ["14h", "14:00"]], titles: ["Dîner", "2 clients", "Salle 5", "Rappelle-le", "Rendez-vous le", "Après-midi"] },
  pt: { later: [["terça 10", "10"], ["seg 9", "9"]], days: ["sex 6", "sexta 6", "na sexta 6", "sex. 6", "sexta dia 6", "sexta-feira 6 de novembro", "sexta-feira, dia 6", "sex. 13", "sexta 13", "sexta 25"], hours: [["ao meio-dia", "12:00"], ["meio-dia", "12:00"], ["meio dia", "12:00"], ["à meia-noite", "0:00"], ["meia-noite", "0:00"], ["8h", "8:00"], ["14h", "14:00"]], titles: ["Jantar", "2 clientes", "Sala 5", "Último dia", "Todo o dia", "Bom dia", "Check-in em"] },
  de: { later: [["Dienstag 10", "10"], ["Mo 9", "9"]], days: ["Fr 6", "Freitag 6", "am Freitag 6.", "Fr. 6.", "Freitag, 6.", "Freitag 6. November", "Fr. 13.", "Freitag 13"], hours: [["mittags", "12:00"], ["Mitternacht", "0:00"], ["um Mitternacht", "0:00"]], titles: ["Kino", "2 Kunden", "Raum 5", "Check-in am", "Add-on", "Vor-Ort-Termin"] },
  ar: { later: [["الثلاثاء 10", "10"], ["الاثنين 9", "9"]], days: ["الجمعة 6", "يوم الجمعة 6", "الجمعة 6 نوفمبر", "الجمعة 13"], hours: [["الظهر", "12:00"], ["منتصف الليل", "0:00"]], titles: ["عشاء", "2 عملاء", "غرفة 5", "آخر يوم"] },
  hi: { later: [["मंगलवार 10", "10"], ["सोमवार 9", "9"]], days: ["शुक्रवार 6", "शुक्रवार 6 नवंबर", "शुक्रवार 13"], hours: [["दोपहर 12 बजे", "12:00"], ["आधी रात", "0:00"]], titles: ["चाय", "2 ग्राहक", "कमरा 5", "ऑन-साइट"] },
  bn: { later: [["মঙ্গলবার 10", "10"], ["সোমবার 9", "9"]], days: ["শুক্রবার 6", "শুক্রবার 6 নভেম্বর", "শুক্রবার 13"], hours: [["দুপুর ১২টায়", "12:00"], ["মধ্যরাতে", "0:00"]], titles: ["জিম", "2 গ্রাহক", "রুম 5", "অন-সাইট"] },
  ja: { later: [["火曜日10日", "10"], ["9日(月)", "9"]], days: ["金曜日6日", "6日金曜日", "6日(金)", "11月6日(金)", "金曜日13日"], hours: [["正午", "12:00"], ["午前0時", "0:00"]], titles: ["英会話", "2名", "会議室5", "オン-サイト"] },
  zh: { later: [["周二10号", "10"], ["9号周一", "9"]], days: ["周五6号", "6号周五", "11月6号周五", "周五13号"], hours: [["正午", "12:00"], ["中午12点", "12:00"], ["凌晨0点", "0:00"]], titles: ["晚饭", "2人", "会议室5", "线-上"] },
};

/** every phrase of a language with such a form, on Friday, November 6, or on the Tuesday or Monday after it. "Fri. 13" is the thirteenth, which 0.21.0 took for the nearest Friday
 *  @public scripts/quick-grid.mjs reads them */
export const edgesOf = function* (lang: GridLang): Generator<GridPhrase> {
  const { days, lengths } = FORMS[lang];
  const edges = EDGES[lang];
  // «turno 8 hs a las 9 hs»: from 8 to 9, and not 8 hours from 9
  // «sexta 13 jantar 9 hs»: from 13:00 for 9 hours, as the grid reads «sexta 18 jantar 8hs»
  const isLong = (parts: Part[]) => parts.some(({ text }) => text.endsWith("sexta 13")) && parts.some(({ text }) => text === "Jantar") && parts.some(({ text }) => text === "9 hs");
  const isClear = (parts: Part[], sep: string) => !isLong(parts) && !parts.slice(1).some((next, i) => UNCLEAR["a number before the word that joins a range"](parts[i], next, parts, sep));
  const times = [...timesOf(lang).filter(({ kind, around }) => kind !== "bare" && !around), ...edges.hours.map(([text, start]): Time => ({ kind: "hour", text, start }))];
  const allDays = [...edges.days.map((text): [string, string] => [text, / 13\.?$/.test(text) ? "13" : "6"]), ...edges.later, ...days.filter(([, day]) => day === "6")];
  for (const day of allDays) {
    for (const title of edges.titles) {
      // «Fri. 13», «sexta 13 jantar» with no other hour are at 13:00, as the grid has «Fri. 18 cinema» at 18:00
      for (const time of /\p{L}\.? 13\.?$/u.test(day[0]) ? times : [null, ...times]) {
        yield* placed(lang, day, time, null, title, isClear);
        if (time && time.kind !== "range") yield* placed(lang, day, time, lengths[0], title, isClear);
      }
    }
  }
};

/** the same `size` phrases of a language each time, spread over all of them */
export const sampleOf = (lang: GridLang, size: number): GridPhrase[] => {
  const { days, titles, lengths } = FORMS[lang];
  const times = timesOf(lang);
  let state = 20261224;
  const one = <T>(all: T[]): T => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return all[Math.floor((state / 2 ** 32) * all.length)];
  };
  const sample: GridPhrase[] = [];
  while (sample.length < size) {
    const time = one([null, ...times]);
    const length = time && time.kind !== "range" ? one([null, null, ...lengths]) : null;
    const phrases = phrasesOf(lang, one(days), time, length, one(titles));
    if (phrases.length) sample.push(one(phrases));
  }
  return sample;
};

const written = ({ title, start, end, allDay }: Pick<QuickResult, "title" | "start" | "end" | "allDay">): string =>
  `${title} | ${start.toString().slice(0, 21)} | ${end.toString().slice(0, 21)}${allDay ? " | all day" : ""}`;

type Parse = (phrase: string, now: Date, calendars: [], lang: Lang) => QuickResult;

/** what a parser got wrong in a phrase; null: nothing */
export const mistakeIn = (parse: Parse, asked: GridPhrase): string | null => {
  const [is, should] = [written(parse(asked.phrase, GRID_NOW, [], asked.lang)), written(asked)];
  return is === should ? null : `${asked.phrase}: ${is}, not ${should}`;
};

/** whether a parser found the day and the hour of a phrase, whatever it left in the title
 *  @public scripts/quick-grid.mjs asks for it */
export const startsRight = (parse: Parse, asked: GridPhrase): { day: boolean; hour: boolean } => {
  const { start, allDay } = parse(asked.phrase, GRID_NOW, [], asked.lang);
  return {
    day: start.toDateString() === asked.start.toDateString(),
    hour: allDay === asked.allDay && start.getHours() === asked.start.getHours() && start.getMinutes() === asked.start.getMinutes(),
  };
};
