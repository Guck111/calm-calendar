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
      return title ? quoteProblem(path, text, title, read) : [];
    });
  });
};

const blank = (code) => code.replace(/[^\n]/g, " ");

const JS_NOISE = /\/\/.*|\/\*[\s\S]*?\*\/|(["'])(?:\\.|(?!\1)[^\\\n])*\1|(`)(?:\\[\s\S]|[^\\`])*`|(?<=(?:^|[(,=:[!&|?{};>]|\breturn)\s*)\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\//gm;
const RUST_NOISE = /\/\/.*|\/\*[\s\S]*?\*\/|r(#*)"[\s\S]*?"\1|b?"(?:\\[\s\S]|[^\\"])*"|b?'(?:\\.|[^\\'\n])'/g;

const maskJs = (text) => text.replace(JS_NOISE, (noise, quote, backtick) => (quote || backtick ? noise[0] + blank(noise.slice(1, -1)) + noise[0] : blank(noise)));

const closeOf = (mask, open) => {
  const close = { "(": ")", "<": ">" }[mask[open]];
  let depth = 0;
  for (let at = open; at < mask.length; at++) {
    if (mask[at] === mask[open]) depth++;
    else if (mask[at] === close && mask[at - 1] !== "=" && --depth === 0) return at;
  }
  return -1;
};

const nextCode = (mask, at) => at + (mask.slice(at).match(/^\s*/)[0].length);

const lineOf = (text, at) => text.slice(0, at).split("\n").length;

const CALL_HEAD = /(?<![\w.$])(it|test|describe)((?:\.\w+)*)\s*(?=[(<])/g;
const NEVER_RUNS = ["skip", "todo"];

const callsIn = (text) => {
  const mask = maskJs(text);
  const calls = [...mask.matchAll(CALL_HEAD)].map(({ 0: head, 1: kind, 2: chain, index }) => {
    let at = index + head.length;
    if (mask[at] === "<") at = nextCode(mask, closeOf(mask, at) + 1);
    const skipped = chain.split(".").some((part) => NEVER_RUNS.includes(part));
    let args = -1;
    while (mask[at] === "(" && closeOf(mask, at) > 0) [args, at] = [at, nextCode(mask, closeOf(mask, at) + 1)];
    const quote = args < 0 ? -1 : nextCode(mask, args + 1);
    const closing = quote < 0 || !"\"'`".includes(mask[quote]) ? -1 : mask.indexOf(mask[quote], quote + 1);
    const title = closing < 0 ? null : text.slice(quote + 1, closing).replace(/\\(.)/g, "$1");
    return { kind, head: kind + chain, title, start: index, end: at, skipped };
  });
  const skipped = calls.filter((call) => call.skipped);
  if (skipped.length && mask.split("(").length !== mask.split(")").length) throw new Error(`cannot match the brackets around ${skipped[0].head} at line ${lineOf(text, skipped[0].start)}`);
  return calls.filter(({ start }) => !skipped.some((call) => start >= call.start && start < call.end));
};

const RUST_TEST = /((?:#\[[^\]]*\]\s*)+)(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?fn (\w+)/g;

const IGNORED_IN_CI = /^[^#\n]*?cargo test\b.*?--(lib|test) (\w+).*-- --ignored/gm;

const runsIgnoredInCi = (path, read) =>
  [...(read(".github/workflows/ci.yml") ?? "").matchAll(IGNORED_IN_CI)].some(([, kind, name]) => path === `src-tauri/${kind === "lib" ? "src" : "tests"}/${name}.rs`);

const rustTests = (path, text, read) =>
  [...text.replace(RUST_NOISE, blank).matchAll(RUST_TEST)]
    .filter(([, attributes]) => /#\[(?:\w+::)*test\b/.test(attributes) && (!/#\[ignore\b/.test(attributes) || runsIgnoredInCi(path, read)))
    .map(([, , name]) => name);

const testTitles = (path, text, read) =>
  path.endsWith(".rs")
    ? rustTests(path, text, read)
    : callsIn(text)
        .map(({ title }) => title)
        .filter((title) => title !== null);

const quoteProblem = (path, text, quote, read) => {
  const fits = testTitles(path, text, read).filter((title) => title.includes(quote));
  if (!fits.length) return [`no "${quote}" in ${path}`];
  return fits.length > 1 && !fits.includes(quote) ? [`"${quote}" fits ${fits.length} tests in ${path}: quote one in full`] : [];
};

const readFromRepo = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : null);

const titlesIn = (text) => {
  const tests = callsIn(text).filter(({ kind }) => kind !== "describe");
  if (tests.some(({ title }) => title === null)) return null;
  return tests.map(({ title }) => title.split(/\$\{?\w+\}?|%s/).sort((a, b) => b.length - a.length)[0].replace(/^\W+|\W+$/g, ""));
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
        "src/a.test.ts": 'describe("the log", () => {\n  it("a network failure keeps the deletion", f);\n  it.each(["x"])("a rate limit (%s) keeps the deletion", f);\n  it("names \\"Today\\"", f);\n  it.each<[string, Scope]>([["a", "b"]])("a deletion of %s waits", f);\n  it.each<[string, (a: X) => void]>([["a", f]])("calls %s", f);\n  // it("an old title", f);\n  it.skip("a skipped title", f);\n  it.todo("a planned title");\n  /* it(\"a title in a block comment\", f); */\n  f(); // it(\"a title after code\", f);\n  it.skipIf(onLinux)(\"a test skipped on Linux\", f);\n  it.each<[string, Partial<Record<K, V>>]>([[\"a\", {}]])(\"reads %s with nested generics\", f);\n});\ndescribe.skip(\"a skipped block\", () => {\n  it(\"a test in a skipped block\", f);\n});\ndescribe(\"a block with a regex after an arrow\", () => {\n  it(\"finds links\", () => [s].filter((s) => /^a\\/\\//.test(s)));\n  it(\"knows a regex\", () => expect(typeof /\'/).toBe(\"object\"));\n});\ndescribe(\"a block after a lone quote\", () => it(\"isn\'t lost\", f));\n// keeps the event',
        ".github/workflows/ci.yml": "      - run: cargo test --locked\n      - run: cargo test --locked --lib clip -- --ignored --test-threads=1\n      - run: cargo test --locked --test roots -- --ignored",
        "src-tauri/src/clip.rs": "#[test]\n#[ignore = \"opens the clipboard\"]\nfn copies_the_link() {}",
        "src-tauri/tests/roots.rs": "#[test]\n#[ignore]\nfn adds_a_root() {}",
        "src-tauri/src/a.rs": "fn helper_of_tests() {}\n#[test]\nfn keeps_the_token() {}\n#[tokio::test]\n#[should_panic = \"slow\"]\nasync fn waits_for_the_store() {}\n// #[test]\nfn commented_out_test() {}\n#[test]\n/// Says what it checks.\npub fn documented_public_test() {}\n#[test]\n#[ignore = \"opens the clipboard\"]\nfn ignored_test() {}\n#[tokio::test(flavor = \"current_thread\")]\nasync fn runs_on_one_thread() {}",
      })[path] ?? null;
    expect(problemsOf('- L. Auto: `src/a.test.ts` "a rate limit".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "waits".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "calls".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "the log".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "names".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "keeps_the_token".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "waits_for_the_store".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "runs_on_one_thread".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "documented_public_test".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "a test skipped on Linux".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "with nested generics".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "a block with a regex after an arrow".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "a block after a lone quote".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/clip.rs` "copies_the_link".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/tests/roots.rs` "adds_a_root".', read)).toEqual([]);
    for (const [path, quote] of [["src/a.test.ts", "an old title"], ["src/a.test.ts", "a skipped title"], ["src/a.test.ts", "a planned title"], ["src/a.test.ts", "a title in a block comment"], ["src/a.test.ts", "a title after code"], ["src/a.test.ts", "a skipped block"], ["src/a.test.ts", "a test in a skipped block"], ["src-tauri/src/a.rs", "helper_of_tests"], ["src-tauri/src/a.rs", "commented_out_test"], ["src-tauri/src/a.rs", "ignored_test"]]) {
      expect(problemsOf(`- L. Auto: \`${path}\` "${quote}".`, read)).toEqual([`no "${quote}" in ${path}`]);
    }
    expect(problemsOf('- L. Auto: `src/a.test.ts` "keeps the deletion".', read)).toEqual(['"keeps the deletion" fits 2 tests in src/a.test.ts: quote one in full']);
    expect(problemsOf('- L. Auto: `src/a.test.ts` "keeps the event".', read)).toEqual(['no "keeps the event" in src/a.test.ts']);
  });

  it("skips what only looks like a test: in comments, strings, regexes and attributes that are not #[test]", () => {
    const read = (path) =>
      ({
        "src/a.test.ts": 'it("runs", f);\n/*\n  it("a title in a comment of many lines", f);\n*/\ndescribe.skip("a skipped block", () => {\n  it("a test behind a regex after return", () => {\n    return /\\(/.test(s);\n  });\n});',
        ".github/workflows/ci.yml": "      - run: cargo test --locked\n      # - run: cargo test --locked --lib old -- --ignored",
        "src-tauri/src/old.rs": "#[test]\n#[ignore]\nfn ignored_and_commented_out_in_ci() {}",
        "src-tauri/src/a.rs": "#[cfg(test)]\nfn helper_in_tests() {}\n#[testable]\nfn marked_testable() {}\n/*\n#[test]\nfn in_a_block_comment() {}\n*/\nconst S: &str = \"\n#[test]\nfn in_a_string() {}\n\";\nconst R: &str = r#\"say \"hi\n#[test]\nfn in_a_raw_string() {}\n\"#;\nconst Q: char = '\"';\n#[test]\nfn after_a_quote_char() {}\nconst T: &str = \"x\";",
      })[path] ?? null;
    expect(problemsOf('- L. Auto: `src/a.test.ts` "runs".', read)).toEqual([]);
    expect(problemsOf('- L. Auto: `src-tauri/src/a.rs` "after_a_quote_char".', read)).toEqual([]);
    for (const [path, quote] of [["src/a.test.ts", "a title in a comment of many lines"], ["src/a.test.ts", "a test behind a regex after return"], ["src-tauri/src/old.rs", "ignored_and_commented_out_in_ci"], ["src-tauri/src/a.rs", "helper_in_tests"], ["src-tauri/src/a.rs", "marked_testable"], ["src-tauri/src/a.rs", "in_a_block_comment"], ["src-tauri/src/a.rs", "in_a_string"], ["src-tauri/src/a.rs", "in_a_raw_string"]]) {
      expect(problemsOf(`- L. Auto: \`${path}\` "${quote}".`, read)).toEqual([`no "${quote}" in ${path}`]);
    }
  });

  it("fails when it cannot find where a call ends", () => {
    const read = () => 'describe.skip("a skipped block", () => {\n  it("links", () => <a>http://x</a>);\n});\nit("runs", f);';
    expect(() => problemsOf('- L. Auto: `src/a.test.ts` "runs".', read)).toThrow("cannot match the brackets around describe.skip at line 1");
  });

  it("fails when a bracket closes a skipped block too early", () => {
    const read = () => 'it("runs", f);\ndescribe.skip("a skipped block", () => {\n  it("smiles", () => <p>:)</p>);\n  it("is skipped", f);\n});';
    expect(() => problemsOf('- L. Auto: `src/a.test.ts` "runs".', read)).toThrow("cannot match the brackets around describe.skip at line 2");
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
      'it(`deleting “%s” of an occurrence`, f);',
      "it.each([[1, 2]])('a ${kind} series', f);",
    ].join("\n");
    expect(titlesIn(text)).toEqual(["keeps the series", "moves the event", "all-day series", "of an occurrence", "series"]);
    expect(titlesIn("it(name, f);")).toBeNull();
    expect(titlesIn('it("runs", f);\nit.skip("is skipped", f);\ndescribe.skip("a block", () => it(name, f));\n/* it("is commented out", f); */\nf(); // it("is after code", f);')).toEqual(["runs"]);
    expect(titlesIn('it("finds the day", () => expect(/\\d/.test(day)).toBe(true));')).toEqual(["finds the day"]);
  });
});
