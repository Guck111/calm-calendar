import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, posix } from "node:path";
import { SHARDS, shardOf } from "./stryker-shard.mjs";

/** The four shards the workflow had before: the saved results of a file are those of the shard that owned it */
const OLD_SHARDS = [
  ["src/ui/**", "src/shared/lib/quick-@(ar|es|pt|hi).ts"],
  ["src/model/**", "src/shared/lib/ics.ts"],
  ["src/shared/lib/!(quick-*|ics.ts)", "src/shared/lib/quick-@(bn|fr).ts", "src/shared/telemetry/**", "src/widget/**", "src/app/**"],
  [
    "src/shared/lib/quick-!(ar|es|pt|hi|bn|fr).ts",
    "src/shared/api/**",
    "src/shared/i18n/**",
    "src/alert/**",
    "src/agenda/**",
    "src/quick/**",
    "src/settings/**",
    "src/*",
  ],
];
const ownedBy = (file, shard) => OLD_SHARDS[shard].some((glob) => posix.matchesGlob(file, glob));

export function seeds(oldReports) {
  const seeded = SHARDS.map(() => ({ schemaVersion: "2", thresholds: { high: 80, low: 60 }, files: {}, testFiles: {} }));
  for (const [oldShard, report] of oldReports.entries()) {
    if (!report) continue;
    // each old shard numbered its tests from zero
    const renamed = (ids = []) => ids.map((id) => `${oldShard}-${id}`);
    const needed = SHARDS.map(() => new Set());
    for (const [file, result] of Object.entries(report.files)) {
      if (!ownedBy(file, oldShard)) continue;
      const shard = shardOf(file);
      const mutants = result.mutants.map((mutant) => ({ ...mutant, killedBy: renamed(mutant.killedBy), coveredBy: renamed(mutant.coveredBy) }));
      seeded[shard].files[file] = { ...result, mutants };
      for (const id of mutants.flatMap(({ killedBy, coveredBy }) => [...killedBy, ...coveredBy])) needed[shard].add(id);
    }
    for (const [file, testFile] of Object.entries(report.testFiles)) {
      for (const [shard, ids] of needed.entries()) {
        const tests = testFile.tests.map((test) => ({ ...test, id: `${oldShard}-${test.id}` })).filter(({ id }) => ids.has(id));
        if (tests.length === 0) continue;
        const known = seeded[shard].testFiles[file];
        // Stryker compares a test with one saved version of its file: without its test a mutant is tested again
        if (known && known.source !== testFile.source) continue;
        seeded[shard].testFiles[file] = { ...testFile, tests: [...(known?.tests ?? []), ...tests] };
      }
    }
  }
  return seeded;
}

if (process.argv[1]?.endsWith("seed-shards.mjs")) {
  const [from, to] = process.argv.slice(2);
  const old = OLD_SHARDS.map((_, shard) => {
    const file = join(from, `stryker-incremental-${shard}.json`);
    return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
  });
  mkdirSync(to, { recursive: true });
  for (const [shard, seed] of seeds(old).entries()) {
    const count = Object.values(seed.files).reduce((sum, { mutants }) => sum + mutants.length, 0);
    console.log(`Shard ${shard}: ${count} mutant result(s)`);
    if (count > 0) writeFileSync(join(to, `stryker-results-${shard}.json`), JSON.stringify(seed));
  }
}
