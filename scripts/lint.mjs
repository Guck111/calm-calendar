// npm run lint: oxlint with the list of old violations (lint-old-violations.json). A violation that is not on the list
// fails, and so does one that is on the list and no longer in the code: the list only gets shorter.
// It counts equal messages of a file, not lines, so moving code within a file changes nothing.
// npm run lint -- --update takes the fixed ones off the list and follows code moved to another file.
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const FOLDERS = ["src", "e2e", "analytics/src", "scripts"];
const LIST = "scripts/lint-old-violations.json";
const NESTED_TERNARY = "eslint(no-nested-ternary)";
const NUMBERS_ONLY = "typescript(strict-boolean-expressions)";

/** The violations oxlint finds. The rule on conditions has no option for objects and mixed unions: only numbers count */
export function violations(diagnostics) {
  return diagnostics
    .filter(({ code, message }) => code !== NUMBERS_ONLY || message.includes("number"))
    .map(({ code = "oxlint", message, filename, labels }) => ({
      file: filename.replaceAll("\\", "/"),
      line: labels[0]?.span.line ?? 1,
      rule: code,
      message: message.split("\n")[0],
    }));
}

/** { file: { "rule: message": how many } } */
export function listOf(found) {
  const files = {};
  const sorted = found.map(({ file, rule, message }) => [file, `${rule}: ${message}`]).sort((a, b) => (a.join() < b.join() ? -1 : 1));
  for (const [file, what] of sorted) {
    files[file] ??= {};
    files[file][what] = (files[file][what] ?? 0) + 1;
  }
  return files;
}

/** fresh: more of them in the code than on the list; fixed: fewer */
export function compare(found, old) {
  const now = listOf(found);
  const differences = [...new Set([...Object.keys(now), ...Object.keys(old)])].flatMap((file) =>
    [...new Set([...Object.keys(now[file] ?? {}), ...Object.keys(old[file] ?? {})])].map((what) => ({
      file,
      what,
      listed: old[file]?.[what] ?? 0,
      lines: found.filter((v) => v.file === file && `${v.rule}: ${v.message}` === what).map((v) => v.line),
    })),
  );
  return {
    fresh: differences.filter(({ listed, lines }) => lines.length > listed),
    fixed: differences.filter(({ listed, lines }) => lines.length < listed),
  };
}

/** How much of each rule the list allows: a complex function weighs as much as its complexity */
function weights(files) {
  const total = {};
  for (const [what, count] of Object.values(files).flatMap(Object.entries)) {
    const rule = what.slice(0, what.indexOf(": "));
    total[rule] = (total[rule] ?? 0) + count * Number(what.match(/complexity of (\d+)/)?.[1] ?? 1);
  }
  return total;
}

/** The rules a new list would allow more of */
export function grown(files, old) {
  const before = weights(old);
  return Object.entries(weights(files)).flatMap(([rule, weight]) => (weight > (before[rule] ?? 0) ? [rule] : []));
}

/** Lines with an exception that does not say why: `// oxlint-disable-next-line <rule> -- <reason>` */
export function unexplained(text) {
  return text.split("\n").flatMap((row, i) => {
    const exception = row.match(/\/[/*]\s*(?:ox|es)lint-disable(.*)/);
    return exception && !/\s--\s+[^\s*]/.test(exception[1]) ? [i + 1] : [];
  });
}

function runOxlint(root) {
  const oxlint = join(createRequire(import.meta.url).resolve("oxlint/package.json"), "../bin/oxlint");
  const folders = FOLDERS.filter((folder) => existsSync(join(root, folder)));
  const { stdout, stderr } = spawnSync(process.execPath, [oxlint, "--format=json", ...folders], { cwd: root, encoding: "utf8", maxBuffer: 2 ** 28 });
  try {
    return JSON.parse(stdout).diagnostics;
  } catch {
    throw new Error(`oxlint gave no report:\n${stdout}${stderr}`);
  }
}

const codeFiles = (root) =>
  FOLDERS.filter((folder) => existsSync(join(root, folder))).flatMap((folder) =>
    readdirSync(join(root, folder), { recursive: true })
      .filter((file) => /\.(tsx?|mjs)$/.test(file))
      .map((file) => `${folder}/${file.replaceAll("\\", "/")}`),
  );

/** Checks the code in `root`; with `update` writes the list anew. Returns the problems, a line for each */
export function lint(root, { update = false } = {}) {
  const all = violations(runOxlint(root));
  const nested = all.filter(({ rule }) => rule === NESTED_TERNARY);
  const found = all.filter(({ rule }) => rule !== NESTED_TERNARY);
  const old = JSON.parse(readFileSync(join(root, LIST), "utf8"));
  const problems = codeFiles(root).flatMap((file) =>
    unexplained(readFileSync(join(root, file), "utf8")).map((line) => `${file}:${line} an exception without a reason: add " -- why" after the rule`),
  );

  if (nested.length > old.nestedTernaries) {
    problems.push(
      ...nested.map(({ file, line }) => `${file}:${line} nested ternary`).sort(),
      `${nested.length} nested ternaries, at most ${old.nestedTernaries} allowed: write the new one without nesting`,
    );
  }

  if (update) {
    const files = listOf(found);
    const more = grown(files, old.files);
    if (more.length > 0) return [...problems, `The list was not changed, it would allow more of: ${more.join(", ")}`];
    const list = { nestedTernaries: Math.min(nested.length, old.nestedTernaries), files };
    writeFileSync(join(root, LIST), `${JSON.stringify(list, null, 2)}\n`);
    return problems;
  }

  const { fresh, fixed } = compare(found, old.files);
  for (const { file, what, listed, lines } of fresh) {
    problems.push(...lines.map((line) => `${file}:${line} ${what}`));
    if (listed > 0) problems.push(`  ${lines.length} of these in ${file}, ${listed} on the list of old violations`);
  }
  for (const { file, what, listed, lines } of fixed) {
    problems.push(`${file}: ${listed - lines.length} fixed, take it off the list with npm run lint -- --update: ${what}`);
  }
  return problems;
}

if (process.argv[1]?.endsWith("lint.mjs")) {
  const problems = lint(".", { update: process.argv.includes("--update") });
  for (const problem of problems) console.log(problem);
  if (problems.length > 0) process.exit(1);
  console.log("lint: no new violations");
}
