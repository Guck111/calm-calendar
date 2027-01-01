// Spanish quick add: "mañana a las 19:00 clase de inglés 50 min #personal @Oficina".
import { makeEuParser } from "./quick-eu";
import { betweenHs, monthsOf } from "./quick-words";

const MAÑANA = "ma[ñn]ana";

/** «el día», «día», «el» of a date, not of «todo el día» */
export const ES_DATE_WORD = "(?<!todo\\s+)el\\s+d[ií]a|(?<!(?:último|primer|buen|medio|el)\\s+)d[ií]a|(?<!todo\\s+)el";

/** from Monday */
export const ES_WEEKDAYS = [
  "lun(?:es)?",
  "mar(?:tes)?",
  "mi[ée]rcoles|mi[ée]",
  "jue(?:ves)?",
  "vie(?:rnes)?",
  "s[áa]bado|s[áa]b",
  "domingo|dom",
];

export const parseQuickEs = makeEuParser({
  today: "hoy",
  // «de la mañana», «por la mañana» mean morning, not "tomorrow"
  tomorrow: `(?<!(?:de|por)\\s+la\\s+)${MAÑANA}`,
  dayAfterTomorrow: `pasado\\s+${MAÑANA}`,
  tonight: "esta\\s+noche|hoy\\s+por\\s+la\\s+noche",
  inN: "en|dentro\\s+de",
  dayUnit: "d[ií]as?",
  weekUnit: "semanas?",
  months: monthsOf([
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre|setiembre",
    "octubre",
    "noviembre",
    "diciembre",
  ]),
  of: "de|del",
  // not «todo el día 14 de noviembre»
  onDate: ES_DATE_WORD,
  numericDate: "slash",
  weekdays: ES_WEEKDAYS,
  on: "el|este",
  nextBefore: "pr[óo]xim[oa]",
  nextAfter: "que\\s+viene",
  at: "(?:a|desde)\\s+las?",
  from: "(?:de|desde)(?:\\s+las?)?",
  // «de las 9 a las 11», but «vuelo de 2h a las 10:00» and «cena de 10 a las 21:00»
  until: `a|hasta(?:\\s+las?)?`,
  to: `a|hasta(?:\\s+las?)?|(?<=(?:(?:de|desde)\\s+las?|desde)\\s+\\d[\\d:.h]*\\s*(?:h|hs|hrs)?\\s+)a\\s+las?|${betweenHs("a\\s+las?")}`,
  // a bare «2h» is a duration; «a las 19h» and «21h» are times
  hourWord: "(?!)",
  hourWordAfterAt: "h|hs|hrs|horas?",
  clockMark: { word: "h|hs|hrs", between: "entre(?:\\s+las?)?", and: "y(?:\\s+las?)?", hourAlone: "hs|hrs", every: "(?:cada\\s+|c/\\s*)(?:\\d+\\s+a\\s+)?" },
  am: `(?:de|por)\\s+la\\s+(?:${MAÑANA}|madrugada)`,
  pm: "(?:de|por)\\s+la\\s+(?:tarde|noche)|del\\s+mediod[ií]a",
  noon: "(?:al\\s+|el\\s+)?mediod[ií]a",
  midnight: "(?:a\\s+)?(?:la\\s+)?medianoche",
  forWord: "durante|por",
  minute: "min(?:utos?)?|m",
  hour: "h(?:oras?)?|hr?s?",
  halfHour: "media\\s+hora",
  atText: "a las",
  prepositions: "a|y|en|el|la|las|de|del|desde|hasta|para|por",
});
