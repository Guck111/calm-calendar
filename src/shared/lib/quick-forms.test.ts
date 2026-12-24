// The common ways to write a day, an hour, a range and a length, in every language but Korean (quick-ko.test.ts), put
// together in every order. A title that begins like a month or has a number of its own stays whole.
import { describe, expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

// Wednesday, November 4, 2026, 18:00
const now = new Date(2026, 10, 4, 18, 0);

type Forms = {
  /** the text and the day of November, or of the month after a slash: "5/12" */
  days: [text: string, day: string][];
  /** a number that is an hour only right after a day */
  bareHours?: [text: string, time: string][];
  hours: [text: string, time: string][];
  ranges: [text: string, start: string, end: string][];
  lengths: [text: string, minutes: number][];
  titles: string[];
};

const EU_HOURS: Forms["hours"] = [["19:00", "19:00"], ["10:30", "10:30"]];

const FORMS: Record<Exclude<Lang, "ko">, Forms> = {
  en: {
    days: [["tomorrow", "5"], ["Fri", "6"], ["Fri.", "6"], ["on Friday", "6"], ["Nov 6", "6"], ["Nov. 6", "6"], ["6 Nov", "6"], ["6 Nov.", "6"], ["December 5th", "5/12"], ["5 Dec 2026", "5/12"], ["Dec 5, 2026", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["7pm", "19:00"], ["7:30 pm", "19:30"], ["7.30pm", "19:30"], ["7 p.m.", "19:00"], ["at 7:30", "7:30"], ["at 7.30", "7:30"], ["at 9", "9:00"], ["noon", "12:00"]],
    ranges: [["7-9pm", "19:00", "21:00"], ["7.30-9pm", "19:30", "21:00"], ["9-10.30", "9:00", "10:30"], ["9.30-11", "9:30", "11:00"], ["from 9.30 to 11", "9:30", "11:00"], ["9 to 10:30", "9:00", "10:30"], ["from 2 to 3:30pm", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["1.5 hours", 90], ["half an hour", 30]],
    titles: ["Dinner", "Marketing", "Maybe call Ola", "Room 5 check", "Lunch with Luis Jr."],
  },
  ru: {
    days: [["завтра", "5"], ["пт", "6"], ["пт.", "6"], ["в пятницу", "6"], ["6 ноября", "6"], ["6 нояб.", "6"], ["06.11", "6"], ["5 декабря 2026", "5/12"], ["5 декабря 2026 г.", "5/12"], ["5.12.2026", "5/12"], ["5.12.26", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["в 19:30", "19:30"], ["в 19.30", "19:30"], ["в 19", "19:00"], ["в 7 вечера", "19:00"]],
    ranges: [["с 14 до 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"], ["с 9.30 до 11", "9:30", "11:00"]],
    lengths: [["50 мин", 50], ["50 мин.", 50], ["2 ч", 120], ["1,5 часа", 90], ["полчаса", 30]],
    titles: ["Ужин", "Маркетинг", "Маршрут", "Декорации", "Кабинет 5"],
  },
  uk: {
    days: [["завтра", "5"], ["пт", "6"], ["пт.", "6"], ["у п'ятницю", "6"], ["6 листопада", "6"], ["6 лист.", "6"], ["06.11", "6"], ["5 груд. 2026", "5/12"], ["5 грудня 2026 р.", "5/12"], ["5.12.26", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["о 19.30", "19:30"], ["о 9", "9:00"], ["о 7 вечора", "19:00"]],
    ranges: [["з 14 до 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 хв", 50], ["50 хв.", 50], ["2 год", 120], ["півгодини", 30]],
    titles: ["Вечеря", "Листи", "Бермуди", "Кабінет 5"],
  },
  be: {
    days: [["заўтра", "5"], ["пт", "6"], ["пт.", "6"], ["у пятніцу", "6"], ["6 лістапада", "6"], ["6 ліст.", "6"], ["06.11", "6"], ["5 снеж. 2026", "5/12"], ["5 снежня 2026 г.", "5/12"], ["5.12.26", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["а 19.30", "19:30"], ["а 9", "9:00"], ["а 7 вечара", "19:00"]],
    ranges: [["з 14 да 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 хв", 50], ["50 хв.", 50], ["2 гадз", 120], ["паўгадзіны", 30]],
    titles: ["Вячэра", "Лісты сябрам", "Жнучка", "Кабінет 5"],
  },
  es: {
    days: [["mañana", "5"], ["vie", "6"], ["vie.", "6"], ["el viernes", "6"], ["6 nov", "6"], ["6 nov.", "6"], ["6 de noviembre", "6"], ["6/11", "6"], ["5 dic 2026", "5/12"], ["5 de diciembre de 2026", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["a las 9", "9:00"], ["a las 9h", "9:00"], ["a las 9.30h", "9:30"], ["a las 21:30h", "21:30"], ["21h", "21:00"], ["21 h", "21:00"], ["21 h.", "21:00"], ["21hs", "21:00"], ["21h30", "21:30"], ["21:30h", "21:30"], ["9.30h", "9:30"], ["desde las 21h", "21:00"], ["a las 7 de la tarde", "19:00"], ["9h de la noche", "21:00"]],
    ranges: [["19:00-20:30", "19:00", "20:30"], ["de 9 a 11", "9:00", "11:00"], ["de 9 a 11h", "9:00", "11:00"], ["de 9h a 11h", "9:00", "11:00"], ["9.30h a 11h", "9:30", "11:00"], ["9 a 15h", "9:00", "15:00"], ["19h-21h", "19:00", "21:00"], ["de las 9 a las 11", "9:00", "11:00"], ["de la 1 a las 3", "1:00", "3:00"], ["desde 9h a las 11h", "9:00", "11:00"], ["de las 16h a las 20h", "16:00", "20:00"], ["desde las 9h hasta las 14h", "9:00", "14:00"], ["entre 19h y 21h", "19:00", "21:00"], ["entre las 16h y las 20h", "16:00", "20:00"]],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["2hs", 120], ["2 horas", 120], ["durante 2h", 120], ["media hora", 30]],
    titles: ["Cena", "Marketing", "Mayonesa", "Sala 5 abierta"],
  },
  fr: {
    days: [["demain", "5"], ["ven", "6"], ["ven.", "6"], ["le vendredi", "6"], ["6 nov.", "6"], ["6 novembre", "6"], ["6/11", "6"], ["5 déc. 2026", "5/12"], ["5 décembre 2026", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["19h", "19:00"], ["19 h", "19:00"], ["19h30", "19:30"], ["à 9h", "9:00"], ["à 7h du soir", "19:00"], ["à midi", "12:00"]],
    ranges: [["de 14h à 15h30", "14:00", "15:30"], ["19h-21h", "19:00", "21:00"], ["entre 19h et 21h", "19:00", "21:00"]],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["1h30", 90], ["pendant 2h", 120], ["une demi-heure", 30]],
    titles: ["Dîner", "Marketing", "Hôpital", "Décoration", "Salle 5 fermée"],
  },
  pt: {
    days: [["amanhã", "5"], ["sex", "6"], ["sex.", "6"], ["na sexta-feira", "6"], ["ter.", "10"], ["6 nov.", "6"], ["6 de novembro", "6"], ["6/11", "6"], ["5 de dezembro de 2026", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["19h", "19:00"], ["19 h", "19:00"], ["19h30", "19:30"], ["21hs", "21:00"], ["21 hs", "21:00"], ["às 9h", "9:00"], ["às 9hs", "9:00"], ["às 21:30hs", "21:30"], ["desde as 14hs", "14:00"], ["às 7 da noite", "19:00"]],
    ranges: [["das 14h às 15h30", "14:00", "15:30"], ["das 9 às 11hs", "9:00", "11:00"], ["das 9hs às 11hs", "9:00", "11:00"], ["das 3hs às 5", "3:00", "5:00"], ["desde as 9hs às 11", "9:00", "11:00"], ["de 9hs às 11hs", "9:00", "11:00"], ["de 9hs às 11:30hs", "9:00", "11:30"], ["19hs às 21hs", "19:00", "21:00"], ["9:30hs às 11h", "9:30", "11:00"], ["19h-21h", "19:00", "21:00"], ["desde as 9h até as 14h", "9:00", "14:00"], ["9h até as 14h", "9:00", "14:00"], ["às 9 até as 11", "9:00", "11:00"], ["9:30 até as 11:00", "9:30", "11:00"], ["19hs até as 21hs", "19:00", "21:00"], ["entre as 14h e as 16h", "14:00", "16:00"]],
    lengths: [["50 min", 50], ["50 min.", 50], ["2h", 120], ["2hs", 120], ["durante 2h", 120], ["meia hora", 30]],
    titles: ["Jantar", "Marketing", "Hospital", "Sala 5 fechada"],
  },
  de: {
    days: [["morgen", "5"], ["Fr", "6"], ["Fr.", "6"], ["am Freitag", "6"], ["6. Nov.", "6"], ["6. November", "6"], ["6.11.", "6"], ["5. Dez. 2026", "5/12"], ["5.12.2026", "5/12"]],
    bareHours: [["10", "10:00"], ["18", "18:00"]],
    hours: [...EU_HOURS, ["19 Uhr", "19:00"], ["um 9", "9:00"], ["um 19.30 Uhr", "19:30"], ["um 7 abends", "19:00"]],
    ranges: [["von 14 bis 15:30 Uhr", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 min", 50], ["2 Std.", 120], ["1,5 Std", 90], ["halbe Stunde", 30]],
    titles: ["Kino", "Marketing", "Maibaum", "Raum 5 putzen"],
  },
  ar: {
    days: [["غدًا", "5"], ["الجمعة", "6"], ["يوم الجمعة", "6"], ["6 نوفمبر", "6"], ["6/11", "6"], ["5 ديسمبر 2026", "5/12"]],
    hours: [...EU_HOURS, ["الساعة 9", "9:00"], ["الساعة 7 مساءً", "19:00"], ["7 مساءً", "19:00"]],
    ranges: [["من 14 إلى 15:30", "14:00", "15:30"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 دقيقة", 50], ["2 ساعة", 120], ["نصف ساعة", 30]],
    titles: ["عشاء", "تسويق", "غرفة 5"],
  },
  hi: {
    days: [["कल", "5"], ["शुक्रवार", "6"], ["6 नवंबर", "6"], ["6 nov", "6"], ["6/11", "6"], ["5 दिसंबर 2026", "5/12"]],
    hours: [...EU_HOURS, ["शाम 7 बजे", "19:00"], ["9 बजे", "9:00"]],
    ranges: [["2 से 3 बजे", "2:00", "3:00"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 मिनट", 50], ["2 घंटे", 120]],
    titles: ["चाय", "Marketing मीटिंग", "कमरा 5"],
  },
  bn: {
    days: [["কাল", "5"], ["শুক্রবার", "6"], ["6 নভেম্বর", "6"], ["6 nov", "6"], ["6/11", "6"], ["5 ডিসেম্বর 2026", "5/12"]],
    hours: [...EU_HOURS, ["সন্ধ্যা 7টায়", "19:00"]],
    ranges: [["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50 মিনিট", 50], ["2 ঘণ্টা", 120]],
    titles: ["জিম", "Marketing মিটিং", "রুম 5"],
  },
  ja: {
    days: [["明日", "5"], ["金曜日", "6"], ["11月6日", "6"], ["11/6", "6"], ["2026年12月5日", "5/12"]],
    hours: [...EU_HOURS, ["19時", "19:00"], ["午後7時", "19:00"], ["19時30分", "19:30"]],
    ranges: [["14時から15時まで", "14:00", "15:00"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50分", 50], ["2時間", 120]],
    titles: ["英会話", "会議室5"],
  },
  zh: {
    days: [["明天", "5"], ["周五", "6"], ["11月6号", "6"], ["11/6", "6"], ["2026年12月5日", "5/12"]],
    hours: [...EU_HOURS, ["19点", "19:00"], ["晚上7点", "19:00"], ["19点30分", "19:30"]],
    ranges: [["14点到15点", "14:00", "15:00"], ["19:00-20:30", "19:00", "20:30"]],
    lengths: [["50分钟", 50], ["2小时", 120]],
    titles: ["晚饭", "会议室5"],
  },
};

const at = (day: string, time = "0:00", plus = 0) => {
  const [date, month = 11] = day.split("/").map(Number);
  const [h, m] = time.split(":").map(Number);
  return new Date(2026, month - 1, date, h, m + plus);
};

describe.each(Object.entries(FORMS))("quick add in %s: the common forms", (lang, { days, bareHours = [], hours, ranges, lengths, titles }) => {
  const [aTitle] = titles;
  const [[anHour, hourOfIt]] = hours;
  const reads = (phrases: [phrase: string, title: string, start: Date, end: Date, allDay: boolean][]) => {
    const wrong = phrases.flatMap(([phrase, title, start, end, allDay]) => {
      const got = parseQuick(phrase, now, [], lang as Lang);
      const [is, should] = [{ ...got }, { title, start, end, allDay }].map((x) => `${x.title} | ${x.start.toString().slice(0, 21)} | ${x.end.toString().slice(0, 21)} | ${x.allDay}`);
      return is === should ? [] : [`${phrase}: ${is}, not ${should}`];
    });
    expect(wrong).toEqual([]);
  };
  const oneHour = (day: string, time: string) => [at(day, time), at(day, time, 60), false] as const;

  it("a day alone is a whole day", () => {
    reads(days.flatMap(([text, day]) => titles.map((title) => [`${text} ${title}`, title, at(day), at(day, "24:00"), true])));
  });

  it("a day and an hour, before the title and after it", () => {
    reads(days.flatMap(([text, day]) => hours.flatMap(([hour, time]) => titles.flatMap((title) => [
      [`${text} ${hour} ${title}`, title, ...oneHour(day, time)],
      [`${title} ${text} ${hour}`, title, ...oneHour(day, time)],
    ]))));
  });

  // after a year and in most languages after «6/11» such a number stays in the title
  it("a number right after the day", () => {
    reads(days.filter(([text]) => !/\d{4}|\/|\d\.\d+\./.test(text)).flatMap(([text, day]) => bareHours.flatMap(([hour, time]) => titles.map((title) => [`${text} ${hour} ${title}`, title, ...oneHour(day, time)]))));
  });

  it("a day and a range", () => {
    reads(days.flatMap(([text, day]) => ranges.flatMap(([range, start, end]) => titles.flatMap((title) => [
      [`${text} ${range} ${title}`, title, at(day, start), at(day, end), false],
      [`${title} ${text} ${range}`, title, at(day, start), at(day, end), false],
    ]))));
  });

  it("a day, an hour and a length", () => {
    reads(days.flatMap(([text, day]) => lengths.map(([length, minutes]) => [
      `${text} ${anHour} ${aTitle} ${length}`, aTitle, at(day, hourOfIt), at(day, hourOfIt, minutes), false,
    ])));
  });
});
