// U+200B, a space of no width, in a phrase copied from a page. It stands where a word ends, «कल\u200bशाम», or inside a word,
// where the page only allows a line to break, «tomor\u200brow»: nothing but the words themselves tells the two apart.
import { INVISIBLE, MAYBE_SPACE, type QuickResult } from "./quick-core";

const MARK = "\u200b";
const [LETTER, DIGIT] = ["[\\p{L}\\p{M}]", "\\p{Nd}"];
/** Beside a number, a dash or a sign of money, or after the dot or comma of a word, it is a space: «7\u200bबजे», «14.\u200bNovember».
 *  Not inside a time */
const NUMBER_MARK = new RegExp(
  `(?:${[
    `(?<=${LETTER}|(?<!:)${DIGIT})${MARK}(?=${DIGIT})`,
    `(?<=${DIGIT}|[.,;!?)])${MARK}(?=${LETTER})`,
    `(?<=\\.${DIGIT}+\\.)${MARK}(?=${DIGIT})`,
    `(?<=[\\p{Sc}-])${MARK}|${MARK}(?=[\\p{Sc}-])`,
  ].join("|")})`,
  "gu",
);
const MARKED_WORDS = new RegExp(`(?<!${LETTER})${LETTER}+(?:${MARK}${LETTER}+)+`, "gu");

/** Before «#work» and «@Office» it is a space too, and after them if the phrase has no spaces of its own */
const placeMarks = (input: string): string => {
  const single = input.replaceAll(MAYBE_SPACE, " ").replace(new RegExp(`${INVISIBLE.source}*${MARK}${INVISIBLE.source}*`, "gu"), MARK);
  const beforeTags = single.replace(/\u200b(?=[#@＃＠])/gu, " ");
  const afterTags = /\s/u.test(input) ? beforeTags : beforeTags.replace(/([#@＃＠][^\s\u200b]+)\u200b/gu, "$1 ");
  // the marks left in a name are inside its words
  return afterTags.replace(/[#@＃＠]\S+/gu, (name) => name.replaceAll(MARK, "")).replace(NUMBER_MARK, " ");
};

/** Each try reads the whole phrase anew, so in a long text only the first words are tried: they show what the marks stand for */
const WORDS_TRIED = 20;

const lettersOf = ({ title }: QuickResult): string => title.replace(/\s/gu, "").toLowerCase();

/** The phrase with every mark settled. `inWords`: a mark can be inside a word, when the phrase has spaces of its own or its
 *  language has none */
export const withoutMarks = (input: string, inWords: boolean, read: (phrase: string) => QuickResult): string => {
  const phrase = placeMarks(input);
  const apart = (piece: string) => piece.replace(MARKED_WORDS, (words) => words.replaceAll(MARK, inWords ? MAYBE_SPACE : " "));
  const whole = (piece: string) => piece.replaceAll(MARK, "");

  let leftApart: string | undefined;
  /** true: one word, false: two; null: both leave the same title */
  const isOneWord = ({ 0: words, index }: RegExpExecArray): boolean | null => {
    const left = lettersOf(read(apart(phrase.slice(0, index)) + whole(words) + apart(phrase.slice(index + words.length))));
    leftApart ??= lettersOf(read(apart(phrase)));
    if (left === leftApart) return null;
    // «tomor\u200brow»: whole, the word is known and gone from the title
    return !left.includes(whole(words).normalize("NFC").toLowerCase()) && left.length <= leftApart.length;
  };
  const verdicts = [...phrase.matchAll(MARKED_WORDS)].slice(0, WORDS_TRIED).map(isOneWord);
  // the marks of one phrase come from one page: once they stand for spaces, they do in its title
  const inTitle = inWords && !verdicts.includes(false);
  return phrase.replace(MARKED_WORDS, (words) => ((verdicts.shift() ?? inTitle) ? whole(words) : apart(words)));
};
