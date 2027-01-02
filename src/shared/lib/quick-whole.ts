// A whole time expression in a quick add phrase: «завтра в 3 часа дня», "this evening at 8", "in 30 min". It is found with
// its place before the phrase is parsed, and only when nothing else in the phrase may be a time. Any other phrase goes to
// the parser of its language as it was typed.
import type { Lang } from "@/shared/i18n";
import { addDays, addMinutes, startOfDay } from "./date";
import { re, type QuickResult } from "./quick-core";
import { kanjiToDigits } from "./quick-cjk";
import { WHOLE_WORDS, type PartOfDay, type WholeWords } from "./quick-whole-words";

/** when: instead of now */
type Read = (phrase: string, when?: Date) => QuickResult;

type Expression = {
  from: number;
  to: number;
  /** the day said inside it, for the parser */
  day: string;
  h: number;
  m: number;
  /** «в 9 часов» with no part of the day: «раз в 8 часов» is no time */
  needsDay?: boolean;
  /** counted from now: the moment itself */
  moment?: Date;
};

/** The hours a part of the day is said with, and what to add to them: «в 7 вечера» is 19. No other hour fits it, and of
 *  twelve at night it is not clear which night is meant */
const HOURS: Record<PartOfDay, [from: number, to: number, add: number][]> = {
  morning: [[4, 11, 0]],
  day: [[1, 7, 12], [12, 18, 0]],
  evening: [[4, 11, 12], [16, 23, 0]],
  night: [[1, 3, 0], [8, 11, 12], [22, 23, 0]],
};

const hourOf = (said: number, part: PartOfDay | undefined): number | undefined => {
  if (!part) return said;
  const fits = HOURS[part].find(([from, to]) => said >= from && said <= to);
  return fits && said + fits[2];
};

/** Chinese and Japanese have no spaces between words */
const pattern = (body: string, lang: Lang): RegExp =>
  lang === "zh" || lang === "ja" ? new RegExp(body, "giu") : new RegExp(re(body).source, "giu");

/** after the hour, or before it */
const minutesOf = ({ m, half, quarter, quarterTo }: Record<string, string | undefined>): number => {
  if (half) return 30;
  if (quarterTo) return -15;
  return quarter ? 15 : Number(m ?? 0);
};

const hourIn = (words: WholeWords, lang: Lang) => (found: RegExpMatchArray): Expression | null => {
  const { h, part, day = "", today } = found.groups ?? {};
  const partOfDay = words.parts.find(([said]) => part && pattern(said, lang).test(part))?.[1];
  const hour = hourOf(Number(h), partOfDay);
  if (hour === undefined) return null;
  const from = found.index ?? 0;
  const minutes = hour * 60 + minutesOf(found.groups ?? {});
  return { from, to: from + found[0].length, day: today ? words.today : day, h: Math.floor(minutes / 60), m: minutes % 60, needsDay: !part };
};

const MINUTE = 60_000;

const minutesFromNow = ({ n, minute, half }: Record<string, string | undefined>): number => {
  if (half) return 30;
  return n ? Number(n) * (minute ? 1 : 60) : 60;
};

/** The mark after an expression goes with it: "call in 30 min.", "at 7 this evening: dinner" */
const MARK_AFTER = /^\s*[.,:;!?]+(?!\S)/u;

/** It begins or ends the phrase, and nothing in the phrase makes it longer or counts it from another event */
const fromNowIn = (words: WholeWords, text: string, now: Date, lang: Lang) => (found: RegExpMatchArray): Expression | null => {
  const from = found.index ?? 0;
  const to = from + found[0].length;
  const [before, after] = [text.slice(0, from), text.slice(to).replace(MARK_AFTER, "")].map((side) => side.trim());
  if ((before && after) || /^\p{Pd}|\d/u.test(before + after) || pattern(`^(?:${words.goesOn})`, lang).test(after)) return null;
  if (words.otherEvent && pattern(words.otherEvent, lang).test(before + after)) return null;
  // not by setSeconds: in an hour that the clock repeats it takes the first one
  const moment = addMinutes(new Date(Math.floor(now.getTime() / MINUTE) * MINUTE), minutesFromNow(found.groups ?? {}));
  return { from, to, day: "", h: moment.getHours(), m: moment.getMinutes(), moment };
};

const lengthOf = ({ from, to }: Expression): number => to - from;

/** The longest one: «в 7 часов вечером» and not «в 7 часов». Another one beside it has words of a time, see hasTimeWords */
const expressionIn = (text: string, words: WholeWords, now: Date, lang: Lang): Expression | undefined => {
  const fromNow = [...text.matchAll(pattern(words.fromNow, lang))].map(fromNowIn(words, text, now, lang));
  const all = words.hours ? words.hours.flatMap((body) => [...text.matchAll(pattern(body, lang))].map(hourIn(words, lang))).concat(fromNow) : fromNow;
  return all.filter((found) => found !== null).sort((a, b) => lengthOf(b) - lengthOf(a))[0];
};

const TAG = /(?:^|\s)[#@]\S+/gu;

/** the phrase without its tags, every other character at its place */
export const withoutTags = (text: string): string => text.replace(TAG, (tag) => " ".repeat(tag.length));

/** the tags inside a piece that is taken out of a phrase: «завтра вечером #работа в 8» */
export const tagsOf = (piece: string): string => (piece.match(TAG) ?? []).join("");

const replaced = (text: string, { from, to, day }: Expression, clock?: string): string =>
  [text.slice(0, from), day, clock, tagsOf(text.slice(from, to)), text.slice(to).replace(MARK_AFTER, "")].join(" ");

/** Whether the phrase names a day, also when it is today: tomorrow the same Wednesday would be another day */
const namesDay = (phrase: string, today: RegExp, now: Date, read: Read): boolean =>
  today.test(withoutTags(phrase).replaceAll("’", "'")) ||
  [now, addDays(now, 1)].some((when) => read(phrase, when).start.getTime() !== startOfDay(when).getTime());

/** Words of another time: a part of the day, "pm", "in 30 min" */
const hasTimeWords = (text: string, words: WholeWords, lang: Lang): boolean =>
  pattern([...words.parts.map(([said]) => said), words.otherTime, words.fromNow].join("|"), lang).test(withoutTags(text));

const clockOf = ({ h, m }: Expression): string => [h, m].map((n) => String(n).padStart(2, "0")).join(":");

/** The event of a phrase with exactly one whole time expression; null: the phrase has none, or it may have another time */
export const readWhole = (phrase: string, lang: Lang, now: Date, read: Read): QuickResult | null => {
  const words = WHOLE_WORDS[lang];
  if (!words) return null;
  const text = kanjiToDigits(phrase);
  const one = expressionIn(withoutTags(text), words, now, lang);
  if (!one) return null;

  const rest = replaced(text, one);
  const bare = read(rest);
  // a number in the title may be an hour that nobody marked, and a day in it is the second one
  const isOnlyTime = bare.allDay && !hasTimeWords(rest, words, lang) && !/\d/u.test(bare.title) && read(bare.title).title === bare.title;
  if (!isOnlyTime) return null;
  // what is counted from now has its day already, and «в 9 часов» needs one
  const isNamed = namesDay(rest, pattern(words.today, lang), now, read);
  if (one.moment ? isNamed : one.needsDay && !isNamed) return null;

  const result = read(replaced(text, one, clockOf(one)));
  if (!one.moment) return result.start < now ? null : result;
  const length = (result.end.getTime() - result.start.getTime()) / MINUTE;
  return { ...result, start: one.moment, end: addMinutes(one.moment, length), isFromNow: true };
};
