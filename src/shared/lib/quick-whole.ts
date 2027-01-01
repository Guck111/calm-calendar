// A whole time expression in a quick add phrase: «завтра в 3 часа дня», "this evening at 8", "in 30 min". It is found with
// its place before the phrase is parsed, and only when nothing else in the phrase may be a time. Any other phrase goes to
// the parser of its language as it was typed.
import type { Lang } from "@/shared/i18n";
import { addDays, addMinutes, startOfDay } from "./date";
import { re, type QuickResult } from "./quick-core";
import { kanjiToDigits } from "./quick-cjk";
import { WHOLE_WORDS, type PartOfDay, type WholeWords } from "./quick-whole-words";

type Read = (phrase: string) => QuickResult;

type Expression = {
  from: number;
  to: number;
  /** the day said inside it, for the parser */
  day: string;
  h: number;
  m: number;
  /** counted from now: the moment itself */
  moment?: Date;
};

/** «в 7 вечера» is 19. null: nobody says so («в 11 часов дня»), or it is not clear of which day: twelve at night */
const HOURS: Record<PartOfDay, (h: number) => number | null> = {
  morning: (h) => (h >= 4 && h < 12 ? h : null),
  day: (h) => (h >= 1 && h <= 7 ? h + 12 : h >= 12 && h <= 18 ? h : null),
  evening: (h) => (h >= 4 && h < 12 ? h + 12 : h >= 16 && h <= 23 ? h : null),
  night: (h) => (h >= 8 && h < 12 ? h + 12 : (h >= 1 && h <= 3) || h === 22 || h === 23 ? h : null),
};

/** Chinese and Japanese have no spaces between words */
const pattern = (body: string, lang: Lang): RegExp =>
  lang === "zh" || lang === "ja" ? new RegExp(body, "giu") : new RegExp(re(body).source, "giu");

const hourIn = (words: WholeWords, lang: Lang) => (found: RegExpMatchArray): Expression | null => {
  const { h, m = "0", part, day = "", today } = found.groups ?? {};
  const partOfDay = part && words.parts.find(([said]) => pattern(said, lang).test(part))?.[1];
  const hour = partOfDay ? HOURS[partOfDay](Number(h)) : Number(h);
  if (hour === null || hour > 23) return null;
  const from = found.index ?? 0;
  return { from, to: from + found[0].length, day: today ? (words.today ?? "") : day, h: hour, m: Number(m) };
};

const minutesFromNow = ({ n, minute, half }: Record<string, string | undefined>): number => {
  if (half) return 30;
  return n ? Number(n) * (minute ? 1 : 60) : 60;
};

/** It begins or ends the phrase: «таблетка через час после еды» is counted from the meal */
const fromNowIn = (words: WholeWords, text: string, now: Date, lang: Lang) => (found: RegExpMatchArray): Expression | null => {
  const from = found.index ?? 0;
  const to = from + found[0].length;
  const [before, after] = [text.slice(0, from), text.slice(to)].map((side) => side.replace(/^[\s,.!]+|[\s,]+$/gu, ""));
  if (before && after) return null;
  if (pattern(`^(?:${words.goesOn})`, lang).test(after) || /\d/u.test(before + after)) return null;
  const moment = addMinutes(now, minutesFromNow(found.groups ?? {}));
  moment.setSeconds(0, 0);
  return { from, to, day: "", h: moment.getHours(), m: moment.getMinutes(), moment };
};

/** Every expression that is not a piece of a longer one */
const expressionsIn = (text: string, words: WholeWords, now: Date, lang: Lang): Expression[] => {
  const all = [
    ...words.hours.flatMap((body) => [...text.matchAll(pattern(body, lang))].map(hourIn(words, lang))),
    ...[...text.matchAll(pattern(words.fromNow, lang))].map(fromNowIn(words, text, now, lang)),
  ].filter((found) => found !== null);
  return all.filter((one) => !all.some((other) => other.from <= one.from && other.to >= one.to && other.to - other.from > one.to - one.from));
};

/** the phrase without its tags, every other character at its place */
const withoutTags = (text: string): string => text.replace(/(?:^|\s)[#@]\S+/gu, (tag) => " ".repeat(tag.length));

const replaced = (text: string, { from, to, day }: Expression, clock: string): string =>
  [text.slice(0, from), day, clock, text.slice(to)].map((piece) => piece.trim()).filter(Boolean).join(" ");

const isNothing = ({ start, end, allDay }: QuickResult, today: Date): boolean =>
  allDay && start.getTime() === today.getTime() && end.getTime() === addDays(today, 1).getTime();

const AM_PM = "[ap]\\.?m";

/** Words of another time: a part of the day, "pm", a number after "at" */
const hasTimeWords = (text: string, words: WholeWords, lang: Lang): boolean =>
  pattern([...words.parts.map(([said]) => said), AM_PM, `(?:${words.beforeHour})\\s+\\d+`].join("|"), lang).test(withoutTags(text));

const clockOf = ({ h, m }: Expression): string => [h, m].map((n) => String(n).padStart(2, "0")).join(":");

/** The event of a phrase with exactly one whole time expression; null: the phrase has none, or it may have another time */
export const readWhole = (phrase: string, lang: Lang, now: Date, read: Read): QuickResult | null => {
  const words = WHOLE_WORDS[lang];
  if (!words) return null;
  const text = lang === "zh" || lang === "ja" ? kanjiToDigits(phrase) : phrase;
  const [one, ...others] = expressionsIn(withoutTags(text), words, now, lang);
  if (!one || others.length) return null;

  const today = startOfDay(now);
  const rest = replaced(text, one, "");
  const bare = read(rest);
  // a number in the title may be an hour that nobody marked, and a day in it is the second one
  const isOnlyTime = bare.allDay && !hasTimeWords(rest, words, lang) && !/\d/u.test(bare.title) && isNothing(read(bare.title), today);
  if (!isOnlyTime || (one.moment && !isNothing(bare, today))) return null;

  const result = read(replaced(text, one, clockOf(one)));
  if (!one.moment) return result.start < now ? null : result;
  const length = (result.end.getTime() - result.start.getTime()) / 60_000;
  return { ...result, start: one.moment, end: addMinutes(one.moment, length) };
};
