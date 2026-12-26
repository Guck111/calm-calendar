// The hour as people say it, written the way the quick add parsers read it: «завтра утром в 9» is «завтра в 9 утра», "half
// past 7" is "7:30". Done before a phrase is parsed, and only to these forms, so every other phrase stays as it was
import type { Lang } from "@/shared/i18n";
import { L, R, re } from "./quick-core";
import { WEEKDAYS } from "./quick-en";
import { outsideTags } from "./quick-words";

/** alone: only when the parser finds no other hour in the phrase: in «завтра утром в 2 поликлинике приём в 10» the number beside
 *  the part of the day is no hour. first: only when it finds none before the form, which is surely an hour itself: in
 *  «cena 9pm, recoger a Ana a las 8» the form is the hour, in «a las 9 mañana 3pm» it is not */
type Rule = [pattern: RegExp, said: string | ((...groups: string[]) => string), when?: "alone" | "first"]
  // one that looks at the phrase around its form
  | ((phrase: string) => string);

const all = (body: string) => new RegExp(re(body).source, "giu");
/** the others in the phrase stay as they were said */
const firstOf = (body: string) => new RegExp(re(body).source, "iu");

const HOUR = "(?:0?\\d|1\\d|2[0-3])";
const MINUTES = "(?:[:.][0-5]\\d)";
/** no range, «утром в 9-10»: what the word belongs to is not clear there */
const NO_RANGE = "(?!\\s*[-–—]\\s*\\d)";
/** moves: the hours each part of the day has in its second half: «днём в 11» is in the morning, "night at 1" after midnight;
 *  never: the hours it cannot be said of, or not surely */
const PARTS = {
  morning: { moves: [24, 24], never: [13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23] },
  day: { moves: [1, 8], never: [0] },
  evening: { moves: [3, 11], never: [0, 1, 2, 12] },
  night: { moves: [6, 11], never: [4, 5, 12] },
} as const;
type Part = keyof typeof PARTS;
/** The hour by the clock of 24. null: the part of the day does not fit it */
const by24 = (hour: number, part: Part): number | null => {
  const { moves: [from, to], never } = PARTS[part];
  if ((never as readonly number[]).includes(hour)) return null;
  return hour >= from && hour <= to ? hour + 12 : hour;
};
/** rest: the phrase with what is left to say of the part of the day. An hour the part does not fit leaves the phrase as it
 *  was said: with the word dropped the wrong hour would not be seen */
const moved = (phrase: string, clock: string, part: Part, said: string, rest: (said: string) => string): string => {
  const hour = Number.parseInt(clock);
  const meant = by24(hour, part);
  return meant === null ? phrase : rest(meant === hour ? "" : ` ${said}`);
};
/** «halb 8» or "half past 7". With a part of the day in the phrase that does not belong to it the phrase stays as it was said, all
 *  day: read as an hour of the morning, the mistake would not be seen. own: the half with the part of the day that does */
const halfAlone = (parts: string, half: string, said: string | ((form: string, hour: string, part?: string) => string), own?: string) => (phrase: string): string =>
  // Stryker disable next-line StringLiteral: any text without a part of the day may stand for the half
  new RegExp(`(?<!\\p{L})(?:${parts})(?!\\p{L})`, "iu").test(own ? phrase.replace(all(own), " ") : phrase) ? phrase : phrase.replace(all(half), said as string);

/** Russian, Ukrainian and Belarusian. at: before an hour; edges: the same with the words of a range; hours: «часа», «часов»;
 *  parts: how a part of the day is said alone, and after an hour */
const slavic = ({ at, edges, hours, parts, to }: { at: string; edges: string; hours: string; parts: Record<string, string>; to: string }): Rule[] => {
  const after = Object.values(parts).join("|");
  const partOf = (said: string) => Object.entries(parts).flatMap(([alone, part]) => (new RegExp(`^(?:${alone})$`, "iu").test(said) ? [part] : []))[0];
  const alone = Object.keys(parts).join("|");
  const clock = `((?:${at})\\s+(${HOUR}${MINUTES}?))(?:\\s+(?:${hours}))?(?!\\s+(?:${hours})${R}|\\s*(?:ч|год|гадз)(?!\\p{L}))`;
  // the parsers know which hours are of the night
  const withPart = (phrase: string, time: string, clock: string, part: string): string => {
    const rest = (said: string) => time + said;
    if (/утр|ран/u.test(part)) return moved(phrase, clock, "morning", part, rest);
    if (/дня/u.test(part)) return moved(phrase, clock, "day", part, rest);
    return /веч/u.test(part) ? moved(phrase, clock, "evening", part, rest) : rest(` ${part}`);
  };
  const withHours = all(`((?:${edges})\\s+(${HOUR}))\\s+(?:${hours})\\s+(${after})(?!\\s+(?:ч|год|гадз)(?!\\p{L}))`);
  const bareHours = firstOf(`п\\p{L}+\\s+${HOUR}\\s+(?:${hours})|(?:(?:${edges})\\s+${HOUR}|[7-9]|1\\d|2[0-3])\\s+(?:${hours})${R}(?!\\s+(?:${after})${R})`);
  return [
    // «в 3 часа дня», «с 2 часов дня до 5 часов вечера». «С 9 часов до 6 часов вечера» stays as it was: there «9 часов» is a length for the parsers
    (phrase) => (bareHours.test(phrase) ? phrase : phrase.replace(withHours, (form: string, time: string, clock: string, part: string) => withPart(form, time, clock, part.toLowerCase()))),
    // «утром в 9», «в 9 утром»
    [all(`(${alone})\\s+${clock}${NO_RANGE}(?!\\s+(?:${to})\\s+\\d|\\s*(?:${after})${R})`), (phrase, said, time, clock) => withPart(phrase, time, clock, partOf(said)), "alone"],
    [all(`${clock}\\s+(${alone})`), (phrase, time, clock, said) => withPart(phrase, time, clock, partOf(said)), "alone"],
  ];
};

const EN_DAY = `today|tomorrow|tmrw|${WEEKDAYS.join("|")}`;
const EN_PARTS: Partial<Record<string, Part>> = { afternoon: "day", evening: "evening", night: "night" };
/** whether an hour of 24, said with "am" or "pm", is in the part of the day */
const AGREES: Record<Part, (hour: number) => boolean> = {
  morning: (hour) => hour < 12, day: (hour) => hour >= 12, evening: (hour) => hour > 12, night: (hour) => hour < 6 || hour >= 18,
};
/** own: the "a" or "p" of an hour that has it, as "at 9pm": then the part of the day only has to agree with it */
const enPart = (phrase: string, clock: string, part: string | undefined, own: string | undefined, rest: (said: string) => string): string => {
  // Stryker disable next-line StringLiteral: an hour with no part of the day has its own "am" or "pm", which is said
  if (!part) return rest("");
  const partOfDay = EN_PARTS[part.toLowerCase()] ?? "morning";
  if (!own) return moved(phrase, clock, partOfDay, "pm", rest);
  return AGREES[partOfDay](pm12(String(Number.parseInt(clock)), own)) ? rest(own) : phrase;
};
const EN_HALF = "half\\s+past\\s+(1[0-2]|0?[1-9])";
/** what tells the half of the day after an hour */
const EN_SAID = "\\s*[ap]\\.?m|\\s+in\\s+the\\s+(?:morning|afternoon|evening)|\\s+at\\s+night";
const inPart = (phrase: string, hour: number, part: Part, said: (hour: number) => string): string => {
  const meant = by24(hour, part);
  return meant === null ? phrase : said(meant);
};
const ES_PART = "por\\s+la\\s+(ma[ñn]ana|tarde|noche)";
const FR_DAY = "demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche";
const PT_DAY = "amanh[ãa]|(?:segunda|ter[çc]a|quarta|quinta|sexta)(?:[-\\s]feira)?|s[áa]bado|domingo";
const DE_DAY = "morgen|[üu]e?bermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag";

/** «früh», «Vormittag» are the morning */
const DE_PARTS: Partial<Record<string, Part>> = { n: "day", a: "evening" };
const DE_HALF_PARTS: [word: RegExp, part: Part][] = [[/^(?:nach)?mittag/iu, "day"], [/abend/iu, "evening"], [/nacht/iu, "night"]];
/** «halb 8» is 7:30 */
const beforeHalf = (h: string): number => (h === "1" ? 12 : Number(h) - 1);

/** by the first letter: «tarde», «après-midi» are the day, «soir» the evening, «noche», «noite» the night; «mañana», «matin»,
 *  «manhã» are none of them */
const ROMANCE_PARTS: Partial<Record<string, Part>> = { t: "day", a: "day", s: "evening", n: "night" };
const romancePart = (phrase: string, clock: string, part: string, said: string, rest: (said: string) => string): string =>
  moved(phrase, clock, ROMANCE_PARTS[part[0].toLowerCase()] ?? "morning", said, rest);

const pm12 = (h: string, part: string): number => (Number(h) % 12) + (/p/iu.test(part) ? 12 : 0);
const minutesOf = (h: number, m: string): number => h * 60 + Number(m.slice(1));
const AM_PM = "([ap])\\.?\\s?m\\.?";
const clockOf = (h: string, m: string, part: string): string => `${pm12(h, part)}${m || ":00"}`;
const ES_PM = `(1[0-2]|0?[1-9])(${MINUTES}?)\\s*${AM_PM}`;
/** what joins the two hours of a range: «cita 3pm y 5pm» is none */
const ES_TO = "\\s+(?:a|hasta)(?:\\s+las?)?\\s+|\\s*[-–—]\\s*";
/** «de 3 a 5pm» begins in the afternoon too, «de 11 a 1pm» in the morning */
const pmRange = (form: string, h: string, m: string, to: string, endH: string, endM: string, part: string): string => {
  const [shared, end] = [pm12(h, part), pm12(endH, part)];
  // «de 14 a 4am», «de 00 a 3pm»: the start is of 24 hours already
  // Stryker disable next-line EqualityOperator: 12 is the same in both
  const isOf24 = Number(h) > 12 || Number(h) === 0;
  // «de 10 a 2am» begins in the evening or in the morning
  if (!isOf24 && end < Number(h)) return form;
  const start = !isOf24 && minutesOf(shared, m) < minutesOf(end, endM) ? shared : h;
  return `${start}${m}${to}${end}${endM}`;
};

const RULES: Partial<Record<Lang, Rule[]>> = {
  ru: slavic({ at: "в", edges: "в|с|до", hours: "час(?:а|ов|у|ам)?", to: "до", parts: { утром: "утра", "дн[её]м": "дня", вечером: "вечера", ночью: "ночи" } }),
  uk: slavic({ at: "об?", edges: "об?|з|із|від|до", hours: "годин[иіау]?", to: "до", parts: { "[ву]ранці|зранку": "ранку", "[ву]день": "дня", "[ву]вечері": "вечора", "[ву]ночі": "ночі" } }),
  be: slavic({ at: "а|[уўв]", edges: "а|[уўв]|з|ад|да", hours: "гадзін[еыау]?", to: "да", parts: { раніцай: "раніцы", "[уў]дзень": "дня", "[уў]вечары|вечарам": "вечара", "[уў]начы|ноччу": "ночы" } }),
  en: [
    // "tomorrow evening half past 7"
    [firstOf(`((?:${EN_DAY})|this)\\s+(morning|afternoon|evening|night),?\\s+(?:(?:at|around|about)\\s+)?${EN_HALF}(?!${EN_SAID}|\\s*(?:to|until|till|[-–—])\\s*(?:\\d|half))`),
      (phrase, day, part, h) => inPart(phrase, Number(h), EN_PARTS[part.toLowerCase()] ?? "morning", (hour) => `${/this/iu.test(day) ? "today" : day} ${hour}:30`)],
    [all(`${EN_HALF}(?=${EN_SAID})(?:\\s*([ap])\\.?m\\.?)?(?:\\s+(?:in\\s+the\\s+(morning|afternoon|evening)|at\\s+(night)))?`),
      (phrase, h, own, part, night) => enPart(phrase, h, part ?? night, own, (said) => `${h}:30${own ? `${own}m` : said}`)],
    halfAlone("(?:after)?noon|morning|evening|night", `${EN_HALF}(?!${EN_SAID})`, "$1:30"),
    // "tomorrow morning at 9", but not "every morning at 9"
    [all(`((?:${EN_DAY})\\s+)(morning|afternoon|evening|night)\\s+at\\s+(${HOUR}${MINUTES}?)(\\s*([ap])\\.?m)?(?!\\s*[ap]\\.?m)${NO_RANGE}(?!\\s+(?:to|until|till)\\s+\\d)`),
      (phrase, day, part, clock, own, half) => enPart(phrase, clock, part, half, (said) => `${day}at ${clock}${own ?? said}`), "alone"],
  ],
  de: [
    // «Freitag Abend halb 8», «Freitagabend gegen halb 8»
    [firstOf(`((?:${DE_DAY})|heute(?!\\s+abend))\\s*(fr[üu]h|(?:vormittag|nachmittag|mittag|abend|nacht)s?),?\\s+(?:(?:um|gegen)\\s+)?halb\\s+(1[0-2]|[1-9])(?!\\s+am\\s+(?:nachmittag|abend)|(?:\\s+uhr)?\\s*(?:bis|[-–—])\\s*(?:\\d|halb))`),
      (phrase, day, part, h) => inPart(phrase, beforeHalf(h), DE_HALF_PARTS.find(([word]) => word.test(part))?.[1] ?? "morning", (hour) => `${day} ${hour}:30`)],
    halfAlone("(?!(?<=heute\\s+)abend(?!s))\\p{L}*(?:abend|mittag|nacht)s?", "halb\\s+(1[0-2]|[1-9])(?:\\s+am\\s+(nachmittag|abend))?", (_, h, part) => `${beforeHalf(h)}:30${part ? ` ${part}s` : ""}`,
      "halb\\s+\\d+(?:\\s+uhr)?\\s+(?:am\\s+)?(?:nachmittag|vormittag|abend|nacht)s?"),
    [new RegExp(`${L}((?:(?:${DE_DAY})|heute(?!\\s+abend))\\s+)(fr[üu]h|vormittag|nachmittag|abend)\\s+(um\\s+(${HOUR}${MINUTES}?)(?:\\s+uhr)?)(?!\\s+uhr)${NO_RANGE}(?!\\s+bis\\s+\\d)${R}`, "giu"),
      (phrase, day, part, time, clock) => moved(phrase, clock, DE_PARTS[part[0].toLowerCase()] ?? "morning", `${part}s`, (said) => day + time + said), "alone"],
  ],
  es: [
    [firstOf(`(?<=(?<!\\p{L}|\\d\\s+)(?:de|desde)(?:\\s+las?)?\\s+)(?!(?<!las?\\s+)${HOUR}${MINUTES}?\\s+a\\s+las?\\s)(${HOUR})(${MINUTES}?)(\\s+(?:a|hasta)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange, "first"],
    [firstOf(`(?<!/)(${HOUR})(${MINUTES}?)(\\s*[-–—]\\s*)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange, "first"],
    [firstOf(`entre\\s+(?:las?\\s+)?${ES_PM}\\s+y\\s+(?:las?\\s+)?${ES_PM}`), (_, h, m, part, endH, endM, endPart) => `de ${clockOf(h, m, part)} a ${clockOf(endH, endM, endPart)}`, "first"],
    // not «de 5pm a 7», «5 a 7pm», «entre las 3 y las 5 pm»: of a range with one mark the other end is not clear
    [firstOf(`(?<!\\d\\s+(?:a|hasta|y)\\s+(?:las?\\s+)?|\\d\\s*[-–—]\\s*)(?!(?<=(?<!\\d)\\d{1,2}\\s+)(?:a|hasta)\\s)((?:(?:(?:a|desde|hasta)\\s+)?las?\\s+)?)${ES_PM}(?:(${ES_TO})${ES_PM})?(?!(?:${ES_TO})\\d)`),
      (_, at, h, m, part, to, endH, endM, endPart) => `${at}${clockOf(h, m, part)}${to ? (at ? to : to.replace(/\slas?/iu, "")) + clockOf(endH, endM, endPart) : ""}`, "first"],
    [all("(las?\\s+[1-5])\\s+y\\s+media\\s+de\\s+la\\s+noche"), "$1:30"],
    halfAlone("tarde|noche|por\\s+la\\s+ma[ñn]ana", "(las?\\s+(?:1[0-2]|[1-9]))\\s+y\\s+media(?!\\s+hora)", "$1:30", "de\\s+la\\s+(?:tarde|noche)|por\\s+la\\s+(?:ma[ñn]ana|tarde|noche)(?=\\s+a\\s+las?\\s)"),
    [all(`(?<!hoy\\s+)${ES_PART}\\s+(a\\s+las?\\s+(${HOUR}${MINUTES}?)(?:\\s*h)?)(?!\\s*h${R})${NO_RANGE}(?!\\s+(?:a|hasta)\\s)`), (phrase, part, time, clock) => romancePart(phrase, clock, part, `de la ${part}`, (said) => time + said), "alone"],
  ],
  fr: [
    // «demain soir 7h et demie»
    [firstOf(`((?:${FR_DAY})\\s+(?:matin|apr[èe]s[-\\s]midi|soir)\\s+)(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie`), "$1à $2h30"],
    [all(`(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie`), "$1h30"],
    [all(`((?:${FR_DAY})\\s+)(matin|apr[èe]s[-\\s]midi|soir)\\s+(à\\s+(${HOUR})\\s*h(?:eures?|\\d{2})?)${NO_RANGE}`), (phrase, day, part, time, clock) => romancePart(phrase, clock, part, "du soir", (said) => day + time + said), "alone"],
    // the «midi» in it would be taken for noon. Said at both ends of a range the phrase stays as it was
    (phrase) => (phrase.split(/midi/iu).length > 2 ? phrase : phrase.replace(firstOf(`(${HOUR}\\s*h(?:eures?|\\d{2})?\\s+)de\\s+l['’]apr[èe]s[-\\s]midi`), "$1du soir")),
  ],
  pt: [
    [all("((?:[àa]s?|das?)\\s+[1-5])\\s*(?:h|horas?)?\\s+e\\s+meia\\s+da\\s+noite"), "$1:30"],
    halfAlone("tarde|noite|(?:de|pela)\\s+manh[ãa]", "((?:[àa]s?|das?)\\s+(?:1[0-2]|[1-9]))\\s*(?:h|horas?)?\\s+e\\s+meia(?!\\s+hora)", "$1:30", "da\\s+(?:tarde|noite|manh[ãa])|(?:de|[àa]|pela)\\s+(?:tarde|noite|manh[ãa])(?=\\s+[àa]s?\\s)"),
    [all(`((?:${PT_DAY})\\s+)(?:de|[àa]|pela)\\s+(manh[ãa]|tarde|noite)\\s+([àa]s?\\s+(${HOUR}(?:[:.h][0-5]\\d)?)(?:\\s*(?:hr?s|h|horas?))?)(?!\\s*(?:hr?s|h|horas?)${R})${NO_RANGE}(?!\\s+(?:[àa]s?|at[ée])\\s)`),
      (phrase, day, part, time, clock) => romancePart(phrase, clock, part, `da ${part}`, (said) => day + time + said), "alone"],
  ],
};

/** An hour, or a range of them: a phrase with two is left as it was said, as it was read before these rules. Which of the two
 *  is the hour is for the parser to find, and a form written another way would only change its choice */
const timesOf = (times: string, to: string): RegExp => all(`(?:${times})(?:(?:\\s+(?:(?:${to})\\s+|(?=(?:${to})\\s))|\\s*[-–—]\\s*)(?:${times}))?`);
/** sure: the parts of the day that make a number an hour with no other word: «3 дня» are three days */
const slavicTimes = (edges: string, hours: string, sure: string): RegExp =>
  timesOf(`${HOUR}${MINUTES}?\\s+(?:(?:${hours})\\s+дня|(?:(?:${hours})\\s+)?(?:${sure}))|(?:${edges})\\s+${HOUR}${MINUTES}?(?:\\s+(?:${hours}))?(?:\\s+(?:дня|${sure}))?|${HOUR}:[0-5]\\d`, "до|да");
const TIMES: Partial<Record<Lang, RegExp>> = {
  ru: slavicTimes("в|к|с|до|после", "час(?:а|ов|у|ам)?", "утра|вечера|ночи"),
  uk: slavicTimes("об?|з|із|від|до|після", "годин[иіау]?", "ранку|вечора|ночі"),
  be: slavicTimes("а|[уўв]|з|ад|да|пасля", "гадзін[еыау]?", "раніцы|вечара|ночы"),
  en: timesOf(`(?:(?:at|from|around|about|by|after|before|until|till)\\s+)?(?:half\\s+past\\s+\\d{1,2}|${HOUR}:[0-5]\\d|${HOUR}(?=\\s*[ap]\\.?m(?!\\p{L})))(?:\\s*[ap]\\.?m\\.?)?|(?:at|from)\\s+${HOUR}|noon|midnight`, "to|until|till"),
  de: timesOf(`(?:(?:um|von|ab|gegen)\\s+)?(?:halb\\s+\\d{1,2}|${HOUR}(?:[:.][0-5]\\d)?(?=\\s+uhr)|${HOUR}:[0-5]\\d)(?:\\s+uhr)?|(?:um|von|ab)\\s+${HOUR}`, "bis"),
  es: timesOf(`(?:las?\\s+)?${HOUR}${MINUTES}?\\s*${AM_PM.replace("(", "(?:")}|las?\\s+${HOUR}${MINUTES}?(?:\\s*h)?(?:\\s+y\\s+media)?|${HOUR}:[0-5]\\d`, "a|hasta|y"),
  fr: timesOf(`(?:à|entre)\\s+${HOUR}\\s*h(?:eures?|\\d{2})?(?:\\s+et\\s+demie)?|${HOUR}:[0-5]\\d`, "à"),
};
/** A half hour at an end of a range: with no part of the day the parsers would end "9pm to half past 10" or «de 11h et demie à 1h»
 *  the next day. In French, Spanish and Portuguese the hour after a length looks the same: «réunion 1h et demie à 14h» */
const halfInRange = (half: string, to: string, said: string): RegExp => {
  const joined = `(?:${said}){0,2}(?:\\s+(?:${to})\\s+|\\s*[-–—]\\s*)`;
  return new RegExp(`${half}${joined}(?:\\d|half|halb|noon|mid|min)|(?<!\\d)\\d{1,2}${joined}${half}`, "iu");
};
const HALF_IN_RANGE: Partial<Record<Lang, RegExp>> = {
  en: halfInRange("half\\s+past\\s+\\d{1,2}", "(?:to|until|till|through|and)(?:\\s+(?:about|around))?", "\\s*[ap]\\.?m\\.?|\\s*h|\\s+o['’]?clock|\\s+(?:in\\s+the|at)\\s+(?:morning|afternoon|evening|night)"),
  de: halfInRange("halb\\s+\\d{1,2}", "(?:bis|und)(?:\\s+(?:um|ca\\.?|circa|etwa|gegen|ungef[äa]hr))?", "\\s*h|\\s+(?:uhr|(?:morgen|mittag|abend|nacht|vormittag|nachmittag)s|am\\s+(?:morgen|vormittag|nachmittag|abend))"),
  es: halfInRange("\\d{1,2}\\s+y\\s+media", "(?:a|hasta|y)(?:\\s+las?)?", "\\s*h(?:oras?|r?s)?|\\s*[ap]\\.?m\\.?|\\s+(?:de|por)\\s+la\\s+(?:ma[ñn]ana|tarde|noche)"),
  fr: halfInRange("\\d{1,2}\\s*h(?:eures?)?\\s+et\\s+demie", "(?:jusqu['’])?[àa]|et", "\\s*h(?:eures?|\\d{2})?|\\s+du\\s+(?:matin|soir)|\\s+de\\s+l['’]apr[èe]s[-\\s]midi"),
  pt: halfInRange("\\d{1,2}\\s*(?:h|horas?)?\\s+e\\s+meia", "[àa]s?|(?:at[ée]|e)(?:\\s+[àa]s?)?", "\\s*h(?:oras?|r?s)?|\\s+(?:da|de|[àa]|pela)\\s+(?:manh[ãa]|tarde|noite)"),
};
const hasTwoTimes = (phrase: string, lang: Lang): boolean => {
  const times = TIMES[lang];
  return (HALF_IN_RANGE[lang]?.test(phrase) ?? false) || (times !== undefined && Array.from(phrase.matchAll(times)).length > 1);
};

/** hasHour: whether the parser itself finds an hour in a phrase */
export const asWritten = (phrase: string, lang: Lang, hasHour: (phrase: string) => boolean): string =>
  outsideTags(phrase, (words) =>
    // Stryker disable next-line ArrayDeclaration: whatever stands in place of the rules is no rule
    hasTwoTimes(words, lang) ? words : (RULES[lang] ?? []).reduce((text, rule) => {
      if (typeof rule === "function") return rule(text);
      const [pattern, said, when] = rule;
      const written = text.replace(pattern, said as string);
      // Stryker disable next-line StringLiteral: what stands in place of the form is only looked at for an hour, and has none
      const others = when === "first" ? text.slice(0, text.search(pattern)) : text.replace(pattern, "");
      // Stryker disable next-line ConditionalExpression: a phrase left as it is needs no second look, which only takes time
      return written === text || (when && hasHour(others)) ? text : written;
    }, words));
