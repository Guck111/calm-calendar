// Time typed by hand: "21:05", "2105", "9:05 pm", "9p", "午後9:05", in the language's digits too.
// The field shows the time in the format of the region or of the settings; the value is "HH:MM", as <input type="time"> has it.
import { locale, uses12h } from "@/shared/i18n";
import { dateFormat } from "./date-format";
import { formatTime, timeParts } from "./date";

const DAY = 24 * 60;

const pad = (n: number): string => String(n).padStart(2, "0");

/** "HH:MM" → minutes from midnight; null when it is not a time */
export const minutesOfKey = (key: string): number | null => {
  const m = /^(\d{2}):(\d{2})$/.exec(key);
  if (!m) return null;
  const [h, min] = [Number(m[1]), Number(m[2])];
  return h < 24 && min < 60 ? h * 60 + min : null;
};

/** Minutes from midnight → "HH:MM", wrapped around midnight */
export const keyOfMinutes = (minutes: number): string => {
  const m = ((minutes % DAY) + DAY) % DAY;
  return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
};

/** "HH:MM" as the app shows times: "21:05" or "9:05 PM"; anything else stays as it is */
export const displayTime = (key: string): string => {
  const m = minutesOfKey(key);
  return m === null ? key : formatTime(new Date(2000, 0, 1, Math.floor(m / 60), m % 60));
};

/** Everything that is not part of the time itself: spaces, separators (the Arabic "٫" and "،" too), direction marks */
const NOISE = /[\s.:：,\-\u066b\u060c\u200e\u200f\u061c時时點点分시분]/gu;
const withoutNoise = (text: string): string => text.replace(NOISE, "");

type Words = { locale: string; am: Set<string>; pm: Set<string> };
let words: Words | null = null;

/** The language's words for AM and PM, as the date format writes them */
const wordsOf = (): Words => {
  // Stryker disable next-line ConditionalExpression: without the cache the result is the same, only slower
  if (words?.locale === locale) return words;
  const period = (h: number): string[] =>
    dateFormat({ hour: "numeric", hourCycle: "h12" })
      .formatToParts(new Date(2000, 0, 1, h))
      .filter((p) => p.type === "dayPeriod")
      .map((p) => withoutNoise(p.value.toLowerCase()));
  const am = new Set(["a", "am", ...period(9)]);
  const pm = new Set(["p", "pm", ...period(21)]);
  words = { locale, am, pm };
  return words;
};

const DIGITS = "٠١٢٣٤٥٦٧٨٩" + "०१२३४५६७८९" + "০১২৩৪৫৬৭৮৯";

/** The digits of Arabic, Hindi and Bengali as 0–9: "٢١:٠٥" → "21:05" */
export const latinDigits = (text: string): string =>
  [...text.normalize("NFKC")].map((c) => (DIGITS.includes(c) ? DIGITS.indexOf(c) % 10 : c)).join("");

const JAPANESE_MARKS: Record<string, string> = { "・": "/", "。": ".", "、": ",", "ー": "-" };

export const latinText = (typed: string): string => latinDigits(typed).replace(/[・。、ー]/g, (mark) => JAPANESE_MARKS[mark]);

/** Noon and midnight in a word */
const NAMED_TIMES: Record<string, number | undefined> = { 정오: 12 * 60, 자정: 0, 正午: 12 * 60 };

/** What was typed → minutes from midnight; null when it is not a time.
 *  "9", "09", "905", "0905", "9:5", "9:05", "21.05", "21h05" and the same with AM or PM in English or in the language */
export const parseTime = (typed: string): number | null => {
  const { am, pm } = wordsOf();
  // «오후 3시 반», «午後3時半»: half past
  const text = latinText(typed.toLowerCase()).replace(/([시時点點])\s*[반半]/u, "$1 30");
  const named = NAMED_TIMES[withoutNoise(text)];
  if (named !== undefined) return named;
  const groups = text.split(/\D/).filter(Boolean);
  const rest = withoutNoise(text.replace(/\d/g, ""));
  // "h" between hours and minutes, as French writes them: "21 h 05", "9 h 05 p.m." in Canada
  const word = rest.startsWith("h") ? rest.slice(1) : rest;
  // the hours AM or PM adds; null without either
  const half = am.has(word) ? 0 : pm.has(word) ? 12 : word === "" ? null : undefined;
  if (half === undefined) return null;

  let hours: number;
  let minutes: number;
  if (groups.length === 1 && groups[0].length <= 2) {
    [hours, minutes] = [Number(groups[0]), 0];
  } else if (groups.length === 1 && groups[0].length <= 4) {
    [hours, minutes] = [Number(groups[0].slice(0, -2)), Number(groups[0].slice(-2))];
  } else if (groups.length === 2 && groups[0].length <= 2 && groups[1].length <= 2) {
    [hours, minutes] = [Number(groups[0]), Number(groups[1])];
  } else {
    return null;
  }
  if (minutes > 59) return null;
  if (half === null) return hours < 24 ? hours * 60 + minutes : null;
  if (hours < 1 || hours > 12) return null;
  return ((hours % 12) + half) * 60 + minutes;
};

/** One step up or down from a time: to the next multiple of the step, wrapped around midnight */
export const stepTime = (minutes: number, step: number, direction: 1 | -1): number => {
  const next = direction === 1 ? Math.floor(minutes / step) * step + step : Math.ceil(minutes / step) * step - step;
  return ((next % DAY) + DAY) % DAY;
};

export type PartId = "hour" | "minute" | "period";
export type PickerColumn = { id: PartId; options: { value: number; label: string }[]; selected: number };

const at = (minutes: number): Date => new Date(2000, 0, 1, Math.floor(minutes / 60), minutes % 60);

/** The columns of the time picker for a time, in the order the format writes them: hours (12, 1–11 or 00–23),
 *  minutes by the step with the time's own minute among them, and AM and PM in 12 hours */
export const pickerColumns = (minutes: number, step: number): PickerColumn[] => {
  const twelve = uses12h();
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const steps = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
  const minuteValues = steps.includes(minute) ? steps : [...steps, minute].sort((a, b) => a - b);
  const columns: Record<PartId, PickerColumn> = {
    hour: {
      id: "hour",
      // in 12 hours a value is the hour within its half of the day: 0 is 12
      options: Array.from({ length: twelve ? 12 : 24 }, (_, h) => ({ value: h, label: timeParts(at(h * 60)).hour })),
      selected: twelve ? hour % 12 : hour,
    },
    minute: {
      id: "minute",
      options: minuteValues.map((m) => ({ value: m, label: timeParts(at(m)).minute })),
      selected: minute,
    },
    period: {
      id: "period",
      options: [
        { value: 0, label: timeParts(new Date(2000, 0, 1, 9)).period },
        { value: 1, label: timeParts(new Date(2000, 0, 1, 21)).period },
      ],
      selected: hour < 12 ? 0 : 1,
    },
  };
  return timeParts(at(minutes)).order.map((id) => columns[id]);
};

/** The time with one part chosen in the picker */
export const withPart = (minutes: number, part: PartId, value: number): number => {
  const hour = Math.floor(minutes / 60);
  const minute = minutes % 60;
  const pm = hour >= 12;
  if (part === "minute") return hour * 60 + value;
  if (part === "period") return ((hour % 12) + (value ? 12 : 0)) * 60 + minute;
  return (uses12h() ? value + (pm ? 12 : 0) : value) * 60 + minute;
};
