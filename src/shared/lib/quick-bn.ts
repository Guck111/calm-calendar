// Bengali quick add: "কাল সন্ধ্যা 7টায় ইংরেজি ক্লাস 50 মিনিট #ব্যক্তিগত @অফিস".
import { makeIndicParser } from "./quick-indic";

const HOUR = "ঘণ্টা|ঘন্টা";
/** «-এ» is written joined: «শুক্রবারে», «রাতে», «সকালে» */
const LOC = "(?:ে|য়)?";

export const parseQuickBn = makeIndicParser({
  today: "আজ",
  // «কাল» means both yesterday and tomorrow; in a calendar it's tomorrow. «সকাল» and «বিকাল» are not affected: there is a letter before «কাল»
  tomorrow: "আগামীকাল|কালকে|কাল",
  dayAfterTomorrow: "পরশু",
  tonight: "আজ\\s+(?:রাতে|রাত|সন্ধ্যায়|সন্ধ্যা)",
  inDays: "(\\d+)\\s+দিন\\s+(?:পরে|পর)",
  inWeeks: "(\\d+)\\s+সপ্তাহ\\s+(?:পরে|পর)",
  months: [
    "জানুয়ারি/99|জানুয়ারী/99|january",
    "ফেব্রুয়ারি/99|ফেব্রুয়ারী/99|february",
    "মার্চ/99|march",
    "এপ্রিল/99|april",
    "মে/99|may",
    "জুন/99|june",
    "জুলাই/99|জুলাইয়ে/99|জুলাইয়ের/99|july",
    "আগস্ট/99|অগাস্ট/99|august",
    "সেপ্টেম্বর/99|september",
    "অক্টোবর/99|october",
    "নভেম্বর/99|november",
    "ডিসেম্বর/99|december",
  ],
  monthEnding: "ের|র|ে|তে|এ|এর",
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
