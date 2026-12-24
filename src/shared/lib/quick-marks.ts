// U+200B, a space of no width, in a phrase copied from a page. It stands where a word ends, «कल\u200bशाम», or inside a word,
// where the page only allows a line to break, «tomor\u200brow»: nothing but the words themselves tells the two apart.
import { INVISIBLE, MAYBE_SPACE, type QuickResult } from "./quick-core";

const MARK = "\u200b";
/** Not in the name of a calendar or a place */
const NOT_IN_TAG = "(?<![#@＃＠]\\S*)";
const [LETTER, DIGIT] = ["[\\p{L}\\p{M}]", "\\p{Nd}"];
/** Beside a number, a dash or a sign of money, or after the dot or comma of a word, it is a space: «7\u200bबजे», «14.\u200bNovember».
 *  Not inside a time */
const NUMBER_MARK = new RegExp(
  `${NOT_IN_TAG}(?:${[
    `(?<=${LETTER}|(?<!:)${DIGIT})${MARK}(?=${DIGIT})`,
    `(?<=${DIGIT}|[.,;!?)])${MARK}(?=${LETTER})`,
    `(?<=\\.${DIGIT}+\\.)${MARK}(?=${DIGIT})`,
    `(?<=[\\p{Sc}-])${MARK}|${MARK}(?=[\\p{Sc}-])`,
  ].join("|")})`,
  "gu",
);
const MARKED_WORDS = new RegExp(`${NOT_IN_TAG}((?<!${LETTER})${LETTER}+(?:${MARK}${LETTER}+)+)`, "gu");

/** Before «#work» and «@Office» it is a space too, and after them if the phrase has no spaces of its own */
const placeMarks = (input: string): string => {
  const single = input.replaceAll(MAYBE_SPACE, " ").replace(new RegExp(`${INVISIBLE.source}*${MARK}${INVISIBLE.source}*`, "gu"), MARK);
  const beforeTags = single.replace(/\u200b(?=[#@＃＠])/gu, " ");
  return (/\s/u.test(input) ? beforeTags : beforeTags.replace(/(?<=[#@＃＠][^\s\u200b]+)\u200b/gu, " ")).replace(NUMBER_MARK, " ");
};

const lettersOf = ({ title }: QuickResult): string => title.replace(/\s/gu, "").toLowerCase();

/** The phrase with every mark settled. `inWords`: a mark can be inside a word, when the phrase has spaces of its own or its
 *  language has none */
export const withoutMarks = (input: string, inWords: boolean, read: (phrase: string) => QuickResult): string => {
  const pieces = placeMarks(input).split(MARKED_WORDS);
  const isMarked = (i: number) => i % 2 === 1;
  const spaced = (piece: string) => piece.replaceAll(MARK, inWords ? MAYBE_SPACE : " ");
  const joined = (piece: string) => piece.replaceAll(MARK, "");
  const allApart = pieces.map((piece, i) => (isMarked(i) ? spaced(piece) : piece));
  if (pieces.length === 1) return allApart.join("");
  const apart = read(allApart.join(""));

  /** true: one word, false: two; null: the title has it, and it changes nothing else */
  const isOneWord = (piece: string, i: number): boolean | null => {
    const whole = read([...allApart.slice(0, i), joined(piece), ...allApart.slice(i + 1)].join(""));
    const [left, leftApart, word] = [lettersOf(whole), lettersOf(apart), joined(piece).normalize("NFC").toLowerCase()];
    if (left === leftApart && whole.start.getTime() === apart.start.getTime()) return null;
    // «tomor\u200brow»: whole, the word is known and gone from the title
    return !left.includes(word) && left.length <= leftApart.length;
  };
  const found = pieces.map((piece, i) => (isMarked(i) ? isOneWord(piece, i) : null));
  // the marks of one phrase come from one page: once they stand for spaces, they do in its title
  const inTitle = inWords && !found.includes(false);
  return pieces.map((piece, i) => (isMarked(i) && (found[i] ?? inTitle) ? joined(piece) : allApart[i])).join("");
};
