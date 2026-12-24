// Portuguese quick add: "amanhã 19h aula de inglês 50 min #pessoal @Escritório".
import { makeEuParser } from "./quick-eu";
import { monthsOf } from "./quick-words";

const AMANHA = "amanh[ãa]";
const FEIRA = "(?:[-\\s]feira)?";

// «curso de 3hs às 9» is a length and a time. A range is «das 9hs às 11hs», and «de 9hs às 11hs» with both marks
const HS = "\\s*hr?s";
const NOT_AFTER_LENGTH = `(?<!(?<!(?:das|desde(?:\\s+[àa]s)?)\\s+|[\\d:.])(?:0?\\d|1[0-2])${HS}\\s+)`;
const BETWEEN_MARKS = `(?<=(?<![\\d:.])(?:0?[7-9]|1[01])${HS}\\s+)[àa]s?(?=\\s+\\d{1,2}(?:[:.]\\d{2})?${HS})`;

export const parseQuickPt = makeEuParser({
  today: "hoje",
  tomorrow: AMANHA,
  dayAfterTomorrow: `depois\\s+de\\s+${AMANHA}`,
  tonight: "hoje\\s+(?:[àa]\\s+)?noite|esta\\s+noite",
  inN: "em|daqui\\s+a|dentro\\s+de",
  dayUnit: "dias?",
  weekUnit: "semanas?",
  months: monthsOf([
    "janeiro",
    "fevereiro",
    "mar[çc]o",
    "abril",
    "maio",
    "junho",
    "julho",
    "agosto",
    "setembro",
    "outubro",
    "novembro",
    "dezembro",
  ]),
  of: "de",
  numericDate: "slash",
  weekdays: [
    `seg(?:unda)?${FEIRA}`,
    // a bare «ter» is the verb, so only «terça», «ter.» beside a time or at the start of the phrase
    `ter[çc]a${FEIRA}|ter(?=\\.[,\\s]*(?:(?:[àa]s?|das?|de(?:sde)?|entre)(?:\\s+[àa]s)?\\s+)?\\d)|(?<=^\\s*|\\d\\s*(?:h|hs|hrs|horas?)?\\s+)ter(?=\\.)`,
    `qua(?:rta)?${FEIRA}`,
    `qui(?:nta)?${FEIRA}`,
    `sex(?:ta)?${FEIRA}`,
    "s[áa]b(?:ado)?",
    "dom(?:ingo)?",
  ],
  on: "na|no|nesta|neste|esta|este",
  nextBefore: "pr[óo]xim[oa]",
  nextAfter: "que\\s+vem",
  at: "[àa]s?|desde\\s+[àa]s?",
  from: "das?|de(?:sde)?(?:\\s+[àa]s?)?",
  to: `${NOT_AFTER_LENGTH}[àa]s?|${BETWEEN_MARKS}|at[ée](?:\\s+[àa]s?)?`,
  // «19h» is a time; a duration is «durante 2h» or «2 horas»
  hourWord: "h",
  hourWordAfterAt: "horas?|hs|hrs",
  clockMark: { word: "hs|hrs", between: "entre(?:\\s+[àa]s)?", and: "e(?:\\s+[àa]s)?", afterDay: "hs|hrs" },
  am: "da\\s+(?:manh[ãa]|madrugada)",
  pm: "da\\s+(?:tarde|noite)",
  noon: "(?:o\\s+)?meio[-\\s]dia",
  midnight: "(?:a\\s+)?meia[-\\s]noite",
  forWord: "durante|por",
  minute: "min(?:utos?)?|m",
  hour: "h|horas?|hr?s?",
  halfHour: "meia\\s+hora",
  atText: "às",
  prepositions: "a|e|à|às|as|o|na|no|de|da|do|das|em|para|por|ao",
});
