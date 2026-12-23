import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { changedLines, mutantsInDiff } from "./mutants-in-diff.mjs";
import { SHARDS, shardOf } from "./stryker-shard.mjs";

const DIFF = `diff --git a/src/a.ts b/src/a.ts
index 1..2 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -3 +3 @@ export const a = 1;
-old
+new
@@ -10,2 +9,0 @@
-gone
-gone
@@ -20,0 +20,3 @@ function f() {
+one
+two
+three
diff --git a/src/b.ts b/src/b.ts
new file mode 100644
--- /dev/null
+++ b/src/b.ts
@@ -0,0 +1,2 @@
+first
+second
diff --git a/src/c.ts b/src/c.ts
deleted file mode 100644
--- a/src/c.ts
+++ /dev/null
@@ -1,2 +0,0 @@
-x
-y
`;

const mutant = (status, start, end = start) => ({
  status,
  mutatorName: "ConditionalExpression",
  replacement: "true",
  location: { start: { line: start, column: 1 }, end: { line: end, column: 9 } },
});

const report = (file, ...mutants) => ({ files: { [file]: { source: "code();\n".repeat(20), mutants } } });

describe("changed lines", () => {
  it("takes the added and changed lines of each file from a diff without context", () => {
    expect(changedLines(DIFF)).toEqual(
      new Map([
        ["src/a.ts", new Set([3, 20, 21, 22])],
        ["src/b.ts", new Set([1, 2])],
      ]),
    );
  });

  it("keeps a file name with a space and drops the hunks of a file name it cannot read", () => {
    const diff = `diff --git a/src/sp ace.ts b/src/sp ace.ts
--- a/src/sp ace.ts
+++ b/src/sp ace.ts\t
@@ -1 +1 @@
+x
diff --git "a/src/\\321\\217.ts" "b/src/\\321\\217.ts"
--- "a/src/\\321\\217.ts"
+++ "b/src/\\321\\217.ts"
@@ -50 +50 @@
+y
`;

    expect(changedLines(diff)).toEqual(new Map([["src/sp ace.ts", new Set([1])]]));
  });

  it("reads a diff with Windows line ends the same way", () => {
    expect(changedLines(DIFF.replaceAll("\n", "\r\n"))).toEqual(changedLines(DIFF));
  });
});

describe("mutants in the diff", () => {
  const changed = new Map([["src/a.ts", new Set([3, 20])]]);

  it("finds survived and uncovered mutants that touch a changed line", () => {
    const reports = [report("src/a.ts", mutant("Survived", 3), mutant("NoCoverage", 18, 20), mutant("Survived", 4))];

    expect(mutantsInDiff(reports, changed)).toEqual([
      { file: "src/a.ts", line: 3, mutatorName: "ConditionalExpression", replacement: "true" },
      { file: "src/a.ts", line: 18, mutatorName: "ConditionalExpression", replacement: "true" },
    ]);
  });

  it("lets caught, ignored and invalid mutants through", () => {
    const statuses = ["Killed", "Timeout", "Ignored", "CompileError", "RuntimeError"];
    const reports = [report("src/a.ts", ...statuses.map((status) => mutant(status, 3)))];

    expect(mutantsInDiff(reports, changed)).toEqual([]);
  });

  it("leaves out files the pull request did not change", () => {
    expect(mutantsInDiff([report("src/other.ts", mutant("Survived", 3))], changed)).toEqual([]);
  });
});

describe("mutants in the diff, run as the ts check runs it", () => {
  const OWNER_OF_DIFF_FILES = shardOf("src/b.ts");
  const OTHERS = SHARDS.keys().filter((shard) => shard !== OWNER_OF_DIFF_FILES).take(3);

  const check = (reportsByShard) => {
    const folder = mkdtempSync(join(tmpdir(), "mutants-in-diff-"));
    for (const [shard, shardReport] of Object.entries(reportsByShard)) {
      mkdirSync(join(folder, `stryker-report-${shard}-of-${SHARDS.length}`));
      writeFileSync(join(folder, `stryker-report-${shard}-of-${SHARDS.length}`, "mutation.json"), JSON.stringify(shardReport));
    }
    writeFileSync(join(folder, "pr.diff"), DIFF);
    const script = fileURLToPath(new URL("./mutants-in-diff.mjs", import.meta.url));
    const { status, stdout } = spawnSync(process.execPath, [script, folder, join(folder, "pr.diff")], { encoding: "utf8" });
    rmSync(folder, { recursive: true });
    return { status, stdout };
  };

  it("fails and names a surviving mutant on a changed line", () => {
    const { status, stdout } = check({ [OWNER_OF_DIFF_FILES]: report("src/b.ts", mutant("Survived", 2)) });

    expect(status).toBe(1);
    expect(stdout).toContain("src/b.ts:2 ConditionalExpression: true");
  });

  it("passes when every mutant on a changed line is caught", () => {
    const owned = report("src/b.ts", mutant("Killed", 2), mutant("Survived", 5));

    expect(check({ [OWNER_OF_DIFF_FILES]: owned }).status).toBe(0);
  });

  it("names a mutant only from the report of the shard that owns its file, not the stale copies in the other reports", () => {
    const staleCopy = report("src/b.ts", mutant("Survived", 1), mutant("Survived", 2));
    const owned = report("src/b.ts", mutant("Survived", 1), mutant("Killed", 2));

    const { status, stdout } = check({ ...Object.fromEntries(OTHERS.map((shard) => [shard, staleCopy])), [OWNER_OF_DIFF_FILES]: owned });

    expect(status).toBe(1);
    expect(stdout.split(/\r?\n/)).toEqual([
      "src/b.ts:1 ConditionalExpression: true",
      "1 mutant(s) in the changed lines survived or have no test",
      "",
    ]);
  });
});
