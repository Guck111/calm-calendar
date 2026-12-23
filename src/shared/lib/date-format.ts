// Dates in the app language. A language the window has no dates for (Belarusian in WebView2) brings its own names:
// the order and the separators come from `pattern`, a language that writes dates the same way, the names from the dictionary.
import { locale, ownWords } from "@/shared/i18n";

type Twelve = readonly [string, string, string, string, string, string, string, string, string, string, string, string];
type Seven = readonly [string, string, string, string, string, string, string];

export type DateNames = {
  pattern: string;
  /** what the pattern writes after the year and this language does not */
  yearSign: RegExp;
  /** January first */
  month: { long: Twelve; short: Twelve };
  /** next to a day number: "9 мая" */
  monthOfDay: { long: Twelve; short: Twelve };
  /** Sunday first */
  weekday: { long: Seven; short: Seven };
};

export type DateFormat = Pick<Intl.DateTimeFormat, "format" | "formatRange" | "formatToParts" | "resolvedOptions">;

const isNamed = (style: string | undefined): style is "long" | "short" => style === "long" || style === "short";

const ownNames = (options: Intl.DateTimeFormatOptions, names: DateNames): Map<string, string> => {
  const own = new Map<string, string>();
  const base = new Intl.DateTimeFormat(names.pattern, { ...options, timeZone: "UTC" });
  const learn = (type: "month" | "weekday", day: Date, name: string) => {
    for (const part of base.formatToParts(day)) if (part.type === type) own.set(part.value, name);
  };
  const { month, weekday, day } = options;
  if (isNamed(month)) names[day ? "monthOfDay" : "month"][month].forEach((name, i) => learn("month", new Date(Date.UTC(2026, i, 15)), name));
  if (isNamed(weekday)) names.weekday[weekday].forEach((name, i) => learn("weekday", new Date(Date.UTC(2026, 10, 1 + i)), name));
  return own;
};

/** `Intl.DateTimeFormat` in the app language */
export const dateFormat = (options: Intl.DateTimeFormatOptions): DateFormat => {
  if (!ownWords) return new Intl.DateTimeFormat(locale, options);
  const { dates } = ownWords;
  const base = new Intl.DateTimeFormat(dates.pattern, options);
  const own = ownNames(options, dates);
  const { yearSign } = dates;
  const named = <P extends Intl.DateTimeFormatPart>(parts: P[]): P[] =>
    parts.map((p) => ({ ...p, value: p.type === "literal" ? p.value.replace(yearSign, "") : (own.get(p.value) ?? p.value) }));
  const text = (parts: Intl.DateTimeFormatPart[]) => named(parts).map((p) => p.value).join("");
  return {
    format: (d) => text(base.formatToParts(d)),
    formatRange: (from, to) => text(base.formatRangeToParts(from, to)),
    formatToParts: (d) => named(base.formatToParts(d)),
    resolvedOptions: () => base.resolvedOptions(),
  };
};
