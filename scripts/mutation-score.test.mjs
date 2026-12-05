import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mutationScore } from "./mutation-score.mjs";

const mutants = (...statuses) => ({ mutants: statuses.map((status) => ({ status })) });
const report = (...statuses) => ({ files: { "src/a.ts": mutants(...statuses) } });
const FILE_OF_SHARD = ["src/ui/a.ts", "src/model/a.ts", "src/widget/a.ts", "src/shared/api/a.ts"];
const own = (shard, ...statuses) => ({ files: { [FILE_OF_SHARD[shard]]: mutants(...statuses) } });

const run = (reportsByFolder) => {
  const folder = mkdtempSync(join(tmpdir(), "mutation-score-"));
  for (const [name, shardReport] of reportsByFolder) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, "mutation.json"), JSON.stringify(shardReport));
  }
  const script = fileURLToPath(new URL("./mutation-score.mjs", import.meta.url));
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, folder], { encoding: "utf8" });
  rmSync(folder, { recursive: true });
  return { status, stdout, stderr };
};

const check = (...reports) => run(reports.map((shardReport, shard) => [`stryker-report-${shard}`, shardReport]));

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
    const score87 = own(0, ...Array(87).fill("Killed"), ...Array(13).fill("Survived"));

    expect(check(score87, own(1), own(2), own(3)).status).toBe(0);
  });

  it("fails under the break threshold", () => {
    expect(check(own(0, "Killed", "Killed"), own(1, "Killed"), own(2), own(3, "Survived")).status).toBe(1);
  });

  it("fails without a report of every shard", () => {
    expect(check(own(0, "Killed"), own(1, "Killed"), own(2, "Killed")).status).toBe(1);
  });

  it("does not take a mutation.json outside a shard folder for a shard report", () => {
    const shardReports = [own(0, "Killed"), own(1, "Killed"), own(2, "Killed")].map((shardReport, shard) => [
      `stryker-report-${shard}`,
      shardReport,
    ]);

    const { status, stderr } = run([...shardReports, ["mutation", own(3, "Killed")]]);

    expect(status).toBe(1);
    expect(stderr).toContain("Expected 4 Stryker reports");
  });

  it("fails when no report holds a file of its own shard", () => {
    expect(check(own(1, "Killed"), own(0, "Killed"), own(3, "Killed"), own(2, "Killed")).status).toBe(1);
  });

  it("counts a file only from the report of the shard that owns it, not the stale copies in the other reports", () => {
    const staleCopy = own(1, "Survived", "Survived").files;
    const withStaleCopy = (shard) => ({ files: { ...own(shard, "Killed").files, ...staleCopy } });

    const { status, stdout } = check(withStaleCopy(0), own(1, "Killed"), withStaleCopy(2), withStaleCopy(3));

    expect(stdout).toContain("Overall mutation score 100.00");
    expect(status).toBe(0);
  });
});
