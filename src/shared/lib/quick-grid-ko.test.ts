// Korean quick add on phrases built from parts (quick-grid-ko.test-utils.ts), with spaces and without: a sample.
// `npm run test:quick` reads many more of them.
import { expect, it } from "vitest";
import { parseQuick } from "./quick";
import { mistakeIn } from "./quick-grid.test-utils";
import { koreanSample } from "./quick-grid-ko.test-utils";

it("Korean phrases are read as their parts say", () => {
  const mistakes = [...koreanSample(3000, 20261224)].map((asked) => mistakeIn(parseQuick, asked)).filter((mistake) => mistake !== null);
  expect(mistakes.slice(0, 20), `${mistakes.length} mistakes`).toEqual([]);
}, 30_000);
