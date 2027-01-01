// The words of whole time expressions in each language, for quick-whole.ts. All of them are pieces of regular expressions.
import type { Lang } from "@/shared/i18n";

export type PartOfDay = "morning" | "day" | "evening" | "night";

export type WholeWords = {
  /** an hour that says its part of the day; groups: h, m, part */
  hours: string[];
  /** how the parts of the day are said */
  parts: [words: string, part: PartOfDay][];
  /** "this" before a part of the day, in words the parser of the language knows */
  today?: string;
  /** what stands before an hour: a number left after such a word is a second hour */
  beforeHour: string;
  /** a time counted from now; groups: n, minute, half, one */
  fromNow: string;
  /** after such a word it is not counted from now: «через час после еды», "in an hour and a half" */
  goesOn: string;
};

const H = "(?<h>\\d{1,2})(?:[:.h](?<m>[0-5]\\d))?";
const fromNow = (before: string, minute: string, hour: string, rest: string): string =>
  `(?:${before})\\s+(?:(?<n>\\d+)\\s*(?:(?<minute>${minute})|${hour})|${rest})`;

type SlavicWords = { at: string; hour: string; beforeHour: string; said: [string, PartOfDay][]; after: [string, PartOfDay][]; fromNow: string; goesOn: string };
/** Russian, Ukrainian, Belarusian: «в 3 часа дня», «в 9 часов», «вечером в 7», «в 7 вечером» */
const slavic = ({ at, hour, beforeHour, said, after, fromNow, goesOn }: SlavicWords): WholeWords => {
  const [saidWords, afterWords] = [said, after].map((parts) => parts.map(([words]) => words).join("|"));
  return {
    hours: [
      `(?:${at})\\s+${H}\\s+(?:${hour})(?:\\s+(?<part>${afterWords}))?`,
      `(?<part>${saidWords})\\s+(?:${at})\\s+${H}(?:\\s+(?:${hour}))?`,
      `(?:${at})\\s+${H}(?:\\s+(?:${hour}))?\\s+(?<part>${saidWords})`,
    ],
    parts: [...said, ...after],
    beforeHour,
    fromNow,
    goesOn,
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
const ES_PART = "(?<part>(?:por\\s+la|(?<today>esta))\\s+(?:ma[ñn]ana|tarde|noche))";

export const WHOLE_WORDS: Partial<Record<Lang, WholeWords>> = {
  ru: slavic({
    at: "в",
    hour: "час(?:а|ов)?",
    beforeHour: "в|к|с|до|после",
    said: [["утром", "morning"], ["дн[её]м", "day"], ["вечером", "evening"], ["ночью", "night"]],
    after: [["утра", "morning"], ["дня", "day"], ["вечера", "evening"], ["ночи", "night"]],
    fromNow: fromNow("через", "мин(?:ут[уы]?)?", "ч(?:ас(?:а|ов)?)?", "(?<half>полчаса)|(?<one>час)"),
    goesOn: "после|до|перед|и|с\\s+половиной|пик",
  }),
  uk: slavic({
    at: "об?",
    hour: "годин[іиу]",
    beforeHour: "об?|з|із|від|до|після",
    said: [["вранці|зранку", "morning"], ["вдень|удень", "day"], ["[ву]вечері", "evening"], ["вночі|уночі", "night"]],
    after: [["ранку", "morning"], ["дня", "day"], ["вечора", "evening"], ["ночі", "night"]],
    fromNow: fromNow("через", "хв(?:илин[уи]?)?", "год(?:ин[уи]?)?", "(?<half>півгодини)|(?<one>годину)"),
    goesOn: "після|до|перед|і|й|та|з\\s+половиною",
  }),
  be: slavic({
    at: "а",
    hour: "гадзін[еыу]",
    beforeHour: "а|з|ад|да|пасля",
    said: [["раніцай", "morning"], ["[уў]дзень", "day"], ["[уў]вечары|вечарам", "evening"], ["[уў]начы|ноччу", "night"]],
    after: [["раніцы", "morning"], ["дня", "day"], ["вечара", "evening"], ["ночы", "night"]],
    fromNow: fromNow("праз", "хв(?:ілін[уы]?)?", "гадз(?:ін[уы]?)?", "(?<half>паўгадзіны)|(?<one>гадзіну)"),
    goesOn: "пасля|да|перад|і|й|з\\s+паловай",
  }),
  en: {
    hours: [
      `${EN_THIS},?\\s+${EN_HOUR}`,
      `${EN_HOUR}\\s+${EN_THIS}`,
      `${EN_HOUR}\\s+in\\s+the\\s+(?<part>morning|afternoon|evening)`,
      // only at the end: "at 10 at Night Market"
      `${EN_HOUR}\\s+at\\s+(?<part>night)(?=\\s*$)`,
    ],
    parts: [["morning", "morning"], ["afternoon", "day"], ["evening|tonight", "evening"], ["night", "night"]],
    today: "today",
    beforeHour: "at|from|to|until|till|by|after|before|around|about",
    fromNow: fromNow("in", "m|mins?|minutes?", "(?:h|hrs?|hours?)", "(?<half>half\\s+an\\s+hour)|(?<one>an\\s+hour)"),
    goesOn: "after|before|and|from|of|long",
  },
  de: {
    hours: [
      `(?:(?<day>${DE_DAY})\\s*|am\\s+)${DE_PART}\\s+${DE_HOUR}`,
      `${DE_HOUR}\\s+(?:am|in\\s+der)\\s+${DE_PART}`,
    ],
    parts: [["fr[üu]h|vormittags?|morgens", "morning"], ["nachmittags?", "day"], ["abends?", "evening"], ["nachts?", "night"]],
    beforeHour: "um|von|ab|bis|gegen|vor|nach",
    fromNow: fromNow("in", "min(?:uten?)?", "(?:h|std|stunden?)", "(?<half>einer\\s+halben\\s+stunde)|(?<one>einer\\s+stunde)"),
    goesOn: "nach|vor|und",
  },
  es: {
    hours: [`${ES_PART}\\s+a\\s+las?\\s+${H}(?:\\s*h)?`],
    parts: [["(?:(?:por|de)\\s+la|esta)\\s+ma[ñn]ana", "morning"], [".*tarde", "day"], [".*noche", "evening"]],
    today: "hoy",
    beforeHour: "las?|de|desde|a|hasta|sobre",
    fromNow: fromNow("en|dentro\\s+de", "min(?:utos?)?", "(?:h|horas?)", "(?<half>media\\s+hora)|(?<one>una\\s+hora)"),
    goesOn: "despu[ée]s|antes|y|de",
  },
  fr: {
    hours: [`(?:(?<day>${FR_DAY})|(?<today>cet?))\\s+(?<part>matin|apr[èe]s[-\\s]midi|soir)\\s+à\\s+${H}(?:\\s*h(?:eures?)?)?`],
    parts: [["matin", "morning"], ["apr[èe]s[-\\s]midi", "day"], ["soir", "evening"]],
    today: "aujourd'hui",
    beforeHour: "à|a|de|entre|vers|avant|apr[èe]s",
    fromNow: fromNow("dans", "min(?:utes?)?|mn", "h(?:eures?)?", "(?<half>une\\s+demi[-\\s]heure)|(?<one>une\\s+heure)"),
    goesOn: "apr[èe]s|avant|et|de",
  },
  pt: {
    hours: [`(?:(?:de|pela|[àa])|(?<today>esta))\\s+(?<part>manh[ãa]|tarde|noite)\\s+[àa]s?\\s+${H}(?:\\s*h(?:oras?)?)?`],
    parts: [["manh[ãa]", "morning"], ["tarde", "day"], ["noite", "evening"]],
    today: "hoje",
    beforeHour: "[àa]s?|das?|de|desde|at[ée]",
    fromNow: fromNow("em|daqui\\s+a|dentro\\s+de", "min(?:utos?)?", "h(?:oras?)?", "(?<half>meia\\s+hora)|(?<one>uma\\s+hora)"),
    goesOn: "depois|antes|e|de",
  },
  ar: {
    hours: [],
    parts: [],
    beforeHour: "الساعة",
    fromNow: fromNow("بعد", "دقيقة|دقائق", "(?:ساعة|ساعات)", "(?<half>نصف\\s+ساعة)|(?<one>ساعة)"),
    goesOn: "من|و|قبل|بعد",
  },
  hi: {
    hours: [],
    parts: [],
    beforeHour: "से",
    fromNow: "(?:(?<n>\\d+)\\s*(?:(?<minute>मिनट)|घंट[ेा])|(?<half>आध[ेा]\\s+घंट[ेा])|(?<one>एक\\s+घंट[ेा]))\\s+(?:के\\s+)?बाद",
    goesOn: "और",
  },
  bn: {
    hours: [],
    parts: [],
    beforeHour: "থেকে",
    fromNow: "(?:(?<n>\\d+)\\s*(?:(?<minute>মিনিট)|ঘণ্টা)|(?<half>আধা?\\s+ঘণ্টা)|(?<one>এক\\s+ঘণ্টা))\\s+পরে?",
    goesOn: "এবং",
  },
  ja: {
    hours: [],
    parts: [],
    beforeHour: "から",
    fromNow: "(?:(?<n>\\d+)\\s*(?:(?<minute>分)|時間)|(?<half>半時間))後に?",
    goesOn: "と",
  },
  zh: {
    hours: [],
    parts: [],
    beforeHour: "到",
    fromNow: "(?:(?<n>\\d+)\\s*(?:(?<minute>分钟|分鐘)|(?:个|個)?(?:小时|小時))|(?<half>半(?:个|個)?(?:小时|小時)))(?:以|之)?[后後]",
    goesOn: "又",
  },
};
