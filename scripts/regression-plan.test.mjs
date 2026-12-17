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
      return title ? quoteProblem(path, text, title) : [];
    });
  });
};

const QUOTED_CALL = /(?<![\w.$])(?:it|test|describe)(?:\.\w+)*(?:<(?:[^<>=]|=>|=(?!>)|<(?:[^<>=]|=>|=(?!>))*>)*>)?(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?\(\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1/g;

const RUST_TEST = /#\[(?:\w+::)*test(?:\([^)]*\))?\]\s*(?:#\[[^\]]*\]\s*)*(?:async\s+)?fn (\w+)/g;

const testTitles = (path, text) =>
  path.endsWith(".rs")
    ? [...text.matchAll(RUST_TEST)].map(([, name]) => name)
    : [...text.replace(/^\s*\/\/.*$/gm, "").matchAll(QUOTED_CALL)]
        .filter(([call]) => !/\.(?:skip|todo)\b/.test(call.split("(")[0]))
        .map(([, , title]) => title.replace(/\\(.)/g, "$1"));

const quoteProblem = (path, text, quote) => {
  const fits = testTitles(path, text).filter((title) => title.includes(quote));
  if (!fits.length) return [`no "${quote}" in ${path}`];
  return fits.length > 1 && !fits.includes(quote) ? [`"${quote}" fits ${fits.length} tests in ${path}: quote one in full`] : [];
};

const readFromRepo = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : null);

const TEST_CALL = /(?<![\w.$])(?:it|test)(?:\.\w+)*\(/g;
const TITLED_CALL = /(?<![\w.$])(?:it|test)(?:\.\w+)*(?:\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\))?\(\s*(["'`])((?:(?!\1).)+)\1/g;

const titlesIn = (text) => {
  const titles = [...text.matchAll(TITLED_CALL)].map(([, , title]) => title.split(/\$\{?\w+\}?|%s/).sort((a, b) => b.length - a.length)[0].replace(/^\W+|\W+$/g, ""));
  return titles.length === [...text.matchAll(TEST_CALL)].length ? titles : null;
};

const liveTitles = () =>
  readdirSync(join(ROOT, "e2e/live"))
    .filter((file) => file.endsWith(".live.ts"))
    .flatMap((file) => {
      const titles = titlesIn(readFileSync(join(ROOT, "e2e/live", file), "utf8"));
      return titles ? titles.map((title) => ({ file: `e2e/live/${file}`, title })) : [{ file: `e2e/live/${file}`, title: "a test whose title is not plain text" }];
    });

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

  it("takes a quote only as the title, or part of the title, of one test or block", () => {
    const read = (path) =>
      ({
        "src/a.test.ts": 'describe("the log", () => {\n  it("a network failure keeps the deletion", f);\n  it.each(["x"])("a rate limit (%s) keeps the deletion", f);\n  it("names \\"Today\\"", f);\n  it.each<[string, Scope]>([["a", "b"]])("a deletion of %s waits", f);\n  it.each<[string, (a: X) => void]>([["a", f]])("calls %s", f);\n  // it("an old title", f);\n  it.skip("a skipped title", f);\n  it.todo("a planned title");\n});\n// keeps the event',
        "src-tauri/src/a.rs": "fn helper_of_tests() {}\n#[test]\nfn keeps_the_token() {}\n#[tokio::test]\n#[ignore = \"slow\"]\nasync fn waits_for_the_store() {}\n#[tokio::test(flavor = \"current_thread\")]\nasync fn runs_on_one_thread() {}",
      })[path] ?? null;
    expect(problemsOf('- L. Auto: `src/a.test.ts` "a rate limit".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "waits".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "calls".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "the log".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "names".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "keeps_the_token".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "waits_for_the_store".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "runs_on_one_thread".', read)).toEqual([]);
    for (const [path, quote] of [["src/a.test.ts", "an old title"], ["src/a.test.ts", "a skipped title"], ["src/a.test.ts", "a planned title"], ["src-tauri/src/a.rs", "helper_of_tests"]]) {
      expect(problemsOf(`- L. Auto: \`${path}\` "${quote}".`, read)).toEqual([`no "${quote}" in ${path}`]);
    }
    expect(problemsOf('- L. Auto: `src/a.test.ts` "keeps the deletion".', read)).toEqual(['"keeps the deletion" fits 2 tests in src/a.test.ts: quote one in full']);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "keeps the event".', read)).toEqual(['no "keeps the event" in src/a.test.ts']);
  });

  it("reads a title with many backslashes and no closing quote at once", () => {
    const read = () => `it("${"\\".repeat(40)}`;
    const started = performance.now();
    expect(problemsOf('- L. Auto: `src/a.test.ts` "x".', read)).toEqual(['no "x" in src/a.test.ts']);
    expect(performance.now() - started).toBeLessThan(200);
  });

  it("reads the title of every form of a test, and says when one cannot be read", () => {
    const text = [
      'it("keeps the series", f);',
      "test('moves the event', f);",
      "it.each(LAYOUTS.filter((l) => l.allDay))(\"all-day series: $name\", f);",
      'it.skip(`deleting “%s” of an occurrence`, f);',
      "it.each([[1, 2]])('a ${kind} series', f);",
    ].join("\n");
    expect(titlesIn(text)).toEqual(["keeps the series", "moves the event", "all-day series", "of an occurrence", "series"]);
    expect(titlesIn("it(name, f);")).toBeNull();
    expect(titlesIn('it("finds the day", () => expect(/\\d/.test(day)).toBe(true));')).toEqual(["finds the day"]);
  });
});
