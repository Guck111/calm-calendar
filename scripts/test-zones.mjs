// npm run test:zones: the tests of the change in UTC and in the zones of the `time-zones` job of CI.
// -- --since <commit> compares with another commit than origin/main.
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { parse } from "yaml";
import { changedFiles, repositoryFiles } from "./changed-since.mjs";
import { importsOf, moduleOf, zoneOptions } from "./mutate-changed.mjs";

const CI = new URL("../.github/workflows/ci.yml", import.meta.url);
const VITEST = fileURLToPath(new URL("../node_modules/vitest/vitest.mjs", import.meta.url));
const TEST = /\.test\.(tsx?|mjs)$/;
const CODE = /\.(tsx?|mjs|css)$/;

export const ZONES = ["UTC", ...parse(readFileSync(CI, "utf8")).jobs["time-zones"].strategy.matrix.tz];

export const vitest = (files, env, spawn = spawnSync) =>
  spawn(process.execPath, [VITEST, "run", "--reporter=dot", ...files], { env, stdio: "inherit", windowsHide: true }).status;

/** The files and all that import them, through any number of others. A removed file is still found by its importers */
function reaching(files, code, root) {
  const imports = code.map((file) => [file, importsOf(file, root)]);
  const reached = new Set(files);
  let found = files;
  while (found.length > 0) {
    const modules = new Set(found.map(moduleOf));
    found = imports.filter(([file, imported]) => !reached.has(file) && imported.some((one) => modules.has(one))).map(([file]) => file);
    for (const file of found) reached.add(file);
  }
  return reached;
}

/** The test files that changed and those a change reaches. The statistics service has a runner of its own */
function testsOfTheChange(since, root) {
  const code = repositoryFiles(root).filter((file) => CODE.test(file) && !file.startsWith("analytics/"));
  const reached = reaching(changedFiles(since, root), code, root);
  return code.filter((file) => TEST.test(file) && reached.has(file)).sort();
}

/** The exit code: 1 when the tests failed in a zone */
export async function testZones(args, root = ".", run = vitest) {
  const { values } = parseArgs({ args, options: { since: { type: "string", default: "origin/main" } } });
  const tests = testsOfTheChange(values.since, root);
  if (tests.length === 0) {
    console.log(`No tests of a change since ${values.since}`);
    return 0;
  }
  const failed = [];
  for (const zone of ZONES) {
    console.log(`\n${tests.length} test file(s) in ${zone}`);
    if (run(tests, { ...process.env, NODE_OPTIONS: zoneOptions(zone) }) !== 0) failed.push(zone);
  }
  console.log(failed.length > 0 ? `\nFailed in ${failed.join(", ")}` : `\nPassed in ${ZONES.join(", ")}`);
  return failed.length > 0 ? 1 : 0;
}

if (process.argv[1]?.endsWith("test-zones.mjs")) process.exitCode = await testZones(process.argv.slice(2));
