import { describe, expect, it } from "vitest";
import { balance, measuredMinutes, problemOf } from "./balance-shards.mjs";
import { SHARDS } from "./stryker-shard.mjs";

const timed = (...durations) => ({ mutants: durations.map((duration) => ({ duration })) });

describe("balancing the Stryker shards by the measured time", () => {
  it("counts the tests of a file's mutants and the start of each of them, spread over the four processes of a runner", () => {
    const minutes = measuredMinutes([{ files: { "src/a.ts": timed(120_000, 115_400), "src/b.ts": timed(undefined) } }]);

    expect(minutes.get("src/a.ts")).toBeCloseTo(1);
    expect(minutes.get("src/b.ts")).toBeLessThan(0.02);
  });

  it("refuses the reports of an incomplete or an incremental run, whose times would spoil the balance", () => {
    const full = Array.from({ length: SHARDS.length }, () => ({ files: { "src/a.ts": timed(10, 20, undefined) } }));

    expect(problemOf(full)).toBeUndefined();
    expect(problemOf(full.slice(1))).toContain(`${SHARDS.length - 1} of ${SHARDS.length}`);
    expect(problemOf(full.map(() => ({ files: { "src/a.ts": timed(10, undefined, undefined) } })))).toContain("incremental");
  });

  it("puts the longest file first and each next one into the shard with the least minutes", () => {
    const minutes = new Map([["src/small.ts", 1], ["src/huge.ts", 50], ["src/middle.ts", 30], ["src/large.ts", 40]]);

    expect(balance(minutes, 3)).toEqual([["src/huge.ts"], ["src/large.ts"], ["src/middle.ts", "src/small.ts"]]);
  });
});
