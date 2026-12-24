// What the quick add parsers of all languages share about words and numbers. A word is a month, or a number an hour, only
// as a whole: «маркетинг» is not March, and the 30 of «10:30» is not a day.
import { L, type Cut } from "./quick-core";

const WORD_END = "(?![\\p{L}\\p{M}])";

/** «ноября» and every beginning of it from `letters` letters on: «ноя», «нояб» */
const shortened = (name: string, letters: number): string => {
  const all = name.match(/\[[^\]]*\]|./gu) ?? [];
  return all.slice(0, letters).join("") + all.slice(letters).reduceRight((rest, letter) => `(?:${letter}${rest})?`, "");
};

export type Months = {
  /** a month, whole or shortened */
  name: string;
  /** the dot of a shortened month: after a whole one it ends a sentence («5 ноября. 18 человек») */
  dot: string;
  index: (word: string) => number;
};

/** 12 months from January, each with the forms of its name: «марта|март». A name can be shortened to `letters` letters,
 *  or to as many as it says after a slash: «juin/4». ending: what may follow a name, a case ending in Bengali */
export const monthsOf = (names: string[], letters = 3, ending = ""): Months => {
  const forms = names.map((month) => month.split("|").map((form) => form.split("/")));
  const patterns = forms.map((month) => month.map(([name, own]) => shortened(name, own ? Number(own) : letters)).join("|")).map((p) => `(?:${p})(?:${ending})?`);
  const whole = forms.flat().map(([name]) => name).join("|");
  return {
    name: `(?:${patterns.join("|")})${WORD_END}`,
    dot: `(?:(?<!${L}(?:${whole}))\\.)?`,
    index: (word) => patterns.findIndex((p) => new RegExp(`^${p}$`, "iu").test(word)),
  };
};

const YEARS_AROUND = 10;

/** A year near this one. Another number after a date is not its year: «5 ноября 1500 руб» */
export const yearNear = (now: Date): string =>
  `(${Array.from({ length: 2 * YEARS_AROUND + 1 }, (_, i) => now.getFullYear() - YEARS_AROUND + i).join("|")})(?!\\d)`;

/** The hour right after a day: «fri 18 cinema». Not a number the clock does not have, nor an amount: «fri 5% off» */
export const HOUR = "([01]?\\d|2[0-3])(?![\\d:.,/])";
export const NOT_AMOUNT = `(?!\\s*(?:[%‰€$£₽₴₹৳°]|(?:km|kg|cm|mm|miles?|lbs?|км|кг|см|мм|шт|чел|руб|грн|كم|كغ)${WORD_END}))`;

/** The first pattern found in the string is cut out of it */
export const takeFirst = (cut: Cut, patterns: RegExp[]) => {
  const found = patterns.find((r) => r.test(cut.text));
  return found ? cut.take(found) : null;
};
