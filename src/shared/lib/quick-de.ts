// German quick add: "morgen 19 Uhr Englischkurs 50 min #privat @Büro".
import { makeEuParser } from "./quick-eu";
import { monthsOf } from "./quick-words";

/** from Monday */
export const DE_WEEKDAYS = [
  "mo(?:ntag)?\\.?",
  "di(?:enstag)?\\.?",
  "mi(?:ttwoch)?\\.?",
  "do(?:nnerstag)?\\.?",
  "fr(?:eitag)?\\.?",
  "sa(?:mstag)?\\.?|sonnabend",
  // «so» without a period is a regular word
  "sonntag|so\\.",
];

export const parseQuickDe = makeEuParser({
  today: "heute",
  // «heute Morgen» is this morning, not "tomorrow"
  tomorrow: "(?<!heute\\s+)morgen",
  dayAfterTomorrow: "[üu]e?bermorgen",
  tonight: "heute\\s+abend",
  inN: "in",
  dayUnit: "tag(?:e|en)?",
  weekUnit: "wochen?",
  months: monthsOf([
    "j[äa]nner|januar",
    "februar|feber",
    "m[äa]rz",
    "april",
    "mai",
    "juni",
    "juli",
    "august",
    "september",
    "oktober",
    "november",
    "dezember",
  ]),
  onDate: "am",
  numericDate: "dot",
  weekdays: DE_WEEKDAYS,
  on: "am|diesen|kommenden",
  nextBefore: "n[äa]chste[nrms]?",
  at: "um",
  from: "von|ab",
  until: `bis`,
  to: "bis",
  hourWord: "uhr",
  am: "morgens|vormittags|fr[üu]h",
  pm: "nachmittags|abends|nachts",
  noon: "mittags",
  midnight: "mitternacht",
  forWord: "f[üu]r",
  minute: "min(?:uten?)?\\.?|m",
  hour: "h|std\\.?|stunden?",
  halfHour: "(?:eine\\s+)?halbe\\s+stunde",
  atText: "um",
  prepositions: "am|um|im|in|an|von|bis|f[üu]r|zum|zur",
});
