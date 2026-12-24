// A date typed by hand: "10/12/2026", "10.12.26", "10122026", "10/12", "2026-12-10", in the language's digits too.
// The field shows the date as the region writes it in numbers; the value is "YYYY-MM-DD", as <input type="date"> has it.
import { locale } from "@/shared/i18n";
import { dateFormat, type DateFormat } from "./date-format";
import { fromDateKey, toDateKey } from "./date";
import { latinText } from "./time-input";

type Part = "day" | "month" | "year";

let numeric: { locale: string; f: DateFormat; order: Part[] } | null = null;

/** The region's numeric date: 10/12/2026, 12/10/2026, 10.12.2026, 2026/12/10, and the order of its parts */
const numericFormat = () => {
  // Stryker disable next-line ConditionalExpression: without the cache the result is the same, only slower
  if (numeric?.locale === locale) return numeric;
  const f = dateFormat({ day: "2-digit", month: "2-digit", year: "numeric" });
  const order = f
    .formatToParts(new Date(2026, 11, 10))
    .flatMap((p) => (p.type === "day" || p.type === "month" || p.type === "year" ? [p.type as Part] : []));
  numeric = { locale, f, order };
  return numeric;
};

const isKey = (key: string): boolean => /^\d{4}-/.test(key) && toDateKey(fromDateKey(key)) === key;

/** "YYYY-MM-DD" as the field shows it: "10/12/2026" in Britain, "12/10/2026" in the US; anything else stays as it is */
export const displayDate = (key: string): string => (isKey(key) ? numericFormat().f.format(fromDateKey(key)) : key);

const pad = (n: number): string => String(n).padStart(2, "0");

/** A real day → "YYYY-MM-DD"; null for 31 February and the like */
const keyOf = (year: number, month: number, day: number): string | null => {
  const key = `${year}-${pad(month)}-${pad(day)}`;
  return isKey(key) ? key : null;
};

/** What was typed → "YYYY-MM-DD"; null when it is not a date. The parts go in the region's order; a date
 *  without a year takes the year of `reference`, a two-digit year is in this century; "2026-12-10" is read as written */
export const parseDate = (typed: string, reference: Date): string | null => {
  const text = latinText(typed).trim();
  const iso = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  if (iso) return keyOf(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  // only digits and separators: a month name is not read
  if (!/^[\d\s./\-,‎‏؜٫،年月日년월일]*$/u.test(text)) return null;

  const { order } = numericFormat();
  let groups = text.split(/\D/).filter(Boolean);
  // "10122026" or "101226": two digits for the day and the month, the rest for the year.
  // Digits in a row of another length make no date: the year comes out too long or too short, or a part stays empty
  if (groups.length === 1) {
    const all = groups[0];
    const yearLength = all.length - 4;
    let at = 0;
    groups = order.map((part) => {
      const length = part === "year" ? yearLength : 2;
      const piece = all.slice(at, at + length);
      at += length;
      return piece;
    });
  }
  const parts = groups.length === 3 ? order : groups.length === 2 ? order.filter((p) => p !== "year") : null;
  if (!parts) return null;
  const value = Object.fromEntries(parts.map((p, i) => [p, groups[i]])) as Record<"day" | "month", string> & { year?: string };
  if (value.day.length > 2 || value.month.length > 2) return null;
  const yearText = value.year;
  const year =
    yearText === undefined
      ? reference.getFullYear()
      : yearText.length === 2
        ? 2000 + Number(yearText)
        : yearText.length === 4
          ? Number(yearText)
          : NaN;
  return Number.isNaN(year) ? null : keyOf(year, Number(value.month), Number(value.day));
};
