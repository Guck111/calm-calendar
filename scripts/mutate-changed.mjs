import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix } from "node:path";
import { parseArgs } from "node:util";
import { Stryker } from "@stryker-mutator/core";
import { readAllowed } from "./allowed-mutants.mjs";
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
async function survivors({ changed, files, nearest, allowed, runStryker }) {
  const folder = mkdtempSync(join(tmpdir(), "mutate-changed-"));
  const incrementalFile = join(folder, "results.json");
  const run = async (options) => {
    await runStryker({ mutate: files, incremental: true, incrementalFile, ...options });
    const report = JSON.parse(readFileSync(incrementalFile, "utf8"));
    return { report, alive: mutantsInDiff([report], changed, allowed) };
  };
  try {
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

/** The exit code: 1 when a mutant of the changed lines survived */
export async function testChangedLines(args, root = ".", runStryker = (options) => new Stryker(options).runMutationTest()) {
  const { values } = parseArgs({ args, options: { concurrency: { type: "string", default: "3" }, since: { type: "string", default: "origin/main" } } });
  const { mutate, thresholds } = JSON.parse(readFileSync(join(root, "stryker.config.json"), "utf8"));
  const changed = changedSince(values.since, root);
  const files = [...changed].filter(([file, { size }]) => size > 0 && isMutated(file, mutate)).map(([file]) => file);
  if (files.length === 0) {
    console.log(`No changed lines to test since ${values.since}`);
    return 0;
  }
  keepOnly(changed);
  const options = {
    concurrency: Number(values.concurrency),
    plugins: ["@stryker-mutator/*", "./scripts/changed-lines-only.mjs"],
    ignorers: ["changed-lines-only"],
    reporters: ["progress"],
    thresholds: { ...thresholds, break: null },
    cleanTempDir: "always",
  };
  const alive = await survivors({ changed, files, nearest: nearestTests(files, root), allowed: readAllowed(root), runStryker: (extra) => runStryker({ ...options, ...extra }) });
  for (const mutant of alive) console.log(describeMutant(mutant));
  console.log(`${alive.length} mutant(s) in the changed lines survived or have no test`);
  return alive.length > 0 ? 1 : 0;
}

if (process.argv[1]?.endsWith("mutate-changed.mjs")) process.exitCode = await testChangedLines(process.argv.slice(2));
