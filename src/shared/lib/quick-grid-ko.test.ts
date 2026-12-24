// Korean quick add on phrases built from parts (quick-grid-ko.test-utils.ts), with spaces and without
import { expect, it } from "vitest";
import { parseQuick } from "./quick";
import { GRID_NOW, koreanSample, type KoreanPhrase } from "./quick-grid-ko.test-utils";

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

it("Korean phrases are read as their parts say", () => {
  const { total, mistakes } = mistakesIn(koreanSample(3000, 20261224));
  expect(mistakes.slice(0, 20), `${mistakes.length} of ${total}`).toEqual([]);
}, 30_000);
