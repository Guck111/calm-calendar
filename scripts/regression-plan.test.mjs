import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PLAN = "docs/regression.md";
const WAYS = ["Auto", "Live", "Claude", "User", "Gap"];
const TESTED = ["Auto", "Live"];

const checksOf = (text) => {
  const section = text.split(/^## /m).find((part) => part.startsWith("Checks by feature")) ?? "";
  return section.split(/\r?\n/).filter((line) => line.startsWith("- "));
};

const waysOf = (line) =>
  [...line.matchAll(new RegExp(`\\b(${WAYS.join("|")}): (.*?)(?=\\s\\b(?:${WAYS.join("|")}): |$)`, "g"))].map(([, way, rest]) => ({
    way,
    refs: [...rest.matchAll(/`([^`]+)`(?: "([^"]+)")?/g)].map(([, path, title]) => ({ path, title })),
  }));

const problemsOf = (line, read) => {
  const ways = waysOf(line);
  if (!ways.length) return [`no way to check: ${line}`];
  return ways.flatMap(({ way, refs }) => {
    const files = refs.filter(({ path }) => /^(src|src-tauri|e2e|scripts)\//.test(path));
    if (TESTED.includes(way) && !files.length) return [`${way} names no test: ${line}`];
    return files.flatMap(({ path, title }) => {
      const text = read(path);
      if (text === null) return [`no file ${path}`];
      return title && !text.includes(title) ? [`no "${title}" in ${path}`] : [];
    });
  });
};

const readFromRepo = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : null);

const liveTitles = () =>
  readdirSync(join(ROOT, "e2e/live"))
    .filter((file) => file.endsWith(".live.ts"))
    .flatMap((file) =>
      [...readFileSync(join(ROOT, "e2e/live", file), "utf8").matchAll(/\bit(?:\.each\([^)]*\))?\(\s*"([^"]+)"/g)].map(([, title]) => ({
        file: `e2e/live/${file}`,
        title: title.split(/\$\w+|%s/).sort((a, b) => b.length - a.length)[0].replace(/^\W+|\W+$/g, ""),
      })),
    );

describe("the regression plan", () => {
  const plan = readFileSync(join(ROOT, PLAN), "utf8");

  it("names how each check runs, and every test it names is there", () => {
    const checks = checksOf(plan);
    expect(checks.length).toBeGreaterThan(100);
    expect(checks.flatMap((line) => problemsOf(line, readFromRepo))).toEqual([]);
  });

  it("lists every live Google check", () => {
    const listed = checksOf(plan).flatMap(waysOf).filter(({ way }) => way === "Live").flatMap(({ refs }) => refs);
    const missing = liveTitles().filter(({ file, title }) => !listed.some((ref) => ref.path === file && ref.title?.includes(title)));
    expect(missing).toEqual([]);
  });

  it("finds a line without a way, a missing file, a renamed test and a tested way without a test", () => {
    const read = (path) => (path === "src/a.test.ts" ? 'it("saves the event", () => {})' : null);
    expect(problemsOf("- Saves. Auto: `src/a.test.ts` \"saves the event\".", read)).toEqual([]);
    expect(problemsOf("- Saves.", read)).toEqual(["no way to check: - Saves."]);
    expect(problemsOf("- Saves. Auto: `src/b.test.ts`.", read)).toEqual(["no file src/b.test.ts"]);
    expect(problemsOf("- Saves. Auto: `src/a.test.ts` \"keeps the event\".", read)).toEqual(['no "keeps the event" in src/a.test.ts']);
    expect(problemsOf("- Saves. Live: none yet.", read)).toEqual(["Live names no test: - Saves. Live: none yet."]);
    expect(problemsOf("- Sounds right. Claude: peak meter. User: listens.", read)).toEqual([]);
    expect(problemsOf("- Saves. Auto: `src/a.test.ts` \"saves the event\". Gap: on Google.", read)).toEqual([]);
  });
});
