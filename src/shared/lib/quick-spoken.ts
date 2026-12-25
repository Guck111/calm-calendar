// The hour as people say it, written the way the quick add parsers read it: «завтра утром в 9» is «завтра в 9 утра», "half
// past 7" is "7:30". Done before a phrase is parsed, and only to these forms, so every other phrase stays as it was
import type { Lang } from "@/shared/i18n";
import { L, R, re } from "./quick-core";
import { hideDigits } from "./quick-words";

/** other: any other hour. A phrase that has one is left alone: in «завтра утром в 2 поликлинике приём в 10» the number beside
 *  the part of the day is no hour */
type Rule = [pattern: RegExp, said: string | ((...groups: string[]) => string), other?: RegExp];

const all = (body: string) => new RegExp(re(body).source, "giu");

const HOUR = "(?:0?\\d|1\\d|2[0-3])";
const MINUTES = "(?:[:.][0-5]\\d)";
/** no range, «утром в 9-10»: what the word belongs to is not clear there */
const NO_RANGE = "(?!\\s*[-–—]\\s*\\d)";
/** moves: the hours each part of the day has in its second half: «днём в 11» is in the morning, "night at 1" after midnight;
 *  never: the hours it cannot be said of, or not surely */
const PARTS = {
  day: { moves: [1, 8], never: [0] },
  evening: { moves: [3, 11], never: [0, 1, 2, 12] },
  night: { moves: [6, 11], never: [4, 5, 12] },
} as const;
type Part = keyof typeof PARTS;
/** rest: the phrase with what is left to say of the part of the day. An hour the part does not fit leaves the phrase as it
 *  was said: with the word dropped the wrong hour would not be seen */
const moved = (phrase: string, clock: string, part: Part | undefined, said: string, rest: (said: string) => string): string => {
  // the morning says nothing new
  if (!part) return rest("");
  const { moves: [from, to], never } = PARTS[part];
  const hour = Number.parseInt(clock);
  if ((never as readonly number[]).includes(hour)) return phrase;
  return rest(hour >= from && hour <= to ? ` ${said}` : "");
};
/** an hour with an «h»: from 4 on, as «2h» is a length */
const HOUR_H = "(?:0?[4-9]|1\\d|2[0-3])\\s*h(?!\\p{L})";
const otherHour = (words: string) => new RegExp(`\\d:\\d|(?<!\\p{L})(?:${words})`, "iu");

/** Russian, Ukrainian and Belarusian. at: before an hour; edges: the same with the words of a range; hours: «часа», «часов»;
 *  parts: how a part of the day is said alone, and after an hour */
const slavic = ({ at, edges, hours, parts, to }: { at: string; edges: string; hours: string; parts: Record<string, string>; to: string }): Rule[] => {
  const after = Object.values(parts).join("|");
  const partOf = (said: string) => Object.entries(parts).flatMap(([alone, part]) => (new RegExp(`^(?:${alone})$`, "iu").test(said) ? [part] : []))[0];
  const alone = Object.keys(parts).join("|");
  const clock = `((?:${at})\\s+(${HOUR}${MINUTES}?))(?:\\s+(?:${hours}))?`;
  const other = otherHour(`(?:${at})\\s+\\d`);
  // the morning says nothing new, and the parsers know which hours are of the night
  const withPart = (phrase: string, time: string, clock: string, part: string): string => {
    const rest = (said: string) => time + said;
    if (/дня/u.test(part)) return moved(phrase, clock, "day", part, rest);
    return /веч/u.test(part) ? moved(phrase, clock, "evening", part, rest) : rest(` ${part}`);
  };
  return [
    // «в 3 часа дня»
    [all(`((?:${edges})\\s+(${HOUR}))\\s+(?:${hours})\\s+(${after})`), (phrase, time, clock, part) => withPart(phrase, time, clock, part.toLowerCase())],
    // «утром в 9», «в 9 утром»
    [all(`(${alone})\\s+${clock}${NO_RANGE}(?!\\s+(?:${to})\\s+\\d|\\s*(?:${after})${R})`), (phrase, said, time, clock) => withPart(phrase, time, clock, partOf(said)), other],
    [all(`${clock}\\s+(${alone})`), (phrase, time, clock, said) => withPart(phrase, time, clock, partOf(said)), other],
  ];
};

const EN_DAY = "today|tomorrow|tmrw|mon(?:day)?|tue(?:s(?:day)?)?|wed(?:nesday)?|thu(?:r(?:s(?:day)?)?)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?";
const EN_PARTS: Partial<Record<string, Part>> = { afternoon: "day", evening: "evening", night: "night" };
const enPart = (phrase: string, clock: string, part: string | undefined, rest: (said: string) => string): string =>
  moved(phrase, clock, part ? EN_PARTS[part.toLowerCase()] : undefined, "pm", rest);
const ES_PART = "por\\s+la\\s+(ma[ñn]ana|tarde|noche)";
const FR_DAY = "demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche";
const PT_DAY = "amanh[ãa]|(?:segunda|ter[çc]a|quarta|quinta|sexta)(?:[-\\s]feira)?|s[áa]bado|domingo";
const DE_DAY = "morgen|[üu]e?bermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag";

/** by the first letter: «tarde», «après-midi» are the day, «soir» the evening, «noche», «noite» the night; «mañana», «matin»,
 *  «manhã» are none of them */
const ROMANCE_PARTS: Partial<Record<string, Part>> = { t: "day", a: "day", s: "evening", n: "night" };
const romancePart = (phrase: string, clock: string, part: string, said: string, rest: (said: string) => string): string =>
  moved(phrase, clock, ROMANCE_PARTS[part[0].toLowerCase()], said, rest);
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
    [all("half\\s+past\\s+(1[0-2]|0?[1-9])(?:\\s+(?:in\\s+the\\s+(morning|afternoon|evening)|at\\s+(night)))?"), (phrase, h, part, night) => enPart(phrase, h, part ?? night, (said) => `${h}:30${said}`)],
    // "tomorrow morning at 9", but not "every morning at 9"
    [all(`((?:${EN_DAY})\\s+)(morning|afternoon|evening|night)\\s+at\\s+(${HOUR}${MINUTES}?)(\\s*[ap]\\.?m)?${NO_RANGE}(?!\\s+(?:to|until|till)\\s+\\d)`),
      (phrase, day, part, clock, own) => enPart(phrase, clock, own ? undefined : part, (said) => `${day}at ${clock}${own ?? said}`), otherHour("at\\s+\\d|\\d+\\s*[ap]\\.?m")],
  ],
  de: [
    [all("halb\\s+(1[0-2]|[1-9])(?:\\s+am\\s+(nachmittag|abend))?"), (_, h, part) => `${h === "1" ? 12 : Number(h) - 1}:30${part ? ` ${part}s` : ""}`],
    [new RegExp(`${L}((?:(?:${DE_DAY})|heute(?!\\s+abend))\\s+)(fr[üu]h|vormittag|nachmittag|abend)\\s+(um\\s+(${HOUR}${MINUTES}?)(?:\\s+uhr)?)${NO_RANGE}(?!\\s+bis\\s+\\d)${R}`, "giu"),
      (phrase, day, part, time, clock) => /fr|v/iu.test(part) ? day + time : moved(phrase, clock, /na/iu.test(part) ? "day" : "evening", `${part}s`, (said) => day + time + said), otherHour("um\\s+\\d|\\d+\\s*uhr")],
  ],
  es: [
    [all(`(?<=(?<!\\p{L})(?:de|desde)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)(\\s+(?:a|hasta)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange],
    [all(`(?<!/)(${HOUR})(${MINUTES}?)(\\s*[-–—]\\s*)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange],
    [all(`(1[0-2]|0?[1-9])(${MINUTES}?)\\s*${AM_PM}`), (_, h, m, part) => `${pm12(h, part)}${m || ":00"}`],
    [all("(las?\\s+[1-5])\\s+y\\s+media\\s+de\\s+la\\s+noche"), "$1:30"],
    [all("(las?\\s+(?:1[0-2]|[1-9]))\\s+y\\s+media(?!\\s+hora)"), "$1:30"],
    [all(`(?<!hoy\\s+)${ES_PART}\\s+(a\\s+las?\\s+(${HOUR}${MINUTES}?)(?:\\s*h)?)${NO_RANGE}(?!\\s+(?:a|hasta)\\s)`), (phrase, part, time, clock) => romancePart(phrase, clock, part, `de la ${part}`, (said) => time + said), otherHour(`las?\\s+\\d|${HOUR_H}`)],
  ],
  fr: [
    [all(`(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie`), "$1h30"],
    [all(`((?:${FR_DAY})\\s+)(matin|apr[èe]s[-\\s]midi|soir)\\s+(à\\s+(${HOUR})\\s*h(?:eures?|\\d{2})?)${NO_RANGE}`), (phrase, day, part, time, clock) => romancePart(phrase, clock, part, "du soir", (said) => day + time + said), otherHour(`à\\s+\\d|${HOUR_H}`)],
    // the «midi» in it would be taken for noon
    [all(`(${HOUR}\\s*h(?:eures?|\\d{2})?\\s+)de\\s+l['’]apr[èe]s[-\\s]midi`), "$1du soir"],
    room("salle|table", "à"),
  ],
  pt: [
    [all("((?:[àa]s?|das?)\\s+[1-5])\\s*(?:h|horas?)?\\s+e\\s+meia\\s+da\\s+noite"), "$1:30"],
    [all("((?:[àa]s?|das?)\\s+(?:1[0-2]|[1-9]))\\s*(?:h|horas?)?\\s+e\\s+meia(?!\\s+hora)"), "$1:30"],
    [all(`((?:${PT_DAY})\\s+)(?:de|[àa]|pela)\\s+(manh[ãa]|tarde|noite)\\s+([àa]s?\\s+(${HOUR}(?:[:.h][0-5]\\d)?)(?:\\s*(?:hr?s|h|horas?))?)${NO_RANGE}(?!\\s+(?:[àa]s?|at[ée])\\s)`),
      (phrase, day, part, time, clock) => romancePart(phrase, clock, part, `da ${part}`, (said) => day + time + said), otherHour(`[àa]s\\s+\\d|${HOUR_H}`)],
    room("sala|mesa", "[àa]s"),
  ],
};

export const asWritten = (phrase: string, lang: Lang): string =>
  // Stryker disable next-line StringLiteral: whatever stands in place of the form is no hour
  (RULES[lang] ?? []).reduce((text, [pattern, said, other]) => (other?.test(text.replace(pattern, "")) ? text : text.replace(pattern, said as string)), phrase);
