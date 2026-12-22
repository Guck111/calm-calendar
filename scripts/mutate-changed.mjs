import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parseArgs } from "node:util";
import { Stryker } from "@stryker-mutator/core";
import { keepOnly } from "./changed-lines-only.mjs";
import { changedSince } from "./changed-since.mjs";
import { forgetStaleResults } from "./forget-stale-results.mjs";
import { describeMutant, mutantsInDiff } from "./mutants-in-diff.mjs";
import { isMutated, sourceFiles } from "./stryker-shard.mjs";

const IMPORTED = /\bimport(?!\s+type\b)[^"';]*["'](\.[^"']+)["']/g;

/** The tests that import one of the files themselves */
export function nearestTests(files, root = ".") {
  const modules = new Set(files.map((file) => file.replace(/\.tsx?$/, "")));
  return sourceFiles(root).filter((file) => {
    if (!/\.test\.tsx?$/.test(file)) return false;
    const imports = readFileSync(join(root, file), "utf8").matchAll(IMPORTED);
    return [...imports].some(([, path]) => modules.has(posix.join(posix.dirname(file), path)));
  });
}

/** Tests the mutants of the changed lines and returns those that lived */
async function survivors(changed, files, options) {
  const folder = mkdtempSync(join(tmpdir(), "mutate-changed-"));
  const incrementalFile = join(folder, "results.json");
  keepOnly(changed);
  const run = async (extra) => {
    await new Stryker({ ...options, mutate: files, incremental: true, incrementalFile, ...extra }).runMutationTest();
    const report = JSON.parse(readFileSync(incrementalFile, "utf8"));
    return { report, alive: mutantsInDiff([report], changed) };
  };
  try {
    const nearest = nearestTests(files);
    if (nearest.length > 0) {
      const { report, alive } = await run({ testFiles: nearest });
      if (alive.length === 0) return alive;
      console.log(`${alive.length} mutant(s) survived the nearest tests: trying all the related ones`);
      writeFileSync(incrementalFile, JSON.stringify(forgetStaleResults(report, files)));
    }
    return (await run({})).alive;
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

if (process.argv[1]?.endsWith("mutate-changed.mjs")) {
  const { values } = parseArgs({ options: { concurrency: { type: "string", default: "3" }, since: { type: "string", default: "origin/main" } } });
  const { mutate, thresholds } = JSON.parse(readFileSync("stryker.config.json", "utf8"));
  const changed = changedSince(values.since);
  const files = [...changed].filter(([file, { size }]) => size > 0 && isMutated(file, mutate)).map(([file]) => file);
  if (files.length === 0) {
    console.log(`No changed lines to test since ${values.since}`);
  } else {
    const alive = await survivors(changed, files, {
      concurrency: Number(values.concurrency),
      plugins: ["@stryker-mutator/*", "./scripts/changed-lines-only.mjs"],
      ignorers: ["changed-lines-only"],
      reporters: ["progress"],
      thresholds: { ...thresholds, break: null },
      cleanTempDir: "always",
    });
    for (const mutant of alive) console.log(describeMutant(mutant));
    console.log(`${alive.length} mutant(s) in the changed lines survived or have no test`);
    if (alive.length > 0) process.exitCode = 1;
  }
}
