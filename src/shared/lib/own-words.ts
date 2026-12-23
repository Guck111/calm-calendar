// What a language brings itself when the window has no data for it (Belarusian in WebView2)
import { locale, ownWords } from "@/shared/i18n";
import type { DateNames } from "./date-format";
import type { Unit } from "./reminder-options";

export type OwnWords = {
  dates: DateNames;
  /** "minutes" for the amount */
  unit: (unit: Unit, amount: number) => string;
  /** before the last of a list */
  and: string;
  /** country (ISO 3166) → its name, for the countries of the holidays */
  regions: Record<string, string>;
};

/** "Mon, Wed and Fri" in the app language */
export const formatList = (items: string[], options?: Intl.ListFormatOptions): string =>
  ownWords
    ? [items.slice(0, -1).join(", "), ...items.slice(-1)].filter(Boolean).join(` ${ownWords.and} `)
    : new Intl.ListFormat(locale, options).format(items);
