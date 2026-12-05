import { describe, expect, it } from "vitest";
import { mutationScore } from "./mutation-score.mjs";

const report = (...statuses) => ({ files: { "src/a.ts": { mutants: statuses.map((status) => ({ status })) } } });

describe("mutation score", () => {
  it("counts killed and timed out mutants as caught out of all valid mutants of every report", () => {
    const shard0 = report("Killed", "Killed", "Survived");
    const shard1 = report("Timeout", "NoCoverage", "Killed", "Killed");

    expect(mutationScore([shard0, shard1])).toBeCloseTo((5 / 7) * 100);
  });

  it("leaves out ignored, compile error and runtime error mutants", () => {
    expect(mutationScore([report("Killed", "Ignored", "CompileError", "RuntimeError", "Survived")])).toBe(50);
  });

  it("has no score without valid mutants", () => {
    expect(mutationScore([report("Ignored")])).toBeNaN();
  });
});
