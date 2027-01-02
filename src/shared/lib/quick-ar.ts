// Arabic quick add: "غدًا الساعة 7 مساءً درس إنجليزي 50 دقيقة #شخصي @المكتب".
import type { QuickCalendar, QuickResult } from "./quick-core";
import { makeEuParser, type EuVocab } from "./quick-eu";
import { monthsOf } from "./quick-words";

/** «مساءً» is written as «مساءً», «مساءا» and «مساء»; tanween is a separate mark */
const TANWEEN = "(?:اً|ًا|ا|ً)?";
const GHADAN = `غد${TANWEEN}|بكر[ةه]`;

const AM = `صباح${TANWEEN}|الصبح|ص`;
const PM = `بعد\\s+الظهر|العصر|مساء${TANWEEN}|ظهر${TANWEEN}|عصر${TANWEEN}|ليل${TANWEEN}|بالليل|م`;

const VOCAB: EuVocab = {
  today: "اليوم",
  tomorrow: GHADAN,
  dayAfterTomorrow: `بعد\\s+(?:${GHADAN})`,
  tonight: "الليلة|هذا\\s+المساء|اليوم\\s+(?:مساء|بالليل)" + TANWEEN,
  inN: "بعد|خلال",
  dayUnit: "أيام|ايام|يوم[اً]*",
  weekUnit: "أسابيع|اسابيع|أسبوع|اسبوع",
  months: monthsOf([
    "يناير|كانون\\s+الثاني",
    "فبراير|شباط",
    "مارس|آذار|اذار",
    "أبريل|ابريل|نيسان",
    "مايو|أيار|ايار",
    "يونيو|يونيه|حزيران",
    "يوليو|يوليه|تموز",
    "أغسطس|اغسطس|آب",
    "سبتمبر|أيلول|ايلول",
    "أكتوبر|اكتوبر|تشرين\\s+الأول|تشرين\\s+الاول",
    "نوفمبر|تشرين\\s+الثاني",
    "ديسمبر|كانون\\s+الأول|كانون\\s+الاول",
  ], Infinity),
  onDate: "يوم",
  numericDate: "slash",
  weekdays: ["ال[اإأ]?ثنين", "الثلاثاء", "ال[أا]ربعاء", "الخميس", "الجمعة", "السبت", "ال[أا]حد"],
  on: "يوم",
  nextAfter: "القادم|المقبل|الجاي",
  // «2 ساعة 9:00», «نصف ساعة 9:00»: a length and a time. From 3 to 10 hours the word is «ساعات», so «غرفة 5 ساعة 10:30» is a
  // room. «غرفة 2 ساعة 10»: a bare number after it is the hour
  at: `الساعة|الساعه|(?<!(?:(?<!\\d)(?:[12]|1[1-9]|[2-9]\\d)|نصف|نص)\\s*)ساعة|(?<=\\d\\s*)ساعة(?=\\s+\\d{1,2}(?![\\d:.-]|\\s*(?:${AM}|${PM})))`,
  from: "من",
  until: `إلى|الى|حتى`,
  to: "إلى|الى|حتى|لل?",
  hourWord: "(?!)",
  am: AM,
  pm: PM,
  noon: "(?<!بعد\\s+)الظهر|منتصف\\s+النهار",
  midnight: "منتصف\\s+الليل",
  forWord: "لمدة|مدة",
  minute: "دقيقة|دقائق|دقيقه|د",
  hour: "ساعة|ساعات|ساعه|س",
  halfHour: "نصف\\s+ساعة|نص\\s+ساعة|نصف\\s+ساعه",
  looseLength: "(?:\\d|نصف|نص)\\s*ساعة",
  atText: "الساعة",
  prepositions: "في|يوم|الساعة|من|إلى|الى|على|عند|لمدة",
};

const parse = makeEuParser(VOCAB);
/** the noon inside «بعد الظهر» is noon here, as up to 0.22.3 */
const parseWithNoon = makeEuParser({ ...VOCAB, noon: "الظهر|منتصف\\s+النهار" });

// dual number without a digit: «ساعتين» — 2 hours, «يومين» — 2 days
const DUALS: [RegExp, string][] = [
  [/(?<![\p{L}\p{M}])ساعت(?:ين|ان)(?![\p{L}\p{M}])/gu, "2 ساعة"],
  [/(?<![\p{L}\p{M}])دقيقت(?:ين|ان)(?![\p{L}\p{M}])/gu, "2 دقيقة"],
  [/(?<![\p{L}\p{M}])يوم(?:ين|ان)(?![\p{L}\p{M}])/gu, "2 يوم"],
  [/(?<![\p{L}\p{M}])[أا]سبوع(?:ين|ان)(?![\p{L}\p{M}])/gu, "2 أسبوع"],
];

/** «بعد الظهر الساعة 3» is «الساعة 3 بعد الظهر» */
const CLOCK = "\\d{1,2}(?:[:.]\\d{2})?";
const TO_CLOCK = `\\s*(?:[-–—]|إلى|الى|حتى)\\s*${CLOCK}(?!\\d|\\s*دق)`;
const AFTERNOON_FIRST = new RegExp(
  `(?<![\\p{L}\\p{M}])(بعد\\s+الظهر)\\s+((?:من\\s+)?الساع[ةه]\\s+${CLOCK}(?:${TO_CLOCK})?|من\\s+${CLOCK}${TO_CLOCK})(?![\\d:.])`,
  "u",
);

/** «الساعة 3 والنصف», «والربع», «إلا ربعا»: half past three, a quarter past, a quarter to. Only in a line of the afternoon: the
 *  words of night and noon add twelve hours to any hour, and «1 والنصف ليلا» would be at 13:30 */
const PAST = /(?<=(?<![\p{L}\p{M}])الساع[ةه]\s+)(\d{1,2})\s+(?:(و(?:ال)?نصف)|(و(?:ال)?ربع)|[إا]لا\s+(?:ال)?ربع(?:اً|ًا|ا|ً)?)(?![\p{L}\p{M}])/gu;

const clockOf = (said: string, hour: string, half?: string, quarter?: string): string => {
  const h = Number(hour);
  if (h < 1 || h > 12) return said;
  if (half) return `${h}:30`;
  if (quarter) return `${h}:15`;
  // 11:45 is in another half of the day than twelve
  return h === 12 ? said : `${h === 1 ? 12 : h - 1}:45`;
};

const AFTERNOON = /بعد\s+الظهر/u;
/** «9 صباحا» */
const MORNING_HOUR = new RegExp(`\\d\\s*(?:${AM})(?![\\p{L}\\p{M}])`, "u");

export const parseQuickAr = (input: string, now: Date, calendars: QuickCalendar[]): QuickResult => {
  const digits = DUALS.reduce((s, [r, to]) => s.replace(r, to), input);
  const text = (AFTERNOON.test(digits) ? digits.replace(PAST, clockOf) : digits).replace(AFTERNOON_FIRST, "$2 $1");
  const result = parse(text, now, calendars);
  // the afternoon is left beside an hour it does not touch: that hour would be at night
  return !result.allDay && result.start.getHours() < 12 && !MORNING_HOUR.test(text) && AFTERNOON.test(result.title) ? parseWithNoon(text, now, calendars) : result;
};
