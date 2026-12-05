import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { changedLines } from "./mutants-in-diff.mjs";

const mayBeKilledByNewTest = (mutant) => mutant.status === "NoCoverage" || (mutant.static && mutant.status === "Survived");

export function forgetStaleResults(report, changedFiles) {
  const changed = new Set(changedFiles);
  const files = Object.entries(report.files).map(([file, result]) => [
    file,
    changed.has(file) ? { ...result, mutants: result.mutants.filter((mutant) => !mayBeKilledByNewTest(mutant)) } : result,
  ]);
  return { ...report, files: Object.fromEntries(files) };
}

if (process.argv[1]?.endsWith("forget-stale-results.mjs")) {
  const [incrementalFile, diffFile] = process.argv.slice(2);
  if (!existsSync(incrementalFile)) {
    console.log(`No ${incrementalFile}: every mutant is tested`);
  } else {
    const old = JSON.parse(readFileSync(incrementalFile, "utf8"));
    const report = forgetStaleResults(old, changedLines(readFileSync(diffFile, "utf8")).keys());
    const count = (r) => Object.values(r.files).reduce((sum, { mutants }) => sum + mutants.length, 0);
    writeFileSync(incrementalFile, JSON.stringify(report));
    console.log(`${count(old) - count(report)} mutant(s) of the changed files that survived statically or have no test will be tested again`);
  }
}
