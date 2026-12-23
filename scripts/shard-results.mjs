import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { finishedShards, readReports } from "./mutation-score.mjs";
import { isInShard } from "./stryker-shard.mjs";

const EMPTY = { schemaVersion: "2", thresholds: { high: 80, low: 60 } };

const testsOf = (files) => new Set(Object.values(files).flatMap(({ mutants }) => mutants.flatMap(({ killedBy = [], coveredBy = [] }) => [...killedBy, ...coveredBy])));

/** The results of the files that `wanted` picks, with the tests they need, as a report Stryker can start from */
export function only(report, wanted) {
  const files = Object.fromEntries(Object.entries(report.files).filter(([file]) => wanted(file)));
  const needed = testsOf(files);
  const testFiles = Object.entries(report.testFiles)
    .map(([file, testFile]) => [file, { ...testFile, tests: testFile.tests.filter(({ id }) => needed.has(id)) }])
    .filter(([, { tests }]) => tests.length > 0);
  return { ...EMPTY, files, testFiles: Object.fromEntries(testFiles) };
}

/** One report of several, none of which has a file of another */
export function merged(reports) {
  const all = { ...EMPTY, files: {}, testFiles: {} };
  for (const [index, report] of reports.entries()) {
    // every report numbers its tests from zero
    const renamed = (ids = []) => ids.map((id) => `${index}-${id}`);
    const { files, testFiles } = only(report, () => true);
    for (const [file, result] of Object.entries(files)) {
      const mutants = result.mutants.map((mutant) => ({ ...mutant, killedBy: renamed(mutant.killedBy), coveredBy: renamed(mutant.coveredBy) }));
      all.files[file] = { ...result, mutants };
    }
    for (const [file, testFile] of Object.entries(testFiles)) {
      const known = all.testFiles[file];
      // Stryker compares a test with one saved version of its file: without its test a mutant is tested again
      if (known && known.source !== testFile.source) continue;
      const tests = testFile.tests.map((test) => ({ ...test, id: `${index}-${test.id}` }));
      all.testFiles[file] = { ...testFile, tests: [...(known?.tests ?? []), ...tests] };
    }
  }
  return all;
}

/** A shard that failed or was cancelled leaves no report: its files keep the results the run started from */
export function resultsOfRun(folder, previous) {
  const finished = finishedShards(folder);
  if (!previous && finished.length !== finished[0]?.[1]) return undefined;
  const kept = previous ? [only(previous, (file) => !finished.some(([shard, count]) => isInShard(file, shard, count)))] : [];
  return merged([...readReports(folder), ...kept]);
}

const read = (file) => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined);

if (process.argv[1]?.endsWith("shard-results.mjs")) {
  const [command, start, to, reports] = process.argv.slice(2);
  const previous = read(start);
  if (!previous) console.log(`No ${start}: this run starts from nothing`);
  if (command === "join") {
    const results = resultsOfRun(reports, previous);
    if (results) writeFileSync(to, JSON.stringify(results));
  } else if (previous) {
    const [shard, count] = [process.env.STRYKER_SHARD, process.env.STRYKER_SHARDS].map(Number);
    writeFileSync(to, JSON.stringify(only(previous, (file) => isInShard(file, shard, count))));
  }
}
