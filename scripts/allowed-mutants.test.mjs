import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ALLOWED, allowedProblems, readAllowed } from "./allowed-mutants.mjs";
import { lint } from "./lint.mjs";
import { mutantsInDiff } from "./mutants-in-diff.mjs";

const LINE = "if (n > 0) return n;";
const SOURCE = `export const first = (n: number) => {\n  ${LINE}\n  return 0;\n};\n`;
const entry = (over) => ({ line: LINE, mutator: "EqualityOperator", original: "n > 0", replacement: "n >= 0", times: 1, why: "n is never 0", ...over });

/** the mutant of `original` in the line `line` of the source */
const mutant = (source, line, original = "n > 0", over = {}) => {
  const column = source.split("\n")[line - 1].indexOf(original.split("\n")[0]) + 1;
  const rows = original.split("\n");
  const end = rows.length > 1 ? { line: line + rows.length - 1, column: rows.at(-1).length + 1 } : { line, column: column + original.length };
  return { status: "Survived", mutatorName: "EqualityOperator", replacement: "n >= 0", location: { start: { line, column }, end }, ...over };
};
const report = (files) => ({ files: Object.fromEntries(Object.entries(files).map(([file, [source, ...mutants]]) => [file, { source, mutants }])) });
/** the places of the survivors that fail the check, with every line of the files named changed */
const failing = (files, allowed, changedFiles = Object.keys(files)) => {
  const changed = new Map(changedFiles.map((file) => [file, new Set(files[file][0].split("\n").map((_, i) => i + 1))]));
  return mutantsInDiff([report(files)], changed, allowed).map(({ file, line }) => `${file}:${line}`);
};

describe("a survivor in a changed line", () => {
  it("passes when it is on the list, wherever its line has moved to", () => {
    const moved = `import { x } from "./x";\n\nfunction other() {\n  if (x) {\n      ${LINE}\n  }\n}\n`;
    expect(failing({ "src/a.ts": [SOURCE, mutant(SOURCE, 2)] }, [entry()])).toEqual([]);
    expect(failing({ "src/b.ts": [moved, mutant(moved, 5)] }, [entry()])).toEqual([]);
    expect(failing({ "src/b.ts": [moved, mutant(moved, 5)] }, [])).toEqual(["src/b.ts:5"]);
  });

  it("fails once its line is rewritten, though the mutant is the same", () => {
    const source = SOURCE.replace("return n;", "return n + 1;");
    expect(failing({ "src/a.ts": [source, mutant(source, 2)] }, [entry()])).toEqual(["src/a.ts:2"]);
  });

  it("fails when it is another mutant of the same line", () => {
    const others = [{ replacement: "n <= 0" }, { mutatorName: "ConditionalExpression" }];
    for (const over of others) expect(failing({ "src/a.ts": [SOURCE, mutant(SOURCE, 2, "n > 0", over)] }, [entry()])).toEqual(["src/a.ts:2"]);
    const twice = "const f = (n: number, m: number) => n > 0 || m > 0;\n";
    const line = twice.trim();
    expect(failing({ "src/a.ts": [twice, mutant(twice, 1, "m > 0", { replacement: "n >= 0" })] }, [entry({ line })])).toEqual(["src/a.ts:1"]);
  });

  it("fails when its line is there once more than the list allows, also when the first one is not in the changed lines", () => {
    const files = { "src/a.ts": [SOURCE, mutant(SOURCE, 2)], "src/b.ts": [SOURCE, mutant(SOURCE, 2)] };
    expect(failing(files, [entry()])).toHaveLength(1);
    expect(failing(files, [entry()], ["src/b.ts"])).toEqual(["src/b.ts:2"]);
    expect(failing(files, [entry()], ["src/a.ts"])).toEqual(["src/a.ts:2"]);
    expect(failing(files, [entry({ times: 2 })])).toEqual([]);
  });

  it("passes only in the function the entry names", () => {
    const source = `${SOURCE}\nexport async function second(n: number) {\n  ${LINE}\n}\n`;
    const files = { "src/a.ts": [source, mutant(source, 2), mutant(source, 7)] };
    expect(failing(files, [entry({ in: "second" })])).toEqual(["src/a.ts:2"]);
    expect(failing(files, [entry({ in: "first" })])).toEqual(["src/a.ts:7"]);
  });

  it("is known by its code over several lines, however it is indented", () => {
    const block = "const f = () => {\n    if (a) {\n        stop();\n    }\n};\n";
    const over = { mutatorName: "BlockStatement", replacement: "{}" };
    const allowed = entry({ line: "if (a) {", mutator: "BlockStatement", original: "{ stop(); }", replacement: "{}" });
    const one = { ...mutant(block, 2, "{\n        stop();\n    }", over) };
    expect(failing({ "src/a.ts": [block, one] }, [allowed])).toEqual([]);
    expect(failing({ "src/a.ts": [block.replaceAll("\n", "\r\n"), one] }, [allowed])).toEqual([]);
  });
});

describe("the list itself", () => {
  let root;
  const write = (file, text) => {
    mkdirSync(join(root, dirname(file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  const problems = (...entries) => {
    write(ALLOWED, JSON.stringify(entries));
    return allowedProblems(root);
  };
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "allowed-mutants-"));
    write("src/a.ts", SOURCE);
  });
  afterEach(() => rmSync(root, { recursive: true }));

  it("has nothing to say about an entry whose line is in the code, nor when there is no list", () => {
    expect(allowedProblems(root)).toEqual([]);
    expect(problems(entry(), entry({ in: "first" }))).toEqual([]);
  });

  it("wants an entry taken off when its line, or the function it names, is gone from the code; tests do not count", () => {
    write("src/a.test.ts", 'it("x", () => {\n  if (n > 1) return n;\n});\n');
    const gone = `${ALLOWED}: EqualityOperator in "if (n > 1) return n;": no such line in the code any more, take it off`;
    expect(problems(entry({ line: "if (n > 1) return n;" }))).toEqual([gone]);
    expect(problems(entry({ in: "second" }))[0]).toContain("take it off");
  });

  it("wants the function named when the line is in the code more times than allowed", () => {
    write("src/b.tsx", SOURCE.replace("first", "second"));
    expect(problems(entry())).toEqual([`${ALLOWED}: EqualityOperator in "${LINE}": the line is in the code 2 times, name the function around it with "in"`]);
    expect(problems(entry({ in: "second" }), entry({ times: 2 }))).toEqual([]);
  });

  it("refuses the same entry twice: a copy would allow one more without anybody's consent", () => {
    const twice = `${ALLOWED}: EqualityOperator in "${LINE}": the same entry twice, one with "times" says it`;
    expect(problems(entry(), entry({ why: "another reason" }))).toEqual([twice]);
  });

  it("wants an entry taken off when its line is there without the code it changes, over several lines too", () => {
    const block = { mutator: "BlockStatement", line: "export const first = (n: number) => {", replacement: "{}" };
    const whole = `{ ${LINE} return 0; }`;
    expect(problems(entry(block), entry({ ...block, original: whole }))).toEqual([
      `${ALLOWED}: BlockStatement in "${block.line}": the line has no "n > 0" any more, take it off`,
    ]);
  });

  it("wants a reason and a whole number of times", () => {
    for (const over of [{ why: " " }, { why: undefined }, { times: 0 }, { times: undefined }, { times: 1.5 }]) {
      expect(problems(entry(over))[0]).toContain('needs "why" and "times"');
    }
  });

  it("is checked by npm run lint", () => {
    write("scripts/lint-old-violations.json", JSON.stringify({ nestedTernaries: 0, files: {} }));
    write(".oxlintrc.json", "{}");
    write(ALLOWED, JSON.stringify([entry({ line: "gone();" })]));
    expect(lint(root).join("\n")).toContain("take it off");
  }, 30_000);
});

it("the entries of the project are true today", () => {
  expect(readAllowed(".").length).toBeGreaterThan(0);
  expect(allowedProblems(".")).toEqual([]);
});
