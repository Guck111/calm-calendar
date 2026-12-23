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

const IMPORTED = /\bimport(?!\s+type\b)[^"';]*["']((?:\.|@\/)[^"']+)["']/g;

/** The tests that import one of the files themselves */
export function nearestTests(files, root = ".") {
  const modules = new Set(files.map((file) => file.replace(/\.tsx?$/, "")));
  return sourceFiles(root).filter((file) => {
    if (!/\.test\.tsx?$/.test(file)) return false;
    const imports = readFileSync(join(root, file), "utf8").matchAll(IMPORTED);
    return [...imports].some(([, path]) => modules.has(path.startsWith("@/") ? `src/${path.slice(2)}` : posix.join(posix.dirname(file), path)));
  });
}

const UTC = "--import=data:text/javascript,process.env.TZ=%22UTC%22";

/** CI tests in UTC: a mutant caught only in the time zone of this computer would live there. Set from inside each
 *  process, as Node on Windows ignores TZ from outside */
async function inUtc(work) {
  const before = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `${before ?? ""} ${UTC}`;
  try {
    return await work();
  } finally {
    if (before === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = before;
  }
}

/** Tests the mutants of the changed lines and returns those that lived */
async function survivors({ changed, files, nearest, allowed, runStryker }) {
  const folder = mkdtempSync(join(tmpdir(), "mutate-changed-"));
  const incrementalFile = join(folder, "results.json");
  const run = async (options) => {
    await inUtc(() => runStryker({ mutate: files, incremental: true, incrementalFile, ...options }));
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
