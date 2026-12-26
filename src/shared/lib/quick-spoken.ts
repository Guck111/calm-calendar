// The hour as people say it, written the way the quick add parsers read it: «завтра утром в 9» is «завтра в 9 утра», "half
// past 7" is "7:30". Done before a phrase is parsed, and only to these forms, so every other phrase stays as it was
import type { Lang } from "@/shared/i18n";
import { L, R, re } from "./quick-core";
import { WEEKDAYS } from "./quick-en";
import { hideDigits, outsideTags } from "./quick-words";

/** Of two such forms in a phrase the first is the hour. alone: only when the parser finds no other hour in the phrase: in «завтра утром в 2 поликлинике приём в 10» the number beside
 *  the part of the day is no hour. first: only when it finds none before the form, which is surely an hour itself: in
 *  «cena 9pm, recoger a Ana a las 8» the form is the hour, in «a las 9 mañana 3pm» it is not. */
type Rule = [pattern: RegExp, said: string | ((...groups: string[]) => string), when?: "alone" | "first"]
  // a rule that looks at the phrase around its form: once, as a pattern that does it from every letter takes minutes for a long text
  | ((phrase: string) => string);
/** the end of what replace() tells of a form: where it stands, and the phrase */
const around = (told: string[]): { start: number; before: string; whole: string } => {
  const [start, whole] = [Number(told.at(-2)), told.at(-1) as string];
  return { start, before: whole.slice(0, start), whole };
};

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

/** With its minutes an hour is as sure as a later one that keeps its part of the day: «утром в 7 и вечером в 8» */
const sureHour = (time: string): string => (/\s\d+$/u.test(time) ? `${time}:00` : time);

/** «Freitag Abend halb 8», "tomorrow evening from half past 7 to 10": the part of the day is of both ends. hour: of the half */
const halfInPart = (phrase: string, hour: number, part: Part, before: string, end: { to: string; hour: number; minutes: string } | undefined, mark = ":"): string => {
  const start = by24(hour, part);
  if (start === null) return phrase;
  if (!end) return `${before}${start}${mark}30`;
  const said = by24(end.hour, part) ?? end.hour;
  // «Nachmittag halb 8 bis halb 10» ends in the evening, «Abend halb 8 bis 12» at midnight, «Abend halb 11 bis 1» at night
  const until = [said, said + 12].find((h) => h > start) ?? said;
  return `${before}${start}${mark}30${end.to}${until % 24}${end.minutes}`;
};

/** a word of a place after its number: «в 9 корпусе», «о 9 аудиторії», but not «в 9 совещание» */
const PLACE = "\\p{L}+(?:(?<!и|нн)е|ии|[ії])";

/** of the words before a half only the ones of a range are kept */
const halfAt = (at: string | undefined): string => (/^(?:from|von|ab|de)/iu.test(at ?? "") ? (at as string) : "");

/** Russian, Ukrainian and Belarusian. at: before an hour; edges: the same with the words of a range; hours: «часа», «часов»;
 *  parts: how a part of the day is said alone, and after an hour */
const slavic = ({ at, edges, hours, parts, to }: { at: string; edges: string; hours: string; parts: Record<string, string>; to: string }): Rule[] => {
  const after = Object.values(parts).join("|");
  const partOf = (said: string) => Object.entries(parts).flatMap(([alone, part]) => (new RegExp(`^(?:${alone})$`, "iu").test(said) ? [part] : []))[0];
  const alone = Object.keys(parts).join("|");
  const clock = `((?:${at})\\s+(${HOUR}${MINUTES}?))(?:\\s+(?:${hours}))?(?!\\s+(?:${hours})${R})`;
  const notAt = new RegExp(`^(?:${to}|п)`, "iu");
  // the parsers know which hours are of the night
  const withPart = (phrase: string, time: string, clock: string, part: string): string => {
    const rest = (said: string) => (said ? time + said : sureHour(time));
    if (/утр|ран/u.test(part)) return moved(phrase, clock, "morning", part, rest);
    if (/дня/u.test(part)) return moved(phrase, clock, "day", part, rest);
    return /веч/u.test(part) ? moved(phrase, clock, "evening", part, rest) : rest(` ${part}`);
  };
  const hoursOfPart = `(${HOUR})\\s+(?:${hours})\\s+(${after})`;
  // the parsers do not see an hour in «7 часов вечера»: it comes before the forms after it. «После 4 часов дня» is no hour
  const earlier = new RegExp(`(?<!(?:${to}|п\\p{L}+)\\s+)${re(hoursOfPart).source}`, "iu");
  const besideHour = (form: string, time: string, clock: string, said: string, told: string[]) => (earlier.test(around(told).before) ? form : withPart(form, time, clock, partOf(said)));
  const withHours = all(`((?:${edges})\\s+${hoursOfPart})`);
  const bareHours = all(`((?:${edges})\\s+${HOUR})\\s+(?:${hours})${R}(?!\\s+(?:${after})${R})`);
  const bareHour = firstOf(`((?:${at})\\s+(?:0?[7-9]|1\\d|2[0-3]))(?!\\s+(?:${hours}|${after}|${PLACE})${R}|\\s*[-–—]\\s*\\d)`);
  return [
    // «утром в 9», «в 9 утром»
    [firstOf(`(${alone})\\s+${clock}${NO_RANGE}(?!\\s+(?:${to})\\s+\\d|\\s*(?:${after})${R})`), (form, said, time, clock, ...told) => besideHour(form, time, clock, said, told), "alone"],
    [firstOf(`${clock}\\s+(${alone})`), (form, time, clock, said, ...told) => besideHour(form, time, clock, said, told), "alone"],
    // «в 3 часа дня», «с 2 часов дня до 5 часов вечера»
    (phrase) => {
      const last = Array.from(phrase.matchAll(withHours)).at(-1);
      if (!last) return phrase;
      const start = phrase
        .slice(0, last.index)
        // «с 9 часов до 6 часов вечера»: «9 часов» would be a length
        .replace(bareHours, "$1:00")
        // «в 9 врач, в 5 часов вечера кино», but «в 9 корпусе, в 5 часов вечера»
        .replace(bareHour, (form, ...told: string[]) => (around(told).whole.includes(",", around(told).start) ? `${form}:00` : form));
      return (start + phrase.slice(last.index)).replace(withHours, (form: string, _, clock: string, part: string) => {
        const time = form.slice(0, form.search(/\s+\S+\s+\S+$/u));
        const written = withPart(form, time, clock, part.toLowerCase());
        // «до 11 часов утра», «после 9 часов утра»: no hour of the event with its minutes
        if (written !== `${time}:00` || !notAt.test(time)) return written;
        return /дня/iu.test(part) ? time : `${time} ${part}`;
      });
    },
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
const EN_PART = "morning|afternoon|evening|night";
/** what tells the half of the day after an hour */
const EN_SAID = "\\s*[ap]\\.?m|\\s+in\\s+the\\s+(?:morning|afternoon|evening)|\\s+at\\s+night";
const EN_HALF = "half\\s+past\\s+(1[0-2]|0?[1-9])";
/** «halb 8» or "half past 7" with no part of the day before it. With one that is not right beside the half and its day the
 *  phrase stays as it was said, all day: read as an hour of the morning, the mistake would not be seen */
const halfAlone = (parts: string, half: string, said: (hour: string, part?: string) => string) => (phrase: string): string => {
  const partAt = phrase.search(new RegExp(`(?<!\\p{L})(?:${parts})(?!\\p{L})`, "iu"));
  return phrase.replace(all(half), (form: string, hour: string, part: string | undefined, start: number) => (partAt >= 0 && partAt < start ? form : said(hour, part)));
};
const ES_PART = "por\\s+la\\s+(ma[ñn]ana|tarde|noche)";
const ES_DAY = "hoy|ma[ñn]ana|lunes|martes|mi[ée]rcoles|jueves|viernes|s[áa]bado|domingo";
const FR_DAY = "demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche";
const FR_AFTERNOON = "de\\s+l['’]apr[èe]s[-\\s]midi";
const PT_DAY = "amanh[ãa]|(?:segunda|ter[çc]a|quarta|quinta|sexta)(?:[-\\s]feira)?|s[áa]bado|domingo";
const DE_DAY = "morgen|[üu]e?bermorgen|montag|dienstag|mittwoch|donnerstag|freitag|samstag|sonnabend|sonntag";

/** «früh», «Vormittag» are the morning */
const DE_PARTS: Partial<Record<string, Part>> = { n: "day", a: "evening" };

const dePart = (said: string): Part => (/nacht/iu.test(said) ? "night" : (DE_PARTS[(/mittag$|mittags$/iu.test(said) && !/^v/iu.test(said) ? "n" : said)[0].toLowerCase()] ?? "morning"));

/** «halb 8» is 7:30 */
const beforeHalf = (h: string): number => (h === "1" ? 12 : Number(h) - 1);

/** by the first letter: «tarde», «après-midi» are the day, «soir» the evening, «noche», «noite» the night; «mañana», «matin»,
 *  «manhã» are none of them */
const ROMANCE_PARTS: Partial<Record<string, Part>> = { t: "day", a: "day", s: "evening", n: "night" };
const romancePart = (phrase: string, clock: string, part: string, said: string, rest: (said: string) => string): string =>
  moved(phrase, clock, ROMANCE_PARTS[part[0].toLowerCase()] ?? "morning", said, rest);

/** «sala 5 às 9»: the number is the room's, not the start of a range */
const room = (words: string, at: string): Rule => [all(`((?:${words})\\s+)(\\d{1,2})(?=\\s+(?:${at})\\s+\\d)`), (_, word, number) => word + hideDigits(number)];

const pm12 = (h: string, part: string): number => (Number(h) % 12) + (/p/iu.test(part) ? 12 : 0);
const minutesOf = (h: number, m: string): number => h * 60 + Number(m.slice(1));
const AM_PM = "([ap])\\.?\\s?m\\.?";
const clockOf = (_: string, h: string, m: string, part: string): string => `${pm12(h, part)}${m || ":00"}`;
const ES_PM = `(1[0-2]|0?[1-9])(${MINUTES}?)\\s*${AM_PM}`;
/** what joins the two hours of a range: «cita 3pm y 5pm» is none */
const ES_TO = "\\s+(?:a|hasta)(?:\\s+las?)?\\s+|\\s*[-–—]\\s*";
/** «de 3 a 5pm» begins in the afternoon too, «de 11 a 1pm» in the morning */
const pmRange = (_: string, h: string, m: string, to: string, endH: string, endM: string, part: string): string => {
  const [shared, end] = [pm12(h, part), pm12(endH, part)];
  // «de 14 a 4am», «de 00 a 3pm»: the start is of 24 hours already
  // Stryker disable next-line EqualityOperator: 12 is the same in both
  const isOf24 = Number(h) > 12 || Number(h) === 0;
  const start = !isOf24 && minutesOf(shared, m) < minutesOf(end, endM) ? shared : h;
  return `${start}${m}${to}${end}${endM}`;
};
/** «de 5pm a 7» ends at 19:00, «de 8pm a 12» at midnight, «de 10pm a 6» in the morning */
const pmStart = (_: string, h: string, m: string, part: string, to: string, endH: string, endM: string): string => {
  const [start, end] = [minutesOf(pm12(h, part), m), Number(endH)];
  const isOtherHalf = end <= 12 && minutesOf(end, endM) <= start && minutesOf(end + 12, endM) > start;
  return `${clockOf(_, h, m, part)}${to}${isOtherHalf ? (end + 12) % 24 : end}${endM}`;
};

const RULES: Partial<Record<Lang, Rule[]>> = {
  ru: slavic({ at: "в", edges: "в|с|до|после", hours: "час(?:а|ов|у|ам)?", to: "до", parts: { утром: "утра", "дн[её]м": "дня", вечером: "вечера", ночью: "ночи" } }),
  uk: slavic({ at: "об?", edges: "об?|з|із|від|до|після", hours: "годин[иіау]?", to: "до", parts: { "[ву]ранці|зранку": "ранку", "[ву]день": "дня", "[ву]вечері": "вечора", "[ву]ночі": "ночі" } }),
  be: slavic({ at: "а|[уўв]", edges: "а|[уўв]|з|ад|да|пасля", hours: "гадзін[еыау]?", to: "да", parts: { раніцай: "раніцы", "[уў]дзень": "дня", "[уў]вечары|вечарам": "вечара", "[уў]начы|ноччу": "ночы" } }),
  en: [
    // "tomorrow evening half past 7", "friday evening from half past 7 to 10"
    [firstOf(`((?:${EN_DAY})|this)\\s+(${EN_PART}),?\\s+((?:at|from|around|about)\\s+)?${EN_HALF}(?!${EN_SAID})(?:(\\s*(?:to|until|till|[-–—])\\s*)(half\\s+past\\s+)?(${HOUR})(${MINUTES}?)(?!\\s*[ap]\\.?m))?`),
      (phrase, day, part, at, h, to, half, endH, endM) => halfInPart(phrase, Number(h), EN_PARTS[part.toLowerCase()] ?? "morning", `${/this/iu.test(day) ? "today" : day} ${halfAt(at)}`, to ? { to, hour: Number(endH), minutes: half ? ":30" : endM } : undefined)],
    [all(`${EN_HALF}(?=${EN_SAID})(?:\\s*([ap])\\.?m\\.?)?(?:\\s+(?:in\\s+the\\s+(morning|afternoon|evening)|at\\s+(night)))?`),
      (phrase, h, own, part, night) => enPart(phrase, h, part ?? night, own, (said) => `${h}:30${own ? `${own}m` : said}`)],
    halfAlone("(?:after)?noon|evening|night|morning", `${EN_HALF}(?!${EN_SAID})()`, (h) => `${h}:30`),
    // "tomorrow morning at 9", but not "every morning at 9"
    [firstOf(`((?:${EN_DAY})\\s+)(morning|afternoon|evening|night)\\s+at\\s+(${HOUR}${MINUTES}?)(\\s*([ap])\\.?m)?(?!\\s*[ap]\\.?m)${NO_RANGE}(?!\\s+(?:to|until|till)\\s+\\d)`),
      (phrase, day, part, clock, own, half) => enPart(phrase, clock, part, half, (said) => sureHour(`${day}at ${clock}${own ?? said}`)), "alone"],
  ],
  de: [
    // «Freitag Abend halb 8», «Freitag Abend von halb 8 bis 10 Uhr»
    [firstOf(`((?:${DE_DAY})|heute(?!\\s+abend))\\s*(fr[üu]h|(?:vormittag|nachmittag|mittag|abend|nacht)s?),?\\s+((?:um|von|ab|gegen)\\s+)?halb\\s+(1[0-2]|[1-9])(?!\\s+am\\s+(?:nachmittag|abend)${R})(?:(?:\\s+uhr)?(\\s*(?:bis|[-–—])\\s*)(halb\\s+)?(${HOUR})(${MINUTES}?))?`),
      (phrase, day, part, at, h, to, half, endH, endM) => halfInPart(phrase, beforeHalf(h), dePart(part), `${day} ${halfAt(at)}`, to ? { to, hour: half ? beforeHalf(endH) : Number(endH), minutes: half ? ":30" : endM } : undefined)],
    halfAlone("(?!(?<=heute\\s+)abend)\\p{L}*(?:abend|mittag|nacht)s?", "halb\\s+(1[0-2]|[1-9])(?:\\s+am\\s+(nachmittag|abend))?", (h, part) => `${beforeHalf(h)}:30${part ? ` ${part}s` : ""}`),
    [new RegExp(`${L}((?:(?:${DE_DAY})|heute(?!\\s+abend))\\s+)(fr[üu]h|vormittag|nachmittag|abend)\\s+(um\\s+(${HOUR}${MINUTES}?)(?:\\s+uhr)?)(?!\\s+uhr)${NO_RANGE}(?!\\s+bis\\s+\\d)${R}`, "iu"),
      (phrase, day, part, time, clock) => moved(phrase, clock, DE_PARTS[part[0].toLowerCase()] ?? "morning", `${part}s`, (said) => day + time + said), "alone"],
  ],
  es: [
    [firstOf(`(?<=(?<!\\p{L})(?:de|desde)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)(\\s+(?:a|hasta)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange, "first"],
    // «martes 5 a 7pm», but «viernes 6 a las 8pm» is a date
    [firstOf(`(?<!/)(${HOUR})(${MINUTES}?)(\\s*[-–—]\\s*|\\s+(?:a|hasta)\\s+)(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), pmRange, "first"],
    [firstOf(`(?<=(?<!\\p{L})(?:(?:de|desde)(?:\\s+las?)?|${ES_DAY})\\s+)${ES_PM}(\\s+(?:a|hasta)(?:\\s+las?)?\\s+)(${HOUR})(${MINUTES}?)(?:\\s*h)?(?!\\s*(?:[ap]\\.?\\s?m|de\\s+la)${R})`), pmStart, "first"],
    [firstOf(`entre\\s+(?:las?\\s+)?(${HOUR})(${MINUTES}?)()\\s+y\\s+(?:las?\\s+)?(${HOUR})(${MINUTES}?)\\s*${AM_PM}`), (phrase, h, m, _, endH, endM, part) => `de ${pmRange(phrase, h, m, " a ", endH, endM, part)}`, "first"],
    [firstOf(`entre\\s+(?:las?\\s+)?${ES_PM}\\s+y\\s+(?:las?\\s+)?${ES_PM}`), (_, h, m, part, endH, endM, endPart) => `de ${clockOf(_, h, m, part)} a ${clockOf(_, endH, endM, endPart)}`, "first"],
    [firstOf(`((?:(?:(?:a|desde|hasta)\\s+)?las?\\s+)?)${ES_PM}(?:(${ES_TO})${ES_PM})?`),
      (_, at, h, m, part, to, endH, endM, endPart) => `${at}${clockOf(_, h, m, part)}${to ? to + clockOf(_, endH, endM, endPart) : ""}`, "first"],
    [all("(las?\\s+[1-5])\\s+y\\s+media\\s+de\\s+la\\s+noche"), "$1:30"],
    [all("(las?\\s+(?:1[0-2]|[1-9]))\\s+y\\s+media(?!\\s+hora)"), "$1:30"],
    [firstOf(`(?<!hoy\\s+)${ES_PART}\\s+(a\\s+las?\\s+(${HOUR}${MINUTES}?)(?:\\s*h)?)(?!\\s*h${R})${NO_RANGE}(?!\\s+(?:a|hasta)\\s)`), (phrase, part, time, clock) => romancePart(phrase, clock, part, `de la ${part}`, (said) => time + said), "alone"],
  ],
  fr: [
    // «demain soir 7h et demie», «vendredi soir de 8h et demie à 10h»
    [firstOf(`(${FR_DAY})\\s+(matin|apr[èe]s[-\\s]midi|soir)\\s+((?:à|de)\\s+)?(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie(?:(\\s*(?:à|jusqu['’]à|[-–—])\\s*)(${HOUR})\\s*h(?:eures?)?(\\s+et\\s+demie|\\d{2})?)?`),
      (phrase, day, part, at, h, to, endH, rest) => halfInPart(phrase, Number(h), ROMANCE_PARTS[part[0].toLowerCase()] ?? "morning", `${day} ${halfAt(at)}`, to ? { to, hour: Number(endH), minutes: rest ? `h${/\d+/u.exec(rest)?.[0] ?? "30"}` : "h" } : undefined, "h")],
    [all(`(${HOUR})\\s*h(?:eures?)?\\s+et\\s+demie`), "$1h30"],
    [firstOf(`((?:${FR_DAY})\\s+)(matin|apr[èe]s[-\\s]midi|soir)\\s+(à\\s+(${HOUR})\\s*h(?:eures?|\\d{2})?)${NO_RANGE}`), (phrase, day, part, time, clock) => romancePart(phrase, clock, part, "du soir", (said) => day + time + said), "alone"],
    // the part of the day at both ends: only one is read
    [firstOf(`(${HOUR})(\\s*h(?:eures?|\\d{2})?)\\s+${FR_AFTERNOON}(\\s*(?:à|et|jusqu['’]à|[-–—])\\s*)(${HOUR})(\\s*h(?:eures?|\\d{2})?)\\s+${FR_AFTERNOON}`),
      // «demain après-midi de 2h de l'après-midi …»: the first «midi» is taken for noon whatever is written after it
      (form, h, rest, to, endH, endRest, ...told) => /midi/iu.test(around(told).whole.replace(form, "")) ? form : `${by24(Number(h), "day") ?? h}${rest}${to}${by24(Number(endH), "day") ?? endH}${endRest}`],
    // the «midi» in it would be taken for noon
    [all(`(${HOUR}\\s*h(?:eures?|\\d{2})?\\s+)${FR_AFTERNOON}`), "$1du soir"],
    room("salle|table", "à"),
  ],
  pt: [
    [all("((?:[àa]s?|das?)\\s+[1-5])\\s*(?:h|horas?)?\\s+e\\s+meia\\s+da\\s+noite"), "$1:30"],
    [all("((?:[àa]s?|das?)\\s+(?:1[0-2]|[1-9]))\\s*(?:h|horas?)?\\s+e\\s+meia(?!\\s+hora)"), "$1:30"],
    [firstOf(`((?:${PT_DAY})\\s+)(?:de|[àa]|pela)\\s+(manh[ãa]|tarde|noite)\\s+([àa]s?\\s+(${HOUR}(?:[:.h][0-5]\\d)?)(?:\\s*(?:hr?s|h|horas?))?)(?!\\s*(?:hr?s|h|horas?)${R})${NO_RANGE}(?!\\s+(?:[àa]s?|at[ée])\\s)`),
      (phrase, day, part, time, clock) => romancePart(phrase, clock, part, `da ${part}`, (said) => day + time + said), "alone"],
    room("sala|mesa", "[àa]s"),
  ],
};

/** hasHour: whether the parser itself finds an hour in a phrase */
export const asWritten = (phrase: string, lang: Lang, hasHour: (phrase: string) => boolean): string =>
  outsideTags(phrase, (words) =>
    // Stryker disable next-line ArrayDeclaration: whatever stands in place of the rules is no rule
    (RULES[lang] ?? []).reduce((text, rule) => {
      if (typeof rule === "function") return rule(text);
      const [pattern, said, when] = rule;
      const written = text.replace(pattern, said as string);
      // Stryker disable next-line StringLiteral: what stands in place of the form is only looked at for an hour, and has none
      const others = when === "alone" ? text.replace(new RegExp(pattern, "giu"), "") : text.slice(0, text.search(pattern)).replace(new RegExp(ES_PM, "giu"), clockOf);
      // Stryker disable next-line ConditionalExpression: a phrase left as it is needs no second look, which only takes time
      return written === text || (when && hasHour(others)) ? text : written;
    }, words));
