// A long text pasted into the quick add field must not freeze it, in any language. The time of a computer says little, so the
// text is compared with itself in 20 parts: they take as long as the whole, and work that grows with the square of the length
// takes the whole up to 20 times longer. Work equally slow for every letter is not seen here.
import { expect, it } from "vitest";
import type { Lang } from "@/shared/i18n";
import { parseQuick } from "./quick";

const now = new Date(2026, 10, 4, 18, 0);
const MARK = "\u200b";
const PARTS = 20;

const timeOf = (texts: string[], lang: Lang) => {
  const started = performance.now();
  for (const text of texts) parseQuick(text, now, [], lang);
  return performance.now() - started;
};

it.each<[Lang, string, string]>([
  ["en", "tomorrow", "dinner at 7pm"],
  ["ru", "завтра", "ужин в 7 вечера"],
  ["uk", "завтра", "вечеря о 7 вечора"],
  ["be", "заўтра", "вячэра а 7 вечара"],
  ["es", "mañana", "cena a las 9 hs"],
  ["fr", "demain", "dîner à 19h"],
  ["pt", "amanhã", "jantar às 9hs"],
  ["de", "morgen", "Essen um 7 abends"],
  ["ar", "غدا", "عشاء الساعة 7 مساء"],
  ["hi", "कल", "शाम 7 बजे मीटिंग"],
  ["bn", "কাল", "সন্ধ্যা 7টায় মিটিং"],
  ["ja", "明日", "午後7時 会議"],
  ["zh", "明天", "晚上7点 开会"],
  ["ko", "내일", "오후 7시 회의"],
])("quick add in %s reads a long text quickly", (lang, day, plan) => {
  const pieces: [string, number][] = [
    [`${day} `, 2000],
    [`${plan} `, 1000],
    [day, 4000],
    [`${plan} `.replaceAll(" ", MARK), 1000],
    [`${day[0]}${MARK}${day.slice(1)} `, 2000],
  ];
  const whole = pieces.map(([piece, times]) => piece.repeat(times));
  const inParts = pieces.flatMap(([piece, times]) => Array<string>(PARTS).fill(piece.repeat(times / PARTS)));
  let timesLonger = Infinity;
  // the computer may stop for a moment in the middle of one measure, not of three in a row
  for (let tries = 0; tries < 3 && timesLonger >= 4; tries++) timesLonger = timeOf(whole, lang) / timeOf(inParts, lang);
  expect(timesLonger).toBeLessThan(4);
});
