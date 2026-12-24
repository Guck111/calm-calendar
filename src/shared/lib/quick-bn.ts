// Bengali quick add: "কাল সন্ধ্যা 7টায় ইংরেজি ক্লাস 50 মিনিট #ব্যক্তিগত @অফিস".
import { makeIndicParser } from "./quick-indic";

const HOUR = "ঘণ্টা|ঘন্টা";
/** «-এ» is written joined: «শুক্রবারে», «রাতে», «সকালে» */
const LOC = "(?:ে|য়)?";

/** «নভেম্বর», «নভেম্বরে», «নভেম্বরের», «নভেম্বরেই»: a month with each of its case endings, also with the «ই» of "just" */
const inCases = (month: string): string => ["", "ের", "র", "ে", "তে", "ই", "েই", "তেই"].map((ending) => `${month}${ending}/99`).join("|");

export const parseQuickBn = makeIndicParser({
  today: "আজ",
  // «কাল» means both yesterday and tomorrow; in a calendar it's tomorrow. «সকাল» and «বিকাল» are not affected: there is a letter before «কাল»
  tomorrow: "আগামীকাল|কালকে|কাল",
  dayAfterTomorrow: "পরশু",
  tonight: "আজ\\s+(?:রাতে|রাত|সন্ধ্যায়|সন্ধ্যা)",
  inDays: "(\\d+)\\s+দিন\\s+(?:পরে|পর)",
  inWeeks: "(\\d+)\\s+সপ্তাহ\\s+(?:পরে|পর)",
  months: [
    [inCases("জানুয়ারি"), inCases("জানুয়ারী"), "january"].join("|"),
    [inCases("ফেব্রুয়ারি"), inCases("ফেব্রুয়ারী"), "february"].join("|"),
    [inCases("মার্চ"), "march"].join("|"),
    [inCases("এপ্রিল"), "april"].join("|"),
    [inCases("মে"), "may"].join("|"),
    [inCases("জুন"), "june"].join("|"),
    [inCases("জুলাই"), "জুলাইয়ে/99", "জুলাইয়ের/99", "july"].join("|"),
    [inCases("আগস্ট"), inCases("অগাস্ট"), "august"].join("|"),
    [inCases("সেপ্টেম্বর"), "september"].join("|"),
    [inCases("অক্টোবর"), "october"].join("|"),
    [inCases("নভেম্বর"), "november"].join("|"),
    [inCases("ডিসেম্বর"), "december"].join("|"),
  ],
  // «১লা», «২রা», «৪ঠা», «৫ই», «২১শে»
  ordinal: "ই|লা|রা|ঠা|শে",
  weekdays: ["সোমবার", "মঙ্গলবার", "বুধবার", "বৃহস্পতিবার", "শুক্রবার", "শনিবার", "রবিবার"],
  weekdaySuffix: "ে|এ",
  next: "আগামী|পরের|সামনের",
  am: `সকাল${LOC}|ভোর${LOC}`,
  pm: `দুপুর${LOC}|বিকেল${LOC}|বিকাল${LOC}|সন্ধ্যা${LOC}`,
  night: `রাত${LOC}`,
  hourWord: "টা(?:য়|র\\s+সময়)?(?:\\s+বাজে)?|বাজে",
  half: "সাড়ে",
  quarterPast: "সোয়া",
  quarterTo: "পৌনে",
  oneAndHalf: "দেড়",
  twoAndHalf: "আড়াই",
  from: "থেকে",
  until: "পর্যন্ত",
  midnight: `মাঝরাত${LOC}|মধ্যরাত${LOC}`,
  minute: "মিনিট",
  hour: HOUR,
  halfHour: `আধা?\\s+(?:${HOUR})`,
  forWord: "(?:এর\\s+)?জন্য|ধরে",
  prepositions: "এ|তে|থেকে|পর্যন্ত|জন্য|কে|র|ও|আর",
});
