// French quick add: "demain 19h cours d'anglais 50 min #perso @Bureau".
import { makeEuParser } from "./quick-eu";
import { monthsOf } from "./quick-words";

const APOS = "['’]";

export const parseQuickFr = makeEuParser({
  today: `aujourd${APOS}hui|auj`,
  tomorrow: "demain",
  dayAfterTomorrow: "apr[èe]s[-\\s]demain",
  tonight: "ce\\s+soir",
  inN: "dans",
  dayUnit: "jours?",
  weekUnit: "semaines?",
  months: monthsOf([
    "janvier",
    "f[ée]vrier",
    "mars/4",
    "avril",
    "mai",
    "juin/4",
    "juillet/4",
    "ao[ûu]t/99",
    "septembre",
    "octobre",
    "novembre",
    "d[ée]cembre",
  ]),
  ordinal: "er|re|e",
  onDate: "le",
  numericDate: "slash",
  weekdays: ["lun(?:di)?", "mar(?:di)?", "mer(?:credi)?", "jeu(?:di)?", "ven(?:dredi)?", "sam(?:edi)?", "dim(?:anche)?"],
  on: "le|ce",
  dateBeforeHour: "à\\s+(?:\\d{1,2}(?:\\s*h(?:eures?|\\d{2})?(?![\\p{L}\\d])|:\\d{2})|midi|minuit)",
  nextAfter: "prochain",
  at: "à|a",
  from: "de|entre",
  until: `jusqu${APOS}à`,
  to: `à|a|et|jusqu${APOS}à`,
  // «19h» is a time; a duration is written «pendant 2h» or «2 heures»
  hourWord: "h",
  hourWordAfterAt: "heures?",
  am: "du\\s+matin",
  pm: `de\\s+l${APOS}apr[èe]s[-\\s]midi|du\\s+soir`,
  noon: "midi",
  midnight: "minuit",
  forWord: "pendant|durant",
  minute: "min(?:utes?)?|mn",
  hour: "h|heures?",
  halfHour: "(?:une\\s+)?demi[-\\s]heure",
  bareNumber: "\\d{1,2}",
  atText: "à",
  prepositions: "à|a|au|le|la|de|du|des|pour|pendant|dans|en",
});
