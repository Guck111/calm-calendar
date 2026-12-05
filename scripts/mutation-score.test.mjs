import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mutationScore } from "./mutation-score.mjs";

const report = (...statuses) => ({ files: { "src/a.ts": { mutants: statuses.map((status) => ({ status })) } } });

const check = (...reports) => {
  const folder = mkdtempSync(join(tmpdir(), "mutation-score-"));
  reports.forEach((shardReport, shard) => {
    mkdirSync(join(folder, `stryker-report-${shard}`));
    writeFileSync(join(folder, `stryker-report-${shard}`, "mutation.json"), JSON.stringify(shardReport));
  });
  const { status } = spawnSync(process.execPath, [fileURLToPath(new URL("./mutation-score.mjs", import.meta.url)), folder]);
  rmSync(folder, { recursive: true });
  return status;
};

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

  it("passes the reports of all four shards together at the break threshold of stryker.config.json", () => {
    const score87 = report(...Array(87).fill("Killed"), ...Array(13).fill("Survived"));

    expect(check(score87, report(), report(), report())).toBe(0);
  });

  it("fails under the break threshold", () => {
    const caught = report("Killed", "Killed");

    expect(check(caught, caught, caught, report("Survived"))).toBe(1);
  });

  it("fails without a report of every shard", () => {
    const caught = report("Killed");

    expect(check(caught, caught, caught)).toBe(1);
  });
});
