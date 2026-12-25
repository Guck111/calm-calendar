// The hour as people say it, written the way the quick add parsers read it: «завтра утром в 9» is «завтра в 9 утра», "half
// past 7" is "7:30". Done before a phrase is parsed, and only to these forms, so every other phrase stays as it was
import type { Lang } from "@/shared/i18n";
import { L, R, re } from "./quick-core";
import { hideDigits } from "./quick-words";

type Rule = [pattern: RegExp, said: string | ((...groups: string[]) => string)];

const all = (body: string) => new RegExp(re(body).source, "giu");

const HOUR = "(?:0?\\d|1\\d|2[0-3])";
const MINUTES = "(?:[:.][0-5]\\d)";
/** no range, «утром в 9-10»: what the word belongs to is not clear there */
const NO_RANGE = "(?!\\s*[-–—]\\s*\\d)";
/** 12 has a noon and a midnight, and after 12 the hour itself tells the part of the day */
const upTo11 = (clock: string, part?: string): string => (part && Number.parseInt(clock) < 12 ? ` ${part}` : "");

/** Russian, Ukrainian and Belarusian. at: before an hour; edges: the same with the words of a range; hours: «часа», «часов»;
 *  parts: how a part of the day is said alone, and after an hour */
const slavic = ({ at, edges, hours, parts, to }: { at: string; edges: string; hours: string; parts: Record<string, string>; to: string }): Rule[] => {
  const after = Object.values(parts).join("|");
  const partOf = (said: string) => Object.entries(parts).flatMap(([alone, part]) => (new RegExp(`^(?:${alone})$`, "iu").test(said) ? [part] : []))[0];
  const alone = Object.keys(parts).join("|");
  const clock = `((?:${at})\\s+${HOUR}${MINUTES}?)(?:\\s+(?:${hours}))?`;
  return [
    // «в 3 часа дня»
    [all(`((?:${edges})\\s+${HOUR})\\s+(?:${hours})\\s+(${after})`), "$1 $2"],
    // «утром в 9», «в 9 утром»
    [all(`(${alone})\\s+${clock}${NO_RANGE}(?!\\s+(?:${to})\\s+\\d|\\s*(?:${after})${R})`), (_, said, time) => `${time} ${partOf(said)}`],
    [all(`${clock}\\s+(${alone})`), (_, time, said) => `${time} ${partOf(said)}`],
  ];
};

const EN_DAY = "today|tomorrow|tmrw|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const ES_PART = "por\\s+la\\s+(ma[ñn]ana|tarde|noche)";
const FR_DAY = "demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche";
const PT_DAY = "amanh[ãa]|(?:segunda|ter[çc]a|quarta|quinta|sexta)(?:[-\\s]feira)?|s[áa]bado|domingo";
const DE_DAY = "morgen|[üu]e?bermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag";

/** «sala 5 às 9»: the number is the room's, not the start of a range */
const room = (words: string, at: string): Rule => [all(`((?:${words})\\s+)(\\d{1,2})(?=\\s+(?:${at})\\s+\\d)`), (_, word, number) => word + hideDigits(number)];

const pm12 = (h: string, part: string): number => (Number(h) % 12) + (/p/iu.test(part) ? 12 : 0);
const minutesOf = (h: number, m: string): number => h * 60 + Number(m.slice(1));
const AM_PM = "([ap])\\.?\\s?m\\.?";
/** «de 3 a 5pm» begins in the afternoon too, «de 11 a 1pm» in the morning */
const pmRange = (_: string, h: string, m: string, to: string, endH: string, endM: string, part: string): string => {
  const [shared, end] = [pm12(h, part), pm12(endH, part)];
  const start = minutesOf(shared, m) < minutesOf(end, endM) ? shared : Number(h);
  return `${start}${m}${to}${end}${endM}`;
};

const RULES: Partial<Record<Lang, Rule[]>> = {
  ru: slavic({ at: "в", edges: "в|к|с|до|после", hours: "час(?:а|ов|у|ам)?", to: "до", parts: { утром: "утра", "дн[её]м": "дня", вечером: "вечера", ночью: "ночи" } }),
  uk: slavic({ at: "об?", edges: "об?|з|із|від|до|після", hours: "годин[иіау]?", to: "до", parts: { "[ву]ранці|зранку": "ранку", "[ву]день": "дня", "[ву]вечері": "вечора", "[ву]ночі": "ночі" } }),
  be: slavic({ at: "а|[уўв]", edges: "а|[уўв]|з|ад|да|пасля", hours: "гадзін[еыау]?", to: "да", parts: { раніцай: "раніцы", "[уў]дзень": "дня", "[уў]вечары|вечарам": "вечара", "[уў]начы|ноччу": "ночы" } }),
  en: [
    [all("half\\s+past\\s+(1[0-2]|0?[1-9])"), "$1:30"],
    // "tomorrow morning at 9", but not "every morning at 9"
    [all(`((?:${EN_DAY})\\s+)(morning|afternoon|evening|night)\\s+at\\s+(${HOUR}${MINUTES}?)(\\s*[ap]\\.?m)?${NO_RANGE}(?!\\s+(?:to|until|till)\\s+\\d)`),
      (_, day, part, clock, own = "") => `${day}at ${clock}${own || upTo11(clock, /m/iu.test(part) ? undefined : "pm")}`],
  ],
  de: [
    [all("halb\\s+(1[0-2]|[1-9])"), (_, h) => `${h === "1" ? 12 : Number(h) - 1}:30`],
    [new RegExp(`${L}((?:(?:${DE_DAY})|heute(?!\\s+abend))\\s+)(fr[üu]h|vormittag|nachmittag|abend)\\s+(um\\s+(${HOUR}${MINUTES}?)(?:\\s+uhr)?)${NO_RANGE}(?!\\s+bis\\s+\\d)${R}`, "giu"),
      (_, day, part, time, clock) => `${day}${time}${upTo11(clock, `${part}${/fr/iu.test(part) ? "" : "s"}`)}`],
  ],
  es: [
    [all(`(?<=(?<!\\p{L})(?:de|desde)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)(\\s+(?:a|hasta)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange],
    [all(`(?<!/)(${HOUR})(${MINUTES}?)(\\s*[-–—]\\s*)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange],
    [all(`(1[0-2]|0?[1-9])(${MINUTES}?)\\s*${AM_PM}`), (_, h, m, part) => `${pm12(h, part)}${m || ":00"}`],
    [all("(las?\\s+(?:1[0-2]|[1-9]))\\s+y\\s+media(?!\\s+hora)"), "$1:30"],
    [all(`(?<!hoy\\s+)${ES_PART}\\s+(a\\s+las?\\s+(${HOUR}${MINUTES}?)(?:\\s*h)?)${NO_RANGE}(?!\\s+(?:a|hasta)\\s)`), (_, part, time, clock) => `${time}${upTo11(clock, `de la ${part}`)}`],
  ],
  fr: [
    [all(`(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie`), "$1h30"],
    [all(`((?:${FR_DAY})\\s+)(matin|apr[èe]s[-\\s]midi|soir)\\s+(à\\s+(${HOUR})\\s*h(?:eures?|\\d{2})?)${NO_RANGE}`), (_, day, part, time, clock) => `${day}${time}${upTo11(clock, /^m/iu.test(part) ? undefined : "du soir")}`],
    // the «midi» in it would be taken for noon
    [all(`(${HOUR}\\s*h(?:eures?|\\d{2})?\\s+)de\\s+l['’]apr[èe]s[-\\s]midi`), "$1du soir"],
    room("salle|table", "à"),
  ],
  pt: [
    [all("((?:[àa]s?|das?)\\s+(?:1[0-2]|[1-9]))\\s*(?:h|horas?)?\\s+e\\s+meia(?!\\s+hora)"), "$1:30"],
    [all(`((?:${PT_DAY})\\s+)(?:de|[àa]|pela)\\s+(manh[ãa]|tarde|noite)\\s+([àa]s?\\s+(${HOUR}(?:[:.h][0-5]\\d)?)(?:\\s*(?:hr?s|h|horas?))?)${NO_RANGE}(?!\\s+(?:[àa]s?|at[ée])\\s)`),
      (_, day, part, time, clock) => `${day}${time}${upTo11(clock, `da ${part}`)}`],
    room("sala|mesa", "[àa]s"),
  ],
};

export const asWritten = (phrase: string, lang: Lang): string =>
  (RULES[lang] ?? []).reduce((text, [pattern, said]) => text.replace(pattern, said as string), phrase);
