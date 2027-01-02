// The words of whole time expressions in each language, for quick-whole.ts. All of them are pieces of regular expressions.
import type { Lang } from "@/shared/i18n";

export type PartOfDay = "morning" | "day" | "evening" | "night";

export type WholeWords = {
  /** an hour that says its part of the day; groups: h, m, part, and half, quarter, quarterTo for minutes in words. None where the parser of the language reads it by itself */
  hours?: string[];
  /** how the parts of the day are said */
  parts: [words: string, part: PartOfDay][];
  /** the word for it; "this evening" is given to the parser with it, so where the hours have such a group it is one word */
  today: string;
  /** other words of a time: "pm", and the parts of the day where the hours have none */
  otherTime: string;
  /** a time counted from now; groups: n, minute, half; none of them: one hour */
  fromNow: string;
  /** with such a word in the phrase it is counted from another event: «через час после еды» */
  otherEvent?: string;
  /** right after it, the time is longer or is no time: "in an hour and a half" */
  goesOn: string;
};

const H = "(?<h>\\d{1,2})(?:[:.h](?<m>[0-5]\\d))?";
/** «a las 5 y media», «y cuarto», «menos cuarto». Not after minutes in digits, and «y media hora» is a length */
const inWords = (half: string, quarter: string, quarterTo: string): string => `(?:(?<![:.h]\\d{2}\\s*(?:h\\p{L}*)?)\\s+(?:(?<half>${half})(?![-\\s]+h(?:ora|eure))|(?<quarter>${quarter})|(?<quarterTo>${quarterTo})))?`;

/** not in "Check-in 30 min" */
const fromNow = (before: string, minute: string, hour: string, rest: string): string =>
  `(?<!\\p{Pd})(?:${before})\\s+(?:(?<n>\\d{1,4})\\s*(?:(?<minute>${minute})|${hour})|${rest})`;

/** What the time is counted from stands right before it, «饭后30分钟后», so only the start of the phrase is from now */
const AFTER_START = "(?<=^\\s*)";

/** «с 9 часов до 6 часов вечера», "bis 9 h": the word of an hour is the one of a length too, and would be taken for it */
const secondHour = (before: string): string => `(?:${before})\\s+\\d+`;

type SlavicWords = Omit<WholeWords, "hours" | "parts" | "fromNow"> & { at: string; counted: [before: string, rest: string]; hour: string; minute: string; said: WholeWords["parts"]; after: WholeWords["parts"] };
/** Russian, Ukrainian, Belarusian: «в 3 часа дня», «в 9 часов», «вечером в 7», «в 7 вечером», but not «в 18 часов 30 минут» */
const slavic = ({ at, hour, minute, counted: [before, rest], said, after, ...words }: SlavicWords): WholeWords => {
  const [saidWords, afterWords] = [said, after].map((parts) => parts.map(([words]) => words).join("|"));
  const end = `(?!\\s+(?:(?:${hour})|(?:[иій]\\s+|та\\s+)?\\d+\\s*(?:${minute})|[зс]\\s+п[ао]лов\\p{L}+)(?!\\p{L}))`;
  return {
    ...words,
    hours: [
      `(?:${at})\\s+${H}\\s+(?:${hour})${end}(?:\\s+(?<part>${afterWords}))?`,
      `(?<part>${saidWords})\\s+(?:${at})\\s+${H}(?:\\s+(?:${hour}))?${end}`,
      `(?:${at})\\s+${H}(?:\\s+(?:${hour}))?\\s+(?<part>${saidWords})`,
    ],
    parts: [...said, ...after],
    fromNow: fromNow(before, minute, hour, rest),
  };
};

const EN_DAY = "today|tomorrow|tmrw|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:rs?(?:day)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const EN_HOUR = `at\\s+${H}(?:\\s*o['’]?clock)?`;
const EN_PART = "(?<part>morning|afternoon|evening|night)";
const EN_THIS = `(?:(?<day>${EN_DAY})|(?<today>this))\\s+${EN_PART}`;

const DE_DAY = "heute|(?:[üu]e?ber)?morgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag";
const DE_HOUR = `(?:um|gegen)\\s+${H}(?:\\s*uhr)?`;
const DE_PART = "(?<part>fr[üu]h|vormittag|nachmittag|abend|nacht)";

const FR_DAY = "demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche";
/** «por la tarde a las 5 p. m.», but not «a. m.» */
const esHour = (part: string, mark: string) =>
  `(?<part>(?:por\\s+la|(?<today>esta))\\s+(?:${part}))\\s+a\\s+las?\\s+${H}(?:\\s*h)?${inWords("y\\s+media", "y\\s+cuarto", "menos\\s+cuarto")}(?:\\s*${mark}\\.?\\s?m\\.?)?`;

/** With no hours the words for them are in otherTime */
const NO_PARTS = { parts: [] };

export const WHOLE_WORDS: Partial<Record<Lang, WholeWords>> = {
  ru: slavic({
    at: "(?<!раз\\s+)в",
    minute: "мин(?:ут[уы]?)?",
    today: "сегодня",
    hour: "ч(?:ас(?:а|ов)?)?",
    otherTime: secondHour("в|к|с|до|после"),
    said: [["утром", "morning"], ["дн[её]м", "day"], ["вечером", "evening"], ["ночью", "night"]],
    after: [["утра", "morning"], ["дня", "day"], ["вечера", "evening"], ["ночи", "night"]],
    counted: ["через", "(?<half>полчаса)|(?:час)"],
    otherEvent: "после|до|перед",
    goesOn: "или|и|с\\s+(?:половиной|четвертью|небольшим|лишним|хвостиком|копейками)|пик",
  }),
  uk: slavic({
    at: "об?",
    minute: "хв(?:илин[уи]?)?",
    today: "сьогодні",
    otherTime: secondHour("об?|з|із|від|до|після"),
    hour: "год(?:ин[іиу]?)?",
    said: [["вранці|зранку", "morning"], ["вдень|удень", "day"], ["[ву]вечері", "evening"], ["вночі|уночі", "night"]],
    after: [["ранку", "morning"], ["дня", "day"], ["вечора", "evening"], ["ночі", "night"]],
    counted: ["через", "(?<half>півгодини)|(?:годину)"],
    otherEvent: "після|до|перед",
    goesOn: "або|чи|і|й|та|з\\s+(?:половиною|чвертю|гаком|лишком|хвостиком|копійками)",
  }),
  be: slavic({
    at: "а",
    minute: "хв(?:ілін[уы]?)?",
    today: "сёння",
    otherTime: secondHour("а|з|ад|да|пасля"),
    hour: "гадз(?:ін[еыу]?)?",
    said: [["раніцай", "morning"], ["[уў]дзень", "day"], ["[уў]вечары|вечарам", "evening"], ["[уў]начы|ноччу", "night"]],
    after: [["раніцы", "morning"], ["дня", "day"], ["вечара", "evening"], ["ночы", "night"]],
    counted: ["праз", "(?<half>паўгадзіны)|(?:гадзіну)"],
    otherEvent: "пасля|да|перад",
    goesOn: "або|ці|і|й|з\\s+(?:паловай|чвэрцю|гакам|лішкам|хвосцікам|капейкамі)",
  }),
  en: {
    hours: [
      `${EN_THIS},?\\s+${EN_HOUR}`,
      `${EN_HOUR}\\s+(?<today>this)\\s+${EN_PART}`,
      // only before what begins no title: "at 10 Friday Night shift"
      `${EN_HOUR}\\s+(?<day>${EN_DAY})\\s+${EN_PART}(?=\\s*(?:[,.:;!?([\\d]|$)|\\s+(?:\\p{Pd}|(?:with|at|in|on|to|from|for|about)\\s|(?:half\\s+)?an\\s+hour(?!\\p{L})))`,
      `${EN_HOUR}\\s+in\\s+the\\s+(?<part>morning|afternoon|evening)`,
      // only at the end: "at 10 at Night Market"
      `${EN_HOUR}\\s+at\\s+(?<part>night)(?=\\s*$)`,
    ],
    parts: [["morning", "morning"], ["afternoon", "day"], ["evening|tonight", "evening"], ["night", "night"]],
    today: "today",
    otherTime: "[ap]\\.?m",
    fromNow: fromNow("in", "m|mins?|minutes?", "(?:h|hrs?|hours?)", "(?<half>half\\s+an\\s+hour)|(?:an\\s+hour)"),
    otherEvent: "after|before",
    goesOn: "and|or|from|of|long",
  },
  de: {
    hours: [
      `(?:(?<day>${DE_DAY})\\s*|am\\s+)${DE_PART}\\s+${DE_HOUR}`,
      `${DE_HOUR}\\s+(?:am|in\\s+der)\\s+${DE_PART}`,
    ],
    today: "heute",
    otherTime: secondHour("ab|bis|vor|nach"),
    parts: [["fr[üu]h|vormittags?|morgens", "morning"], ["nachmittags?", "day"], ["abends?", "evening"], ["nachts?", "night"]],
    fromNow: fromNow("in", "min(?:uten?)?", "(?:h|std|stunden?)", "(?<half>einer\\s+halben\\s+stunde)|(?:einer\\s+stunde)"),
    otherEvent: "nach|vor",
    goesOn: "und|oder",
  },
  es: {
    hours: [esHour("ma[ñn]ana", "a"), esHour("tarde|noche", "p")],
    parts: [["(?:(?:por|de)\\s+la|esta)\\s+ma[ñn]ana", "morning"], [".*tarde", "day"], [".*noche", "evening"]],
    today: "hoy",
    otherTime: `[ap]\\.?\\s?m|${secondHour("desde|hasta")}`,
    fromNow: fromNow("en|dentro\\s+de", "min(?:utos?)?", "(?:h|horas?)", "(?<half>media\\s+hora)|(?:una\\s+hora)"),
    otherEvent: "despu[ée]s|antes|tras",
    goesOn: "y|o|de",
  },
  fr: {
    hours: [`(?:(?<day>${FR_DAY})|(?<today>cet?))\\s+(?<part>matin|apr[èe]s[-\\s]midi|soir)\\s+à\\s+${H}(?:\\s*h(?:eures?)?)?${inWords("et\\s+demie?", "et\\s+quart", "moins\\s+(?:le\\s+|un\\s+)?quart")}`],
    parts: [["matin", "morning"], ["apr[èe]s[-\\s]midi", "day"], ["soir", "evening"]],
    today: "aujourd'hui",
    otherTime: secondHour("avant|apr[èe]s|jusqu['’]à"),
    fromNow: fromNow("dans", "min(?:utes?)?|mn", "h(?:eures?)?", "(?<half>une\\s+demi[-\\s]heure)|(?:une\\s+heure)"),
    otherEvent: "apr[èe]s|avant",
    goesOn: "et|ou|de",
  },
  pt: {
    hours: [`(?:(?:de|pela|[àa])|(?<today>esta))\\s+(?<part>manh[ãa]|tarde|noite)\\s+[àa]s?\\s+${H}(?:\\s*h(?:oras?)?)?${inWords("e\\s+meia", "e\\s+(?:um\\s+)?quarto(?!\\s+d[eoa]\\s(?!hora))", "menos\\s+(?:um\\s+)?quarto")}`],
    parts: [["manh[ãa]", "morning"], ["tarde", "day"], ["noite", "evening"]],
    today: "hoje",
    otherTime: secondHour("desde|at[ée]"),
    fromNow: fromNow("em|daqui\\s+a|dentro\\s+de", "min(?:utos?)?", "h(?:oras?)?", "(?<half>meia\\s+hora)|(?:uma\\s+hora)"),
    otherEvent: "depois|antes|ap[óo]s",
    goesOn: "e|ou|de",
  },
  ar: {
    ...NO_PARTS,
    today: "اليوم",
    otherTime: "(?:ال|بال)?(?:صباح|صبح|ظهر|عصر|مساء|ليل|ليلة)(?:ا|ً|اً|ًا)?",
    fromNow: fromNow("بعد", "دقيقة|دقائق", "(?:ساعة|ساعات)", "(?<half>نصف\\s+ساعة)|(?:ساعة)"),
    otherEvent: "قبل|بعد",
    goesOn: "من|إلا|أو|و\\p{L}*",
  },
  hi: {
    ...NO_PARTS,
    today: "आज",
    otherTime: "सुबह|सवेरे|प्रातः|दोपहर|शाम|रात",
    fromNow: AFTER_START + "(?:(?<n>\\d{1,4})\\s*(?:(?<minute>मिनट)|घंट[ेा])|(?<half>आध[ेा]\\s+घंट[ेा])|(?:एक\\s+घंट[ेा]))\\s+(?:के\\s+)?बाद",
    goesOn: "और",
  },
  bn: {
    ...NO_PARTS,
    today: "আজ",
    otherTime: "(?:সকাল|ভোর|দুপুর|বিকেল|বিকাল|সন্ধ্যা|রাত)(?:ে|য়)?",
    fromNow: AFTER_START + "(?:(?<n>\\d{1,4})\\s*(?:(?<minute>মিনিট)|ঘণ্টা)|(?<half>আধা?\\s+ঘণ্টা)|(?:এক\\s+ঘণ্টা))\\s+পরে?",
    goesOn: "এবং|পর",
  },
  ja: {
    ...NO_PARTS,
    today: "今日|きょう|本日",
    otherTime: "午前|午後|夕方|(?:朝|昼|夜|晩)(?!食|御飯|ご飯|ごはん|寝|休|会|礼|活|勤)",
    fromNow: AFTER_START + "(?:(?<n>\\d{1,4})\\s*(?:(?<minute>分)|時間)|(?<half>半時間))後に?",
    goesOn: "と",
  },
  zh: {
    ...NO_PARTS,
    today: "今天|今日",
    otherTime: "[上中下]午(?![茶饭飯])|早上|早晨|清晨|凌晨|傍晚|晚上|今晚|[今半]夜|夜[里裡]",
    fromNow: AFTER_START + "(?:(?<n>\\d{1,4})\\s*(?:(?<minute>分钟|分鐘)|(?:个|個)?(?:小时|小時))|(?<half>半(?:个|個)?(?:小时|小時)))(?:以|之)?[后後]",
    goesOn: "又",
  },
};
