// npm run lint: oxlint with the list of old violations (lint-old-violations.json). A violation that is not on the list
// fails, and so does one that is on the list and no longer in the code: the list only gets shorter.
// It counts equal messages of a file, not lines, so moving code within a file changes nothing.
// npm run lint -- --update takes the fixed ones off the list and adds nothing. Only with --moved it follows code that
// moved to another file, prints what that adds, and still gives no rule more than before in all the files together.
// npm run lint -- --base <commit> compares the list itself with the one of that commit: CI does, on every pull request.
// The list of allowed mutants (allowed-mutants.mjs) is checked the same two ways.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { ALLOWED, allowedGrowth, allowedProblems, readAllowed } from "./allowed-mutants.mjs";

const FOLDERS = ["src", "e2e", "analytics/src", "scripts"];
const LIST = "scripts/lint-old-violations.json";
const NESTED_TERNARY = "eslint(no-nested-ternary)";
const IMPORTS = "eslint(no-restricted-imports)";
const NUMBERS_ONLY = "typescript(strict-boolean-expressions)";

/** The violations oxlint finds; for an import it says what is wrong only in its help. The rule on conditions has no option for objects and mixed unions: only numbers count */
export function violations(diagnostics) {
  return diagnostics
    .filter(({ code, message }) => code !== NUMBERS_ONLY || message.includes("number"))
    .map(({ code = "oxlint", message, help, filename, labels }) => ({
      file: filename.replaceAll("\\", "/"),
      line: labels[0]?.span.line ?? 1,
      rule: code,
      message: message.split("\n")[0] + (code === IMPORTS ? ` ${help}` : ""),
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

/** the complexity of a function, its parameters, the depth of a block or the lines of a file; undefined: a violation without a size */
const sizeOf = (what) => {
  const size = what.match(/(?:complexity of |too many (?:lines|parameters) \(|too deeply \()(\d+)/);
  return size ? Number(size[1]) : undefined;
};
const ruleOf = (what) => what.slice(0, what.indexOf(": "));

/** What a new list has that the old one does not allow, file by file. A function that got simpler or a file that got
 *  shorter is not new, though its message is */
export function added(files, old) {
  return Object.entries(files).flatMap(([file, now]) => {
    const before = old[file] ?? {};
    const sizes = (list, rule) =>
      Object.entries(list)
        .filter(([what]) => ruleOf(what) === rule)
        .flatMap(([what, count]) => Array(count).fill({ what, size: sizeOf(what) }))
        .sort((a, b) => b.size - a.size);
    return Object.entries(now)
      .filter(([what, count]) => {
        if (sizeOf(what) === undefined) return count > (before[what] ?? 0);
        const allowed = sizes(before, ruleOf(what));
        return sizes(now, ruleOf(what)).some((one, i) => one.what === what && !(one.size <= allowed[i]?.size));
      })
      .map(([what]) => `${file}: ${what}`);
  });
}

/** How much of each rule the list allows: a complex function or a long file weighs as much as its size */
function weights(files) {
  const total = {};
  for (const [what, count] of Object.values(files).flatMap(Object.entries)) {
    const rule = ruleOf(what);
    total[rule] = (total[rule] ?? 0) + count * (sizeOf(what) ?? 1);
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

/** Lines where vi.mock("../x"), vi.importActual("../x") or a type import("../x") reaches src/ past its alias: the rule on
 *  imports does not see these. In e2e/ a path between its own files stays relative */
export function pastAlias(file, text) {
  const path = file.startsWith("src/") ? /^(?:.*\/)?\.\.\/|^@root\/src\// : /^(?:(?:\.\.\/)+|@root\/)src\//;
  return [...text.matchAll(/(?:\bvi\.\w+|\bimport)(?:<.*?>)?\(\s*["'`]([^"'`\n]+)/g)].flatMap(({ 1: target, index }) => {
    const before = text.slice(0, index).split("\n");
    const isExample = before.at(-1).split(/["'`]/).length % 2 === 0;
    return path.test(target) && !isExample ? [before.length] : [];
  });
}

function violationGrowth(now, before) {
  const more = grown(now.files, before.files);
  return now.nestedTernaries > before.nestedTernaries ? [...more, NESTED_TERNARY] : more;
}

/** What the lists in `root` allow more of than those of the commit `base`; a base without a list allows the first one */
export function listGrowth(root, base) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
  const compared = (list, readNow, growth) => {
    if (!git("ls-tree", "--name-only", base, "--", list)) return [];
    const before = JSON.parse(git("show", `${base}:${list}`));
    return growth(readNow(), before).map((what) => `${list} allows more than ${base}: ${what}`);
  };
  return [
    ...compared(LIST, () => JSON.parse(readFileSync(join(root, LIST), "utf8")), violationGrowth),
    ...compared(ALLOWED, () => readAllowed(root), allowedGrowth),
  ];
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
export function lint(root, { update = false, moved = false, show = console.log } = {}) {
  const all = violations(runOxlint(root));
  const nested = all.filter(({ rule }) => rule === NESTED_TERNARY);
  const found = all.filter(({ rule }) => rule !== NESTED_TERNARY);
  const old = JSON.parse(readFileSync(join(root, LIST), "utf8"));
  const problems = codeFiles(root).flatMap((file) => {
    const text = readFileSync(join(root, file), "utf8");
    return [
      ...unexplained(text).map((line) => `${file}:${line} an exception without a reason: add " -- why" after the rule`),
      ...(/^(src|e2e)\//.test(file) ? pastAlias(file, text) : []).map((line) => `${file}:${line} write @/ for src/: @/shared/..., @/model/...`),
    ];
  });
  problems.push(...allowedProblems(root));

  if (nested.length > old.nestedTernaries) {
    problems.push(
      ...nested.map(({ file, line }) => `${file}:${line} nested ternary`).sort(),
      `${nested.length} nested ternaries, at most ${old.nestedTernaries} allowed: write the new one without nesting`,
    );
  }

  if (update) {
    const files = listOf(found);
    const extra = added(files, old.files);
    if (extra.length > 0 && !moved) return [...problems, ...extra, "The list was not changed: fix these, or, if the code only moved or the message changed after a partial fix, add --moved"];
    const more = grown(files, old.files);
    if (more.length > 0) return [...problems, `The list was not changed, it would allow more of: ${more.join(", ")}`];
    const list = { nestedTernaries: Math.min(nested.length, old.nestedTernaries), files };
    for (const one of extra) show(`moved: ${one}`);
    writeFileSync(join(root, LIST), `${JSON.stringify(list, null, 2)}\n`);
    return problems;
  }

  if (nested.length < old.nestedTernaries) problems.push(`${nested.length} nested ternaries, ${old.nestedTernaries} on the list: npm run lint -- --update`);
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
  const base = process.argv.indexOf("--base");
  const problems = base > 0 ? listGrowth(".", process.argv[base + 1]) : lint(".", { update: process.argv.includes("--update"), moved: process.argv.includes("--moved") });
  for (const problem of problems) console.log(problem);
  if (problems.length > 0) process.exit(1);
  console.log(base > 0 ? "lint: the lists of old violations and of allowed mutants did not grow" : "lint: no new violations");
}
