// Korean quick add on phrases built from parts (quick-grid-ko.test-utils.ts), with spaces and without.
// A sample here. All of them, over five million, in four parts at once, about ten minutes: this file alone with
// VITE_KOREAN_PHRASES=0/4, 1/4, 2/4 and 3/4 in the environment.
import { expect, it } from "vitest";
import { parseQuick } from "./quick";
import { GRID_NOW, koreanPhrases, koreanSample, type KoreanPhrase } from "./quick-grid-ko.test-utils";

const told = ({ title, start, end, allDay }: Pick<KoreanPhrase, "title" | "start" | "end" | "allDay">): string =>
  `${title} | ${start.toString().slice(0, 21)} | ${end.toString().slice(0, 21)}${allDay ? " | all day" : ""}`;

const mistakesIn = (phrases: Iterable<KoreanPhrase>): { total: number; mistakes: string[] } => {
  const mistakes: string[] = [];
  let total = 0;
  for (const asked of phrases) {
    total++;
    const [is, should] = [told(parseQuick(asked.phrase, GRID_NOW, [], "ko")), told(asked)];
    if (is !== should) mistakes.push(`${asked.phrase}: ${is}, not ${should}`);
  }
  return { total, mistakes };
};

const part = /^(\d+)\/(\d+)$/.exec(String(import.meta.env.VITE_KOREAN_PHRASES));

it("Korean phrases are read as their parts say", () => {
  const phrases = part ? koreanPhrases({ shard: Number(part[1]), shards: Number(part[2]) }) : koreanSample(3000, 20261224);
  const { total, mistakes } = mistakesIn(phrases);
  expect(mistakes.slice(0, 20), `${mistakes.length} of ${total}`).toEqual([]);
}, part ? 3_600_000 : 30_000);
