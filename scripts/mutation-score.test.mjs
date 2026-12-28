import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { mutationScore } from "./mutation-score.mjs";
import { SHARDS } from "./stryker-shard.mjs";

const mutants = (...statuses) => ({ mutants: statuses.map((status) => ({ status })) });
const report = (...statuses) => ({ files: { "src/a.ts": mutants(...statuses) } });
const own = (shard, ...statuses) => ({ files: { [SHARDS[shard][0]]: mutants(...statuses) } });
const others = (from) => SHARDS.slice(from).map((_, i) => own(from + i));

const run = (reportsByFolder, withBadge = false) => {
  const folder = mkdtempSync(join(tmpdir(), "mutation-score-"));
  for (const [name, shardReport] of reportsByFolder) {
    mkdirSync(join(folder, name));
    writeFileSync(join(folder, name, "mutation.json"), JSON.stringify(shardReport));
  }
  const script = fileURLToPath(new URL("./mutation-score.mjs", import.meta.url));
  const file = join(folder, "badge.json");
  const { status, stdout, stderr } = spawnSync(process.execPath, [script, folder, ...(withBadge ? [file] : [])], { encoding: "utf8" });
  const badge = withBadge ? JSON.parse(readFileSync(file, "utf8")) : null;
  rmSync(folder, { recursive: true });
  return { status, stdout, stderr, badge };
};

const check = (...reports) => run(reports.map((shardReport, shard) => [`stryker-report-${shard}-of-${SHARDS.length}`, shardReport]));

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

  it("passes the reports of all shards together at the break threshold of stryker.config.json", () => {
    const score87 = own(0, ...Array(87).fill("Killed"), ...Array(13).fill("Survived"));

    expect(check(score87, ...others(1)).status).toBe(0);
  });

  it("fails under the break threshold", () => {
    expect(check(own(0, "Killed", "Killed"), own(1, "Killed"), own(2, "Survived"), ...others(3)).status).toBe(1);
  });

  it("reads the fewer reports of a pull request as well, each with the files of several batches", () => {
    const reports = [0, 1, 2].map((shard) => [`stryker-report-${shard}-of-3`, { files: { ...own(shard, "Killed").files, ...own(shard + 3, "Survived").files } }]);

    expect(run(reports).stdout).toContain("Overall mutation score 50.00");
  });

  it("writes the badge of the score, of a score under the threshold too", () => {
    const reports = [own(0, "Killed", "Survived"), ...others(1)].map((shardReport, shard) => [`stryker-report-${shard}-of-${SHARDS.length}`, shardReport]);

    const { status, badge } = run(reports, true);

    expect(status).toBe(1);
    expect(badge).toMatchObject({ label: "mutation score", message: "50.0%" });
  });

  it("fails without a report of every shard", () => {
    expect(check(own(0, "Killed"), ...others(1).slice(0, -1)).status).toBe(1);
  });

  it("does not take a mutation.json outside a shard folder for a shard report", () => {
    const shardReports = others(0).slice(0, -1).map((shardReport, shard) => [`stryker-report-${shard}-of-${SHARDS.length}`, shardReport]);

    const { status, stderr } = run([...shardReports, ["mutation", own(SHARDS.length - 1, "Killed")]]);

    expect(status).toBe(1);
    expect(stderr).toContain(`Expected ${SHARDS.length} Stryker reports`);
  });

  it("fails when no report holds a file of its own shard", () => {
    expect(check(own(1, "Killed"), own(0, "Killed"), ...others(2)).status).toBe(1);
  });

  it("counts a file only from the report of the shard that owns it, not the stale copies in the other reports", () => {
    const staleCopy = own(1, "Survived", "Survived").files;
    const withStaleCopy = (shard) => ({ files: { ...own(shard, "Killed").files, ...staleCopy } });

    const { status, stdout } = check(withStaleCopy(0), own(1, "Killed"), withStaleCopy(2), ...others(3));

    expect(stdout).toContain("Overall mutation score 100.00");
    expect(status).toBe(0);
  });
});
