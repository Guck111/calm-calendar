import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { forgetStaleResults } from "./forget-stale-results.mjs";

const mutant = (status, isStatic, line = 1) => ({
  status,
  static: isStatic,
  mutatorName: "MethodExpression",
  replacement: "statusRead",
  location: { start: { line, column: 1 }, end: { line, column: 9 } },
});

const report = (files) => ({
  schemaVersion: "2",
  thresholds: { high: 80, low: 60 },
  files: Object.fromEntries(Object.entries(files).map(([file, mutants]) => [file, { language: "typescript", source: "x", mutants }])),
  testFiles: { "src/a.test.ts": { tests: [{ id: "0", name: "a" }] } },
});

describe("forgetting results a new test may have changed", () => {
  it("drops the static survivors of a changed file, so Stryker tests them again", () => {
    const kept = [mutant("Killed", true, 2), mutant("Timeout", true, 3), mutant("Survived", false, 4)];
    const old = report({ "src/a.ts": [mutant("Survived", true, 1), ...kept] });

    expect(forgetStaleResults(old, ["src/a.ts"])).toEqual(report({ "src/a.ts": kept }));
  });

  it("drops the uncovered mutants of a changed file: a new test may cover them only while its module loads", () => {
    const old = report({ "src/a.ts": [mutant("NoCoverage", false, 1), mutant("NoCoverage", true, 2), mutant("Killed", false, 3)] });

    expect(forgetStaleResults(old, ["src/a.ts"])).toEqual(report({ "src/a.ts": [mutant("Killed", false, 3)] }));
  });

  it("keeps the results of files the change did not touch", () => {
    const old = report({ "src/a.ts": [mutant("Survived", true), mutant("NoCoverage", false)], "src/b.ts": [mutant("Survived", true)] });

    expect(forgetStaleResults(old, ["src/b.ts"])).toEqual(
      report({ "src/a.ts": [mutant("Survived", true), mutant("NoCoverage", false)], "src/b.ts": [] }),
    );
  });
});

describe("forgetting results a new test may have changed, run as a ts shard runs it", () => {
  const DIFF = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3 @@
-old
+new
`;

  const run = (incremental) => {
    const folder = mkdtempSync(join(tmpdir(), "forget-stale-results-"));
    const file = join(folder, "stryker-incremental.json");
    if (incremental) writeFileSync(file, JSON.stringify(incremental));
    writeFileSync(join(folder, "pr.diff"), DIFF);
    const script = fileURLToPath(new URL("./forget-stale-results.mjs", import.meta.url));
    const { status, stdout } = spawnSync(process.execPath, [script, file, join(folder, "pr.diff")], { encoding: "utf8" });
    const written = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
    rmSync(folder, { recursive: true });
    return { status, stdout, written };
  };

  it("rewrites the incremental file without the results of the files in the diff that a new test may have changed", () => {
    const { status, stdout, written } = run(
      report({ "src/a.ts": [mutant("Survived", true), mutant("NoCoverage", false), mutant("Killed", true)] }),
    );

    expect(status).toBe(0);
    expect(written).toEqual(report({ "src/a.ts": [mutant("Killed", true)] }));
    expect(stdout.trim()).toBe("2 mutant(s) of the changed files that survived statically or have no test will be tested again");
  });

  it("does nothing when the shard has no incremental file yet", () => {
    const { status, written } = run(undefined);

    expect(status).toBe(0);
    expect(written).toBeUndefined();
  });
});
